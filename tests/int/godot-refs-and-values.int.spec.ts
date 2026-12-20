import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { extractGodotMaterial } from '@/engine/godot/material'
import { parseGodotText } from '@/engine/godot/parse'
import {
  color4,
  ctorArgs,
  indexExtResources,
  indexSubResources,
  pruneSceneAncestors,
  rectRegion,
  refOf,
} from '@/engine/godot/values'
import { createGodotRefResolver, godotTextureUrl, isPreviewableGodotTexture } from '@/preview/godotRefs'
import { sceneExtOf } from '@/preview/scene3d'

describe('src/engine/godot/values.ts & keepScene option', () => {
  it('reads constructors, refs, colors, regions, indexes duplicate-safely, and prunes ancestors', () => {
    expect(ctorArgs({ ctor: 'Vector2', args: [3, 4] }, 'Vector2')).toEqual([3, 4])
    expect(ctorArgs({ ctor: 'Vector2', args: [3, NaN] }, 'Vector2')).toBeNull()
    expect(refOf({ ref: 'ext', id: '1_a' })).toEqual({ ref: 'ext', id: '1_a' })
    expect(refOf({ ref: 'ext', id: '' })).toBeNull()
    expect(color4({ ctor: 'Color', args: [1.5, -0.5, 0.25] })).toEqual([1, 0, 0.25, 1])
    expect(rectRegion({ ctor: 'Rect2i', args: [8, 16, 32, 64] })).toEqual({ x: 8, y: 16, w: 32, h: 64 })
    expect(rectRegion({ ctor: 'Rect2', args: [-1, 0, 32, 32] })).toBeUndefined()

    const extMap = indexExtResources([
      { id: 'dup', type: 'Texture2D', path: 'res://a.png' },
      { id: 'dup', type: 'Texture2D', path: 'res://b.png' },
      { id: 'ok', type: 'Texture2D', path: 'res://c.png' },
    ])
    expect(extMap.has('dup')).toBe(false)
    expect(extMap.get('ok')?.path).toBe('res://c.png')

    const subMap = indexSubResources([
      { id: 's1', type: 'BoxMesh' },
      { id: 's1', type: 'SphereMesh' },
    ])
    expect(subMap.get('s1')?.type).toBe('BoxMesh')

    const pruned = pruneSceneAncestors(4, (i) => i === 2, [-1, 0, 1, 0], 10)
    expect(pruned.keptRaw).toEqual([0, 1, 2])
    expect(pruned.compactIdx.get(2)).toBe(2)
    expect(pruned.truncated).toBe(false)
  })

  it('accepts both keepScene and deprecated keepScene3d alias in parseGodotText', () => {
    const src = `[gd_scene format=3]\n[node name="Root" type="Node2D"]\nposition = Vector2(10, 20)\n`
    expect(parseGodotText(src).nodes[0]?.props).toBeUndefined()
    expect(parseGodotText(src, { keepScene: true }).nodes[0]?.props?.position).toEqual({ ctor: 'Vector2', args: [10, 20] })
    expect(parseGodotText(src, { keepScene3d: true }).nodes[0]?.props?.position).toEqual({ ctor: 'Vector2', args: [10, 20] })
  })
})

describe('createGodotRefResolver', () => {
  it('caches file lookups, maps decoded texture URLs, and resolves SpriteFrames frames with regions', async () => {
    const files = new Map([
      ['10', { id: 10, name: 'hero.tga', ext: 'tga', class: 'asset', status: 'present' }],
      ['20', { id: 20, name: 'coin.tres', ext: 'tres', class: 'asset', status: 'present' }],
      ['30', { id: 30, name: 'sheet.png', ext: 'png', class: 'asset', status: 'present' }],
    ])
    const find = vi.fn(async (args: { collection: string; where?: Record<string, unknown> }) => {
      if (args.collection === 'files') {
        const idEq = (args.where?.id as { equals?: unknown } | undefined)?.equals
        const doc = files.get(String(idEq))
        return { docs: doc ? [doc] : [] }
      }
      if (args.collection === 'file-metadata') {
        return {
          docs: [
            {
              data: {
                resourceType: 'SpriteFrames',
                spriteFrames: [
                  {
                    name: 'spin',
                    frames: [{ fileRecordId: 30, region: { x: 0, y: 0, w: 16, h: 16 } }],
                  },
                ],
              },
            },
          ],
        }
      }
      return { docs: [] }
    })
    const payload = { find } as unknown as Payload
    const resolver = createGodotRefResolver(payload)
    const ext = [
      { path: 'res://hero.tga', fileRecordId: 10 },
      { path: 'res://coin.tres', fileRecordId: 20 },
    ]

    expect(godotTextureUrl({ id: 10, name: 'hero.tga', ext: 'tga' })).toBe('/files/10/image')
    expect(godotTextureUrl({ id: 30, name: 'sheet.png', ext: 'png' })).toBe('/files/30/raw')
    expect(isPreviewableGodotTexture('tga')).toBe(true)
    expect(isPreviewableGodotTexture('hdr', false)).toBe(false)
    expect(isPreviewableGodotTexture('hdr', true)).toBe(true)

    const t1 = await resolver.resolveTextureRef(1, ext, { path: 'res://hero.tga' })
    const t2 = await resolver.resolveTextureRef(1, ext, { path: 'res://hero.tga' })
    expect(t1).toMatchObject({ url: '/files/10/image' })
    expect(t2).toMatchObject({ url: '/files/10/image' })
    // Cached: only 1 files query for hero.tga.
    expect(find.mock.calls.filter((c) => c[0].collection === 'files')).toHaveLength(1)

    const sf = await resolver.resolveSpriteFramesFrame(1, ext, { path: 'res://coin.tres', animation: 'spin', frame: 0 })
    expect(sf).toEqual({ url: '/files/30/raw', region: { x: 0, y: 0, w: 16, h: 16 } })
  })

  it('recovers from invalid PackedByteArray base64 without crashing and preserves HDR emission colors', () => {
    const src = `[gd_scene format=3]
[node name="TM" type="TileMapLayer"]
tile_map_data = PackedByteArray("not!valid@b64")
z_index = 5
`
    const parsed = parseGodotText(src, { keepScene: true })
    expect(parsed.nodes[0]?.props?.tile_map_data).toEqual({ opaque: 'PackedByteArray' })
    expect(parsed.nodes[0]?.props?.z_index).toBe(5)

    const mat = extractGodotMaterial(
      parseGodotText(
        `[gd_resource type="StandardMaterial3D" format=3]\n[resource]\nemission_enabled = true\nemission = Color(3.0, 1.5, 0.2, 1)\n`,
      ),
    )
    expect(mat?.materialType === 'StandardMaterial3D' ? mat.emissionColor : null).toEqual([3, 1.5, 0.2])
  })

  it('falls back to uid:// when fileRecordId is stale, guards NaN frame, protects getUidMap cache, and handles sceneExtOf edge cases', async () => {
    expect(sceneExtOf({ name: 'glb', ext: null })).toBe('')
    expect(sceneExtOf({ name: 'a.glb', ext: '' })).toBe('glb')

    const files = new Map([
      ['10', { id: 10, name: 'old.png', ext: 'png', class: 'asset', status: 'missing' }],
      ['20', { id: 20, name: 'new.png', ext: 'png', class: 'asset', status: 'present' }],
      ['30', { id: 30, name: 'coin.tres', ext: 'tres', class: 'asset', status: 'present' }],
      ['40', { id: 40, name: 'sheet.png', ext: 'png', class: 'asset', status: 'present' }],
    ])
    const find = vi.fn(async (args: { collection: string; where?: Record<string, unknown> }) => {
      if (args.collection === 'files') {
        const idEq = (args.where?.id as { equals?: unknown } | undefined)?.equals
        const idIn = (args.where?.id as { in?: unknown[] } | undefined)?.in
        if (idIn) return { docs: idIn.map((id) => files.get(String(id))).filter(Boolean) }
        const doc = files.get(String(idEq))
        return { docs: doc ? [doc] : [] }
      }
      if (args.collection === 'file-references') {
        return {
          docs: [
            {
              kind: 'texture',
              targetKey: 'uid://u1',
              targetPath: 'new.png',
              targetFileId: '20',
            },
          ],
        }
      }
      if (args.collection === 'file-metadata') {
        return {
          docs: [
            {
              data: {
                resourceType: 'SpriteFrames',
                spriteFrames: [{ name: 'spin', frames: [{ fileRecordId: 40 }] }],
              },
            },
          ],
        }
      }
      return { docs: [] }
    })
    const resolver = createGodotRefResolver({ find } as unknown as Payload)
    const ext = [
      { path: 'res://old/a.png', uid: 'uid://u1', fileRecordId: 10 },
      { path: 'res://coin.tres', fileRecordId: 30 },
    ]

    const resolved = await resolver.resolveTextureRef(1, ext, { path: 'res://old/a.png', uid: 'uid://u1' })
    expect(resolved).toMatchObject({ url: '/files/20/raw' })

    const uidMap = await resolver.getUidMap(1)
    uidMap.clear()
    const uidMap2 = await resolver.getUidMap(1)
    expect(uidMap2.get('uid://u1')).toBe('20')

    const sf = await resolver.resolveSpriteFramesFrame(1, ext, { path: 'res://coin.tres', frame: Number.NaN })
    expect(sf).toEqual({ url: '/files/40/raw' })
  })
})
