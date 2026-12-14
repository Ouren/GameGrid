/**
 * Clean-room, bounded header readers for Radiance RGBE (`.hdr`) and OpenEXR (`.exr`).
 * Browser-safe and server-safe (no Node `fs`); stops within 64 KiB without allocating pixel buffers.
 */

export const HDR_HEADER_MAX_BYTES = 64 * 1024
export const HDR_MAX_DIM = 32_768
const EXR_MAGIC = 0x01312f76
const EXR_VERSION = 2
const EXR_MAX_ATTRS = 256
const EXR_MAX_CHANNELS = 64

const EXR_COMPRESSION_NAMES = [
  'none',
  'rle',
  'zips',
  'zip',
  'piz',
  'pxr24',
  'b44',
  'b44a',
  'dwaa',
  'dwab',
] as const

export interface HdrExrInfo {
  format: 'hdr' | 'exr'
  width: number
  height: number
  channels: number
  hasAlpha: boolean
  bitsPerPixel: number
  compression: string
  pixelFormat: string
  channelNames?: string[]
  exposure?: number
  tiled?: boolean
  multipart?: boolean
  deep?: boolean
}

function validDims(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Image header has invalid dimensions')
  }
  if (width > HDR_MAX_DIM || height > HDR_MAX_DIM) {
    throw new Error(`Image dimensions exceed ${HDR_MAX_DIM}px limit`)
  }
}

function readAsciiLine(bytes: Uint8Array, start: number, limit: number): { line: string; next: number } | null {
  if (start >= limit) return null
  let end = start
  while (end < limit && bytes[end] !== 0x0a) end++
  if (end >= limit) return null
  let trimmedEnd = end
  if (trimmedEnd > start && bytes[trimmedEnd - 1] === 0x0d) trimmedEnd--
  let line = ''
  for (let i = start; i < trimmedEnd; i++) line += String.fromCharCode(bytes[i]!)
  return { line, next: end + 1 }
}

/** Parses a Radiance RGBE / XYZE (`.hdr` / `.pic`) header within 64 KiB. */
export function readHdrInfo(bytes: Uint8Array): HdrExrInfo {
  const limit = Math.min(bytes.length, HDR_HEADER_MAX_BYTES)
  const first = readAsciiLine(bytes, 0, limit)
  if (!first || (!first.line.startsWith('#?RADIANCE') && !first.line.startsWith('#?RGBE'))) {
    throw new Error('Not a Radiance HDR image')
  }

  let pos = first.next
  let compression = 'rgbe'
  let exposure = 1
  let sawExposure = false
  let sawEmptyLine = false

  for (let i = 0; i < EXR_MAX_ATTRS; i++) {
    const row = readAsciiLine(bytes, pos, limit)
    if (!row) throw new Error('Truncated Radiance HDR header')
    pos = row.next
    const line = row.line.trim()
    if (line === '') {
      sawEmptyLine = true
      break
    }
    if (line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim().toUpperCase()
    const val = line.slice(eq + 1).trim()
    if (key === 'FORMAT') {
      const lower = val.toLowerCase()
      if (lower.includes('xyze')) compression = 'xyze'
      else if (lower.includes('rgbe')) compression = 'rgbe'
      else compression = lower.replace(/[^a-z0-9_-]+/g, '').slice(0, 32) || 'rgbe'
    } else if (key === 'EXPOSURE') {
      const n = Number(val)
      if (Number.isFinite(n) && n > 0) {
        exposure *= n
        sawExposure = true
      }
    }
  }

  if (!sawEmptyLine) throw new Error('Radiance HDR header exceeds attribute limit')

  const resRow = readAsciiLine(bytes, pos, limit)
  if (!resRow) throw new Error('Radiance HDR header is missing resolution')
  const match = /^([+-][XY])\s+(\d+)\s+([+-][XY])\s+(\d+)$/.exec(resRow.line.trim())
  if (!match) throw new Error('Radiance HDR resolution line is invalid')

  const axisA = match[1]![1]!
  const axisB = match[3]![1]!
  if (axisA === axisB) throw new Error('Radiance HDR resolution axes are invalid')

  const numA = Number(match[2])
  const numB = Number(match[4])
  const width = axisA === 'X' ? numA : numB
  const height = axisA === 'Y' ? numA : numB
  validDims(width, height)

  return {
    format: 'hdr',
    width,
    height,
    channels: 3,
    hasAlpha: false,
    bitsPerPixel: 32,
    compression,
    pixelFormat: 'RGBA16F',
    ...(sawExposure ? { exposure: Math.round(exposure * 1_000_000) / 1_000_000 } : {}),
  }
}

function readCString(bytes: Uint8Array, start: number, limit: number, maxLen = 256): { value: string; next: number } {
  let end = start
  const cap = Math.min(limit, start + maxLen)
  while (end < cap && bytes[end] !== 0) end++
  if (end >= cap) throw new Error('Truncated OpenEXR string')
  let out = ''
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]!)
  return { value: out, next: end + 1 }
}

function exrPixelFormat(channelCount: number, maxBits: 16 | 32): string {
  const prefix = channelCount <= 1 ? 'R' : channelCount === 2 ? 'RG' : 'RGBA'
  return `${prefix}${maxBits}F`
}

/** Parses an OpenEXR (`.exr`) header within 64 KiB. */
export function readExrInfo(bytes: Uint8Array): HdrExrInfo {
  if (bytes.length < 10) throw new Error('Truncated OpenEXR header')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== EXR_MAGIC) throw new Error('Not an OpenEXR image')

  const versionField = dv.getUint32(4, true)
  const version = versionField & 0xff
  if (version !== EXR_VERSION) throw new Error(`Unsupported OpenEXR version ${version}`)

  const tiled = (versionField & 0x200) !== 0
  const longNames = (versionField & 0x400) !== 0
  const deep = (versionField & 0x800) !== 0
  const multipart = (versionField & 0x1000) !== 0
  const maxNameLen = longNames ? 256 : 64
  const limit = Math.min(bytes.length, HDR_HEADER_MAX_BYTES)

  let pos = 8
  let width: number | undefined
  let height: number | undefined
  let channelNames: string[] | undefined
  let hasAlpha = false
  let bitsPerPixel = 0
  let maxChannelBits: 16 | 32 = 16
  let compression = 'none'
  let sawEnd = false

  for (let i = 0; i < EXR_MAX_ATTRS; i++) {
    if (pos >= limit) throw new Error('Truncated OpenEXR header')
    const attrName = readCString(bytes, pos, limit, maxNameLen)
    pos = attrName.next
    if (attrName.value === '') {
      sawEnd = true
      break
    }

    const attrType = readCString(bytes, pos, limit, maxNameLen)
    pos = attrType.next
    if (pos + 4 > limit) throw new Error('Truncated OpenEXR attribute length')
    const attrSize = dv.getUint32(pos, true)
    pos += 4
    if (pos + attrSize > bytes.length) throw new Error('Truncated OpenEXR attribute payload')
    if (pos + attrSize > HDR_HEADER_MAX_BYTES) throw new Error('OpenEXR header exceeds 64 KB limit')
    const valEnd = pos + attrSize

    if (attrName.value === 'dataWindow' && attrType.value === 'box2i' && attrSize === 16) {
      const xMin = dv.getInt32(pos, true)
      const yMin = dv.getInt32(pos + 4, true)
      const xMax = dv.getInt32(pos + 8, true)
      const yMax = dv.getInt32(pos + 12, true)
      width = xMax - xMin + 1
      height = yMax - yMin + 1
    } else if (attrName.value === 'channels' && attrType.value === 'chlist') {
      const names: string[] = []
      let cpos = pos
      let bpp = 0
      let maxBits: 16 | 32 = 16
      let alpha = false
      while (cpos < valEnd && names.length < EXR_MAX_CHANNELS) {
        const ch = readCString(bytes, cpos, valEnd, maxNameLen)
        cpos = ch.next
        if (ch.value === '') break
        if (cpos + 16 > valEnd) throw new Error('Truncated OpenEXR channel list')
        const pixelType = dv.getInt32(cpos, true) // 0=UINT, 1=HALF, 2=FLOAT
        cpos += 16
        names.push(ch.value)
        if (ch.value === 'A' || ch.value === 'a') alpha = true
        const bits = pixelType === 1 ? 16 : 32
        bpp += bits
        if (bits === 32) maxBits = 32
      }
      if (names.length > 0) {
        channelNames = names
        hasAlpha = alpha
        bitsPerPixel = bpp
        maxChannelBits = maxBits
      }
    } else if (attrName.value === 'compression' && attrSize === 1) {
      const code = bytes[pos]!
      compression = EXR_COMPRESSION_NAMES[code] ?? `compression-${code}`
    }

    pos = valEnd
  }

  if (!sawEnd || width === undefined || height === undefined) {
    throw new Error('OpenEXR header is missing dataWindow')
  }
  validDims(width, height)

  const channels = channelNames?.length ?? 3
  return {
    format: 'exr',
    width,
    height,
    channels,
    hasAlpha,
    bitsPerPixel: bitsPerPixel > 0 ? bitsPerPixel : channels * 16,
    compression,
    pixelFormat: exrPixelFormat(channels, maxChannelBits),
    ...(channelNames ? { channelNames } : {}),
    ...(tiled ? { tiled: true } : {}),
    ...(multipart ? { multipart: true } : {}),
    ...(deep ? { deep: true } : {}),
  }
}

/** Dispatches `.hdr` or `.exr` by magic bytes first, falling back to extension. */
export function readHdrExrInfo(bytes: Uint8Array, ext = ''): HdrExrInfo {
  if (bytes.length >= 4) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (dv.getUint32(0, true) === EXR_MAGIC) return readExrInfo(bytes)
    if (bytes[0] === 0x23 && bytes[1] === 0x3f) return readHdrInfo(bytes)
  }
  const clean = ext.replace(/^\./, '').toLowerCase()
  if (clean === 'exr') return readExrInfo(bytes)
  if (clean === 'hdr') return readHdrInfo(bytes)
  throw new Error('Unsupported HDR image format')
}
