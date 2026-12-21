import zlib from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { blenderAnalyzer } from '@/analysis/blender'
import type { FileDoc } from '@/analysis/types'
import { blenderFacts } from '@/model/facts'
import { parseBlenderBuffer } from '@/engine/blender/parse'
import { extractFileSpecs } from '@/model/fileSpecs'
import { blenderMaterialSource } from '@/preview/extraMaterials'
import type { FileAccess } from '@/storage/fileAccess'

function buildClassicBlend(opts: {
  pointerSize?: 4 | 8
  bigEndian?: boolean
  version?: string
  blocks: { code: string; payload: Uint8Array }[]
}): Uint8Array {
  const ptr = opts.pointerSize ?? 8
  const le = !opts.bigEndian
  const bheadSize = ptr === 4 ? 20 : 24
  const blocksWithEnd = [...opts.blocks, { code: 'ENDB', payload: new Uint8Array(0) }]
  const total = 12 + blocksWithEnd.reduce((sum, b) => sum + bheadSize + b.payload.length, 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  const header = `BLENDER${ptr === 4 ? '_' : '-'}${le ? 'v' : 'V'}${opts.version ?? '402'}`
  for (let i = 0; i < 12; i++) out[i] = header.charCodeAt(i)
  let off = 12
  for (const b of blocksWithEnd) {
    for (let i = 0; i < Math.min(4, b.code.length); i++) out[off + i] = b.code.charCodeAt(i)
    view.setInt32(off + 4, b.payload.length, le)
    out.set(b.payload, off + bheadSize)
    off += bheadSize + b.payload.length
  }
  return out
}

function buildExtendedBlend(opts: { version?: string; blocks: { code: string; payload: Uint8Array }[] }): Uint8Array {
  const bheadSize = 32
  const blocksWithEnd = [...opts.blocks, { code: 'ENDB', payload: new Uint8Array(0) }]
  const total = 17 + blocksWithEnd.reduce((sum, b) => sum + bheadSize + b.payload.length, 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  const header = `BLENDER17-02v${opts.version ?? '0500'}`
  for (let i = 0; i < 17; i++) out[i] = header.charCodeAt(i)
  let off = 17
  for (const b of blocksWithEnd) {
    for (let i = 0; i < Math.min(4, b.code.length); i++) out[off + i] = b.code.charCodeAt(i)
    view.setUint32(off + 16, b.payload.length, true)
    view.setUint32(off + 20, 0, true)
    out.set(b.payload, off + bheadSize)
    off += bheadSize + b.payload.length
  }
  return out
}

function payloadWithString(offset: number, text: string, totalLen = 256): Uint8Array {
  const buf = new Uint8Array(totalLen)
  const enc = new TextEncoder().encode(text)
  buf.set(enc, offset)
  return buf
}

function fakeAccess(bytes: Uint8Array, relPath: string): { access: FileAccess; file: FileDoc } {
  const access = {
    async readBytes(_id: string | number, maxBytes?: number) {
      return maxBytes !== undefined ? bytes.subarray(0, maxBytes) : bytes
    },
  } as unknown as FileAccess
  const file = {
    id: 101,
    name: relPath.split('/').pop()!,
    relPath,
    ext: 'blend',
    size: bytes.byteLength,
  } as unknown as FileDoc
  return { access, file }
}

describe('Blender .blend analyzer and clean-room parser', () => {
  it('parses classic 64-bit little-endian .blend datablocks, scenes, linked libraries, and external images', async () => {
    const raw = buildClassicBlend({
      version: '402',
      blocks: [
        { code: 'SC', payload: payloadWithString(16, 'SCMainStage') },
        { code: 'OB', payload: new Uint8Array(32) },
        { code: 'OB', payload: new Uint8Array(32) },
        { code: 'ME', payload: new Uint8Array(32) },
        { code: 'MA', payload: new Uint8Array(32) },
        { code: 'AR', payload: new Uint8Array(32) },
        { code: 'AC', payload: new Uint8Array(32) },
        { code: 'LI', payload: payloadWithString(24, '//../libs/rig.blend') },
        { code: 'IM', payload: payloadWithString(24, '//textures/albedo.png') },
        { code: 'IM', payload: new Uint8Array(32) },
      ],
    })

    const { access, file } = fakeAccess(raw, 'scenes/hero.blend')
    const res = await blenderAnalyzer.analyze({ file, access })
    expect(res.notApplicable).toBeUndefined()
    expect(res.tags).toEqual(expect.arrayContaining(['blender', 'rigged', 'linked']))
    expect(res.metadata.version).toBe('4.2')
    expect(res.metadata.counts).toMatchObject({ scenes: 1, objects: 2, meshes: 1, materials: 1, armatures: 1, actions: 1, libraries: 1, images: 2 })
    expect(res.metadata.scenes).toEqual(['MainStage'])
    expect(res.metadata.packedImages).toBe(1)
    expect(res.references).toEqual([
      { kind: 'linked-library', targetPath: 'libs/rig.blend' },
      { kind: 'external-texture', targetPath: 'scenes/textures/albedo.png' },
    ])

    const facts = blenderFacts('blender', res.metadata)
    expect(facts?.rows.some((r) => r.label === 'Blender version' && r.value === '4.2')).toBe(true)
    const specs = extractFileSpecs({ ext: 'blend', size: raw.byteLength }, [{ analyzer: 'blender', data: res.metadata }])
    expect(specs).toMatchObject({ category: 'mesh', meshes: 1, materials: 1, bones: 1, animations: 1 })
  })

  it('decompresses gzip-compressed .blend files and handles Blender 5.0+ extended 17-byte headers', async () => {
    const rawClassic = buildClassicBlend({
      version: '306',
      blocks: [{ code: 'ME', payload: new Uint8Array(16) }],
    })
    const gz = zlib.gzipSync(rawClassic)
    const { access, file } = fakeAccess(gz, 'props/crate.blend')
    const res = await blenderAnalyzer.analyze({ file, access })
    expect(res.metadata.compressed).toBe(true)
    expect(res.metadata.version).toBe('3.6')
    expect(res.tags).toContain('blend-compressed')

    const ext5 = buildExtendedBlend({
      version: '0500',
      blocks: [{ code: 'ME', payload: new Uint8Array(16) }, { code: 'GN', payload: new Uint8Array(8) }],
    })
    const meta5 = parseBlenderBuffer(ext5)
    expect(meta5.version).toBe('5.0')
    expect(meta5.counts.meshes).toBe(1)
  })

  it('returns notApplicable for non-BLENDER bytes', async () => {
    const { access, file } = fakeAccess(new TextEncoder().encode('NOT_A_BLEND_FILE'), 'bad.blend')
    const res = await blenderAnalyzer.analyze({ file, access })
    expect(res.notApplicable).toBe(true)
  })

  it('extracts MA material names and builds a Blender MaterialSource only when external textures resolve', async () => {
    const raw = buildClassicBlend({
      version: '402',
      blocks: [
        { code: 'MA', payload: payloadWithString(16, 'MAHeroArmor') },
        { code: 'IM', payload: payloadWithString(24, '//textures/hero_albedo.png') },
      ],
    })
    const meta = parseBlenderBuffer(raw)
    expect(meta.materials).toEqual(['HeroArmor'])

    const emptyPayload = { async find() { return { docs: [], totalDocs: 0 } } }
    const noneSrc = await blenderMaterialSource(
      emptyPayload as never,
      { id: 1, name: 'hero.blend', relPath: 'hero.blend', ext: 'blend', class: 'asset', status: 'present' },
      meta as unknown as Record<string, unknown>,
    )
    expect(noneSrc).toBeNull()

    const withTexPayload = {
      async find({ collection }: { collection: string }) {
        if (collection === 'file-references') {
          return { docs: [{ id: 1, kind: 'external-texture', targetPath: 'textures/hero_albedo.png', targetFileId: '88' }], totalDocs: 1 }
        }
        return {
          docs: [{ id: 88, name: 'hero_albedo.png', relPath: 'textures/hero_albedo.png', ext: 'png', class: 'asset', status: 'present' }],
          totalDocs: 1,
        }
      },
    }
    const matSrc = await blenderMaterialSource(
      withTexPayload as never,
      { id: 1, name: 'hero.blend', relPath: 'hero.blend', ext: 'blend', class: 'asset', status: 'present' },
      meta as unknown as Record<string, unknown>,
    )
    expect(matSrc?.kind).toBe('material')
    if (matSrc?.kind !== 'material') return
    expect(matSrc.engine).toBe('blender')
    expect(matSrc.textures.albedo?.url).toBe('/files/88/raw')
  })

  it('regression: extracts Blender 3.x-5.x ID.name at 5*ptrSize, preserves UTF-8 names, and ignores linked-library refs in missingSlots', async () => {
    const raw = buildClassicBlend({
      version: '402',
      blocks: [
        { code: 'MA', payload: payloadWithString(40, 'MACafé') },
        { code: 'IM', payload: payloadWithString(24, '//textures/hero_albedo.png') },
      ],
    })
    const meta = parseBlenderBuffer(raw)
    expect(meta.materials).toEqual(['Café'])

    const payload = {
      async find({ collection }: { collection: string }) {
        if (collection === 'file-references') {
          return {
            docs: [
              { id: 1, kind: 'linked-library', targetPath: 'libs/rig.blend', targetFileId: '77' },
              { id: 2, kind: 'external-texture', targetPath: 'textures/hero_albedo.png', targetFileId: '88' },
            ],
            totalDocs: 2,
          }
        }
        return {
          docs: [
            { id: 77, name: 'rig.blend', relPath: 'libs/rig.blend', ext: 'blend', class: 'asset', status: 'present' },
            { id: 88, name: 'hero_albedo.png', relPath: 'textures/hero_albedo.png', ext: 'png', class: 'asset', status: 'present' },
          ],
          totalDocs: 2,
        }
      },
    }
    const matSrc = await blenderMaterialSource(
      payload as never,
      { id: 2, name: 'cafe.blend', relPath: 'cafe.blend', ext: 'blend', class: 'asset', status: 'present' },
      meta as unknown as Record<string, unknown>,
    )
    expect(matSrc?.kind).toBe('material')
    if (matSrc?.kind !== 'material') return
    expect(matSrc.textures.albedo?.url).toBe('/files/88/raw')
    expect(matSrc.missingSlots).toEqual([])
  })
})
