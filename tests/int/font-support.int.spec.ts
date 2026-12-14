import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { defaultAnalyzers, fontAnalyzer } from '@/analysis'
import type { FileDoc } from '@/analysis/types'
import { FONT_HEADER_MAX_BYTES, readFontHeader } from '@/engine/font/header'
import { FONT_PREVIEW_MAX_BYTES, getPreviewSource } from '@/preview'
import { classify } from '@/storage/classify'
import type { FileAccess } from '@/storage/fileAccess'

function buildSfntFont(opts: {
  magic: number // 0x00010000 for TTF, 0x4f54544f for OTF
  glyphs?: number
  unitsPerEm?: number
  weightClass?: number
  bold?: boolean
  italic?: boolean
  variable?: boolean
  family?: string
  subfamily?: string
  fullName?: string
  version?: string
  extraTrailing?: number
}): Uint8Array {
  const tables: { tag: string; data: Buffer }[] = []

  // head (54 bytes)
  const head = Buffer.alloc(54)
  head.writeUInt16BE(opts.unitsPerEm ?? 1000, 18)
  head.writeUInt16BE((opts.bold ? 1 : 0) | (opts.italic ? 2 : 0), 44)
  tables.push({ tag: 'head', data: head })

  // maxp (6 bytes)
  const maxp = Buffer.alloc(6)
  maxp.writeUInt32BE(0x00010000, 0)
  maxp.writeUInt16BE(opts.glyphs ?? 128, 4)
  tables.push({ tag: 'maxp', data: maxp })

  // OS/2 (64 bytes)
  const os2 = Buffer.alloc(64)
  os2.writeUInt16BE(opts.weightClass ?? 400, 4)
  os2.writeUInt16BE((opts.italic ? 1 : 0) | (opts.bold ? 32 : 0), 62)
  tables.push({ tag: 'OS/2', data: os2 })

  // name table
  const entries: { id: number; bytes: Buffer }[] = []
  const addUtf16 = (id: number, s: string | undefined) => {
    if (!s) return
    const buf = Buffer.alloc(s.length * 2)
    for (let i = 0; i < s.length; i++) buf.writeUInt16BE(s.charCodeAt(i), i * 2)
    entries.push({ id, bytes: buf })
  }
  addUtf16(1, opts.family)
  addUtf16(2, opts.subfamily)
  addUtf16(4, opts.fullName)
  addUtf16(5, opts.version)
  if (entries.length > 0) {
    const stringData = Buffer.concat(entries.map((e) => e.bytes))
    const nameBuf = Buffer.alloc(6 + entries.length * 12 + stringData.length)
    nameBuf.writeUInt16BE(0, 0)
    nameBuf.writeUInt16BE(entries.length, 2)
    nameBuf.writeUInt16BE(6 + entries.length * 12, 4)
    let strOff = 0
    entries.forEach((e, idx) => {
      const rec = 6 + idx * 12
      nameBuf.writeUInt16BE(3, rec) // Windows
      nameBuf.writeUInt16BE(1, rec + 2) // Unicode BMP
      nameBuf.writeUInt16BE(0x0409, rec + 4) // English US
      nameBuf.writeUInt16BE(e.id, rec + 6)
      nameBuf.writeUInt16BE(e.bytes.length, rec + 8)
      nameBuf.writeUInt16BE(strOff, rec + 10)
      strOff += e.bytes.length
    })
    stringData.copy(nameBuf, 6 + entries.length * 12)
    tables.push({ tag: 'name', data: nameBuf })
  }

  if (opts.variable) {
    tables.push({ tag: 'fvar', data: Buffer.alloc(16) })
  }

  const dirSize = 12 + tables.length * 16
  const totalData = tables.reduce((s, t) => s + t.data.length, 0)
  const out = Buffer.alloc(dirSize + totalData + (opts.extraTrailing ?? 0))
  out.writeUInt32BE(opts.magic, 0)
  out.writeUInt16BE(tables.length, 4)

  let dataPos = dirSize
  tables.forEach((t, idx) => {
    const at = 12 + idx * 16
    out.write(t.tag, at, 'latin1')
    out.writeUInt32BE(dataPos, at + 8)
    out.writeUInt32BE(t.data.length, at + 12)
    t.data.copy(out, dataPos)
    dataPos += t.data.length
  })

  return new Uint8Array(out)
}

function buildWoff(opts: { version: 1 | 2; flavor: number; tables: string[]; totalSfntSize: number }): Uint8Array {
  if (opts.version === 1) {
    const out = Buffer.alloc(44 + opts.tables.length * 20)
    out.write('wOFF', 0, 'latin1')
    out.writeUInt32BE(opts.flavor, 4)
    out.writeUInt16BE(opts.tables.length, 12)
    out.writeUInt32BE(opts.totalSfntSize, 16)
    opts.tables.forEach((tag, idx) => {
      out.write(tag, 44 + idx * 20, 'latin1')
    })
    return new Uint8Array(out)
  }
  const out = Buffer.alloc(48)
  out.write('wOF2', 0, 'latin1')
  out.writeUInt32BE(opts.flavor, 4)
  out.writeUInt16BE(opts.tables.length, 12)
  out.writeUInt32BE(opts.totalSfntSize, 16)
  return new Uint8Array(out)
}

describe('readFontHeader', () => {
  it('parses TTF/OTF SFNT headers, OS/2 weight, glyphs, variable axis table, and UTF-16BE names', () => {
    const ttf = buildSfntFont({
      magic: 0x00010000,
      glyphs: 642,
      unitsPerEm: 2048,
      weightClass: 700,
      bold: true,
      italic: true,
      variable: true,
      family: 'Dungeon\tUI\x00',
      subfamily: 'Bold Italic',
      fullName: 'Dungeon UI Bold Italic',
      version: 'Version 2.1',
    })
    expect(readFontHeader(ttf)).toEqual({
      format: 'ttf',
      outline: 'truetype',
      tables: 5,
      glyphs: 642,
      unitsPerEm: 2048,
      weightClass: 700,
      bold: true,
      italic: true,
      variable: true,
      family: 'Dungeon UI',
      subfamily: 'Bold Italic',
      fullName: 'Dungeon UI Bold Italic',
      version: 'Version 2.1',
    })

    const otf = buildSfntFont({
      magic: 0x4f54544f, // OTTO
      glyphs: 310,
      unitsPerEm: 1000,
      weightClass: 400,
      family: 'HudMono',
    })
    expect(readFontHeader(otf)).toMatchObject({
      format: 'otf',
      outline: 'cff',
      glyphs: 310,
      unitsPerEm: 1000,
      weightClass: 400,
      family: 'HudMono',
    })
  })

  it('parses WOFF1 and WOFF2 container headers and rejects invalid bytes', () => {
    const woff1 = buildWoff({ version: 1, flavor: 0x00010000, tables: ['head', 'fvar'], totalSfntSize: 48_000 })
    expect(readFontHeader(woff1)).toEqual({
      format: 'woff',
      outline: 'truetype',
      tables: 2,
      uncompressedBytes: 48_000,
      variable: true,
    })

    const woff2 = buildWoff({ version: 2, flavor: 0x4f54544f, tables: ['head', 'maxp', 'name'], totalSfntSize: 64_000 })
    expect(readFontHeader(woff2)).toEqual({
      format: 'woff2',
      outline: 'cff',
      tables: 3,
      uncompressedBytes: 64_000,
    })

    expect(() => readFontHeader(new Uint8Array([1, 2, 3, 4]))).toThrow()
    expect(() => readFontHeader(new Uint8Array(32))).toThrow()
  })
})

describe('fontAnalyzer, classify, and getPreviewSource', () => {
  it('registers in defaultAnalyzers, reads bounded <= 256 KiB ranges, and classifies fonts cleanly', async () => {
    expect(defaultAnalyzers.map((a) => a.id)).toContain('font')
    for (const ext of ['ttf', 'otf', 'woff', 'woff2']) {
      expect(fontAnalyzer.accepts({ name: `a.${ext}`, ext } as unknown as FileDoc)).toBe(true)
      expect(classify(`fonts/ui.${ext}`)).toEqual({ class: 'asset', assetType: 'font' })
    }

    const ttf = buildSfntFont({
      magic: 0x00010000,
      glyphs: 420,
      weightClass: 600,
      bold: true,
      variable: true,
      family: 'PixelQuest',
      subfamily: 'SemiBold',
      extraTrailing: 300 * 1024,
    })
    const reads: { start: number; end: number }[] = []
    const access = {
      openRead: async (_id: unknown, range: { start: number; end: number }) => {
        reads.push(range)
        const slice = ttf.subarray(range.start, range.end + 1)
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(slice)
            c.close()
          },
        })
      },
    } as unknown as FileAccess

    const res = await fontAnalyzer.analyze({
      file: { id: 1, name: 'PixelQuest.ttf', ext: 'ttf', size: ttf.byteLength } as unknown as FileDoc,
      access,
    })
    expect(reads).toEqual([{ start: 0, end: FONT_HEADER_MAX_BYTES - 1 }])
    expect(res.tags.sort()).toEqual(['bold', 'font', 'ttf', 'variable-font'])
    expect(res.metadata).toMatchObject({
      format: 'ttf',
      outline: 'truetype',
      glyphs: 420,
      weightClass: 600,
      bold: true,
      variable: true,
      family: 'PixelQuest',
      subfamily: 'SemiBold',
    })
  })

  it('builds font PreviewSource with analyzer metadata and rejects files over 32 MB', async () => {
    const payload = {
      find: async ({ collection }: { collection: string }) => {
        if (collection === 'files') {
          return { docs: [{ id: 12, name: 'UI.woff2', ext: 'woff2', class: 'asset', status: 'present', size: 128_000 }] }
        }
        return {
          docs: [
            {
              analyzer: 'font',
              data: { family: 'HudSans', subfamily: 'Regular', glyphs: 512, weightClass: 400, variable: true },
            },
          ],
        }
      },
    } as unknown as Payload

    expect(await getPreviewSource(payload, 12)).toEqual({
      kind: 'font',
      url: '/files/12/raw',
      format: 'woff2',
      family: 'HudSans',
      subfamily: 'Regular',
      glyphs: 512,
      weightClass: 400,
      variable: true,
    })

    const hugePayload = {
      find: async () => ({
        docs: [{ id: 13, name: 'HugeCJK.ttf', ext: 'ttf', class: 'asset', status: 'present', size: FONT_PREVIEW_MAX_BYTES + 1 }],
      }),
    } as unknown as Payload
    expect(await getPreviewSource(hugePayload, 13)).toEqual({ kind: 'none', reason: 'too large to preview (over 32 MB)' })
  })
})
