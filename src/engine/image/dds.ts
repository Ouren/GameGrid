/**
 * DirectDraw Surface (.dds): the header (size, mips, cube maps, volume, DX10 arrays) for every file,
 * and the pixels of the first mip of the first face for BC1-BC7 (DXT1-DXT5,
 * ATI1/ATI2, BC6H UF16/SF16 tone-mapped, BC7) and uncompressed RGB(A), luminance and alpha.
 * Float and other formats are described but not decoded (`decodable: false`).
 */
import { decodeBc6hBlock, decodeBc7Block } from './bptc'
import { anyTransparent, checkDecodeSize, type DecodedImage, expandBits, ImageDecodeError, LEGACY_IMAGE_LIMITS, type LegacyImageInfo } from './types'

const MAGIC = 0x20534444 // "DDS "
const HEADER = 128
const DX10_HEADER = 20

const DDPF_ALPHAPIXELS = 0x1
const DDPF_ALPHA = 0x2
const DDPF_FOURCC = 0x4
const DDPF_RGB = 0x40
const DDPF_LUMINANCE = 0x20000
const DDSCAPS2_CUBEMAP = 0x200
const DDSCAPS2_VOLUME = 0x200000
const DX10_MISC_TEXTURECUBE = 0x4

type Layout =
  | { kind: 'bc'; bc: 1 | 2 | 3 | 4 | 5 | 6 | 7; signed?: boolean }
  | { kind: 'masks'; bits: number; masks: [number, number, number, number]; luminance: boolean; alphaOnly: boolean }
  | { kind: 'none' }

interface DdsHeader {
  info: LegacyImageInfo
  dataOffset: number
  layout: Layout
}

const fail = (reason: string): never => {
  throw new ImageDecodeError('dds', reason)
}

export const isDds = (b: Uint8Array): boolean => b.length >= 4 && b[0] === 0x44 && b[1] === 0x44 && b[2] === 0x53 && b[3] === 0x20

const fourCCText = (n: number): string => String.fromCharCode(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff)

const BC_NAMES: Record<number, string> = { 1: 'BC1 (DXT1)', 2: 'BC2 (DXT3)', 3: 'BC3 (DXT5)', 4: 'BC4 (ATI1)', 5: 'BC5 (ATI2)', 6: 'BC6H', 7: 'BC7' }
const FOURCC_BC: Record<string, 1 | 2 | 3 | 4 | 5> = { DXT1: 1, DXT2: 2, DXT3: 2, DXT4: 3, DXT5: 3, ATI1: 4, BC4U: 4, ATI2: 5, BC5U: 5 }

/** DXGI formats with a layout here, and the names of the common ones that are not decoded. */
function dxgiLayout(f: number): { layout: Layout; name: string } {
  const bc = (n: 1 | 2 | 3 | 4 | 5 | 6 | 7, name?: string, signed?: boolean) => ({
    layout: { kind: 'bc', bc: n, ...(signed !== undefined ? { signed } : {}) } as Layout,
    name: name ?? BC_NAMES[n]!,
  })
  const masks = (bits: number, m: [number, number, number, number], name: string) => ({ layout: { kind: 'masks', bits, masks: m, luminance: false, alphaOnly: false } as Layout, name })
  if (f >= 70 && f <= 72) return bc(1)
  if (f >= 73 && f <= 75) return bc(2)
  if (f >= 76 && f <= 78) return bc(3)
  if (f === 79 || f === 80) return bc(4)
  if (f === 82 || f === 83) return bc(5)
  if (f === 94 || f === 95) return bc(6, 'BC6H (UF16)', false)
  if (f === 96) return bc(6, 'BC6H (SF16)', true)
  if (f >= 97 && f <= 99) return bc(7, 'BC7')
  if (f >= 27 && f <= 29) return masks(32, [0x000000ff, 0x0000ff00, 0x00ff0000, 0xff000000], 'RGBA8')
  if (f === 87 || f === 90 || f === 91) return masks(32, [0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000], 'BGRA8')
  if (f === 88 || f === 92 || f === 93) return masks(32, [0x00ff0000, 0x0000ff00, 0x000000ff, 0], 'BGRX8')
  if (f === 85) return masks(16, [0xf800, 0x07e0, 0x001f, 0], 'B5G6R5')
  if (f === 86) return masks(16, [0x7c00, 0x03e0, 0x001f, 0x8000], 'B5G5R5A1')
  if (f === 61) return { layout: { kind: 'masks', bits: 8, masks: [0xff, 0, 0, 0], luminance: true, alphaOnly: false }, name: 'R8' }
  if (f === 65) return { layout: { kind: 'masks', bits: 8, masks: [0, 0, 0, 0xff], luminance: false, alphaOnly: true }, name: 'A8' }
  const named: Record<number, string> = { 81: 'BC4 (signed)', 84: 'BC5 (signed)', 2: 'RGBA32F', 10: 'RGBA16F', 24: 'RGB10A2' }
  return { layout: { kind: 'none' }, name: named[f] ?? `DXGI format ${f}` }
}

function readHeader(b: Uint8Array): DdsHeader {
  if (b.length < HEADER) fail('the header is cut short')
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (v.getUint32(0, true) !== MAGIC) fail('not a DDS file')
  if (v.getUint32(4, true) !== 124) fail('bad header size')
  const height = v.getUint32(12, true)
  const width = v.getUint32(16, true)
  const depth = v.getUint32(24, true)
  const mipCount = v.getUint32(28, true)
  const pfFlags = v.getUint32(80, true)
  const fourCC = v.getUint32(84, true)
  const bitCount = v.getUint32(88, true)
  const masks: [number, number, number, number] = [v.getUint32(92, true), v.getUint32(96, true), v.getUint32(100, true), v.getUint32(104, true)]
  const caps2 = v.getUint32(112, true)
  if (width === 0 || height === 0 || width > LEGACY_IMAGE_LIMITS.maxSide || height > LEGACY_IMAGE_LIMITS.maxSide) fail('bad image size')

  let dataOffset = HEADER
  let layout: Layout = { kind: 'none' }
  let name: string
  let cubemap = (caps2 & DDSCAPS2_CUBEMAP) !== 0
  let arraySize: number | undefined
  let dxgiFormat: number | undefined
  let bitsPerPixel = bitCount

  if (pfFlags & DDPF_FOURCC) {
    const cc = fourCCText(fourCC)
    if (cc === 'DX10') {
      if (b.length < HEADER + DX10_HEADER) fail('the DX10 header is cut short')
      dxgiFormat = v.getUint32(128, true)
      const misc = v.getUint32(136, true)
      arraySize = v.getUint32(140, true) || 1
      if (misc & DX10_MISC_TEXTURECUBE) cubemap = true
      dataOffset += DX10_HEADER
      const found = dxgiLayout(dxgiFormat)
      layout = found.layout
      name = found.name
    } else {
      const bc = FOURCC_BC[cc]
      if (bc) {
        layout = { kind: 'bc', bc }
        name = cc === 'DXT2' ? 'BC2 (DXT2)' : cc === 'DXT4' ? 'BC3 (DXT4)' : BC_NAMES[bc]
      } else name = /^[\x20-\x7e]{4}$/.test(cc) ? cc.trim() : `format ${fourCC}`
    }
  } else if (pfFlags & (DDPF_RGB | DDPF_LUMINANCE | DDPF_ALPHA)) {
    if (![8, 16, 24, 32].includes(bitCount)) fail('unsupported bit depth')
    const luminance = (pfFlags & DDPF_LUMINANCE) !== 0
    const alphaOnly = (pfFlags & (DDPF_RGB | DDPF_LUMINANCE)) === 0
    const m: [number, number, number, number] = [masks[0], masks[1], masks[2], pfFlags & (DDPF_ALPHAPIXELS | DDPF_ALPHA) ? masks[3] : 0]
    layout = { kind: 'masks', bits: bitCount, masks: m, luminance, alphaOnly }
    name = luminance ? 'luminance' : alphaOnly ? 'alpha' : 'uncompressed'
  } else {
    return fail('unknown pixel format')
  }

  if (layout.kind === 'bc') bitsPerPixel = layout.bc === 1 || layout.bc === 4 ? 4 : 8
  else if (layout.kind === 'masks') bitsPerPixel = layout.bits
  const hasAlpha =
    layout.kind === 'bc' ? layout.bc === 1 || layout.bc === 2 || layout.bc === 3 || layout.bc === 7 : layout.kind === 'masks' ? layout.masks[3] !== 0 || layout.alphaOnly : false
  const info: LegacyImageInfo = {
    format: 'dds',
    width,
    height,
    bitsPerPixel,
    hasAlpha,
    compression: name,
    mipmaps: Math.max(1, mipCount),
    cubemap,
    decodable: layout.kind !== 'none',
  }
  if ((caps2 & DDSCAPS2_VOLUME) !== 0 && depth > 1) info.depth = depth
  if (arraySize !== undefined && arraySize > 1) info.arraySize = arraySize
  if (dxgiFormat !== undefined) info.dxgiFormat = dxgiFormat
  return { info, dataOffset, layout }
}

export function readDdsInfo(b: Uint8Array): LegacyImageInfo {
  return readHeader(b).info
}

const c565 = (c: number, out: number[], o: number) => {
  out[o] = expandBits((c >> 11) & 31, 5)
  out[o + 1] = expandBits((c >> 5) & 63, 6)
  out[o + 2] = expandBits(c & 31, 5)
}

/** The 16 RGBA colours of a BC1 colour block at `p`. `fourOnly`: BC2/BC3 never use the 3-colour mode. */
function colourBlock(b: Uint8Array, p: number, fourOnly: boolean, out: Uint8Array): void {
  const c0 = b[p] | (b[p + 1] << 8)
  const c1 = b[p + 2] | (b[p + 3] << 8)
  const pal = new Array<number>(16).fill(255)
  c565(c0, pal, 0)
  c565(c1, pal, 4)
  if (fourOnly || c0 > c1) {
    for (let k = 0; k < 3; k++) {
      pal[8 + k] = Math.round((2 * pal[k] + pal[4 + k]) / 3)
      pal[12 + k] = Math.round((pal[k] + 2 * pal[4 + k]) / 3)
    }
  } else {
    for (let k = 0; k < 3; k++) {
      pal[8 + k] = Math.round((pal[k] + pal[4 + k]) / 2)
      pal[12 + k] = 0
    }
    pal[15] = 0 // transparent black
  }
  const bits = (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24)) >>> 0
  for (let i = 0; i < 16; i++) {
    const idx = (bits >>> (i * 2)) & 3
    out[i * 4] = pal[idx * 4]
    out[i * 4 + 1] = pal[idx * 4 + 1]
    out[i * 4 + 2] = pal[idx * 4 + 2]
    out[i * 4 + 3] = pal[idx * 4 + 3]
  }
}

/** The 16 values of a BC3 alpha / BC4 block at `p`. */
function valueBlock(b: Uint8Array, p: number, out: Uint8Array): void {
  const a0 = b[p]
  const a1 = b[p + 1]
  const pal = [a0, a1, 0, 0, 0, 0, 0, 0]
  if (a0 > a1) for (let i = 1; i < 7; i++) pal[i + 1] = Math.round(((7 - i) * a0 + i * a1) / 7)
  else {
    for (let i = 1; i < 5; i++) pal[i + 1] = Math.round(((5 - i) * a0 + i * a1) / 5)
    pal[6] = 0
    pal[7] = 255
  }
  // 48 bits of 3-bit indices, read as two 24-bit halves.
  const lo = b[p + 2] | (b[p + 3] << 8) | (b[p + 4] << 16)
  const hi = b[p + 5] | (b[p + 6] << 8) | (b[p + 7] << 16)
  for (let i = 0; i < 8; i++) out[i] = pal[(lo >> (i * 3)) & 7]
  for (let i = 0; i < 8; i++) out[8 + i] = pal[(hi >> (i * 3)) & 7]
}

function decodeBc(b: Uint8Array, p: number, width: number, height: number, bc: 1 | 2 | 3 | 4 | 5 | 6 | 7, out: Uint8Array, signed = false): void {
  const bw = Math.ceil(width / 4)
  const bh = Math.ceil(height / 4)
  const blockBytes = bc === 1 || bc === 4 ? 8 : 16
  if (p + bw * bh * blockBytes > b.length) fail('the pixel data is cut short')
  const px = new Uint8Array(64)
  const va = new Uint8Array(16)
  const vb = new Uint8Array(16)
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++, p += blockBytes) {
      if (bc === 1) colourBlock(b, p, false, px)
      else if (bc === 6) decodeBc6hBlock(b, p, signed, px)
      else if (bc === 7) decodeBc7Block(b, p, px)
      else if (bc === 2) {
        colourBlock(b, p + 8, true, px)
        for (let i = 0; i < 16; i++) {
          const nib = (b[p + (i >> 1)] >> ((i & 1) * 4)) & 0x0f
          px[i * 4 + 3] = nib * 17
        }
      } else if (bc === 3) {
        colourBlock(b, p + 8, true, px)
        valueBlock(b, p, va)
        for (let i = 0; i < 16; i++) px[i * 4 + 3] = va[i]
      } else if (bc === 4) {
        valueBlock(b, p, va)
        for (let i = 0; i < 16; i++) {
          px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = va[i]
          px[i * 4 + 3] = 255
        }
      } else {
        valueBlock(b, p, va)
        valueBlock(b, p + 8, vb)
        for (let i = 0; i < 16; i++) {
          // Two-channel normal maps: rebuild Z so the preview looks like the usual blue normal map.
          const x = va[i] / 127.5 - 1
          const y = vb[i] / 127.5 - 1
          const z = Math.sqrt(Math.max(0, 1 - x * x - y * y))
          px[i * 4] = va[i]
          px[i * 4 + 1] = vb[i]
          px[i * 4 + 2] = Math.round((z + 1) * 127.5)
          px[i * 4 + 3] = 255
        }
      }
      for (let y = 0; y < 4; y++) {
        const oy = by * 4 + y
        if (oy >= height) break
        for (let x = 0; x < 4; x++) {
          const ox = bx * 4 + x
          if (ox >= width) break
          out.set(px.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4), (oy * width + ox) * 4)
        }
      }
    }
  }
}

function field(mask: number): { shift: number; bits: number } {
  if (mask === 0) return { shift: 0, bits: 0 }
  let shift = 0
  while (((mask >>> shift) & 1) === 0 && shift < 32) shift++
  let bits = 0
  while (((mask >>> (shift + bits)) & 1) === 1 && shift + bits < 32) bits++
  return { shift, bits }
}

export function decodeDds(b: Uint8Array): DecodedImage {
  const h = readHeader(b)
  const { width, height } = h.info
  if (h.layout.kind === 'none') fail(`${h.info.compression} pixels are not decoded`)
  checkDecodeSize(h.info)
  const out = new Uint8Array(width * height * 4)
  if (h.layout.kind === 'bc') decodeBc(b, h.dataOffset, width, height, h.layout.bc, out, h.layout.signed === true)
  else if (h.layout.kind === 'masks') {
    const { bits, masks, luminance, alphaOnly } = h.layout
    const bytes = bits >> 3
    if (h.dataOffset + width * height * bytes > b.length) fail('the pixel data is cut short')
    const [r, g, bl, a] = masks.map(field)
    const take = (px: number, f: { shift: number; bits: number }) => expandBits((px >>> f.shift) & (2 ** f.bits - 1), f.bits)
    for (let i = 0, p = h.dataOffset; i < width * height; i++, p += bytes) {
      let px = 0
      for (let k = bytes - 1; k >= 0; k--) px = px * 256 + b[p + k]
      const o = i * 4
      if (alphaOnly) {
        out[o] = out[o + 1] = out[o + 2] = 255
        out[o + 3] = take(px, a)
        continue
      }
      if (luminance) out[o] = out[o + 1] = out[o + 2] = take(px, r)
      else {
        out[o] = take(px, r)
        out[o + 1] = take(px, g)
        out[o + 2] = take(px, bl)
      }
      out[o + 3] = a.bits ? take(px, a) : 255
    }
  }
  const hasAlpha = anyTransparent(out)
  return { width, height, data: out, hasAlpha, info: { ...h.info, hasAlpha } }
}
