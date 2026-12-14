/**
 * Clean-room, bounded header readers for SFNT (`.ttf`/`.otf`), WOFF1 (`.woff`), and WOFF2 (`.woff2`).
 * Browser-safe and server-safe (no Node `fs`); reads at most 256 KiB without executing glyph programs.
 */

export const FONT_HEADER_MAX_BYTES = 256 * 1024
export const FONT_EXTS: ReadonlySet<string> = new Set(['ttf', 'otf', 'woff', 'woff2'])

const SFNT_TRUETYPE = 0x00010000
const SFNT_TRUE_TAG = 0x74727565 // 'true'
const SFNT_OTTO = 0x4f54544f // 'OTTO'
const WOFF1_MAGIC = 0x774f4646 // 'wOFF'
const WOFF2_MAGIC = 0x774f4632 // 'wOF2'

const MAX_TABLES = 256
const MAX_NAME_RECORDS = 512
const MAX_NAME_BYTES = 512

export interface FontHeaderInfo {
  format: 'ttf' | 'otf' | 'woff' | 'woff2'
  outline: 'truetype' | 'cff' | 'unknown'
  tables: number
  glyphs?: number
  unitsPerEm?: number
  weightClass?: number
  italic?: boolean
  bold?: boolean
  variable?: boolean
  family?: string
  subfamily?: string
  fullName?: string
  version?: string
  uncompressedBytes?: number
}

function readTag(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!)
}

function sanitizeFontString(raw: string): string | undefined {
  let cleaned = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    if (ch < 0x20 || ch === 0x7f) cleaned += ' '
    else cleaned += raw[i]!
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim().slice(0, 128)
  return normalized || undefined
}

function decodeUtf16Be(bytes: Uint8Array, start: number, len: number): string {
  const evenLen = len - (len % 2)
  let out = ''
  for (let i = 0; i < evenLen; i += 2) {
    out += String.fromCharCode((bytes[start + i]! << 8) | bytes[start + i + 1]!)
  }
  return out
}

function decodeLatin1(bytes: Uint8Array, start: number, len: number): string {
  let out = ''
  for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[start + i]!)
  return out
}

function outlineOfFlavor(flavor: number): 'truetype' | 'cff' | 'unknown' {
  if (flavor === SFNT_TRUETYPE || flavor === SFNT_TRUE_TAG) return 'truetype'
  if (flavor === SFNT_OTTO) return 'cff'
  return 'unknown'
}

interface ParsedNames {
  family?: string
  subfamily?: string
  fullName?: string
  version?: string
}

function parseNameTable(bytes: Uint8Array, dv: DataView, tableOffset: number, tableLength: number): ParsedNames {
  if (tableLength < 6 || tableOffset + 6 > bytes.length) return {}
  const limit = Math.min(bytes.length, tableOffset + tableLength)
  const count = Math.min(dv.getUint16(tableOffset + 2, false), MAX_NAME_RECORDS)
  const stringBase = tableOffset + dv.getUint16(tableOffset + 4, false)
  if (stringBase > limit) return {}

  // Prefer Windows English (platform 3, lang 0x0409), then Windows/Unicode, then MacRoman (platform 1).
  const best = new Map<number, { score: number; value: string }>()
  for (let i = 0; i < count; i++) {
    const rec = tableOffset + 6 + i * 12
    if (rec + 12 > limit) break
    const platformID = dv.getUint16(rec, false)
    const encodingID = dv.getUint16(rec + 2, false)
    const languageID = dv.getUint16(rec + 4, false)
    const nameID = dv.getUint16(rec + 6, false)
    if (nameID !== 1 && nameID !== 2 && nameID !== 4 && nameID !== 5 && nameID !== 16 && nameID !== 17) continue

    const strLen = Math.min(dv.getUint16(rec + 8, false), MAX_NAME_BYTES)
    const strOff = dv.getUint16(rec + 10, false)
    const start = stringBase + strOff
    if (strLen === 0 || start + strLen > limit) continue

    let score = 0
    let decoded = ''
    if (platformID === 3 && (encodingID === 1 || encodingID === 10 || encodingID === 0)) {
      score = languageID === 0x0409 ? 4 : 3
      decoded = decodeUtf16Be(bytes, start, strLen)
    } else if (platformID === 0) {
      score = 2
      decoded = decodeUtf16Be(bytes, start, strLen)
    } else if (platformID === 1 && encodingID === 0) {
      score = languageID === 0 ? 1.5 : 1
      decoded = decodeLatin1(bytes, start, strLen)
    } else {
      continue
    }

    const cleaned = sanitizeFontString(decoded)
    if (!cleaned) continue
    const prev = best.get(nameID)
    if (!prev || score > prev.score) best.set(nameID, { score, value: cleaned })
  }

  return {
    family: best.get(16)?.value ?? best.get(1)?.value,
    subfamily: best.get(17)?.value ?? best.get(2)?.value,
    fullName: best.get(4)?.value,
    version: best.get(5)?.value,
  }
}

function readSfntHeader(bytes: Uint8Array, dv: DataView, magic: number): FontHeaderInfo {
  const numTables = dv.getUint16(4, false)
  if (numTables === 0 || numTables > MAX_TABLES) throw new Error('Invalid SFNT table count')
  if (12 + numTables * 16 > bytes.length) throw new Error('Truncated SFNT table directory')

  const tables = new Map<string, { offset: number; length: number }>()
  for (let i = 0; i < numTables; i++) {
    const at = 12 + i * 16
    const tag = readTag(bytes, at)
    const offset = dv.getUint32(at + 8, false)
    const length = dv.getUint32(at + 12, false)
    tables.set(tag, { offset, length })
  }

  let unitsPerEm: number | undefined
  let bold = false
  let italic = false
  let glyphs: number | undefined
  let weightClass: number | undefined

  const head = tables.get('head')
  if (head && head.length >= 46 && head.offset + 46 <= bytes.length) {
    const upm = dv.getUint16(head.offset + 18, false)
    if (upm > 0) unitsPerEm = upm
    const macStyle = dv.getUint16(head.offset + 44, false)
    if ((macStyle & 1) !== 0) bold = true
    if ((macStyle & 2) !== 0) italic = true
  }

  const maxp = tables.get('maxp')
  if (maxp && maxp.length >= 6 && maxp.offset + 6 <= bytes.length) {
    glyphs = dv.getUint16(maxp.offset + 4, false)
  }

  const os2 = tables.get('OS/2')
  if (os2 && os2.length >= 64 && os2.offset + 64 <= bytes.length) {
    const w = dv.getUint16(os2.offset + 4, false)
    if (w >= 1 && w <= 1000) weightClass = w
    const fsSelection = dv.getUint16(os2.offset + 62, false)
    if ((fsSelection & 1) !== 0) italic = true
    if ((fsSelection & 32) !== 0) bold = true
  }

  const nameTbl = tables.get('name')
  const names = nameTbl ? parseNameTable(bytes, dv, nameTbl.offset, nameTbl.length) : {}
  const variable = tables.has('fvar')
  const outline = outlineOfFlavor(magic)

  return {
    format: outline === 'cff' ? 'otf' : 'ttf',
    outline,
    tables: numTables,
    ...(glyphs !== undefined ? { glyphs } : {}),
    ...(unitsPerEm !== undefined ? { unitsPerEm } : {}),
    ...(weightClass !== undefined ? { weightClass } : {}),
    ...(italic ? { italic: true } : {}),
    ...(bold ? { bold: true } : {}),
    ...(variable ? { variable: true } : {}),
    ...(names.family ? { family: names.family } : {}),
    ...(names.subfamily ? { subfamily: names.subfamily } : {}),
    ...(names.fullName ? { fullName: names.fullName } : {}),
    ...(names.version ? { version: names.version } : {}),
  }
}

function readWoffHeader(bytes: Uint8Array, dv: DataView, isWoff2: boolean): FontHeaderInfo {
  const minLen = isWoff2 ? 48 : 44
  if (bytes.length < minLen) throw new Error('Truncated WOFF header')
  const flavor = dv.getUint32(4, false)
  const numTables = dv.getUint16(12, false)
  const totalSfntSize = dv.getUint32(16, false)
  if (numTables === 0 || numTables > MAX_TABLES) throw new Error('Invalid WOFF table count')

  let variable = false
  if (!isWoff2) {
    const dirCount = Math.min(numTables, Math.floor((bytes.length - 44) / 20), MAX_TABLES)
    for (let i = 0; i < dirCount; i++) {
      if (readTag(bytes, 44 + i * 20) === 'fvar') {
        variable = true
        break
      }
    }
  }

  return {
    format: isWoff2 ? 'woff2' : 'woff',
    outline: outlineOfFlavor(flavor),
    tables: numTables,
    ...(totalSfntSize > 0 ? { uncompressedBytes: totalSfntSize } : {}),
    ...(variable ? { variable: true } : {}),
  }
}

/** Parses SFNT (`.ttf`/`.otf`), WOFF1 (`.woff`), or WOFF2 (`.woff2`) metadata within 256 KiB. */
export function readFontHeader(bytes: Uint8Array): FontHeaderInfo {
  if (bytes.length < 12) throw new Error('Truncated font header')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = dv.getUint32(0, false)
  if (magic === WOFF1_MAGIC) return readWoffHeader(bytes, dv, false)
  if (magic === WOFF2_MAGIC) return readWoffHeader(bytes, dv, true)
  if (magic === SFNT_TRUETYPE || magic === SFNT_TRUE_TAG || magic === SFNT_OTTO) {
    return readSfntHeader(bytes, dv, magic)
  }
  throw new Error('Not a valid TTF, OTF, WOFF or WOFF2 font')
}
