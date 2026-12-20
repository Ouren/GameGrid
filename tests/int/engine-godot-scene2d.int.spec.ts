import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { godotAnalyzer } from '@/analysis/godot'
import type { FileDoc } from '@/analysis/types'
import { godotFacts } from '@/components/app/godotFactsView'
import { parseGodotText } from '@/engine/godot/parse'
import { decodeTileMapDataBytes, extractGodotScene2d, MAX_SCENE2D_NODES } from '@/engine/godot/scene2d'
import { getPreviewSource } from '@/preview'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

const SECRET = 'GG_SECRET_GDSCRIPT_2D_7f1a'

function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const access = {
    readBytes: vi.fn(async (id: string | number) => {
      const p = [...ids].find(([, v]) => v === id)![0]
      return new TextEncoder().encode(files[p])
    }),
    openRead: vi.fn(),
    resolveSibling: async (id: string | number, ref: string) => {
      const base = [...ids].find(([, v]) => v === id)![0]
      const rel = resolveRef(base, ref)
      return ids.has(rel) ? docOf(rel) : null
    },
  } as unknown as FileAccess
  return { access, docOf }
}

interface FakeFile {
  id: number
  name: string
  relPath?: string
  ext: string
  class: 'asset' | 'code' | 'engine-binary'
  status: 'present' | 'missing'
}

function fakePayload(
  files: FakeFile[],
  meta: { fileRecordId: string; analyzer: string; data: Record<string, unknown> }[],
): Payload {
  return {
    async find(args: {
      collection: string
      where?: {
        id?: { equals?: unknown; in?: unknown[] }
        fileRecordId?: { equals?: unknown }
        analyzer?: { equals?: unknown }
        and?: { fileRecordId?: { equals?: unknown }; analyzer?: { equals?: unknown } }[]
      }
    }) {
      if (args.collection === 'files') {
        if (args.where?.id?.in) return { docs: files.filter((f) => args.where!.id!.in!.map(String).includes(String(f.id))) }
        return { docs: files.filter((f) => f.id === args.where?.id?.equals) }
      }
      if (args.collection === 'file-metadata') {
        const clauses = args.where?.and ?? (args.where ? [args.where] : [])
        const fileRecordId = clauses.find((c) => c.fileRecordId)?.fileRecordId?.equals
        const analyzer = clauses.find((c) => c.analyzer)?.analyzer?.equals
        return {
          docs: meta.filter(
            (m) =>
              (fileRecordId === undefined || String(m.fileRecordId) === String(fileRecordId)) &&
              (analyzer === undefined || m.analyzer === analyzer),
          ),
        }
      }
      return { docs: [] }
    },
  } as unknown as Payload
}

function encodeTileMapData(cells: [number, number, number, number, number][]): number[] {
  const buf = new ArrayBuffer(2 + cells.length * 12)
  const view = new DataView(buf)
  view.setUint16(0, 0, true)
  cells.forEach(([x, y, src, ax, ay], i) => {
    const off = 2 + i * 12
    view.setInt16(off, x, true)
    view.setInt16(off + 2, y, true)
    view.setUint16(off + 4, src, true)
    view.setUint16(off + 6, ax, true)
    view.setUint16(off + 8, ay, true)
    view.setUint16(off + 10, 0, true)
  })
  return [...new Uint8Array(buf)]
}

describe('extractGodotScene2d & godotScene2dSource', () => {
  it('extracts 2D sprites, AtlasTexture, AnimatedSprite2D, Polygon2D, Line2D, Camera2D, CollisionShape2D, and skips embedded GDScript', async () => {
    const src = `[gd_scene format=3]
[ext_resource type="Texture2D" path="res://sprites/hero.png" id="1_hero"]
[ext_resource type="SpriteFrames" path="res://sprites/coin.tres" id="2_sf"]

[sub_resource type="AtlasTexture" id="atlas_1"]
atlas = ExtResource("1_hero")
region = Rect2(16, 0, 32, 32)

[sub_resource type="RectangleShape2D" id="rect_1"]
size = Vector2(24, 48)

[sub_resource type="GDScript" id="secret_gd"]
script/source = "const SECRET = '${SECRET}'\n"

[node name="Player" type="CharacterBody2D"]
position = Vector2(100, 200)

[node name="Body" type="Sprite2D" parent="."]
texture = SubResource("atlas_1")
hframes = 2
flip_h = true

[node name="Coin" type="AnimatedSprite2D" parent="."]
sprite_frames = ExtResource("2_sf")
animation = &"spin"
frame = 1

[node name="Cape" type="Polygon2D" parent="."]
color = Color(0.8, 0.1, 0.2, 1)
polygon = PackedVector2Array(0, 0, 12, 0, 6, 20)

[node name="Trail" type="Line2D" parent="."]
width = 4.0
points = PackedVector2Array(0, 0, -20, 10, -40, 5)
default_color = Color(1, 1, 0, 0.8)

[node name="Hitbox" type="CollisionShape2D" parent="."]
shape = SubResource("rect_1")

[node name="Cam" type="Camera2D" parent="."]
zoom = Vector2(2, 2)
`
    const doc = parseGodotText(src, { keepScene3d: true })
    expect(doc.embeddedCodeSkipped).toBe(1)
    const s2d = extractGodotScene2d(doc)!
    expect(s2d).not.toBeNull()
    expect(s2d.sceneKind).toBe('2d')
    expect(JSON.stringify(s2d)).not.toContain(SECRET)
    expect(s2d.nodes.find((n) => n.name === 'Body')?.sprite?.tex).toEqual({
      kind: 'ext',
      id: '1_hero',
      path: 'res://sprites/hero.png',
      region: { x: 16, y: 0, w: 32, h: 32 },
    })
    expect(s2d.nodes.find((n) => n.name === 'Coin')?.sprite?.tex).toEqual({
      kind: 'spriteframes',
      id: '2_sf',
      path: 'res://sprites/coin.tres',
      animation: 'spin',
      frame: 1,
    })
    expect(s2d.nodes.find((n) => n.name === 'Cape')?.polygon?.points).toEqual([[0, 0], [12, 0], [6, 20]])
    expect(s2d.nodes.find((n) => n.name === 'Trail')?.line?.width).toBe(4)
    expect(s2d.nodes.find((n) => n.name === 'Hitbox')?.collider).toEqual({ kind: 'rect', size: [24, 48] })
    expect(s2d.nodes.find((n) => n.name === 'Cam')?.camera).toEqual({ zoom: [2, 2] })

    const { access, docOf } = fakeAccess({
      'project.godot': '',
      'scenes/player.tscn': src,
      'sprites/hero.png': 'png',
      'sprites/coin.tres': '[gd_resource type="SpriteFrames" format=3]\n',
    })
    const res = await godotAnalyzer.analyze({ file: docOf('scenes/player.tscn'), access })
    expect(res.tags).toContain('godot-2d')
    expect(res.tags).toContain('has-sprite')
    expect(res.tags).toContain('has-collider')
    expect(JSON.stringify(res.metadata)).not.toContain(SECRET)
    const facts = godotFacts('godot', res.metadata)
    expect(facts?.rows.find((r) => r.label === '2D composition')?.value).toContain('2 sprites')
  })

  it('extracts UI Control scenes with anchors, offsets, StyleBoxFlat fills, labels, and buttons', async () => {
    const uiSrc = `[gd_scene format=3]
[sub_resource type="StyleBoxFlat" id="sb_1"]
bg_color = Color(0.15, 0.2, 0.3, 0.9)

[node name="HUD" type="Control"]
anchor_right = 1.0
anchor_bottom = 1.0

[node name="Bg" type="ColorRect" parent="."]
color = Color(0, 0, 0, 0.4)
offset_right = 300.0
offset_bottom = 120.0

[node name="Card" type="Panel" parent="."]
offset_left = 20.0
offset_top = 20.0
offset_right = 260.0
offset_bottom = 100.0
theme_override_styles/panel = SubResource("sb_1")

[node name="Title" type="Label" parent="Card"]
text = "Score: 100"

[node name="Play" type="Button" parent="Card"]
text = "Start"
`
    const s2d = extractGodotScene2d(parseGodotText(uiSrc, { keepScene3d: true }))!
    expect(s2d.sceneKind).toBe('ui')
    expect(s2d.nodes.find((n) => n.name === 'Card')?.control?.color).toEqual([0.15, 0.2, 0.3, 0.9])
    expect(s2d.nodes.find((n) => n.name === 'Title')?.control).toMatchObject({ kind: 'label', text: 'Score: 100' })
    expect(s2d.nodes.find((n) => n.name === 'Play')?.control).toMatchObject({ kind: 'button', text: 'Start' })

    const { access, docOf } = fakeAccess({ 'project.godot': '', 'ui/hud.tscn': uiSrc })
    const res = await godotAnalyzer.analyze({ file: docOf('ui/hud.tscn'), access })
    expect(res.tags).toContain('godot-ui')
    expect(godotFacts('godot', res.metadata)?.rows.some((r) => r.label === 'UI layout')).toBe(true)
  })

  it('decodes Godot 4.3+ TileMapLayer tile_map_data (numeric & base64) and resolves external TileSet .tres in getPreviewSource', async () => {
    const sampleCells: [number, number, number, number, number][] = [
      [0, 0, 0, 1, 2],
      [-3, 4, 0, 0, 1],
    ]
    const bytes = encodeTileMapData(sampleCells)
    expect(decodeTileMapDataBytes(bytes)).toEqual(sampleCells)

    const b64 = Buffer.from(bytes).toString('base64')
    const levelSrc = `[gd_scene format=3]
[ext_resource type="TileSet" path="res://tiles/world.tres" id="1_ts"]
[node name="Level" type="Node2D"]
[node name="Ground" type="TileMapLayer" parent="."]
tile_set = ExtResource("1_ts")
tile_map_data = PackedByteArray("${b64}")
`
    const tileSetSrc = `[gd_resource type="TileSet" format=3]
[ext_resource type="Texture2D" path="res://tiles/atlas.png" id="1_a"]
[sub_resource type="TileSetAtlasSource" id="src_0"]
texture = ExtResource("1_a")
texture_region_size = Vector2i(32, 32)
[resource]
tile_size = Vector2i(32, 32)
sources/0 = SubResource("src_0")
`
    const { access, docOf } = fakeAccess({
      'project.godot': '',
      'levels/level.tscn': levelSrc,
      'tiles/world.tres': tileSetSrc,
      'tiles/atlas.png': 'png',
    })
    const levelAnalysis = await godotAnalyzer.analyze({ file: docOf('levels/level.tscn'), access })
    const tsAnalysis = await godotAnalyzer.analyze({ file: docOf('tiles/world.tres'), access })
    expect(levelAnalysis.tags).toContain('has-tilemap')
    expect(tsAnalysis.tags).toContain('has-tilemap')
    expect(tsAnalysis.metadata.tileSet).toMatchObject({ tileSize: [32, 32] })

    const p = fakePayload(
      [
        { id: 2, name: 'level.tscn', ext: 'tscn', class: 'asset', status: 'present' },
        { id: 3, name: 'world.tres', ext: 'tres', class: 'asset', status: 'present' },
        { id: 4, name: 'atlas.png', ext: 'png', class: 'asset', status: 'present' },
      ],
      [
        { fileRecordId: '2', analyzer: 'godot', data: levelAnalysis.metadata },
        { fileRecordId: '3', analyzer: 'godot', data: tsAnalysis.metadata },
      ],
    )
    const preview = await getPreviewSource(p, 2)
    expect(preview.kind).toBe('godot-scene-2d')
    if (preview.kind !== 'godot-scene-2d') return
    expect(preview.sceneKind).toBe('tilemap')
    expect(preview.stats.tileCount).toBe(2)
    expect(preview.nodes[1]?.tileMap?.sources[0]?.url).toBe('/files/4/raw')
    expect(preview.nodes[1]?.tileMap?.cells).toEqual(sampleCells)
  })

  it('expands nested 2D sub-scenes, blocks cycles, ignores pure 3D scenes, and caps oversized scenes', async () => {
    const pure3d = parseGodotText(`[gd_scene format=3]\n[node name="Root" type="Node3D"]\n[node name="Cam" type="Camera3D" parent="."]\n`, { keepScene3d: true })
    expect(extractGodotScene2d(pure3d)).toBeNull()

    const lines = ['[gd_scene format=3]', '[node name="Root" type="Node2D"]']
    for (let i = 0; i < MAX_SCENE2D_NODES + 20; i++) {
      lines.push(`[node name="S${i}" type="Sprite2D" parent="."]`)
    }
    const big = extractGodotScene2d(parseGodotText(lines.join('\n'), { keepScene3d: true }))!
    expect(big.nodes).toHaveLength(MAX_SCENE2D_NODES)
    expect(big.truncated).toBe(true)

    const rootTxt = `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://sub.tscn" id="1_s"]
[node name="Main" type="Node2D"]
[node name="Sub" parent="." instance=ExtResource("1_s")]
`
    const subTxt = `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://main.tscn" id="1_m"]
[node name="Sub" type="Node2D"]
[node name="Cycle" parent="." instance=ExtResource("1_m")]
[node name="Dot" type="Sprite2D" parent="."]
`
    const p = fakePayload(
      [
        { id: 10, name: 'main.tscn', ext: 'tscn', class: 'asset', status: 'present' },
        { id: 11, name: 'sub.tscn', ext: 'tscn', class: 'asset', status: 'present' },
      ],
      [
        {
          fileRecordId: '10',
          analyzer: 'godot',
          data: {
            kind: 'scene',
            extResources: [{ type: 'PackedScene', path: 'res://sub.tscn', fileRecordId: 11 }],
            scene2d: extractGodotScene2d(parseGodotText(rootTxt, { keepScene3d: true })),
          },
        },
        {
          fileRecordId: '11',
          analyzer: 'godot',
          data: {
            kind: 'scene',
            extResources: [{ type: 'PackedScene', path: 'res://main.tscn', fileRecordId: 10 }],
            scene2d: extractGodotScene2d(parseGodotText(subTxt, { keepScene3d: true })),
          },
        },
      ],
    )
    const src = await getPreviewSource(p, 10)
    expect(src.kind).toBe('godot-scene-2d')
    if (src.kind !== 'godot-scene-2d') return
    expect(src.stats.subSceneCount).toBe(1)
    expect(src.stats.spriteCount).toBe(1)
    expect(src.missingAssets).toEqual([{ path: 'res://main.tscn', reason: 'cyclic scene instance skipped' }])
  })

  it('decodes base64 TileMapLayer with more than 511 cells (520 tiles)', () => {
    const cells: [number, number, number, number, number][] = Array.from({ length: 520 }, (_, i) => [i % 40, Math.floor(i / 40), 0, 0, 0])
    const b64 = Buffer.from(encodeTileMapData(cells)).toString('base64')
    const levelSrc = `[gd_scene format=3]
[node name="Level" type="Node2D"]
[node name="Ground" type="TileMapLayer" parent="."]
tile_map_data = PackedByteArray("${b64}")
`
    const s2d = extractGodotScene2d(parseGodotText(levelSrc, { keepScene: true }))!
    const tm = s2d.nodes.find((n) => n.name === 'Ground')?.tileMap
    expect(tm?.cells).toHaveLength(520)
  })
})
