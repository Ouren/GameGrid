/**
 * Bounded pure-TS Unreal AssetRegistryData reader (max 512 KiB).
 *
 * Layout reference: FPackageFileSummary.AssetRegistryDataOffset -> AssetRegistryData block as
 * documented by UAssetAPI (MIT). Only the tag map header is read; export property bodies (.uexp)
 * and bytecode are never read. Untrusted bytes are bounds-checked and malformed data returns null
 * rather than failing the parent package summary.
 */

import { estimateVramBytes } from '../image/vram'

export const UNREAL_AR_MAX_BYTES = 512 * 1024

const MAX_OBJECTS = 64
const MAX_TAGS = 256
const MAX_FSTRING = 32 * 1024
const MAX_TAG_VALUE = 4096
const MAX_SOURCE_IMPORTS = 16
const INT32_MIN = -2147483648
const SCHEME_OR_DRIVE = /^[a-z][a-z0-9+.-]*:/i
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/

export interface UnrealAssetSpecs {
  triangles?: number
  vertices?: number
  lods?: number
  materials?: number
  naniteEnabled?: boolean
  width?: number
  height?: number
  depth?: number
  /** UE `Format` tag: the stored GPU pixel format (`PF_DXT1`, `PF_FloatRGBA`, ...). */
  pixelFormat?: string
  /** UE `CompressionSettings` tag: the author's compression choice (`TC_Default`, `TC_Normalmap`, ...), not a pixel format. */
  compressionSettings?: string
  lodGroup?: string
  numMips?: number
  mipGenSettings?: string
  neverStream?: boolean
  estimatedVramBytes?: number
  uvChannels?: number
  lightMapResolution?: number
  collisionPrimitives?: number
  naniteTriangles?: number
  hasVertexColors?: boolean
  srgb?: boolean
  hasAlpha?: boolean
  bones?: number
  durationS?: number
  sampleRate?: number
  channels?: number
}

export interface ParsedAssetRegistry {
  specs: UnrealAssetSpecs
  rawImportPaths: string[]
}

function readFStringAt(bytes: Uint8Array, dv: DataView, state: { pos: number }, maxChars: number): string | null {
  if (state.pos + 4 > bytes.byteLength) return null
  const len = dv.getInt32(state.pos, true)
  state.pos += 4
  if (len === 0) return ''
  if (len === INT32_MIN) return null
  if (len > 0) {
    if (len > MAX_FSTRING || state.pos + len > bytes.byteLength) return null
    const take = Math.min(len - 1, maxChars)
    let out = ''
    for (let i = 0; i < take; i++) out += String.fromCharCode(bytes[state.pos + i]!)
    state.pos += len
    return out
  }
  const units = -len
  if (units > MAX_FSTRING || units * 2 > bytes.byteLength - state.pos) return null
  const take = Math.min(units - 1, maxChars)
  let out = ''
  for (let i = 0; i < take; i++) out += String.fromCharCode(dv.getUint16(state.pos + i * 2, true))
  state.pos += units * 2
  return out
}

const CONTROL_CHARS_G = new RegExp(CONTROL_CHARS.source, 'g')

const cleanStr = (s: string, maxLen = MAX_TAG_VALUE): string =>
  s.replace(CONTROL_CHARS_G, '').trim().slice(0, maxLen)

function parseIntSpec(v: string): number | undefined {
  const cleaned = v.replace(/,/g, '').trim()
  if (!/^-?\d+$/.test(cleaned)) return undefined
  const n = Number(cleaned)
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined
}

function parseFloatSpec(v: string): number | undefined {
  const n = Number(v.replace(/,/g, '').trim())
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function parseBoolSpec(v: string): boolean | undefined {
  const lower = v.trim().toLowerCase()
  if (lower === 'true' || lower === '1' || lower === 'yes') return true
  if (lower === 'false' || lower === '0' || lower === 'no') return false
  return undefined
}

function parseDimensions(v: string): { width: number; height: number; depth?: number } | null {
  const m = /^\s*(\d+)\s*[x×]\s*(\d+)(?:\s*[x×]\s*(\d+))?/i.exec(v)
  if (!m) return null
  const width = Number(m[1])
  const height = Number(m[2])
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return null
  const depth = m[3] ? Number(m[3]) : undefined
  return depth && Number.isSafeInteger(depth) && depth > 1 ? { width, height, depth } : { width, height }
}

/** Extracts `RelativeFilename` strings from UE's serialized `AssetImportData` JSON tag value. */
export function parseAssetImportData(raw: string): string[] {
  if (!raw || raw.length > MAX_FSTRING) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const out: string[] = []
  const seen = new Set<string>()
  const collect = (node: unknown, depth: number) => {
    if (depth > 4 || out.length >= MAX_SOURCE_IMPORTS || !node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) collect(item, depth + 1)
      return
    }
    const rec = node as Record<string, unknown>
    if (typeof rec.RelativeFilename === 'string') {
      const val = rec.RelativeFilename.trim()
      if (val && !seen.has(val)) {
        seen.add(val)
        out.push(val)
      }
    }
    for (const v of Object.values(rec)) {
      if (v && typeof v === 'object') collect(v, depth + 1)
    }
  }
  collect(parsed, 0)
  return out
}

/**
 * Resolves relative UE `AssetImportData` paths against the owning `.uasset`'s folder inside a
 * GameGrid folder source. Strictly drops absolute paths, drive/scheme URIs, control chars, or `..`
 * escapes above the folder source root.
 */
export function resolveUnrealSourceImports(fileRelPath: string, rawPaths: readonly string[]): string[] {
  const normFile = fileRelPath.replace(/\\/g, '/')
  const lastSlash = normFile.lastIndexOf('/')
  const baseSegs = lastSlash >= 0 ? normFile.slice(0, lastSlash).split('/').filter(Boolean) : []
  const out: string[] = []
  const seen = new Set<string>()

  for (const raw of rawPaths) {
    if (out.length >= MAX_SOURCE_IMPORTS) break
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed || CONTROL_CHARS.test(trimmed)) continue
    const slashNorm = trimmed.replace(/\\/g, '/')
    if (slashNorm.startsWith('/') || SCHEME_OR_DRIVE.test(slashNorm)) continue

    const parts = slashNorm.split('/')
    const stack = [...baseSegs]
    let escaped = false
    for (const seg of parts) {
      if (!seg || seg === '.') continue
      if (seg === '..') {
        if (stack.length === 0) {
          escaped = true
          break
        }
        stack.pop()
      } else {
        stack.push(seg)
      }
    }
    if (escaped || stack.length === 0) continue
    const rel = stack.join('/').normalize('NFC')
    if (!rel || rel.length > 1024 || seen.has(rel)) continue
    seen.add(rel)
    out.push(rel)
  }

  return out
}

function tryParseAt(bytes: Uint8Array, startOffset: number): ParsedAssetRegistry | null {
  if (startOffset + 4 > bytes.byteLength) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const state = { pos: startOffset }
  const objectCount = dv.getInt32(state.pos, true)
  state.pos += 4
  if (!Number.isInteger(objectCount) || objectCount < 0 || objectCount > MAX_OBJECTS) return null
  if (objectCount === 0) {
    // Wait: if DependencyDataOffset (int64 = 0) precedes ObjectCount at offset 8, fall through to try offset 8.
    if (startOffset === 0 && bytes.byteLength >= 12 && dv.getInt32(8, true) > 0) return null
    return { specs: {}, rawImportPaths: [] }
  }

  const specs: UnrealAssetSpecs = {}
  const rawImportPaths: string[] = []
  const seenImports = new Set<string>()
  let isCube = false
  let isVolume = false

  for (let i = 0; i < objectCount; i++) {
    const objectPath = readFStringAt(bytes, dv, state, MAX_TAG_VALUE)
    const objectClassName = readFStringAt(bytes, dv, state, MAX_TAG_VALUE)
    if (objectPath === null || objectClassName === null) return null
    const cleanClass = cleanStr(objectClassName, MAX_TAG_VALUE)
    if (/(?:^|[./])TextureCube$/.test(cleanClass)) isCube = true
    if (/(?:^|[./])VolumeTexture$/.test(cleanClass)) isVolume = true
    if (state.pos + 4 > bytes.byteLength) return null
    const tagCount = dv.getInt32(state.pos, true)
    state.pos += 4
    if (!Number.isInteger(tagCount) || tagCount < 0 || tagCount > MAX_TAGS) return null

    for (let t = 0; t < tagCount; t++) {
      const key = readFStringAt(bytes, dv, state, 256)
      const val = readFStringAt(bytes, dv, state, MAX_FSTRING)
      if (key === null || val === null) return null
      const cleanKey = cleanStr(key, 256)
      switch (cleanKey) {
        case 'Triangles': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.triangles === undefined) specs.triangles = n
          break
        }
        case 'Vertices': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.vertices === undefined) specs.vertices = n
          break
        }
        case 'LODs':
        case 'NumLODs': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.lods === undefined) specs.lods = n
          break
        }
        case 'Materials':
        case 'NumMaterials': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.materials === undefined) specs.materials = n
          break
        }
        case 'NaniteEnabled':
        case 'bNaniteEnabled': {
          const b = parseBoolSpec(val)
          if (b !== undefined && specs.naniteEnabled === undefined) specs.naniteEnabled = b
          break
        }
        case 'Dimensions': {
          const d = parseDimensions(val)
          if (d && specs.width === undefined) {
            specs.width = d.width
            specs.height = d.height
            if (d.depth !== undefined) specs.depth = d.depth
          }
          break
        }
        case 'CompressionSettings': {
          const c = cleanStr(val, 128)
          if (c && specs.compressionSettings === undefined) specs.compressionSettings = c
          break
        }
        case 'Format': {
          const c = cleanStr(val, 128)
          if (c && specs.pixelFormat === undefined) specs.pixelFormat = c
          break
        }
        case 'LODGroup': {
          const g = cleanStr(val, 128)
          if (g && specs.lodGroup === undefined) specs.lodGroup = g
          break
        }
        case 'NumMips':
        case 'MipCount': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.numMips === undefined) specs.numMips = n
          break
        }
        case 'MipGenSettings': {
          const m = cleanStr(val, 128)
          if (m && specs.mipGenSettings === undefined) specs.mipGenSettings = m
          break
        }
        case 'NeverStream': {
          const b = parseBoolSpec(val)
          if (b !== undefined && specs.neverStream === undefined) specs.neverStream = b
          break
        }
        case 'NumUVChannels': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.uvChannels === undefined) specs.uvChannels = n
          break
        }
        case 'LightMapResolution': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.lightMapResolution === undefined) specs.lightMapResolution = n
          break
        }
        case 'CollisionPrims':
        case 'NumCollisionPrimitives': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.collisionPrimitives === undefined) specs.collisionPrimitives = n
          break
        }
        case 'NaniteTriangles': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.naniteTriangles === undefined) specs.naniteTriangles = n
          break
        }
        case 'HasVertexColors': {
          const b = parseBoolSpec(val)
          if (b !== undefined && specs.hasVertexColors === undefined) specs.hasVertexColors = b
          break
        }
        case 'SRGB': {
          const b = parseBoolSpec(val)
          if (b !== undefined && specs.srgb === undefined) specs.srgb = b
          break
        }
        case 'HasAlphaChannel': {
          const b = parseBoolSpec(val)
          if (b !== undefined && specs.hasAlpha === undefined) specs.hasAlpha = b
          break
        }
        case 'Bones':
        case 'NumBones': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.bones === undefined) specs.bones = n
          break
        }
        case 'Duration': {
          const n = parseFloatSpec(val)
          if (n !== undefined && specs.durationS === undefined) specs.durationS = n
          break
        }
        case 'SampleRate': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.sampleRate === undefined) specs.sampleRate = n
          break
        }
        case 'NumChannels': {
          const n = parseIntSpec(val)
          if (n !== undefined && specs.channels === undefined) specs.channels = n
          break
        }
        case 'AssetImportData': {
          for (const rel of parseAssetImportData(val)) {
            if (!seenImports.has(rel) && rawImportPaths.length < MAX_SOURCE_IMPORTS) {
              seenImports.add(rel)
              rawImportPaths.push(rel)
            }
          }
          break
        }
      }
    }
  }

  if (specs.width !== undefined && specs.height !== undefined) {
    const vram = estimateVramBytes(specs.width, specs.height, {
      pixelFormat: specs.pixelFormat,
      compressionSettings: specs.compressionSettings,
      hasAlpha: specs.hasAlpha,
      depth: specs.depth,
      mipmaps:
        specs.mipGenSettings === 'TMGS_NoMipmaps'
          ? false
          : specs.numMips !== undefined && specs.numMips > 0
            ? specs.numMips
            : undefined,
      cubemap: isCube,
      volume: isVolume,
    })
    if (vram !== undefined) specs.estimatedVramBytes = vram
  }
  return { specs, rawImportPaths }
}

/**
 * Estimates GPU VRAM footprint for an Unreal texture by delegating to the unified
 * `estimateVramBytes` calculator (`src/engine/image/vram.ts`).
 */
export function estimateUnrealTextureVram(
  width: number,
  height: number,
  format?: string,
  numMips?: number,
): number | undefined {
  return estimateVramBytes(width, height, {
    compression: format,
    mipmaps: numMips === 1 ? false : numMips !== undefined && numMips > 0 ? numMips : undefined,
  })
}

/**
 * Parses UE5 `AssetRegistryData` bytes (capped to `UNREAL_AR_MAX_BYTES`). Returns `null` if the
 * block is empty, truncated, or malformed rather than failing the parent package analysis.
 */
export function parseAssetRegistryData(input: Uint8Array): ParsedAssetRegistry | null {
  const bytes = input.byteLength > UNREAL_AR_MAX_BYTES ? input.subarray(0, UNREAL_AR_MAX_BYTES) : input
  if (bytes.byteLength < 4) return null
  // Standard layout starts directly at int32 ObjectCount; UE5 header layouts may prefix an int64 DependencyDataOffset.
  return tryParseAt(bytes, 0) ?? tryParseAt(bytes, 8)
}
