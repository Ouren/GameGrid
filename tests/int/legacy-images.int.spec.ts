/**
 * Older image formats: our BMP, TGA, PCX and DDS decoders (src/engine/image), the image analyzer's
 * use of them and of sharp's TIFF, and the decoded-image preview source. Byte-built fixtures only.
 */
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { imageAnalyzer } from '@/analysis/image'
import { openImage } from '@/analysis/imageDecode'
import type { FileDoc } from '@/analysis/types'
import {
  decodeBmp,
  decodeDds,
  decodePcx,
  decodeTga,
  ImageDecodeError,
  readDdsInfo,
  sniffLegacyFormat,
} from '@/engine/image'
import type { FileAccess } from '@/storage/fileAccess'

const u8 = (...parts: (number[] | Uint8Array)[]) => {
  const out: number[] = []
  for (const p of parts) out.push(...p)
  return new Uint8Array(out)
}
const le16 = (n: number) => [n & 0xff, (n >> 8) & 0xff]
const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))
/** RGBA of pixel (x, y) in a decoded image. */
const px = (img: { width: number; data: Uint8Array }, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)]

const RED = [255, 0, 0, 255]
const GREEN = [0, 255, 0, 255]
const BLUE = [0, 0, 255, 255]
const WHITE = [255, 255, 255, 255]

/** A bitmap: 14-byte file header, 40-byte info header, then `extra` (palette or masks) and pixels. */
function bmp(o: { w: number; h: number; bpp: number; compression?: number; extra?: number[]; pixels: number[]; colors?: number }): Uint8Array {
  const extra = o.extra ?? []
  const offset = 14 + 40 + extra.length
  return u8(
    ascii('BM'),
    le32(offset + o.pixels.length),
    le32(0),
    le32(offset),
    le32(40),
    le32(o.w),
    le32(o.h),
    le16(1),
    le16(o.bpp),
    le32(o.compression ?? 0),
    le32(o.pixels.length),
    le32(2835),
    le32(2835),
    le32(o.colors ?? 0),
    le32(0),
    extra,
    o.pixels,
  )
}

describe('BMP', () => {
  it('decodes 24-bit bottom-up rows with padding', () => {
    // Rows are stored bottom first, each padded to 4 bytes (2 px * 3 = 6 -> 8).
    const img = decodeBmp(bmp({ w: 2, h: 2, bpp: 24, pixels: [255, 0, 0, 255, 255, 255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0] }))
    expect([img.width, img.height]).toEqual([2, 2])
    expect(px(img, 0, 0)).toEqual(RED)
    expect(px(img, 1, 0)).toEqual(GREEN)
    expect(px(img, 0, 1)).toEqual(BLUE)
    expect(px(img, 1, 1)).toEqual(WHITE)
    expect(img.hasAlpha).toBe(false)
  })

  it('reads a top-down bitmap (negative height)', () => {
    const img = decodeBmp(bmp({ w: 1, h: -2, bpp: 24, pixels: [0, 0, 255, 0, 255, 0, 0, 0] }))
    expect(img.height).toBe(2)
    expect(px(img, 0, 0)).toEqual(RED)
    expect(px(img, 0, 1)).toEqual(BLUE)
  })

  it('treats an all-zero fourth byte of a 32-bit bitmap as opaque, and uses it when set', () => {
    const opaque = decodeBmp(bmp({ w: 1, h: 1, bpp: 32, pixels: [0, 0, 255, 0] }))
    expect(px(opaque, 0, 0)).toEqual(RED)
    expect(opaque.hasAlpha).toBe(false)
    const alpha = decodeBmp(bmp({ w: 2, h: 1, bpp: 32, pixels: [0, 0, 255, 128, 0, 255, 0, 255] }))
    expect(px(alpha, 0, 0)).toEqual([255, 0, 0, 128])
    expect(alpha.hasAlpha).toBe(true)
  })

  it('decodes 8-bit palettes, 16-bit bit fields and RLE8', () => {
    const pal = [0, 0, 255, 0, 255, 0, 0, 0] // red, blue (BGRX)
    const indexed = decodeBmp(bmp({ w: 2, h: 1, bpp: 8, colors: 2, extra: pal, pixels: [1, 0, 0, 0] }))
    expect(px(indexed, 0, 0)).toEqual(BLUE)
    expect(px(indexed, 1, 0)).toEqual(RED)

    const masks = [...le32(0xf800), ...le32(0x07e0), ...le32(0x001f)]
    const rgb565 = decodeBmp(bmp({ w: 1, h: 1, bpp: 16, compression: 3, extra: masks, pixels: [0xe0, 0x07, 0, 0] }))
    expect(px(rgb565, 0, 0)).toEqual(GREEN)

    // Bottom row: two of index 1; end of line; top row: two of index 0; end of bitmap.
    const rle = decodeBmp(bmp({ w: 2, h: 2, bpp: 8, compression: 1, colors: 2, extra: pal, pixels: [2, 1, 0, 0, 2, 0, 0, 1] }))
    expect(px(rle, 0, 0)).toEqual(RED)
    expect(px(rle, 1, 1)).toEqual(BLUE)
  })

  it('refuses truncated, oversized and embedded-PNG bitmaps with an ImageDecodeError', () => {
    const good = bmp({ w: 2, h: 2, bpp: 24, pixels: new Array(16).fill(0) })
    expect(() => decodeBmp(good.subarray(0, good.length - 4))).toThrow(ImageDecodeError)
    expect(() => decodeBmp(bmp({ w: 20000, h: 20000, bpp: 24, pixels: [] }))).toThrow(/too large/)
    expect(() => decodeBmp(bmp({ w: 1, h: 1, bpp: 24, compression: 5, pixels: [0, 0, 0, 0] }))).toThrow(/PNG/)
    expect(() => decodeBmp(new Uint8Array([0x42, 0x4d, 1, 2]))).toThrow(ImageDecodeError)
  })
})

/** A TGA: 18-byte header, optional colour map, then pixel bytes. */
function tga(o: { type: number; w: number; h: number; depth: number; descriptor?: number; map?: { depth: number; entries: number[]; length: number }; pixels: number[] }): Uint8Array {
  return u8(
    [0, o.map ? 1 : 0, o.type],
    le16(0),
    le16(o.map?.length ?? 0),
    [o.map?.depth ?? 0],
    le16(0),
    le16(0),
    le16(o.w),
    le16(o.h),
    [o.depth, o.descriptor ?? 0],
    o.map?.entries ?? [],
    o.pixels,
  )
}

describe('TGA', () => {
  it('decodes raw 24-bit bottom-left images', () => {
    // BGR, bottom row first.
    const img = decodeTga(tga({ type: 2, w: 2, h: 2, depth: 24, pixels: [255, 0, 0, 255, 255, 255, 0, 0, 255, 0, 255, 0] }))
    expect(px(img, 0, 0)).toEqual(RED)
    expect(px(img, 1, 0)).toEqual(GREEN)
    expect(px(img, 0, 1)).toEqual(BLUE)
    expect(px(img, 1, 1)).toEqual(WHITE)
  })

  it('decodes RLE 32-bit top-left images with alpha', () => {
    // One repeated packet of 2 red half-transparent pixels, then one raw packet of 2 pixels.
    const pixels = [0x81, 0, 0, 255, 128, 0x01, 255, 0, 0, 255, 0, 255, 0, 255]
    const img = decodeTga(tga({ type: 10, w: 2, h: 2, depth: 32, descriptor: 0x28, pixels }))
    expect(px(img, 0, 0)).toEqual([255, 0, 0, 128])
    expect(px(img, 1, 0)).toEqual([255, 0, 0, 128])
    expect(px(img, 0, 1)).toEqual(BLUE)
    expect(px(img, 1, 1)).toEqual(GREEN)
    expect(img.hasAlpha).toBe(true)
    expect(img.info.compression).toBe('rle')
  })

  it('shows a 32-bit image whose alpha is all zero as opaque', () => {
    const img = decodeTga(tga({ type: 2, w: 1, h: 1, depth: 32, pixels: [0, 0, 255, 0] }))
    expect(px(img, 0, 0)).toEqual(RED)
    expect(img.hasAlpha).toBe(false)
  })

  it('decodes colour-mapped and greyscale images', () => {
    const mapped = decodeTga(tga({ type: 1, w: 2, h: 1, depth: 8, map: { depth: 24, length: 2, entries: [0, 0, 255, 255, 0, 0] }, pixels: [1, 0] }))
    expect(px(mapped, 0, 0)).toEqual(BLUE)
    expect(px(mapped, 1, 0)).toEqual(RED)
    const grey = decodeTga(tga({ type: 3, w: 1, h: 1, depth: 8, pixels: [77] }))
    expect(px(grey, 0, 0)).toEqual([77, 77, 77, 255])
  })

  it('refuses files that are not TGA or are cut short', () => {
    expect(() => decodeTga(tga({ type: 7, w: 1, h: 1, depth: 24, pixels: [0, 0, 0] }))).toThrow(ImageDecodeError)
    expect(() => decodeTga(tga({ type: 2, w: 0, h: 1, depth: 24, pixels: [] }))).toThrow(ImageDecodeError)
    expect(() => decodeTga(tga({ type: 2, w: 4, h: 4, depth: 24, pixels: [1, 2, 3] }))).toThrow(/cut short/)
    expect(() => decodeTga(tga({ type: 10, w: 4, h: 4, depth: 24, pixels: [0x8f] }))).toThrow(/cut short/)
  })
})

function pcxHeader(o: { w: number; h: number; bpp: number; planes: number; bytesPerLine: number }): number[] {
  const h = new Array(128).fill(0)
  h[0] = 0x0a
  h[1] = 5
  h[2] = 1
  h[3] = o.bpp
  h.splice(8, 4, ...le16(o.w - 1), ...le16(o.h - 1))
  h[65] = o.planes
  h.splice(66, 2, ...le16(o.bytesPerLine))
  return h
}

describe('PCX', () => {
  it('decodes 256-colour RLE images with the palette at the end', () => {
    const palette = new Array(768).fill(0)
    palette.splice(3, 3, 0, 255, 0) // index 1 = green
    // Two pixels of index 1 as one run (0xC2), then index 0.
    const bytes = u8(pcxHeader({ w: 3, h: 1, bpp: 8, planes: 1, bytesPerLine: 4 }), [0xc2, 1, 0, 0], [0x0c], palette)
    const img = decodePcx(bytes)
    expect(px(img, 0, 0)).toEqual(GREEN)
    expect(px(img, 1, 0)).toEqual(GREEN)
    expect(px(img, 2, 0)).toEqual([0, 0, 0, 255])
  })

  it('decodes 24-bit planar images', () => {
    // One line per plane (R, G, B); bytes of 0xC0 and up are written as a run of one.
    const bytes = u8(pcxHeader({ w: 2, h: 1, bpp: 8, planes: 3, bytesPerLine: 2 }), [0xc1, 255, 0, 0, 0xc1, 255, 0, 0])
    const img = decodePcx(bytes)
    expect(px(img, 0, 0)).toEqual(RED)
    expect(px(img, 1, 0)).toEqual(GREEN)
  })

  it('refuses a cut-short file and a missing 256-colour palette', () => {
    expect(() => decodePcx(u8(pcxHeader({ w: 8, h: 8, bpp: 8, planes: 3, bytesPerLine: 8 }), [1, 2, 3]))).toThrow(ImageDecodeError)
    expect(() => decodePcx(u8(pcxHeader({ w: 2, h: 1, bpp: 8, planes: 1, bytesPerLine: 2 }), [1, 1]))).toThrow(/palette/)
  })
})

/** A DDS header (124 bytes after the magic) with the given pixel format, then `data`. */
function dds(o: { w: number; h: number; fourCC?: string; rgb?: { bits: number; masks: [number, number, number, number] }; mips?: number; caps2?: number; dx10?: number[]; data: number[] }): Uint8Array {
  const pfFlags = o.fourCC ? 0x4 : 0x40 | (o.rgb && o.rgb.masks[3] ? 0x1 : 0)
  const pf = u8(
    le32(32),
    le32(pfFlags),
    o.fourCC ? ascii(o.fourCC) : le32(0),
    le32(o.rgb?.bits ?? 0),
    ...(o.rgb?.masks ?? [0, 0, 0, 0]).map(le32),
  )
  return u8(
    ascii('DDS '),
    le32(124),
    le32(0x1007 | (o.mips ? 0x20000 : 0)),
    le32(o.h),
    le32(o.w),
    le32(0),
    le32(0),
    le32(o.mips ?? 0),
    new Array(44).fill(0),
    pf,
    le32(0x1000),
    le32(o.caps2 ?? 0),
    le32(0),
    le32(0),
    le32(0),
    o.dx10 ?? [],
    o.data,
  )
}

describe('DDS', () => {
  it('decodes BC1 (DXT1) blocks', () => {
    // c0 = pure red (565), c1 = pure blue; every index 0 -> red.
    const img = decodeDds(dds({ w: 4, h: 4, fourCC: 'DXT1', data: [...le16(0xf800), ...le16(0x001f), 0, 0, 0, 0] }))
    expect(px(img, 0, 0)).toEqual(RED)
    expect(px(img, 3, 3)).toEqual(RED)
    expect(img.info.compression).toBe('BC1 (DXT1)')
  })

  it('decodes BC1 punch-through alpha and BC3 interpolated alpha', () => {
    // c0 <= c1: 3-colour mode; index 3 is transparent black.
    const punch = decodeDds(dds({ w: 4, h: 4, fourCC: 'DXT1', data: [...le16(0x001f), ...le16(0xf800), 0xff, 0xff, 0xff, 0xff] }))
    expect(px(punch, 0, 0)).toEqual([0, 0, 0, 0])
    expect(punch.hasAlpha).toBe(true)
    // Alpha block a0 = 255, a1 = 0, all indices 1 (-> a1 = 0); colour block all green.
    const alphaIdx1 = [0x49, 0x92, 0x24, 0x49, 0x92, 0x24] // 3-bit index 1 repeated 16 times
    const bc3 = decodeDds(dds({ w: 4, h: 4, fourCC: 'DXT5', data: [255, 0, ...alphaIdx1, ...le16(0x07e0), ...le16(0x07e0), 0, 0, 0, 0] }))
    expect(px(bc3, 2, 2)).toEqual([0, 255, 0, 0])
  })

  it('decodes uncompressed RGBA by its masks', () => {
    const img = decodeDds(dds({ w: 2, h: 1, rgb: { bits: 32, masks: [0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000] }, data: [0, 0, 255, 255, 255, 0, 0, 64] }))
    expect(px(img, 0, 0)).toEqual(RED)
    expect(px(img, 1, 0)).toEqual([0, 0, 255, 64])
  })

  it('describes formats it does not decode, with mips and cube maps', () => {
    // DX10 header: RGBA32F (2), 2D, cube flag, array size 1.
    const f32 = dds({ w: 8, h: 8, fourCC: 'DX10', mips: 4, dx10: [...le32(2), ...le32(3), ...le32(4), ...le32(1), ...le32(0)], data: new Array(64).fill(0) })
    const info = readDdsInfo(f32)
    expect(info).toMatchObject({ compression: 'RGBA32F', decodable: false, mipmaps: 4, cubemap: true, dxgiFormat: 2 })
    expect(() => decodeDds(f32)).toThrow(/not decoded/)
  })

  it('refuses truncated block data', () => {
    expect(() => decodeDds(dds({ w: 8, h: 8, fourCC: 'DXT1', data: [0, 0, 0, 0] }))).toThrow(/cut short/)
  })
})

describe('sniffLegacyFormat', () => {
  it('trusts content over the name', async () => {
    const png = new Uint8Array(await sharp({ create: { width: 2, height: 2, channels: 3, background: '#f00' } }).png().toBuffer())
    expect(sniffLegacyFormat(png, 'bmp')).toBeNull()
    expect(sniffLegacyFormat(png, 'tga')).toBeNull()
    expect(sniffLegacyFormat(bmp({ w: 1, h: 1, bpp: 24, pixels: [0, 0, 0, 0] }), 'tga')).toBe('bmp')
    expect(sniffLegacyFormat(new Uint8Array(20), 'tga')).toBe('tga')
    expect(sniffLegacyFormat(new Uint8Array(20), 'dat')).toBeNull()
  })
})

const doc = (name: string): FileDoc => ({ id: 1, name, ext: name.split('.').pop() }) as unknown as FileDoc
const accessOf = (bytes: Uint8Array) => ({ readBytes: async () => bytes }) as unknown as FileAccess
const run = (name: string, bytes: Uint8Array) => imageAnalyzer.analyze({ file: doc(name), access: accessOf(bytes) })

describe('imageAnalyzer with older formats', () => {
  it('describes a TGA and makes a WebP thumbnail', async () => {
    const pixels = new Array(4 * 4 * 4).fill(0).map((_, i) => (i % 4 === 3 ? 100 : 200))
    const r = await run('hero_d.tga', tga({ type: 2, w: 4, h: 4, depth: 32, pixels }))
    expect(r.metadata).toMatchObject({ width: 4, height: 4, format: 'tga', hasAlpha: true, channels: 4, bitsPerPixel: 32, compression: 'none' })
    expect(r.tags.sort()).toEqual(['alpha', 'image', 'power-of-two'])
    expect((await sharp(r.thumbnail!).metadata()).format).toBe('webp')
  })

  it('describes an opaque BMP with three channels', async () => {
    const r = await run('a.bmp', bmp({ w: 3, h: 1, bpp: 24, pixels: [0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 0, 0] }))
    expect(r.metadata).toMatchObject({ width: 3, height: 1, format: 'bmp', hasAlpha: false, channels: 3 })
    expect(r.tags).toEqual(['image'])
    expect(r.thumbnail).toBeInstanceOf(Uint8Array)
  })

  it('keeps DDS mips and cube maps as tags, thumbnails BC7, and describes RGBA32F without a thumbnail', async () => {
    const bc1 = await run('sky.dds', dds({ w: 4, h: 4, fourCC: 'DXT1', mips: 3, caps2: 0x200 | 0xfc00, data: new Array(8 * 6).fill(0) }))
    expect(bc1.metadata).toMatchObject({ format: 'dds', mipmaps: 3, cubemap: true, compression: 'BC1 (DXT1)' })
    expect(bc1.tags).toEqual(expect.arrayContaining(['image', 'mipmaps', 'cubemap']))
    expect(bc1.thumbnail).toBeDefined()

    const bc7 = await run('a.dds', dds({ w: 8, h: 8, fourCC: 'DX10', dx10: [...le32(98), ...le32(3), ...le32(0), ...le32(1), ...le32(0)], data: new Array(64).fill(0) }))
    expect(bc7.metadata).toMatchObject({ format: 'dds', compression: 'BC7' })
    expect(bc7.thumbnail).toBeDefined()

    const f32 = await run('hdr.dds', dds({ w: 8, h: 8, fourCC: 'DX10', dx10: [...le32(2), ...le32(3), ...le32(0), ...le32(1), ...le32(0)], data: new Array(64).fill(0) }))
    expect(f32.metadata).toMatchObject({ format: 'dds', compression: 'RGBA32F', decodable: false })
    expect(f32.thumbnail).toBeUndefined()
  })

  it('reads TIFF through sharp, and a PNG named .tga as the PNG it is', async () => {
    const tiff = new Uint8Array(await sharp({ create: { width: 5, height: 3, channels: 3, background: '#0f0' } }).tiff().toBuffer())
    const t = await run('scan.tif', tiff)
    expect(t.metadata).toMatchObject({ width: 5, height: 3, format: 'tiff' })
    const png = new Uint8Array(await sharp({ create: { width: 2, height: 2, channels: 4, background: '#f008' } }).png().toBuffer())
    const p = await run('mislabelled.tga', png)
    expect(p.metadata).toMatchObject({ format: 'png', hasAlpha: true })
  })

  it('rejects damaged older files with an Error', async () => {
    await expect(run('a.tga', new Uint8Array([0, 0, 2, 0, 0]))).rejects.toThrow()
    await expect(run('a.dds', new Uint8Array([0x44, 0x44, 0x53, 0x20, 1]))).rejects.toThrow()
  })
})

describe('openImage', () => {
  it('gives a pipeline that renders the decoded pixels', async () => {
    const opened = openImage(tga({ type: 2, w: 1, h: 1, depth: 24, pixels: [0, 0, 255] }), 'tga')
    const { data, info } = await opened.pipeline!().raw().toBuffer({ resolveWithObject: true })
    expect([info.width, info.height, info.channels]).toEqual([1, 1, 4])
    expect([...data]).toEqual(RED)
  })
})
