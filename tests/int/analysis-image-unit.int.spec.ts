import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { imageAnalyzer } from '@/analysis/image'
import type { FileDoc } from '@/analysis/types'
import type { FileAccess } from '@/storage/fileAccess'

const doc = (name: string): FileDoc => ({ id: 1, name, ext: name.split('.').pop() } as unknown as FileDoc)
const accessOf = (bytes: Uint8Array) => ({ readBytes: async () => bytes }) as unknown as FileAccess
const run = (name: string, bytes: Uint8Array) => imageAnalyzer.analyze({ file: doc(name), access: accessOf(bytes) })
const png = (w: number, h: number, channels: 3 | 4) =>
  sharp({ create: { width: w, height: h, channels, background: { r: 10, g: 20, b: 30, alpha: channels === 4 ? 0.5 : 1 } } }).png().toBuffer()

describe('imageAnalyzer', () => {
  it('accepts browser images, TIFF, HDR/EXR and header-analyzed production formats', () => {
    for (const n of ['a.png', 'a.JPG', 'a.jpeg', 'a.webp', 'a.gif', 'a.tga', 'a.bmp', 'a.dds', 'a.pcx', 'a.tif', 'a.TIFF', 'a.hdr', 'a.EXR', 'a.ktx2', 'a.psd', 'a.psb', 'a.ase', 'a.aseprite']) {
      expect(imageAnalyzer.accepts(doc(n))).toBe(true)
    }
    for (const n of ['a.kra', 'a.glb', 'a.gd']) expect(imageAnalyzer.accepts(doc(n))).toBe(false)
  })

  it('derives size, alpha, power-of-two and a webp thumbnail', async () => {
    const r = await run('a.png', await png(512, 256, 4))
    expect(r.metadata).toMatchObject({ width: 512, height: 256, format: 'png', hasAlpha: true, frames: 1 })
    expect(r.tags.sort()).toEqual(['alpha', 'image', 'power-of-two'])
    const t = await sharp(r.thumbnail!).metadata()
    expect(t.format).toBe('webp')
    expect(Math.max(t.width!, t.height!)).toBeLessThanOrEqual(256)
  })

  it('omits alpha and power-of-two when they do not apply', async () => {
    const r = await run('a.png', await png(300, 200, 3))
    expect(r.tags).toEqual(['image'])
  })

  it('tags oversize images', async () => {
    const r = await run('big.png', await png(4200, 8, 3))
    expect(r.tags).toContain('oversize')
  })

  it('detects animated webp', async () => {
    const frame = (c: number) => sharp({ create: { width: 16, height: 16, channels: 3, background: { r: c, g: 0, b: 0 } } }).raw().toBuffer()
    const raw = Buffer.concat([await frame(0), await frame(255)])
    const webp = await sharp(raw, { raw: { width: 16, height: 32, channels: 3, pageHeight: 16 } }).webp({ loop: 0, delay: [100, 100] }).toBuffer()
    const r = await run('a.webp', webp)
    expect(r.metadata).toMatchObject({ frames: 2, width: 16, height: 16 })
    expect(r.tags).toContain('animated')
  })

  it('rejects malformed and truncated files with an Error', async () => {
    await expect(run('a.png', new Uint8Array([1, 2, 3, 4]))).rejects.toThrow()
    const good = await png(64, 64, 4)
    await expect(run('a.png', good.subarray(0, 40))).rejects.toThrow()
    await expect(run('a.png', new Uint8Array(0))).rejects.toThrow()
  })

  it('never stores GPS data', async () => {
    const jpg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
      .jpeg()
      .withExif({ IFD0: { Make: 'TestCam' } })
      .toBuffer()
    const r = await run('a.jpg', jpg)
    expect(JSON.stringify(r.metadata).toLowerCase()).not.toContain('gps')
    expect((r.metadata.exif as Record<string, unknown>)?.Make).toBe('TestCam')
  })
})
