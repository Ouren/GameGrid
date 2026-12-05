/**
 * Unit tests for Godot SpriteFrames real animation order, playback speed, loop flag, frame
 * durations, and AtlasTexture crop regions (parser -> analyzer -> getPreviewSource).
 */
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { godotAnalyzer } from '@/analysis/godot'
import type { FileDoc } from '@/analysis/types'
import { parseGodotText } from '@/engine/godot/parse'
import { extractGodotSpriteFrames } from '@/engine/godot/spriteFrames'
import { getPreviewSource } from '@/preview'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

const SPRITE_FRAMES_TRES = `[gd_resource type="SpriteFrames" load_steps=5 format=3]

[ext_resource type="Texture2D" path="res://f_a.png" id="1_a"]
[ext_resource type="Texture2D" path="res://f_b.png" id="2_b"]
[ext_resource type="Texture2D" path="res://sheet.png" id="3_s"]

[sub_resource type="AtlasTexture" id="Atlas_1"]
atlas = ExtResource("3_s")
region = Rect2(0, 0, 16, 16)

[sub_resource type="AtlasTexture" id="Atlas_2"]
atlas = ExtResource("3_s")
region = Rect2(16, 0, 16, 16)

[resource]
animations = [{
"frames": [{
"duration": 1.0,
"texture": ExtResource("2_b")
}, {
"duration": 2.5,
"texture": ExtResource("1_a")
}, {
"duration": 1.0,
"texture": ExtResource("2_b")
}],
"loop": true,
"name": &"walk",
"speed": 12.0
}, {
"frames": [{
"duration": 1.0,
"texture": SubResource("Atlas_1")
}, {
"duration": 1.0,
"texture": SubResource("Atlas_2")
}],
"loop": false,
"name": &"atlas_jump",
"speed": 8.0
}]
`

function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const access = {
    readBytes: vi.fn(async (id: string | number) => {
      const p = [...ids].find(([, v]) => v === id)![0]
      return new TextEncoder().encode(files[p])
    }),
    resolveSibling: async (id: string | number, ref: string) => {
      const base = [...ids].find(([, v]) => v === id)![0]
      const rel = resolveRef(base, ref)
      return ids.has(rel) ? docOf(rel) : null
    },
  } as unknown as FileAccess
  return { access, docOf, ids }
}

describe('Godot SpriteFrames real order, speed, and AtlasTexture support', () => {
  it('extracts animations with true frame order, durations, speed, loop, and AtlasTexture regions', () => {
    const doc = parseGodotText(SPRITE_FRAMES_TRES)
    const anims = extractGodotSpriteFrames(doc)
    expect(anims).toEqual([
      {
        name: 'walk',
        speed: 12,
        loop: true,
        frames: [
          { extId: '2_b', duration: 1 },
          { extId: '1_a', duration: 2.5 },
          { extId: '2_b', duration: 1 },
        ],
      },
      {
        name: 'atlas_jump',
        speed: 8,
        loop: false,
        frames: [
          { extId: '3_s', duration: 1, region: { x: 0, y: 0, w: 16, h: 16 } },
          { extId: '3_s', duration: 1, region: { x: 16, y: 0, w: 16, h: 16 } },
        ],
      },
    ])
  })

  it('stores resolved SpriteFrames metadata in godotAnalyzer and feeds real fps/order/animations into getPreviewSource', async () => {
    const files = {
      'p/project.godot': 'config_version=5\n',
      'p/hero.tres': SPRITE_FRAMES_TRES,
      'p/f_a.png': 'PNG',
      'p/f_b.png': 'PNG',
      'p/sheet.png': 'PNG',
    }
    const { access, docOf, ids } = fakeAccess(files)
    const analyzed = await godotAnalyzer.analyze({ file: docOf('p/hero.tres'), access })
    expect(analyzed.metadata.spriteFrames).toEqual([
      {
        name: 'walk',
        speed: 12,
        loop: true,
        frames: [
          { fileRecordId: ids.get('p/f_b.png') },
          { fileRecordId: ids.get('p/f_a.png'), duration: 2.5 },
          { fileRecordId: ids.get('p/f_b.png') },
        ],
      },
      {
        name: 'atlas_jump',
        speed: 8,
        loop: false,
        frames: [
          { fileRecordId: ids.get('p/sheet.png'), region: { x: 0, y: 0, w: 16, h: 16 } },
          { fileRecordId: ids.get('p/sheet.png'), region: { x: 16, y: 0, w: 16, h: 16 } },
        ],
      },
    ])

    const fileRows = [...ids].map(([relPath, id]) => ({
      id,
      name: relPath.split('/').pop()!,
      ext: relPath.split('.').pop()!,
      class: 'asset',
      status: 'present',
    }))
    const heroId = ids.get('p/hero.tres')!
    const fakePayload = {
      async find(args: { collection: string; where: Record<string, unknown> }) {
        if (args.collection === 'files') {
          const eq = (args.where.id as { equals?: unknown } | undefined)?.equals
          return { docs: fileRows.filter((f) => String(f.id) === String(eq)) }
        }
        return { docs: [{ fileRecordId: String(heroId), analyzer: 'godot', data: analyzed.metadata }] }
      },
    } as unknown as Payload

    const src = await getPreviewSource(fakePayload, heroId)
    const fa = `/files/${ids.get('p/f_a.png')}/raw`
    const fb = `/files/${ids.get('p/f_b.png')}/raw`
    const sh = `/files/${ids.get('p/sheet.png')}/raw`
    expect(src).toEqual({
      kind: 'sprite',
      frames: [fb, fa, fb],
      fps: 12,
      playback: 'loop',
      frameDurations: [1, 2.5, 1],
      animations: [
        { name: 'walk', frames: [fb, fa, fb], fps: 12, playback: 'loop', frameDurations: [1, 2.5, 1] },
        {
          name: 'atlas_jump',
          frames: [sh, sh],
          fps: 8,
          playback: 'once',
          frameRegions: [
            { x: 0, y: 0, w: 16, h: 16 },
            { x: 16, y: 0, w: 16, h: 16 },
          ],
        },
      ],
    })
  })
})
