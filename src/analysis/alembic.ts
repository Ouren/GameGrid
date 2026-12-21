/**
 * Clean-room bounded Alembic (`.abc`) header analyzer (max 2 MiB read).
 * Supports both Ogawa (`"Ogawa"` magic) and legacy HDF5 (`\x89HDF\r\n\x1a\n` magic) containers.
 * Extracts format metadata, root child count (Ogawa), and bounded ASCII schema/metadata hits
 * without loading full geometry caches or any external SDK.
 */
import { readRange } from './readRange'
import type { AnalysisResult, Analyzer, FileDoc } from './types'

export const ALEMBIC_MAX_BYTES = 2 * 1024 * 1024
const SCAN_BYTES = 512 * 1024
const MAX_SCHEMA_TYPES = 16
const MAX_SAMPLES = 24

const OGAWA_MAGIC = [0x4f, 0x67, 0x61, 0x77, 0x61] // "Ogawa"
const HDF5_MAGIC = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]

const KNOWN_SCHEMAS = [
  'AbcGeom_PolyMesh_v1',
  'AbcGeom_SubD_v1',
  'AbcGeom_Xform_v1',
  'AbcGeom_Camera_v1',
  'AbcGeom_Curves_v1',
  'AbcGeom_Points_v1',
  'AbcGeom_NuPatch_v1',
  'AbcGeom_FaceSet_v1',
  'AbcGeom_Light_v1',
  'AbcMaterial_Material_v1',
  'PolyMesh',
  'SubD',
  'Xform',
  'Camera',
  'Curves',
  'Points',
  'NuPatch',
  'FaceSet',
  'Light',
  'Material',
] as const

export interface AlembicMetadata {
  container: 'ogawa' | 'hdf5' | 'unknown'
  supported: boolean
  frozen?: boolean
  formatVersion?: number
  rootChildren?: number
  schemaTypes: string[]
  abcVersion?: string
  application?: string
  dateWritten?: string
  description?: string
  warnings: string[]
  sampleStrings?: string[]
  truncated?: boolean
}

function startsWith(bytes: Uint8Array, magic: readonly number[]): boolean {
  if (bytes.byteLength < magic.length) return false
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false
  }
  return true
}

function cleanAscii(s: string, maxLen = 120): string {
  return s
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

function extractAsciiStrings(bytes: Uint8Array, maxBytes: number): string[] {
  const limit = Math.min(bytes.byteLength, maxBytes)
  const out: string[] = []
  let start = -1
  for (let i = 0; i < limit; i++) {
    const b = bytes[i]!
    const printable = b >= 0x20 && b <= 0x7e
    if (printable) {
      if (start < 0) start = i
    } else if (start >= 0) {
      const len = i - start
      if (len >= 4 && len <= 180) {
        let s = ''
        for (let j = start; j < i; j++) s += String.fromCharCode(bytes[j]!)
        out.push(s)
        if (out.length >= 2000) break
      }
      start = -1
    }
  }
  if (start >= 0 && out.length < 2000) {
    const len = limit - start
    if (len >= 4 && len <= 180) {
      let s = ''
      for (let j = start; j < limit; j++) s += String.fromCharCode(bytes[j]!)
      out.push(s)
    }
  }
  return out
}

function findHeaderValue(strings: readonly string[], key: string): string | undefined {
  const lower = key.toLowerCase()
  for (let i = 0; i < strings.length; i++) {
    const s = strings[i]!.trim()
    const sLow = s.toLowerCase()
    if (sLow.startsWith(`${lower}=`) || sLow.startsWith(`${lower}:`)) {
      const val = cleanAscii(s.slice(key.length + 1), 120)
      if (val) return val
    }
    if (sLow === lower && i + 1 < strings.length) {
      const next = cleanAscii(strings[i + 1]!, 120)
      if (next && !next.startsWith('.')) return next
    }
  }
  return undefined
}

/** Pure parser for bounded Alembic `.abc` header bytes. */
export function parseAlembicHeader(bytes: Uint8Array, totalFileSize?: number): AlembicMetadata {
  const warnings: string[] = []
  const truncated = typeof totalFileSize === 'number' && totalFileSize > bytes.byteLength

  let container: AlembicMetadata['container'] = 'unknown'
  let frozen: boolean | undefined
  let formatVersion: number | undefined
  let rootChildren: number | undefined

  if (startsWith(bytes, OGAWA_MAGIC)) {
    container = 'ogawa'
    if (bytes.byteLength < 16) {
      warnings.push('Ogawa header is truncated.')
      return { container, supported: false, schemaTypes: [], warnings, truncated }
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    frozen = bytes[5] === 0xff
    formatVersion = dv.getUint16(6, true)
    const rootOffsetLow = dv.getUint32(8, true)
    const rootOffsetHigh = dv.getUint32(12, true)
    const rootOffset = rootOffsetHigh * 0x1_0000_0000 + rootOffsetLow
    if (Number.isSafeInteger(rootOffset) && rootOffset >= 16 && rootOffset + 8 <= bytes.byteLength) {
      const childCountLow = dv.getUint32(rootOffset, true)
      const childCountHigh = dv.getUint32(rootOffset + 4, true)
      const count = childCountHigh * 0x1_0000_0000 + childCountLow
      if (Number.isSafeInteger(count) && count <= 1_000_000) {
        rootChildren = count
      }
    }
  } else if (startsWith(bytes, HDF5_MAGIC)) {
    container = 'hdf5'
    if (bytes.byteLength >= 9) {
      formatVersion = bytes[8]
    }
  } else {
    warnings.push('Unrecognized Alembic header magic (expected Ogawa or HDF5).')
    return { container: 'unknown', supported: false, schemaTypes: [], warnings, truncated }
  }

  const strings = extractAsciiStrings(bytes, SCAN_BYTES)
  const schemaSet = new Set<string>()
  for (const s of strings) {
    for (const candidate of KNOWN_SCHEMAS) {
      if (s.includes(candidate)) {
        const shortName = candidate.replace(/^Abc(?:Geom|Material)_/, '').replace(/_v\d+$/, '')
        schemaSet.add(shortName)
        if (schemaSet.size >= MAX_SCHEMA_TYPES) break
      }
    }
    if (schemaSet.size >= MAX_SCHEMA_TYPES) break
  }

  const abcVersion = findHeaderValue(strings, '_ai_AlembicVersion') ?? findHeaderValue(strings, 'AlembicVersion')
  const application = findHeaderValue(strings, '_ai_Application') ?? findHeaderValue(strings, 'Application')
  const dateWritten = findHeaderValue(strings, '_ai_DateWritten') ?? findHeaderValue(strings, 'DateWritten')
  const description = findHeaderValue(strings, '_ai_Description') ?? findHeaderValue(strings, 'Description')

  const sampleStrings = [...new Set(strings.filter((s) => /^[A-Za-z_][A-Za-z0-9_./:-]{2,60}$/.test(s)))].slice(
    0,
    MAX_SAMPLES,
  )

  return {
    container,
    supported: true,
    ...(frozen !== undefined ? { frozen } : {}),
    ...(formatVersion !== undefined ? { formatVersion } : {}),
    ...(rootChildren !== undefined ? { rootChildren } : {}),
    schemaTypes: [...schemaSet].sort(),
    ...(abcVersion ? { abcVersion } : {}),
    ...(application ? { application } : {}),
    ...(dateWritten ? { dateWritten } : {}),
    ...(description ? { description } : {}),
    warnings,
    ...(sampleStrings.length ? { sampleStrings } : {}),
    ...(truncated ? { truncated: true } : {}),
  }
}

const extOf = (file: FileDoc): string => (file.ext ?? file.name?.split('.').pop() ?? '').toLowerCase().replace(/^\./, '')

export const alembicAnalyzer: Analyzer = {
  id: 'alembic',
  version: 1,
  exts: ['abc'],
  accepts(file) {
    return extOf(file) === 'abc'
  },
  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    if (signal?.aborted) throw new Error('Alembic analysis aborted')
    const bytes = await access.readBytes(file.id, SCAN_BYTES)
    const meta = parseAlembicHeader(bytes, typeof file.size === 'number' ? file.size : undefined)
    if (meta.container === 'ogawa' && meta.rootChildren === undefined && bytes.byteLength >= 16) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const rootOffset = dv.getUint32(12, true) * 0x1_0000_0000 + dv.getUint32(8, true)
      if (
        Number.isSafeInteger(rootOffset) &&
        rootOffset >= SCAN_BYTES &&
        rootOffset + 8 <= ALEMBIC_MAX_BYTES &&
        typeof access.openRead === 'function'
      ) {
        const tail = await readRange(access, file.id, rootOffset, 8, signal).catch(() => null)
        if (tail && tail.byteLength >= 8) {
          const tdv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
          const count = tdv.getUint32(4, true) * 0x1_0000_0000 + tdv.getUint32(0, true)
          if (Number.isSafeInteger(count) && count <= 1_000_000) meta.rootChildren = count
        }
      }
    }
    const tags = ['alembic']
    if (meta.container === 'ogawa') tags.push('abc-ogawa')
    else if (meta.container === 'hdf5') tags.push('abc-hdf5')
    if (meta.schemaTypes.includes('PolyMesh')) tags.push('abc-mesh')
    if (meta.schemaTypes.includes('Camera')) tags.push('abc-camera')
    return {
      tags,
      metadata: meta as unknown as Record<string, unknown>,
      references: [],
    }
  },
}
