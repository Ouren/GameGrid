import { deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { imageAnalyzer } from '@/analysis/image'
import type { FileDoc } from '@/analysis/types'
import { decodeAseprite } from '@/engine/image/aseprite'
import { formatFactsBlock } from '@/model/facts'
import type { FileAccess } from '@/storage/fileAccess'

const inflate = (comp: Uint8Array, maxOut: number) => new Uint8Array(inflateSync(comp, { maxOutputLength: maxOut }))

function aseString(s: string): Uint8Array {
  const b = new TextEncoder().encode(s)
  const out = new Uint8Array(2 + b.length)
  new DataView(out.buffer).setUint16(0, b.length, true)
  out.set(b, 2)
  return out
}

function makeChunk(type: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(6 + body.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, out.length, true)
  dv.setUint16(4, type, true)
  out.set(body, 6)
  return out
}

function makeFrame(durationMs: number, chunks: Uint8Array[]): Uint8Array {
  const total = 16 + chunks.reduce((s, c) => s + c.length, 0)
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, total, true)
  dv.setUint16(4, 0xf1fa, true)
  dv.setUint16(6, chunks.length, true)
  dv.setUint16(8, durationMs, true)
  dv.setUint32(12, chunks.length, true)
  let p = 16
  for (const c of chunks) {
    out.set(c, p)
    p += c.length
  }
  return out
}

function makeAse(opts: {
  width: number
  height: number
  colorDepth: 32 | 16 | 8
  transparentIndex?: number
  frames: Uint8Array[]
}): Uint8Array {
  const header = new Uint8Array(128)
  const total = 128 + opts.frames.reduce((s, f) => s + f.length, 0)
  const dv = new DataView(header.buffer)
  dv.setUint32(0, total, true)
  dv.setUint16(4, 0xa5e0, true)
  dv.setUint16(6, opts.frames.length, true)
  dv.setUint16(8, opts.width, true)
  dv.setUint16(10, opts.height, true)
  dv.setUint16(12, opts.colorDepth, true)
  header[28] = opts.transparentIndex ?? 0
  const out = new Uint8Array(total)
  out.set(header, 0)
  let p = 128
  for (const f of opts.frames) {
    out.set(f, p)
    p += f.length
  }
  return out
}

function layerChunk(name: string, visible = true, opacity = 255): Uint8Array {
  const s = aseString(name)
  const body = new Uint8Array(16 + s.length)
  const dv = new DataView(body.buffer)
  dv.setUint16(0, visible ? 1 : 0, true)
  body[12] = opacity
  body.set(s, 16)
  return makeChunk(0x2004, body)
}

function tagsChunk(tags: { name: string; from: number; to: number; dir?: number }[]): Uint8Array {
  const entries = tags.map((t) => {
    const s = aseString(t.name)
    const e = new Uint8Array(17 + s.length)
    const dv = new DataView(e.buffer)
    dv.setUint16(0, t.from, true)
    dv.setUint16(2, t.to, true)
    e[4] = t.dir ?? 0
    e.set(s, 17)
    return e
  })
  const body = new Uint8Array(10 + entries.reduce((s, e) => s + e.length, 0))
  new DataView(body.buffer).setUint16(0, tags.length, true)
  let p = 10
  for (const e of entries) {
    body.set(e, p)
    p += e.length
  }
  return makeChunk(0x2018, body)
}

function paletteChunk(colors: [number, number, number, number][]): Uint8Array {
  const body = new Uint8Array(20 + colors.length * 6)
  const dv = new DataView(body.buffer)
  dv.setUint32(0, colors.length, true)
  dv.setUint32(4, 0, true)
  dv.setUint32(8, colors.length - 1, true)
  colors.forEach(([r, g, b, a], i) => {
    const o = 20 + i * 6
    body[o + 2] = r
    body[o + 3] = g
    body[o + 4] = b
    body[o + 5] = a
  })
  return makeChunk(0x2019, body)
}

function rawCelChunk(layerIndex: number, w: number, h: number, pixels: Uint8Array, compressed = false, opacity = 255): Uint8Array {
  const payload = compressed ? new Uint8Array(deflateSync(pixels)) : pixels
  const body = new Uint8Array(20 + payload.length)
  const dv = new DataView(body.buffer)
  dv.setUint16(0, layerIndex, true)
  body[6] = opacity
  dv.setUint16(7, compressed ? 2 : 0, true)
  dv.setUint16(16, w, true)
  dv.setUint16(18, h, true)
  body.set(payload, 20)
  return makeChunk(0x2005, body)
}

function linkedCelChunk(layerIndex: number, linkedFrame: number, opacity = 255): Uint8Array {
  const body = new Uint8Array(18)
  const dv = new DataView(body.buffer)
  dv.setUint16(0, layerIndex, true)
  body[6] = opacity
  dv.setUint16(7, 1, true)
  dv.setUint16(16, linkedFrame, true)
  return makeChunk(0x2005, body)
}

describe('Aseprite decoder', () => {
  it('decodes 32-bit RGBA with zlib cel, linked cel, layers, and tags', () => {
    const px = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255])
    const ase = makeAse({
      width: 2,
      height: 1,
      colorDepth: 32,
      frames: [
        makeFrame(100, [layerChunk('Body', true, 255), tagsChunk([{ name: 'idle', from: 0, to: 1 }]), rawCelChunk(0, 2, 1, px, true)]),
        makeFrame(150, [linkedCelChunk(0, 0)]),
      ],
    })
    const res = decodeAseprite(ase, inflate)
    expect(res.colorMode).toBe('RGBA')
    expect(res.layers.map((l) => l.name)).toEqual(['Body'])
    expect(res.tags).toEqual([{ name: 'idle', fromFrame: 0, toFrame: 1, direction: 'forward' }])
    expect(res.frames).toHaveLength(2)
    expect(Array.from(res.frames[0]!.rgba)).toEqual([255, 0, 0, 255, 0, 255, 0, 255])
    expect(Array.from(res.frames[1]!.rgba)).toEqual([255, 0, 0, 255, 0, 255, 0, 255])
  })

  it('decodes 16-bit Grayscale and 8-bit Indexed with transparent index', () => {
    const gray = makeAse({
      width: 1,
      height: 1,
      colorDepth: 16,
      frames: [makeFrame(100, [layerChunk('Gray'), rawCelChunk(0, 1, 1, new Uint8Array([120, 255]))])],
    })
    expect(Array.from(decodeAseprite(gray, inflate).frames[0]!.rgba)).toEqual([120, 120, 120, 255])

    const indexed = makeAse({
      width: 2,
      height: 1,
      colorDepth: 8,
      transparentIndex: 0,
      frames: [
        makeFrame(100, [
          layerChunk('Idx'),
          paletteChunk([
            [1, 2, 3, 255],
            [20, 180, 240, 255],
          ]),
          rawCelChunk(0, 2, 1, new Uint8Array([0, 1])),
        ]),
      ],
    })
    expect(Array.from(decodeAseprite(indexed, inflate).frames[0]!.rgba)).toEqual([0, 0, 0, 0, 20, 180, 240, 255])
  })

  it('emits frame-0 thumbnail and aseprite-facts via imageAnalyzer', async () => {
    const px = new Uint8Array([255, 128, 0, 255, 255, 128, 0, 255, 255, 128, 0, 255, 255, 128, 0, 255])
    const ase = makeAse({
      width: 2,
      height: 2,
      colorDepth: 32,
      frames: [
        makeFrame(100, [layerChunk('Sprite'), tagsChunk([{ name: 'walk', from: 0, to: 1 }]), rawCelChunk(0, 2, 2, px)]),
        makeFrame(100, [rawCelChunk(0, 2, 2, px)]),
      ],
    })
    const result = await imageAnalyzer.analyze({
      file: { id: 2, ext: 'aseprite', size: ase.length, relPath: 'art/hero.aseprite', name: 'hero.aseprite' } as unknown as FileDoc,
      access: { readBytes: async () => ase } as unknown as FileAccess,
    })
    expect(result.thumbnail).toBeInstanceOf(Uint8Array)
    expect(result.metadata.layerNames).toEqual(['Sprite'])
    expect(result.metadata.tagNames).toEqual(['walk'])
    const facts = formatFactsBlock('image', result.metadata)
    expect(facts?.testId).toBe('aseprite-facts')
    expect(facts?.list?.items).toEqual(['walk'])
  })

  it('rejects cumulative cel pixel bomb even on a tiny canvas', () => {
    // Two 6000x6000 zlib-compressed solid cels = 72M pixels > MAX_ASE_TOTAL_PIXELS (64M).
    const huge = new Uint8Array(6000 * 6000)
    const ase = makeAse({
      width: 16,
      height: 16,
      colorDepth: 8,
      frames: [makeFrame(100, [layerChunk('L'), rawCelChunk(0, 6000, 6000, huge, true), rawCelChunk(0, 6000, 6000, huge, true)])],
    })
    expect(() => decodeAseprite(ase, inflate)).toThrow(/cel pixel budget/i)
  })
})
