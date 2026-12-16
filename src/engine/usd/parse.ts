/**
 * Clean-room, bounded reader for OpenUSD files (`.usda`, `.usdc`, `.usdz`, `.usd`).
 * Browser-safe and server-safe (`Uint8Array` only, zero external XML/USD dependencies).
 */

export const MAX_USD_BYTES = 8 * 1024 * 1024
export const MAX_USD_LINES = 120_000
const MAX_REFS = 500
const MAX_LISTED = 64

export type UsdFormat = 'usda' | 'usdc' | 'usdz'

export interface UsdPrimCounts {
  mesh: number
  xform: number
  material: number
  shader: number
  camera: number
  skeleton: number
  light: number
}

export interface UsdMeta {
  format: UsdFormat
  version?: string
  upAxis?: 'Y' | 'Z'
  metersPerUnit?: number
  defaultPrim?: string
  startTimeCode?: number
  endTimeCode?: number
  fps?: number
  primCount: number
  primCounts: UsdPrimCounts
  variantSets: string[]
  subLayers: string[]
  payloads: string[]
  references: string[]
  textures: string[]
  usdcSections?: string[]
  usdzEntries?: string[]
  usdzCompressedEntries?: number
  truncated: boolean
}

const ASCII = (u: Uint8Array, start: number, len: number): string => {
  let out = ''
  const end = Math.min(u.length, start + len)
  for (let i = start; i < end; i++) out += String.fromCharCode(u[i]!)
  return out
}

const ASSET_PATH_RE = /@([^@\r\n]{1,512})@/g
const PRIM_DEF_RE = /^\s*(?:def|over|class)\s+(?:([A-Za-z_][A-Za-z0-9_]*)\s+)?"[^"]+"/
const PROP_STR_RE = /^\s*(?:(?:custom\s+)?(?:token|string)\s+)?([A-Za-z_][A-Za-z0-9_:]*)\s*=\s*"([^"]*)"/
const PROP_NUM_RE = /^\s*(?:(?:custom\s+)?(?:double|float|int)\s+)?([A-Za-z_][A-Za-z0-9_:]*)\s*=\s*(-?\d+(?:\.\d+)?)/
const VARIANT_SET_RE = /variantSet\s+"([^"]+)"/g

const TEXTURE_EXT_RE = /\.(?:png|jpe?g|webp|tga|bmp|dds|pcx|tiff?|exr|hdr|ktx2)$/i

function classifyPrimType(typeName: string, counts: UsdPrimCounts): void {
  if (typeName === 'Mesh' || typeName === 'BasisCurves' || typeName === 'Points') counts.mesh++
  else if (typeName === 'Xform' || typeName === 'Scope') counts.xform++
  else if (typeName === 'Material') counts.material++
  else if (typeName === 'Shader') counts.shader++
  else if (typeName === 'Camera') counts.camera++
  else if (typeName === 'Skeleton' || typeName === 'SkelRoot' || typeName === 'SkelAnimation') counts.skeleton++
  else if (typeName.endsWith('Light')) counts.light++
}

export function parseUsdaText(text: string): UsdMeta {
  const lines = text.split(/\r?\n/)
  const limit = Math.min(lines.length, MAX_USD_LINES)
  const truncated = lines.length > MAX_USD_LINES

  let version: string | undefined
  let upAxis: 'Y' | 'Z' | undefined
  let metersPerUnit: number | undefined
  let defaultPrim: string | undefined
  let startTimeCode: number | undefined
  let endTimeCode: number | undefined
  let fps: number | undefined
  let primCount = 0
  const primCounts: UsdPrimCounts = { mesh: 0, xform: 0, material: 0, shader: 0, camera: 0, skeleton: 0, light: 0 }
  const variantSets = new Set<string>()
  const subLayers = new Set<string>()
  const payloads = new Set<string>()
  const references = new Set<string>()
  const textures = new Set<string>()

  let inSubLayers = false
  let inPayloads = false
  let inReferences = false

  for (let i = 0; i < limit; i++) {
    const line = lines[i]!
    if (i === 0) {
      const m = /^#usda\s+([0-9]+(?:\.[0-9]+)*)/.exec(line.trim())
      if (m) version = m[1]
      continue
    }

    const defMatch = PRIM_DEF_RE.exec(line)
    if (defMatch) {
      primCount++
      if (defMatch[1]) classifyPrimType(defMatch[1], primCounts)
    }

    const strProp = PROP_STR_RE.exec(line)
    if (strProp) {
      if (strProp[1] === 'upAxis' && (strProp[2] === 'Y' || strProp[2] === 'Z')) upAxis = strProp[2]
      else if (strProp[1] === 'defaultPrim') defaultPrim = strProp[2]
    }
    const numProp = PROP_NUM_RE.exec(line)
    if (numProp) {
      const val = Number(numProp[2])
      if (Number.isFinite(val)) {
        if (numProp[1] === 'metersPerUnit') metersPerUnit = val
        else if (numProp[1] === 'startTimeCode') startTimeCode = val
        else if (numProp[1] === 'endTimeCode') endTimeCode = val
        else if (numProp[1] === 'framesPerSecond' || numProp[1] === 'timeCodesPerSecond') fps = val
      }
    }

    VARIANT_SET_RE.lastIndex = 0
    let vm: RegExpExecArray | null
    while ((vm = VARIANT_SET_RE.exec(line)) !== null) {
      if (variantSets.size < MAX_LISTED) variantSets.add(vm[1]!)
    }

    if (/\bsubLayers\s*=/.test(line)) {
      inSubLayers = true
      inPayloads = false
      inReferences = false
    } else if (/\bpayload\s*=/.test(line)) {
      inPayloads = true
      inSubLayers = false
      inReferences = false
    } else if (/\breferences\s*=/.test(line)) {
      inReferences = true
      inSubLayers = false
      inPayloads = false
    }

    ASSET_PATH_RE.lastIndex = 0
    let am: RegExpExecArray | null
    while ((am = ASSET_PATH_RE.exec(line)) !== null) {
      const ref = am[1]!.trim()
      if (!ref) continue
      if (inSubLayers && subLayers.size < MAX_REFS) subLayers.add(ref)
      else if (inPayloads && payloads.size < MAX_REFS) payloads.add(ref)
      else if (inReferences && references.size < MAX_REFS) references.add(ref)
      else if (TEXTURE_EXT_RE.test(ref) && textures.size < MAX_REFS) textures.add(ref)
      else if (references.size < MAX_REFS) references.add(ref)
    }

    if ((inSubLayers || inPayloads || inReferences) && !line.includes('[')) {
      inSubLayers = false
      inPayloads = false
      inReferences = false
    } else if ((inSubLayers || inPayloads || inReferences) && line.includes(']')) {
      inSubLayers = false
      inPayloads = false
      inReferences = false
    }
  }

  return {
    format: 'usda',
    ...(version ? { version } : {}),
    ...(upAxis ? { upAxis } : {}),
    ...(metersPerUnit !== undefined ? { metersPerUnit } : {}),
    ...(defaultPrim ? { defaultPrim } : {}),
    ...(startTimeCode !== undefined ? { startTimeCode } : {}),
    ...(endTimeCode !== undefined ? { endTimeCode } : {}),
    ...(fps !== undefined ? { fps } : {}),
    primCount,
    primCounts,
    variantSets: [...variantSets],
    subLayers: [...subLayers],
    payloads: [...payloads],
    references: [...references],
    textures: [...textures],
    truncated,
  }
}

export function parseUsdcBuffer(bytes: Uint8Array): UsdMeta {
  if (bytes.length < 88 || ASCII(bytes, 0, 8) !== 'PXR-USDC') {
    throw new Error('Invalid USDC header (missing PXR-USDC)')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const major = bytes[8]!
  const minor = bytes[9]!
  const patch = bytes[10]!
  const version = `${major}.${minor}.${patch}`
  const tocOffsetLo = view.getUint32(16, true)
  const tocOffsetHi = view.getUint32(20, true)
  const tocOffset = tocOffsetHi * 0x1_0000_0000 + tocOffsetLo

  const sections: string[] = []
  let truncated = false

  if (tocOffset >= 88 && tocOffset + 8 <= bytes.length) {
    const numSectionsLo = view.getUint32(tocOffset, true)
    const numSectionsHi = view.getUint32(tocOffset + 4, true)
    const numSections = numSectionsHi * 0x1_0000_0000 + numSectionsLo
    const maxSections = Math.min(numSections, 32)
    if (numSections > 32) truncated = true
    for (let i = 0; i < maxSections; i++) {
      const entryOffset = tocOffset + 8 + i * 32
      if (entryOffset + 32 > bytes.length) {
        truncated = true
        break
      }
      const name = ASCII(bytes, entryOffset, 16).replace(/\0/g, '').trim()
      if (name) sections.push(name)
    }
  } else if (tocOffset >= bytes.length) {
    truncated = true
  }

  return {
    format: 'usdc',
    version,
    primCount: 0,
    primCounts: { mesh: 0, xform: 0, material: 0, shader: 0, camera: 0, skeleton: 0, light: 0 },
    variantSets: [],
    subLayers: [],
    payloads: [],
    references: [],
    textures: [],
    usdcSections: sections,
    truncated,
  }
}

export function parseUsdzBuffer(bytes: Uint8Array): UsdMeta {
  if (bytes.length < 30 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error('Invalid USDZ archive (missing ZIP signature)')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries: string[] = []
  let compressedCount = 0
  let rootLayerMeta: UsdMeta | null = null
  let offset = 0
  let truncated = false

  while (offset + 30 <= bytes.length) {
    if (view.getUint32(offset, true) !== 0x04034b50) break
    const flags = view.getUint16(offset + 6, true)
    const method = view.getUint16(offset + 8, true)
    const compSize = view.getUint32(offset + 18, true)
    const nameLen = view.getUint16(offset + 26, true)
    const extraLen = view.getUint16(offset + 28, true)
    const nameStart = offset + 30
    const dataStart = nameStart + nameLen + extraLen
    if (dataStart > bytes.length || compSize > bytes.length - dataStart || (flags & 0x08) !== 0) {
      truncated = true
      break
    }
    const entryName = ASCII(bytes, nameStart, nameLen)
    if (entries.length < MAX_LISTED) entries.push(entryName)
    else truncated = true
    if (method !== 0) compressedCount++

    if (!rootLayerMeta && method === 0 && compSize > 0 && compSize <= MAX_USD_BYTES) {
      const slice = bytes.subarray(dataStart, dataStart + compSize)
      if (/\.usda$/i.test(entryName) || ASCII(slice, 0, 5) === '#usda') {
        rootLayerMeta = parseUsdaText(new TextDecoder('utf-8', { fatal: false }).decode(slice))
      } else if (/\.usdc$/i.test(entryName) && ASCII(slice, 0, 8) === 'PXR-USDC') {
        rootLayerMeta = parseUsdcBuffer(slice)
      }
    }

    offset = dataStart + compSize
  }

  return {
    ...(rootLayerMeta ?? {
      primCount: 0,
      primCounts: { mesh: 0, xform: 0, material: 0, shader: 0, camera: 0, skeleton: 0, light: 0 },
      variantSets: [],
      subLayers: [],
      payloads: [],
      references: [],
      textures: [],
    }),
    format: 'usdz',
    ...(rootLayerMeta?.version ? { version: rootLayerMeta.version } : {}),
    usdzEntries: entries,
    ...(compressedCount > 0 ? { usdzCompressedEntries: compressedCount } : {}),
    truncated: truncated || Boolean(rootLayerMeta?.truncated),
  }
}

/** Auto-detects `#usda`, `PXR-USDC`, or `PK` (USDZ) from bytes and parses bounded USD metadata. */
export function parseUsdBuffer(bytes: Uint8Array, extHint?: string): UsdMeta {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return parseUsdzBuffer(bytes)
  }
  if (bytes.length >= 8 && ASCII(bytes, 0, 8) === 'PXR-USDC') {
    return parseUsdcBuffer(bytes)
  }
  const head = ASCII(bytes, 0, 16)
  if (head.startsWith('#usda') || extHint === 'usda') {
    return parseUsdaText(new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, MAX_USD_BYTES)))
  }
  throw new Error('Unrecognized USD format (expected #usda, PXR-USDC, or USDZ)')
}
