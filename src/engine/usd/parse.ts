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

export type UsdMapSlot =
  | 'albedo'
  | 'normal'
  | 'roughness'
  | 'metallic'
  | 'ao'
  | 'emission'
  | 'opacity'
  | 'height'

export interface UsdMaterialDef {
  name: string
  diffuseColor?: [number, number, number]
  emissiveColor?: [number, number, number]
  metallic?: number
  roughness?: number
  clearcoat?: number
  clearcoatRoughness?: number
  opacity?: number
  opacityThreshold?: number
  ior?: number
  maps?: Partial<Record<UsdMapSlot, string>>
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
  materials?: UsdMaterialDef[]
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

const USDA_NUM_SRC = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?'
const ASSET_PATH_RE = /@([^@\r\n]{1,512})@/g
const PRIM_DEF_RE = /^\s*(?:def|over|class)\s+(?:([A-Za-z_][A-Za-z0-9_]*)\s+)?"([^"]+)"/
const PROP_STR_RE = /^\s*(?:(?:custom\s+)?(?:token|string)\s+)?([A-Za-z_][A-Za-z0-9_:]*)\s*=\s*"([^"]*)"/
const PROP_NUM_RE = new RegExp(`^\\s*(?:(?:custom\\s+)?(?:double|float|int)\\s+)?([A-Za-z_][A-Za-z0-9_:]*)\\s*=\\s*(${USDA_NUM_SRC})`)
const USD_INPUT_COLOR_RE = new RegExp(
  `\\binputs:(diffuseColor|emissiveColor)\\s*=\\s*\\(\\s*(${USDA_NUM_SRC})\\s*,\\s*(${USDA_NUM_SRC})\\s*,\\s*(${USDA_NUM_SRC})\\s*\\)`,
)
const USD_INPUT_NUM_RE = new RegExp(
  `\\binputs:(metallic|roughness|clearcoat|clearcoatRoughness|opacity|opacityThreshold|ior)\\s*=\\s*(${USDA_NUM_SRC})`,
)
const USD_INPUT_TEX_RE = /\binputs:([A-Za-z0-9_:]+)\s*=\s*@([^@\r\n]{1,512})@/
const USD_CONNECT_RE = /\binputs:(diffuseColor|emissiveColor|metallic|roughness|normal|occlusion|opacity|displacement)\.connect\s*=\s*<(?:[^>]*\/)?([^/>."]+)\.outputs:/
const VARIANT_SET_RE = /variantSet\s+"([^"]+)"/g
const MAX_USD_MATERIALS = 16

function stripUsdaCommentsAndStrings(line: string): string {
  let out = ''
  let inQuote = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (inQuote) {
      if (ch === '\\') i++
      else if (ch === '"') inQuote = false
      continue
    }
    if (ch === '#') break
    if (ch === '"') {
      inQuote = true
      continue
    }
    out += ch
  }
  return out
}

const USD_SLOT_BY_INPUT: Readonly<Record<string, UsdMapSlot>> = {
  diffuseColor: 'albedo',
  'diffuseColor:texture': 'albedo',
  emissiveColor: 'emission',
  'emissiveColor:texture': 'emission',
  metallic: 'metallic',
  roughness: 'roughness',
  normal: 'normal',
  occlusion: 'ao',
  opacity: 'opacity',
  displacement: 'height',
}

const clampUsd = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n))

function inferUsdSlotFromName(name: string): UsdMapSlot | undefined {
  const s = name.toLowerCase()
  if (/(normal|nrm|bump)/.test(s)) return 'normal'
  if (/(rough|gloss)/.test(s)) return 'roughness'
  if (/(metal)/.test(s)) return 'metallic'
  if (/(occlu|\bao\b)/.test(s)) return 'ao'
  if (/(emiss|glow)/.test(s)) return 'emission'
  if (/(opac|alpha|mask)/.test(s)) return 'opacity'
  if (/(disp|height)/.test(s)) return 'height'
  if (/(diff|albedo|base|color|col)/.test(s)) return 'albedo'
  return undefined
}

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
  const materials: UsdMaterialDef[] = []
  let activeMat: UsdMaterialDef | null = null
  let matBraceDepth = 0
  let matPendingOpen = false
  let braceDepth = 0
  let activeShaderName = ''
  let pendingShaderFiles = new Map<string, string>()
  let pendingInputConnections = new Map<UsdMapSlot, string>()

  const flushActiveMat = () => {
    if (!activeMat) return
    for (const [slot, shaderName] of pendingInputConnections) {
      const tex = pendingShaderFiles.get(shaderName)
      if (tex) {
        activeMat.maps ??= {}
        // Explicit `.connect` bindings take precedence over shader-name heuristics.
        activeMat.maps[slot] = tex
      }
    }
    const hasData =
      activeMat.diffuseColor !== undefined ||
      activeMat.emissiveColor !== undefined ||
      activeMat.metallic !== undefined ||
      activeMat.roughness !== undefined ||
      activeMat.clearcoat !== undefined ||
      activeMat.opacity !== undefined ||
      activeMat.ior !== undefined ||
      Boolean(activeMat.maps && Object.keys(activeMat.maps).length > 0)
    if (hasData && materials.length < MAX_USD_MATERIALS) materials.push(activeMat)
    activeMat = null
    matBraceDepth = 0
    matPendingOpen = false
    activeShaderName = ''
    pendingShaderFiles = new Map()
    pendingInputConnections = new Map()
  }

  let inSubLayers = false
  let inPayloads = false
  let inReferences = false
  let inArray = false

  for (let i = 0; i < limit; i++) {
    const line = lines[i]!
    if (i === 0) {
      const m = /^#usda\s+([0-9]+(?:\.[0-9]+)*)/.exec(line.trim())
      if (m) version = m[1]
      continue
    }

    // Fast-path dense numeric vertex/UV/normal/index array lines that carry no prim defs, props, refs, or braces.
    if (
      !activeMat &&
      !inSubLayers &&
      !inPayloads &&
      !inReferences &&
      line.indexOf('{') === -1 &&
      line.indexOf('}') === -1 &&
      line.indexOf('@') === -1 &&
      line.indexOf('=') === -1 &&
      line.indexOf('variantSet') === -1 &&
      line.indexOf('def ') === -1 &&
      line.indexOf('over ') === -1 &&
      line.indexOf('class ') === -1
    ) {
      continue
    }

    const defMatch = PRIM_DEF_RE.exec(line)
    if (defMatch) {
      primCount++
      if (defMatch[1]) {
        classifyPrimType(defMatch[1], primCounts)
        if (defMatch[1] === 'Material') {
          flushActiveMat()
          activeMat = { name: defMatch[2]!.slice(0, 120) }
          matBraceDepth = braceDepth + 1
          matPendingOpen = true
        } else if (defMatch[1] === 'Shader' && activeMat) {
          activeShaderName = defMatch[2]!
        }
      }
    }

    if (activeMat) {
      const cm = USD_INPUT_COLOR_RE.exec(line)
      if (cm) {
        const rgb: [number, number, number] = [
          clampUsd(Number(cm[2]), 0, 4),
          clampUsd(Number(cm[3]), 0, 4),
          clampUsd(Number(cm[4]), 0, 4),
        ]
        if (cm[1] === 'diffuseColor') activeMat.diffuseColor = rgb
        else if (cm[1] === 'emissiveColor') activeMat.emissiveColor = rgb
      }
      const nm = USD_INPUT_NUM_RE.exec(line)
      if (nm) {
        const val = Number(nm[2])
        if (Number.isFinite(val)) {
          if (nm[1] === 'metallic') activeMat.metallic = clampUsd(val, 0, 1)
          else if (nm[1] === 'roughness') activeMat.roughness = clampUsd(val, 0, 1)
          else if (nm[1] === 'clearcoat') activeMat.clearcoat = clampUsd(val, 0, 1)
          else if (nm[1] === 'clearcoatRoughness') activeMat.clearcoatRoughness = clampUsd(val, 0, 1)
          else if (nm[1] === 'opacity') activeMat.opacity = clampUsd(val, 0, 1)
          else if (nm[1] === 'opacityThreshold') activeMat.opacityThreshold = clampUsd(val, 0, 1)
          else if (nm[1] === 'ior') activeMat.ior = clampUsd(val, 1, 2.333)
        }
      }
      const conn = USD_CONNECT_RE.exec(line)
      if (conn) {
        const slot = USD_SLOT_BY_INPUT[conn[1]!]
        if (slot) pendingInputConnections.set(slot, conn[2]!)
      }
      const tm = USD_INPUT_TEX_RE.exec(line)
      if (tm) {
        const inp = tm[1]!
        const ref = tm[2]!.trim()
        if (TEXTURE_EXT_RE.test(ref)) {
          if (inp === 'file' && activeShaderName) {
            pendingShaderFiles.set(activeShaderName, ref)
            const inferred = inferUsdSlotFromName(activeShaderName)
            if (inferred) {
              activeMat.maps ??= {}
              activeMat.maps[inferred] ??= ref
            }
          } else {
            const directSlot = USD_SLOT_BY_INPUT[inp] ?? inferUsdSlotFromName(inp)
            if (directSlot) {
              activeMat.maps ??= {}
              activeMat.maps[directSlot] ??= ref
            }
          }
        }
      }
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
      inArray = line.includes('[')
    } else if (/\bpayload\s*=/.test(line)) {
      inPayloads = true
      inSubLayers = false
      inReferences = false
      inArray = line.includes('[')
    } else if (/\breferences\s*=/.test(line)) {
      inReferences = true
      inSubLayers = false
      inPayloads = false
      inArray = line.includes('[')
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

    if ((inSubLayers || inPayloads || inReferences) && (!inArray || line.includes(']'))) {
      inSubLayers = false
      inPayloads = false
      inReferences = false
      inArray = false
    }

    const structural = stripUsdaCommentsAndStrings(line)
    for (let j = 0; j < structural.length; j++) {
      const ch = structural.charCodeAt(j)
      if (ch === 123) {
        braceDepth++
        if (activeMat && matPendingOpen) {
          matBraceDepth = braceDepth
          matPendingOpen = false
        }
      } else if (ch === 125 && braceDepth > 0) {
        braceDepth--
      }
    }
    if (activeMat && !matPendingOpen && braceDepth < matBraceDepth) {
      flushActiveMat()
    }
  }
  flushActiveMat()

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
    ...(materials.length > 0 ? { materials } : {}),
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
