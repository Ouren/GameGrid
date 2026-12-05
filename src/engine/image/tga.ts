/**
 * Truevision TGA (.tga, .targa): colour-mapped, true-colour and greyscale, raw or RLE, any origin.
 * TGA has no magic number, so the header is checked hard before anything is decoded.
 */
import { anyTransparent, checkDecodeSize, type DecodedImage, ImageDecodeError, LEGACY_IMAGE_LIMITS, type LegacyImageInfo } from './types'

const HEADER = 18

interface TgaHeader {
  info: LegacyImageInfo
  idLength: number
  mapType: number
  imageType: number
  mapFirst: number
  mapLength: number
  mapDepth: number
  depth: number
  alphaBits: number
  rightToLeft: boolean
  topDown: boolean
}

const fail = (reason: string): never => {
  throw new ImageDecodeError('tga', reason)
}

function readHeader(b: Uint8Array): TgaHeader {
  if (b.length < HEADER) fail('the header is cut short')
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const idLength = b[0]
  const mapType = b[1]
  const imageType = b[2]
  const mapFirst = v.getUint16(3, true)
  const mapLength = v.getUint16(5, true)
  const mapDepth = b[7]
  const width = v.getUint16(12, true)
  const height = v.getUint16(14, true)
  const depth = b[16]
  const descriptor = b[17]
  if (![1, 2, 3, 9, 10, 11].includes(imageType)) fail('not a TGA image')
  if (mapType > 1) fail('not a TGA image')
  if (width === 0 || height === 0 || width > LEGACY_IMAGE_LIMITS.maxSide || height > LEGACY_IMAGE_LIMITS.maxSide) fail('bad image size')
  if (descriptor & 0xc0) fail('interleaved TGA images are not supported')
  const mapped = imageType === 1 || imageType === 9
  const grey = imageType === 3 || imageType === 11
  if (mapped) {
    if (mapType !== 1 || mapLength === 0) fail('a colour-mapped image needs a colour map')
    if (depth !== 8 && depth !== 16) fail('unsupported index depth')
    if (![15, 16, 24, 32].includes(mapDepth)) fail('unsupported colour map depth')
  } else if (grey) {
    if (depth !== 8 && depth !== 16) fail('unsupported greyscale depth')
  } else if (![15, 16, 24, 32].includes(depth)) fail('unsupported true-colour depth')
  if (mapType === 1 && ![15, 16, 24, 32].includes(mapDepth)) fail('unsupported colour map depth')
  const alphaBits = descriptor & 0x0f
  const entryDepth = mapped ? mapDepth : depth
  const hasAlpha = grey ? depth === 16 : entryDepth === 32 || (entryDepth === 16 && alphaBits === 1)
  return {
    info: { format: 'tga', width, height, bitsPerPixel: depth, hasAlpha, compression: imageType >= 9 ? 'rle' : 'none', decodable: true },
    idLength,
    mapType,
    imageType,
    mapFirst,
    mapLength,
    mapDepth,
    depth,
    alphaBits,
    rightToLeft: (descriptor & 0x10) !== 0,
    topDown: (descriptor & 0x20) !== 0,
  }
}

export function readTgaInfo(b: Uint8Array): LegacyImageInfo {
  return readHeader(b).info
}

/** Writes one stored colour (15, 16, 24 or 32 bits, little-endian BGR(A)) as RGBA. */
function colour(b: Uint8Array, p: number, depth: number, alpha16: boolean, out: Uint8Array, o: number): void {
  if (depth === 24 || depth === 32) {
    out[o] = b[p + 2]
    out[o + 1] = b[p + 1]
    out[o + 2] = b[p]
    out[o + 3] = depth === 32 ? b[p + 3] : 255
    return
  }
  const px = b[p] | (b[p + 1] << 8)
  const r = (px >> 10) & 31
  const g = (px >> 5) & 31
  const bl = px & 31
  out[o] = (r << 3) | (r >> 2)
  out[o + 1] = (g << 3) | (g >> 2)
  out[o + 2] = (bl << 3) | (bl >> 2)
  out[o + 3] = alpha16 && !(px & 0x8000) ? 0 : 255
}

export function decodeTga(b: Uint8Array): DecodedImage {
  const h = readHeader(b)
  checkDecodeSize(h.info)
  const { width, height } = h.info
  const mapped = h.imageType === 1 || h.imageType === 9
  const grey = h.imageType === 3 || h.imageType === 11
  const rle = h.imageType >= 9
  const pixelBytes = (h.depth + 7) >> 3
  let p = HEADER + h.idLength

  // Colour map, as RGBA. It is skipped (but must fit) when the image is not colour-mapped.
  let map: Uint8Array | null = null
  if (h.mapType === 1) {
    const entryBytes = (h.mapDepth + 7) >> 3
    const bytes = h.mapLength * entryBytes
    if (p + bytes > b.length) fail('the colour map is cut short')
    if (mapped) {
      map = new Uint8Array(h.mapLength * 4)
      for (let i = 0; i < h.mapLength; i++) colour(b, p + i * entryBytes, h.mapDepth, h.mapDepth === 16 && h.alphaBits === 1, map, i * 4)
    }
    p += bytes
  }

  // The stored pixels, uncompressed, in file order.
  const count = width * height
  let raw: Uint8Array
  if (rle) {
    raw = new Uint8Array(count * pixelBytes)
    let o = 0
    const end = raw.length
    while (o < end) {
      if (p >= b.length) fail('the RLE data is cut short')
      const head = b[p++]
      const n = (head & 0x7f) + 1
      const bytes = Math.min(n * pixelBytes, end - o)
      if (head & 0x80) {
        if (p + pixelBytes > b.length) fail('the RLE data is cut short')
        for (let k = 0; k < bytes; k++) raw[o + k] = b[p + (k % pixelBytes)]
        p += pixelBytes
      } else {
        if (p + n * pixelBytes > b.length) fail('the RLE data is cut short')
        raw.set(b.subarray(p, p + bytes), o)
        p += n * pixelBytes
      }
      o += bytes
    }
  } else {
    if (p + count * pixelBytes > b.length) fail('the pixel data is cut short')
    raw = b.subarray(p, p + count * pixelBytes)
  }

  const out = new Uint8Array(count * 4)
  const alpha16 = h.depth === 16 && h.alphaBits === 1
  for (let y = 0; y < height; y++) {
    const dy = h.topDown ? y : height - 1 - y
    for (let x = 0; x < width; x++) {
      const dx = h.rightToLeft ? width - 1 - x : x
      const s = (y * width + x) * pixelBytes
      const o = (dy * width + dx) * 4
      if (mapped) {
        const i = (pixelBytes === 2 ? raw[s] | (raw[s + 1] << 8) : raw[s]) - h.mapFirst
        if (i >= 0 && i < h.mapLength) out.set(map!.subarray(i * 4, i * 4 + 4), o)
        else out[o + 3] = 255 // an index outside the map: black
      } else if (grey) {
        out[o] = out[o + 1] = out[o + 2] = raw[s]
        out[o + 3] = pixelBytes === 2 ? raw[s + 1] : 255
      } else {
        colour(raw, s, h.depth, alpha16, out, o)
      }
    }
  }

  // A 32-bit image whose alpha is all zero was written without alpha (common): show it opaque.
  const entryDepth = mapped ? h.mapDepth : h.depth
  if (entryDepth === 32 && !grey) {
    let allZero = true
    for (let i = 3; i < out.length; i += 4) if (out[i] !== 0) {
      allZero = false
      break
    }
    if (allZero) for (let i = 3; i < out.length; i += 4) out[i] = 255
  }
  const hasAlpha = anyTransparent(out)
  return { width, height, data: out, hasAlpha, info: { ...h.info, hasAlpha } }
}
