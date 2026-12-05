/**
 * Windows and OS/2 bitmaps (.bmp, .dib): 1, 4, 8, 16, 24 and 32 bits a pixel, uncompressed,
 * RLE4, RLE8 and bit fields. Embedded JPEG or PNG bitmaps are refused.
 */
import { anyTransparent, checkDecodeSize, type DecodedImage, expandBits, ImageDecodeError, LEGACY_IMAGE_LIMITS, type LegacyImageInfo } from './types'

const BI_RGB = 0
const BI_RLE8 = 1
const BI_RLE4 = 2
const BI_BITFIELDS = 3
const BI_JPEG = 4
const BI_PNG = 5
const BI_ALPHABITFIELDS = 6

interface BmpHeader {
  info: LegacyImageInfo
  dataOffset: number
  headerSize: number
  topDown: boolean
  bpp: number
  compression: number
  masks: [number, number, number, number] | null
  palette: Uint8Array | null // RGBA entries
}

const fail = (reason: string): never => {
  throw new ImageDecodeError('bmp', reason)
}

export const isBmp = (b: Uint8Array): boolean => b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d

function readHeader(b: Uint8Array): BmpHeader {
  if (!isBmp(b)) fail('not a bitmap')
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const dataOffset = v.getUint32(10, true)
  const headerSize = v.getUint32(14, true)
  let width: number
  let height: number
  let bpp: number
  let compression = BI_RGB
  let colorsUsed = 0
  let topDown = false
  if (headerSize === 12) {
    width = v.getUint16(18, true)
    height = v.getUint16(20, true)
    bpp = v.getUint16(24, true)
  } else if (headerSize >= 16 && headerSize <= 124) {
    if (b.length < 14 + Math.min(headerSize, 40)) fail('the header is cut short')
    width = v.getInt32(18, true)
    const h = v.getInt32(22, true)
    topDown = h < 0
    height = Math.abs(h)
    bpp = v.getUint16(28, true)
    if (headerSize >= 20) compression = v.getUint32(30, true)
    if (headerSize >= 36) colorsUsed = v.getUint32(46, true)
  } else {
    return fail('unknown header size')
  }
  if (width <= 0 || height <= 0 || width > LEGACY_IMAGE_LIMITS.maxSide || height > LEGACY_IMAGE_LIMITS.maxSide) fail('bad image size')
  if (![1, 4, 8, 16, 24, 32].includes(bpp)) fail('unsupported bit depth')
  if (compression === BI_JPEG || compression === BI_PNG) fail('bitmaps holding JPEG or PNG data are not supported')
  if (![BI_RGB, BI_RLE8, BI_RLE4, BI_BITFIELDS, BI_ALPHABITFIELDS].includes(compression)) fail('unsupported compression')
  if (compression === BI_RLE8 && bpp !== 8) fail('RLE8 needs 8 bits a pixel')
  if (compression === BI_RLE4 && bpp !== 4) fail('RLE4 needs 4 bits a pixel')
  if ((compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS) && bpp !== 16 && bpp !== 32) fail('bit fields need 16 or 32 bits a pixel')
  if (topDown && (compression === BI_RLE4 || compression === BI_RLE8)) fail('a top-down bitmap cannot be RLE compressed')

  // Bit masks: inside a V2+ header, or right after a 40-byte one.
  let masks: [number, number, number, number] | null = null
  let afterHeader = 14 + headerSize
  if (compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS) {
    const withAlpha = compression === BI_ALPHABITFIELDS || headerSize >= 56
    if (headerSize === 40) afterHeader += withAlpha ? 16 : 12
    const need = 54 + (withAlpha ? 16 : 12)
    if (b.length < need) fail('the bit masks are cut short')
    masks = [v.getUint32(54, true), v.getUint32(58, true), v.getUint32(62, true), withAlpha ? v.getUint32(66, true) : 0]
  } else if (bpp === 16) {
    masks = [0x7c00, 0x03e0, 0x001f, 0]
  }

  let palette: Uint8Array | null = null
  if (bpp <= 8) {
    const entrySize = headerSize === 12 ? 3 : 4
    const max = 1 << bpp
    const count = colorsUsed > 0 && colorsUsed < max ? colorsUsed : max
    // Some writers put fewer entries than they should: take what fits before the pixels.
    const room = Math.max(0, Math.min(dataOffset, b.length) - afterHeader)
    const have = Math.min(count, Math.floor(room / entrySize))
    if (have === 0) fail('the palette is missing')
    palette = new Uint8Array(max * 4)
    for (let i = 0; i < max; i++) palette[i * 4 + 3] = 255
    for (let i = 0; i < have; i++) {
      const o = afterHeader + i * entrySize
      palette[i * 4] = b[o + 2]
      palette[i * 4 + 1] = b[o + 1]
      palette[i * 4 + 2] = b[o]
    }
  }

  const hasAlphaMask = !!masks && masks[3] !== 0
  const compressionName =
    compression === BI_RLE8 || compression === BI_RLE4 ? 'rle' : compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS ? 'bitfields' : 'none'
  return {
    info: { format: 'bmp', width, height, bitsPerPixel: bpp, hasAlpha: hasAlphaMask || bpp === 32, compression: compressionName, decodable: true },
    dataOffset,
    headerSize,
    topDown,
    bpp,
    compression,
    masks,
    palette,
  }
}

export function readBmpInfo(b: Uint8Array): LegacyImageInfo {
  return readHeader(b).info
}

/** One channel of a bit field: where it starts and how wide it is. */
function field(mask: number): { shift: number; bits: number } {
  if (mask === 0) return { shift: 0, bits: 0 }
  let shift = 0
  while (((mask >>> shift) & 1) === 0 && shift < 32) shift++
  let bits = 0
  while (((mask >>> (shift + bits)) & 1) === 1 && shift + bits < 32) bits++
  return { shift, bits }
}

function decodeRle(b: Uint8Array, h: BmpHeader): Uint8Array {
  const { width, height } = h.info
  const idx = new Uint8Array(width * height)
  const four = h.compression === BI_RLE4
  let x = 0
  let y = 0 // counted from the bottom row
  let p = h.dataOffset
  const put = (value: number) => {
    if (x < width && y < height) idx[(height - 1 - y) * width + x] = value
    x++
  }
  while (p + 1 < b.length && y < height) {
    const n = b[p]
    const c = b[p + 1]
    p += 2
    if (n > 0) {
      for (let i = 0; i < n; i++) put(four ? (i & 1 ? c & 0x0f : c >> 4) : c)
    } else if (c === 0) {
      x = 0
      y++
    } else if (c === 1) {
      break
    } else if (c === 2) {
      if (p + 1 >= b.length) break
      x += b[p]
      y += b[p + 1]
      p += 2
    } else {
      const bytes = four ? (c + 1) >> 1 : c
      if (p + bytes > b.length) fail('the RLE data is cut short')
      for (let i = 0; i < c; i++) put(four ? (i & 1 ? b[p + (i >> 1)] & 0x0f : b[p + (i >> 1)] >> 4) : b[p + i])
      p += bytes + (bytes & 1) // runs are padded to 16 bits
    }
  }
  return idx
}

export function decodeBmp(b: Uint8Array): DecodedImage {
  const h = readHeader(b)
  checkDecodeSize(h.info)
  const { width, height } = h.info
  const out = new Uint8Array(width * height * 4)
  const pal = h.palette

  if (h.compression === BI_RLE8 || h.compression === BI_RLE4) {
    const idx = decodeRle(b, h)
    for (let i = 0; i < idx.length; i++) out.set(pal!.subarray(idx[i] * 4, idx[i] * 4 + 4), i * 4)
    return { width, height, data: out, hasAlpha: false, info: { ...h.info, hasAlpha: false } }
  }

  const stride = Math.floor((h.bpp * width + 31) / 32) * 4
  const rowBytes = Math.ceil((h.bpp * width) / 8)
  if (h.dataOffset + stride * (height - 1) + rowBytes > b.length) fail('the pixel data is cut short')
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const m = h.masks ? h.masks.map(field) : null
  // A plain 32-bit bitmap's fourth byte is alpha only if some pixel sets it (most writers leave it 0).
  let useAlphaByte = false
  if (h.bpp === 32 && h.compression === BI_RGB) {
    for (let y = 0; y < height && !useAlphaByte; y++) {
      const row = h.dataOffset + y * stride
      for (let x = 0; x < width; x++) if (b[row + x * 4 + 3] !== 0) {
        useAlphaByte = true
        break
      }
    }
  }

  for (let y = 0; y < height; y++) {
    const row = h.dataOffset + (h.topDown ? y : height - 1 - y) * stride
    let o = y * width * 4
    for (let x = 0; x < width; x++, o += 4) {
      switch (h.bpp) {
        case 1:
        case 4:
        case 8: {
          const bit = x * h.bpp
          const byte = b[row + (bit >> 3)]
          const i = h.bpp === 8 ? byte : (byte >> (8 - h.bpp - (bit & 7))) & ((1 << h.bpp) - 1)
          out[o] = pal![i * 4]
          out[o + 1] = pal![i * 4 + 1]
          out[o + 2] = pal![i * 4 + 2]
          out[o + 3] = 255
          break
        }
        case 24:
          out[o] = b[row + x * 3 + 2]
          out[o + 1] = b[row + x * 3 + 1]
          out[o + 2] = b[row + x * 3]
          out[o + 3] = 255
          break
        case 16:
        case 32: {
          if (h.bpp === 32 && h.compression === BI_RGB) {
            out[o] = b[row + x * 4 + 2]
            out[o + 1] = b[row + x * 4 + 1]
            out[o + 2] = b[row + x * 4]
            out[o + 3] = useAlphaByte ? b[row + x * 4 + 3] : 255
            break
          }
          const px = h.bpp === 16 ? v.getUint16(row + x * 2, true) : v.getUint32(row + x * 4, true)
          const [r, g, bl, a] = m!
          out[o] = expandBits((px >>> r.shift) & ((2 ** r.bits) - 1), r.bits)
          out[o + 1] = expandBits((px >>> g.shift) & ((2 ** g.bits) - 1), g.bits)
          out[o + 2] = expandBits((px >>> bl.shift) & ((2 ** bl.bits) - 1), bl.bits)
          out[o + 3] = a.bits ? expandBits((px >>> a.shift) & ((2 ** a.bits) - 1), a.bits) : 255
          break
        }
      }
    }
  }
  const hasAlpha = anyTransparent(out)
  return { width, height, data: out, hasAlpha, info: { ...h.info, hasAlpha } }
}
