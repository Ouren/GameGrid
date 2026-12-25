import { deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { tiledAnalyzer } from '@/analysis/tiled'
import type { FileDoc } from '@/analysis/types'
import { parseTiled } from '@/engine/tiled/parse'
import { formatFactsBlock } from '@/model/facts'
import type { FileAccess } from '@/storage/fileAccess'

const enc = new TextEncoder()
const inflate = (comp: Uint8Array, maxOut: number) => new Uint8Array(inflateSync(comp, { maxOutputLength: maxOut }))

describe('Tiled parser, analyzer, and facts', () => {
  it('parses .tmx XML with CSV and zlib base64 layers plus objects', () => {
    const gids = new Uint32Array([1, 2, 3, 4])
    const zB64 = Buffer.from(deflateSync(new Uint8Array(gids.buffer))).toString('base64')
    const tmx = `<?xml version="1.0" encoding="UTF-8"?>
<map version="1.10" orientation="orthogonal" width="2" height="2" tilewidth="16" tileheight="16" backgroundcolor="#102030">
  <tileset firstgid="1" name="terrain" tilewidth="16" tileheight="16" tilecount="4" columns="2">
    <image source="tiles.png" width="32" height="32"/>
  </tileset>
  <layer id="1" name="Ground" width="2" height="2">
    <data encoding="csv">1,2,3,4</data>
  </layer>
  <layer id="2" name="Decor" width="2" height="2">
    <data encoding="base64" compression="zlib">${zB64}</data>
  </layer>
  <objectgroup id="3" name="Spawns">
    <object id="1" name="Player" type="spawn" x="8" y="8" width="16" height="16"/>
  </objectgroup>
</map>`
    const parsed = parseTiled(enc.encode(tmx), 'tmx', inflate)
    expect(parsed).not.toBeNull()
    expect(parsed!.kind).toBe('map')
    expect(parsed!.tileLayerCount).toBe(2)
    expect(parsed!.objectCount).toBe(1)
    expect(Array.from(parsed!.layers[0]!.data!)).toEqual([1, 2, 3, 4])
    expect(Array.from(parsed!.layers[1]!.data!)).toEqual([1, 2, 3, 4])
    expect(parsed!.tilesets[0]!.image).toBe('tiles.png')
  })

  it('parses .tmj and .tsj and runs tiledAnalyzer + tiledFacts', async () => {
    const tmj = JSON.stringify({
      type: 'map',
      orientation: 'orthogonal',
      width: 4,
      height: 3,
      tilewidth: 16,
      tileheight: 16,
      tilesets: [{ firstgid: 1, source: 'world.tsj' }],
      layers: [{ id: 1, name: 'Floor', type: 'tilelayer', width: 4, height: 3, visible: true, opacity: 1, data: new Array(12).fill(1) }],
    })
    const bytes = enc.encode(tmj)
    const res = await tiledAnalyzer.analyze({
      file: { id: 1, ext: 'tmj', size: bytes.length, relPath: 'maps/level1.tmj', name: 'level1.tmj' } as unknown as FileDoc,
      access: {
        readBytes: async () => bytes,
        resolveSibling: async (_id: unknown, ref: string) => ({ relPath: `maps/${ref}` }),
      } as unknown as FileAccess,
    })
    expect(res.notApplicable).toBeUndefined()
    expect(res.tags).toContain('tiled')
    expect(res.references).toEqual([{ kind: 'tileset', targetPath: 'maps/world.tsj' }])
    const facts = formatFactsBlock('tiled', res.metadata)
    expect(facts?.testId).toBe('tiled-facts')
    expect(facts?.rows.some((r) => r.value.includes('4 × 3 tiles'))).toBe(true)

    const tsj = JSON.stringify({ type: 'tileset', name: 'world', tilewidth: 16, tileheight: 16, columns: 2, tilecount: 4, image: 'world.png', imagewidth: 32, imageheight: 32 })
    expect(parseTiled(enc.encode(tsj), 'tsj')?.kind).toBe('tileset')
  })

  it('marks non-Tiled JSON as notApplicable', async () => {
    const bytes = enc.encode('{"hello": "world"}')
    const res = await tiledAnalyzer.analyze({
      file: { id: 2, ext: 'tmj', size: bytes.length, relPath: 'misc/data.tmj', name: 'data.tmj' } as unknown as FileDoc,
      access: { readBytes: async () => bytes, resolveSibling: async () => null } as unknown as FileAccess,
    })
    expect(res.notApplicable).toBe(true)
  })

  it('keeps ../ relative tileset refs and skips empty group stubs', () => {
    const tmj = JSON.stringify({
      type: 'map',
      width: 2,
      height: 2,
      tilewidth: 16,
      tileheight: 16,
      tilesets: [{ firstgid: 1, source: '../tilesets/world.tsj' }],
      layers: [
        {
          id: 1,
          name: 'Folder',
          type: 'group',
          visible: false,
          opacity: 0.5,
          layers: [{ id: 2, name: 'Ground', type: 'tilelayer', width: 2, height: 2, visible: true, opacity: 1, data: [1, 1, 1, 1] }],
        },
      ],
    })
    const parsed = parseTiled(enc.encode(tmj), 'tmj')
    expect(parsed?.tilesets[0]?.source).toBe('../tilesets/world.tsj')
    expect(parsed?.layers).toHaveLength(1)
    expect(parsed?.layers[0]?.name).toBe('Ground')
    expect(parsed?.layers[0]?.visible).toBe(false)
    expect(parsed?.layers[0]?.opacity).toBeCloseTo(0.5)
  })
})
