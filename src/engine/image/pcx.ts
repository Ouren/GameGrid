/**
 * ZSoft PCX (.pcx): 1-bit mono, 16-colour planar (1 bit x 4 planes), 256-colour (8 bits, palette
 * at the end) and 24/32-bit (8 bits x 3 or 4 planes). RLE as the format defines it.
 */
import { anyTransparent, checkDecodeSize, type DecodedImage, ImageDecodeError, LEGACY_IMAGE_LIMITS, type LegacyImageInfo } from './types'

const HEADER = 128

interface PcxHeader {
  info: LegacyImageInfo
  bitsPerPlane: number
  planes: number
  bytesPerLine: number
  rle: boolean
}

const fail = (reason: string): never => {
  throw new ImageDecodeError('pcx', reason)
}

export const isPcx = (b: Uint8Array): boolean => b.length >= HEADER && b[0] === 0x0a && [0, 2, 3, 4, 5].includes(b[1]) && b[2] <= 1

function readHeader(b: Uint8Array): PcxHeader {
  if (!isPcx(b)) fail('not a PCX image')
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const bitsPerPlane = b[3]
  const xMin = v.getUint16(4, true)
  const yMin = v.getUint16(6, true)
  const xMax = v.getUint16(8, true)
  const yMax = v.getUint16(10, true)
  const planes = b[65]
  const bytesPerLine = v.getUint16(66, true)
  if (xMax < xMin || yMax < yMin) fail('bad image size')
  const width = xMax - xMin + 1
  const height = yMax - yMin + 1
  if (width > LEGACY_IMAGE_LIMITS.maxSide || height > LEGACY_IMAGE_LIMITS.maxSide) fail('bad image size')
  const ok =
    (bitsPerPlane === 1 && (planes === 1 || planes === 4)) || (bitsPerPlane === 8 && (planes === 1 || planes === 3 || planes === 4)) || (bitsPerPlane === 4 && planes === 1)
  if (!ok) fail('unsupported bit depth')
  if (bytesPerLine * 8 < width * bitsPerPlane) fail('bad line length')
  return {
    info: { format: 'pcx', width, height, bitsPerPixel: bitsPerPlane * planes, hasAlpha: bitsPerPlane === 8 && planes === 4, compression: b[2] === 1 ? 'rle' : 'none', decodable: true },
    bitsPerPlane,
    planes,
    bytesPerLine,
    rle: b[2] === 1,
  }
}

export function readPcxInfo(b: Uint8Array): LegacyImageInfo {
  return readHeader(b).info
}

/** The default 16-colour EGA palette, for files whose header palette is all zero. */
const EGA = [0x000000, 0x0000aa, 0x00aa00, 0x00aaaa, 0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa, 0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff]

export function decodePcx(b: Uint8Array): DecodedImage {
  const h = readHeader(b)
  checkDecodeSize(h.info)
  const { width, height } = h.info
  const lineBytes = h.bytesPerLine * h.planes
  const total = lineBytes * height
  const scan = new Uint8Array(total)

  // A 256-colour file keeps its palette in the last 769 bytes (0x0C, then 768 bytes).
  const vga = h.bitsPerPlane === 8 && h.planes === 1
  const dataEnd = vga && b.length >= HEADER + 769 && b[b.length - 769] === 0x0c ? b.length - 769 : b.length
  if (vga && dataEnd === b.length) fail('the 256-colour palette is missing')

  let p = HEADER
  if (h.rle) {
    let o = 0
    while (o < total && p < dataEnd) {
      const c = b[p++]
      if ((c & 0xc0) === 0xc0) {
        if (p >= dataEnd) break
        const n = Math.min(c & 0x3f, total - o)
        scan.fill(b[p++], o, o + n)
        o += n
      } else {
        scan[o++] = c
      }
    }
    if (o < total) fail('the pixel data is cut short')
  } else {
    if (p + total > dataEnd) fail('the pixel data is cut short')
    scan.set(b.subarray(p, p + total))
  }

  // The palette: header (16 colours) or end of file (256).
  let palette: number[]
  if (vga) {
    palette = []
    for (let i = 0; i < 256; i++) {
      const o = dataEnd + 1 + i * 3
      palette.push((b[o] << 16) | (b[o + 1] << 8) | b[o + 2])
    }
  } else {
    palette = []
    let any = false
    for (let i = 0; i < 16; i++) {
      const o = 16 + i * 3
      const c = (b[o] << 16) | (b[o + 1] << 8) | b[o + 2]
      if (c) any = true
      palette.push(c)
    }
    if (!any) palette = EGA
  }

  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const line = y * lineBytes
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      out[o + 3] = 255
      if (h.bitsPerPlane === 8 && h.planes >= 3) {
        out[o] = scan[line + x]
        out[o + 1] = scan[line + h.bytesPerLine + x]
        out[o + 2] = scan[line + 2 * h.bytesPerLine + x]
        if (h.planes === 4) out[o + 3] = scan[line + 3 * h.bytesPerLine + x]
        continue
      }
      let index: number
      if (h.bitsPerPlane === 8) index = scan[line + x]
      else if (h.bitsPerPlane === 4) index = (scan[line + (x >> 1)] >> (x & 1 ? 0 : 4)) & 0x0f
      else {
        index = 0
        for (let plane = 0; plane < h.planes; plane++) {
          const bit = (scan[line + plane * h.bytesPerLine + (x >> 3)] >> (7 - (x & 7))) & 1
          index |= bit << plane
        }
      }
      const c = h.bitsPerPlane === 1 && h.planes === 1 ? (index ? 0xffffff : 0x000000) : palette[index]
      out[o] = (c >> 16) & 0xff
      out[o + 1] = (c >> 8) & 0xff
      out[o + 2] = c & 0xff
    }
  }
  const hasAlpha = h.planes === 4 && h.bitsPerPlane === 8 && anyTransparent(out)
  return { width, height, data: out, hasAlpha, info: { ...h.info, hasAlpha } }
}
