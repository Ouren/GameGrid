import { describe, expect, it } from 'vitest'

import { ldtkAnalyzer } from '@/analysis/ldtk'
import type { FileDoc } from '@/analysis/types'
import { parseLdtk } from '@/engine/ldtk/parse'
import { formatFactsBlock } from '@/model/facts'
import type { FileAccess } from '@/storage/fileAccess'

const enc = new TextEncoder()

describe('LDtk parser, analyzer, and facts', () => {
  it('parses .ldtk project with IntGrid, tiles, entities, and refs', async () => {
    const proj = JSON.stringify({
      jsonVersion: '1.5.3',
      worldLayout: 'Free',
      defaultGridSize: 16,
      bgColor: '#222222',
      defs: {
        tilesets: [{ uid: 1, identifier: 'Tiles', relPath: 'tiles.png', pxWid: 64, pxHei: 64, tileGridSize: 16, spacing: 0, padding: 0 }],
        entities: [{ identifier: 'Hero', color: '#00ff00' }],
        layers: [{ identifier: 'Walls', intGridValues: [{ value: 1, color: '#ff5500' }] }],
        enums: [{ identifier: 'Item' }],
      },
      levels: [
        {
          identifier: 'Level_0',
          pxWid: 64,
          pxHei: 64,
          worldX: 0,
          worldY: 0,
          layerInstances: [
            {
              __identifier: 'Entities',
              __type: 'Entities',
              __cWid: 4,
              __cHei: 4,
              __gridSize: 16,
              __opacity: 1,
              visible: true,
              entityInstances: [{ __identifier: 'Hero', px: [16, 16], width: 16, height: 16 }],
            },
            {
              __identifier: 'Walls',
              __type: 'IntGrid',
              __cWid: 4,
              __cHei: 4,
              __gridSize: 16,
              __opacity: 1,
              visible: true,
              __tilesetDefUid: 1,
              intGridCsv: [1, 0, 0, 1],
              autoLayerTiles: [{ px: [0, 0], src: [0, 0], f: 0 }],
            },
          ],
        },
      ],
    })
    const bytes = enc.encode(proj)
    const parsed = parseLdtk(bytes, 'ldtk')
    expect(parsed.kind).toBe('project')
    expect(parsed.levels).toHaveLength(1)
    expect(parsed.levels[0]!.layers[1]!.intGridColors?.[1]).toBe('#ff5500')
    expect(parsed.levels[0]!.layers[0]!.entities[0]!.color).toBe('#00ff00')

    const res = await ldtkAnalyzer.analyze({
      file: { id: 1, ext: 'ldtk', size: bytes.length, relPath: 'world/game.ldtk', name: 'game.ldtk' } as unknown as FileDoc,
      access: {
        readBytes: async () => bytes,
        resolveSibling: async (_id: unknown, ref: string) => ({ relPath: `world/${ref}` }),
      } as unknown as FileAccess,
    })
    expect(res.tags).toEqual(['ldtk', 'tilemap'])
    expect(res.references).toEqual([{ kind: 'texture', targetPath: 'world/tiles.png' }])
    const facts = formatFactsBlock('ldtk', res.metadata)
    expect(facts?.testId).toBe('ldtk-facts')
    expect(facts?.list?.items).toEqual(['Level_0'])
  })

  it('parses standalone .ldtkl level files', () => {
    const lvl = JSON.stringify({
      identifier: 'ExtLevel',
      pxWid: 128,
      pxHei: 64,
      worldX: 64,
      worldY: 0,
      layerInstances: [],
    })
    const parsed = parseLdtk(enc.encode(lvl), 'ldtkl')
    expect(parsed.kind).toBe('level')
    expect(parsed.levels[0]!.identifier).toBe('ExtLevel')
  })
})
