import { describe, expect, it } from 'vitest'

import { bbmodelAnalyzer } from '@/analysis/bbmodel'
import type { FileDoc } from '@/analysis/types'
import { BBMODEL_LIMITS, parseBbmodel } from '@/engine/mesh/bbmodel'
import { formatFactsBlock } from '@/model/facts'
import type { FileAccess } from '@/storage/fileAccess'

const enc = (obj: unknown) => new TextEncoder().encode(JSON.stringify(obj))

describe('Clean-room Blockbench (.bbmodel) parser, analyzer, and facts', () => {
  it('parses cuboids, mesh elements, nested outliner groups, embedded and external textures', async () => {
    const doc = {
      meta: { format_version: '4.10', model_format: 'free', box_uv: false },
      name: 'crate',
      resolution: { width: 32, height: 32 },
      elements: [
        {
          type: 'cube',
          uuid: 'cube-1',
          name: 'body',
          from: [0, 0, 0],
          to: [16, 16, 16],
          origin: [8, 8, 8],
          rotation: [0, 45, 0],
          faces: {
            north: { uv: [0, 0, 16, 16], texture: 0 },
            south: { uv: [0, 0, 16, 16], texture: 1 },
          },
        },
        {
          type: 'mesh',
          uuid: 'mesh-1',
          name: 'cap',
          vertices: { v0: [0, 16, 0], v1: [16, 16, 0], v2: [16, 16, 16] },
          faces: { f0: { vertices: ['v0', 'v1', 'v2'], texture: 0 } },
        },
      ],
      outliner: [
        {
          uuid: 'grp-1',
          name: 'root_group',
          origin: [8, 0, 8],
          rotation: [0, 0, 0],
          children: ['cube-1', 'mesh-1'],
        },
      ],
      textures: [
        { name: 'embedded.png', source: 'data:image/png;base64,iVBORw0KGgo=' },
        { name: 'wood.png', relative_path: 'textures/wood.png' },
        { name: 'evil.png', relative_path: '../../secret.png' },
      ],
      animations: [{ name: 'idle' }, { name: 'open' }],
    }
    const bytes = enc(doc)
    const parsed = parseBbmodel(bytes)
    expect(parsed.scan.cubes).toBe(1)
    expect(parsed.scan.meshes).toBe(1)
    expect(parsed.scan.groups).toBe(1)
    expect(parsed.scan.embeddedTextures).toBe(1)
    expect(parsed.scan.externalTextures).toEqual(['textures/wood.png']) // traversal path dropped
    expect(parsed.scan.animations).toBe(2)
    expect(parsed.scan.bounds).toEqual({ min: [0, 0, 0], max: [16, 16, 16] })

    const res = await bbmodelAnalyzer.analyze({
      file: { id: 2, name: 'crate.bbmodel', relPath: 'models/crate.bbmodel', ext: 'bbmodel', size: bytes.length, sourceId: 's1' } as unknown as FileDoc,
      access: {
        readBytes: async () => bytes,
        resolveSibling: async (_id: string | number, ref: string) =>
          ref === 'textures/wood.png' ? { id: 9, relPath: 'models/textures/wood.png', name: 'wood.png' } : null,
      } as unknown as FileAccess,
    })
    expect(res.tags).toEqual(expect.arrayContaining(['bbmodel', 'voxel', 'textured', 'animated']))
    expect(res.references).toEqual([{ kind: 'texture', targetPath: 'models/textures/wood.png' }])

    const facts = formatFactsBlock('bbmodel', res.metadata)
    expect(facts?.title).toBe('Blockbench model')
    expect(facts?.rows.find((r) => r.label === 'Elements')?.value).toBe('2 (1 cubes, 1 meshes)')
    expect(facts?.list?.items).toEqual(['idle', 'open'])
  })

  it('rejects excessive outliner nesting depth', () => {
    let node: unknown = 'cube-1'
    for (let i = 0; i <= BBMODEL_LIMITS.maxDepth + 2; i++) {
      node = { uuid: `g-${i}`, name: `g-${i}`, children: [node] }
    }
    const bytes = enc({ meta: { model_format: 'free' }, elements: [], outliner: [node] })
    expect(() => parseBbmodel(bytes)).toThrow(/depth cap/i)
  })

  it('rejects invalid JSON or unrelated JSON objects', () => {
    expect(() => parseBbmodel(new TextEncoder().encode('{bad'))).toThrow(/JSON/i)
    expect(() => parseBbmodel(enc({ hello: 'world' }))).toThrow(/bbmodel/i)
  })

  it('preserves dense texture indices across null/sparse entries', () => {
    const pngUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const parsed = parseBbmodel(
      enc({
        meta: { model_format: 'free' },
        textures: [null, { name: 'second.png', source: pngUri }],
        elements: [],
      }),
    )
    expect(parsed.textures).toHaveLength(2)
    expect(parsed.textures[0]?.index).toBe(0)
    expect(parsed.textures[1]?.index).toBe(1)
    expect(parsed.textures[1]?.name).toBe('second.png')
  })
})
