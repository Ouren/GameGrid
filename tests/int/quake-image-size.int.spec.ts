/**
 * Pixel sizes from image file headers (docs/engines/quake.md §6: texture caps are checked before
 * anything is decoded). Headers are built by hand; real encoder output comes from sharp.
 */
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { imageSize } from '@/engine/quake/imageSize'

import { concatBytes, rawBytes } from '../helpers/fixturesQuake'

const be32 = (n: number) => Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255)
const be16 = (n: number) => Uint8Array.of((n >>> 8) & 255, n & 255)
const le16 = (n: number) => Uint8Array.of(n & 255, (n >>> 8) & 255)
const le24 = (n: number) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255)
const le32 = (n: number) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255)

const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
const png = (w: number, h: number) => concatBytes(PNG_SIGNATURE, be32(13), rawBytes('IHDR'), be32(w), be32(h), new Uint8Array(9))
const segment = (marker: number, body: Uint8Array) => concatBytes(Uint8Array.of(0xff, marker), be16(body.length + 2), body)
const sof = (marker: number, w: number, h: number) => segment(marker, concatBytes(Uint8Array.of(8), be16(h), be16(w), new Uint8Array(10)))
const jpeg = (...parts: Uint8Array[]) => concatBytes(Uint8Array.of(0xff, 0xd8), ...parts)
const riff = (chunk: string, body: Uint8Array) => concatBytes(rawBytes('RIFF'), le32(body.length + 12), rawBytes('WEBP'), rawBytes(chunk), le32(body.length), body)
const bmp = (dib: Uint8Array) => concatBytes(rawBytes('BM'), new Uint8Array(12), dib)
const bmpInfo = (w: number, h: number) => bmp(concatBytes(le32(40), le32(w >>> 0), le32(h >>> 0), new Uint8Array(28)))

describe('imageSize', () => {
  it('reads PNG, JPEG, WebP and BMP written by an encoder', async () => {
    const image = sharp({ create: { width: 37, height: 19, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    const files = {
      png: await image.clone().png().toBuffer(),
      jpeg: await image.clone().jpeg().toBuffer(),
      'jpeg progressive': await image.clone().jpeg({ progressive: true }).toBuffer(),
      'webp lossy': await image.clone().webp().toBuffer(),
      'webp lossless': await image.clone().webp({ lossless: true }).toBuffer(),
      'webp extended': await sharp({ create: { width: 37, height: 19, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } } }).webp().toBuffer(),
    }
    for (const [name, bytes] of Object.entries(files)) expect(imageSize(bytes), name).toMatchObject({ width: 37, height: 19 })
  })

  it('names the format', () => {
    expect(imageSize(png(3, 4))).toEqual({ format: 'png', width: 3, height: 4 })
    expect(imageSize(jpeg(sof(0xc0, 5, 6)))).toEqual({ format: 'jpeg', width: 5, height: 6 })
    expect(imageSize(bmpInfo(7, 8))).toEqual({ format: 'bmp', width: 7, height: 8 })
  })

  it('reads a top-down BMP and the old 12-byte BMP header', () => {
    expect(imageSize(bmpInfo(7, -8))).toMatchObject({ width: 7, height: 8 })
    expect(imageSize(bmp(concatBytes(le32(12), le16(9), le16(10), le16(1), le16(24))))).toMatchObject({ width: 9, height: 10 })
  })

  it('reads the three WebP layouts by hand', () => {
    expect(imageSize(riff('VP8X', concatBytes(new Uint8Array(4), le24(4999), le24(2))))).toEqual({ format: 'webp', width: 5000, height: 3 })
    expect(imageSize(riff('VP8L', concatBytes(Uint8Array.of(0x2f), le32((300 - 1) | ((200 - 1) << 14)), new Uint8Array(5))))).toMatchObject({ width: 300, height: 200 })
    expect(imageSize(riff('VP8 ', concatBytes(Uint8Array.of(0, 0, 0, 0x9d, 0x01, 0x2a), le16(0xc000 | 21), le16(22))))).toMatchObject({ width: 21, height: 22 })
  })

  it('skips JPEG segments by length, so an embedded thumbnail is not mistaken for the picture', () => {
    const exif = segment(0xe1, jpeg(sof(0xc0, 160, 120)))
    expect(imageSize(jpeg(exif, segment(0xdb, new Uint8Array(20)), Uint8Array.of(0xff, 0xff), sof(0xc2, 900, 600)))).toMatchObject({ width: 900, height: 600 })
  })

  it('does not take a Huffman, arithmetic or reserved marker for a frame', () => {
    for (const marker of [0xc4, 0xc8, 0xcc]) expect(imageSize(jpeg(sof(marker, 1, 1), sof(0xc0, 2, 3)))).toMatchObject({ width: 2, height: 3 })
  })

  it('reports the true size of a huge picture, for the caller to refuse', () => {
    expect(imageSize(png(100_000, 100_000))).toMatchObject({ width: 100_000, height: 100_000 })
    expect(imageSize(png(0xffffffff, 1))).toMatchObject({ width: 0xffffffff })
  })

  it.each<[string, Uint8Array]>([
    ['nothing', new Uint8Array(0)],
    ['a GIF', rawBytes('GIF89a\u0001\u0000\u0001\u0000')],
    ['PNG without IHDR first', concatBytes(PNG_SIGNATURE, be32(13), rawBytes('tEXt'), new Uint8Array(17))],
    ['PNG of zero width', png(0, 5)],
    ['BMP of negative width', bmpInfo(-4, 4)],
    ['BMP of zero height', bmpInfo(4, 0)],
    ['BMP with an unknown header size', bmp(concatBytes(le32(16), new Uint8Array(20)))],
    ['JPEG with a scan before any frame', jpeg(segment(0xda, new Uint8Array(10)), sof(0xc0, 1, 1))],
    ['JPEG with a segment length under 2', jpeg(Uint8Array.of(0xff, 0xe0, 0, 0), sof(0xc0, 1, 1))],
    ['JPEG with a byte that is no marker', jpeg(Uint8Array.of(0, 0, 0, 0, 0, 0))],
    ['JPEG of zero height', jpeg(sof(0xc0, 5, 0))],
    ['WebP with an unknown first chunk', riff('ABCD', new Uint8Array(20))],
    ['VP8 without its start code', riff('VP8 ', new Uint8Array(20))],
    ['VP8L without its signature', riff('VP8L', new Uint8Array(20))],
  ])('is null for %s', (_name, bytes) => {
    expect(imageSize(bytes)).toBeNull()
  })

  it('is null, never throws, on every truncation', () => {
    const whole = [png(3, 4), jpeg(segment(0xe0, new Uint8Array(14)), sof(0xc0, 5, 6)), bmpInfo(7, 8), riff('VP8X', concatBytes(new Uint8Array(4), le24(1), le24(1)))]
    for (const bytes of whole) {
      for (let length = 0; length < bytes.length; length++) {
        const result = imageSize(bytes.subarray(0, length))
        if (result) expect(result).toEqual(imageSize(bytes))
      }
    }
  })

  it('returns quickly for seeded noise and long hostile inputs', () => {
    let seed = 7
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    const bases = [png(3, 4), jpeg(sof(0xc0, 5, 6)), bmpInfo(7, 8), riff('VP8X', new Uint8Array(10)), riff('VP8L', new Uint8Array(10)), riff('VP8 ', new Uint8Array(10))]
    for (let n = 0; n < 3000; n++) {
      const bytes = Uint8Array.from(bases[n % bases.length]!)
      for (let k = 0; k <= n % 6; k++) bytes[Math.floor(rnd() * bytes.length)] = Math.floor(rnd() * 256)
      const result = imageSize(bytes)
      if (result) {
        expect(Number.isInteger(result.width) && result.width > 0).toBe(true)
        expect(Number.isInteger(result.height) && result.height > 0).toBe(true)
      }
    }
    const started = Date.now()
    const fill = new Uint8Array(16 * 1024 * 1024).fill(0xff)
    fill[1] = 0xd8
    expect(imageSize(fill)).toBeNull()
    const markers = new Uint8Array(16 * 1024 * 1024)
    for (let i = 0; i < markers.length; i += 4) markers.set([0xff, 0xe0, 0, 2], i)
    markers.set([0xff, 0xd8, 0xff, 0xd0])
    expect(imageSize(markers)).toBeNull()
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('works on a view that does not start at its buffer', () => {
    const bytes = concatBytes(new Uint8Array(5), png(11, 12))
    expect(imageSize(bytes.subarray(5))).toMatchObject({ width: 11, height: 12 })
  })
})
