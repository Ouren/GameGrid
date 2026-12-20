/**
 * Pure-JS image header reader across raster, legacy, HDR/EXR, and production formats.
 * Zero `sharp`, `fs`, or native addons — shared by headless `gamegrid-cli` and pure callers.
 */
import { readLegacyImageInfo, sniffLegacyFormat, sniffSharpFormat } from './index'
import { HDR_HEADER_MAX_BYTES, readHdrExrInfo } from './hdrExr'
import { PRODUCTION_HEADER_MAX_BYTES, readProductionImageInfo } from './productionHeaders'

export const PURE_IMAGE_HEADER_BYTES = 128 * 1024

export const PURE_IMAGE_EXTS: ReadonlySet<string> = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif',
  'bmp', 'dib', 'tga', 'targa', 'icb', 'vda', 'vst', 'pcx', 'dds',
  'hdr', 'exr',
  'ktx2', 'psd', 'psb', 'ase', 'aseprite',
])

export interface PureImageHeader {
  width: number
  height: number
  hasAlpha?: boolean
  compression?: string
  pixelFormat?: string
  depth?: number
  frames?: number
  mipmaps?: number
  cubemap?: boolean
}

function readPngHeader(b: Uint8Array): PureImageHeader | null {
  if (b.length < 26) return null
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null
  if (b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const width = dv.getUint32(16, false)
  const height = dv.getUint32(20, false)
  const colorType = b[25]!
  if (width <= 0 || height <= 0) return null
  return { width, height, hasAlpha: colorType === 4 || colorType === 6, compression: 'png' }
}

function readGifHeader(b: Uint8Array): PureImageHeader | null {
  if (b.length < 10) return null
  if (b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x38) return null
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const width = dv.getUint16(6, true)
  const height = dv.getUint16(8, true)
  if (width <= 0 || height <= 0) return null
  return { width, height, hasAlpha: true, compression: 'gif' }
}

function readJpegHeader(b: Uint8Array): PureImageHeader | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let pos = 2
  while (pos + 4 <= b.length) {
    if (b[pos] !== 0xff) {
      pos++
      continue
    }
    while (pos < b.length && b[pos] === 0xff) pos++
    if (pos >= b.length) break
    const marker = b[pos++]!
    if (marker === 0xd9 || marker === 0xda) break // EOI / SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (pos + 2 > b.length) break
    const segLen = dv.getUint16(pos, false)
    if (segLen < 2) break
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSof && pos + 7 <= b.length) {
      const height = dv.getUint16(pos + 3, false)
      const width = dv.getUint16(pos + 5, false)
      if (width > 0 && height > 0) return { width, height, hasAlpha: false, compression: 'jpeg' }
      return null
    }
    pos += segLen
  }
  return null
}

function readWebpHeader(b: Uint8Array): PureImageHeader | null {
  if (b.length < 21) return null
  if (
    b[0] !== 0x52 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x46 ||
    b[8] !== 0x57 || b[9] !== 0x45 || b[10] !== 0x42 || b[11] !== 0x50
  ) {
    return null
  }
  const chunk = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!)
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (chunk === 'VP8X' && b.length >= 30) {
    const flags = b[20]!
    const width = 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16))
    const height = 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16))
    return { width, height, hasAlpha: (flags & 0x10) !== 0, compression: 'webp' }
  }
  if (chunk === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
    const bits = dv.getUint32(21, true)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return { width, height, hasAlpha: true, compression: 'webp' }
  }
  if (chunk === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    const width = dv.getUint16(26, true) & 0x3fff
    const height = dv.getUint16(28, true) & 0x3fff
    if (width > 0 && height > 0) return { width, height, hasAlpha: false, compression: 'webp' }
  }
  return null
}

/** Reads dimensions and basic format metadata from the leading bytes of a supported image. */
export function readPureImageHeader(bytes: Uint8Array, ext: string): PureImageHeader | null {
  if (bytes.length < 4) return null
  const normExt = ext.toLowerCase().replace(/^\./, '')
  const sharpFmt = sniffSharpFormat(bytes)
  if (sharpFmt === 'png') return readPngHeader(bytes)
  if (sharpFmt === 'jpeg') return readJpegHeader(bytes)
  if (sharpFmt === 'webp') return readWebpHeader(bytes)
  if (sharpFmt === 'gif') return readGifHeader(bytes)

  const legacyFmt = sniffLegacyFormat(bytes, normExt)
  if (legacyFmt) {
    const info = readLegacyImageInfo(legacyFmt, bytes)
    return {
      width: info.width,
      height: info.height,
      hasAlpha: info.hasAlpha,
      compression: info.compression ?? legacyFmt,
      depth: info.depth,
      mipmaps: info.mipmaps,
      cubemap: info.cubemap,
    }
  }

  if (normExt === 'hdr' || normExt === 'exr') {
    const hdrBytes = bytes.length > HDR_HEADER_MAX_BYTES ? bytes.subarray(0, HDR_HEADER_MAX_BYTES) : bytes
    const info = readHdrExrInfo(hdrBytes, normExt)
    return {
      width: info.width,
      height: info.height,
      hasAlpha: info.hasAlpha,
      compression: info.compression,
      pixelFormat: info.pixelFormat,
    }
  }

  if (normExt === 'ktx2' || normExt === 'psd' || normExt === 'psb' || normExt === 'ase' || normExt === 'aseprite') {
    const prodBytes = bytes.length > PRODUCTION_HEADER_MAX_BYTES ? bytes.subarray(0, PRODUCTION_HEADER_MAX_BYTES) : bytes
    const info = readProductionImageInfo(prodBytes, normExt)
    return {
      width: info.width,
      height: info.height,
      hasAlpha: info.hasAlpha,
      compression: info.compression,
      pixelFormat: info.pixelFormat,
      depth: info.depth,
      frames: info.frames,
      mipmaps: info.mipmaps,
      cubemap: info.cubemap,
    }
  }

  return null
}
