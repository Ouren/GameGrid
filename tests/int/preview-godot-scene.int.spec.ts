import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { parseGodotText } from '@/engine/godot/parse'
import { extractGodotScene3d } from '@/engine/godot/scene3d'
import { getPreviewSource } from '@/preview'

interface FakeFile {
  id: number
  name: string
  relPath?: string
  ext: string
  class: 'asset' | 'code' | 'engine-binary'
  status: 'present' | 'missing'
  size?: number
}

function fake(files: FakeFile[], meta: { fileRecordId: string; analyzer: string; data: Record<string, unknown> | null; error?: string | null }[]): Payload {
  const byId = new Map(files.map((f) => [String(f.id), f]))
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
        if (args.where?.id?.in) {
          return { docs: args.where.id.in.map((id) => byId.get(String(id))).filter(Boolean) }
        }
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

const f = (id: number, name: string, over: Partial<FakeFile> = {}): FakeFile => ({
  id,
  name,
  ext: name.split('.').pop()!,
  class: 'asset',
  status: 'present',
  ...over,
})

describe('getPreviewSource for Godot 3D scene composition', () => {
  it('resolves instanced models, primitive meshes, inline/external PBR materials + textures, and lights', async () => {
    const sceneText = `[gd_scene load_steps=5 format=3]
[ext_resource type="PackedScene" path="res://crate.glb" id="1_glb"]
[ext_resource type="Texture2D" path="res://brick.png" id="2_tex"]
[ext_resource type="Material" path="res://gold.tres" id="3_mat"]
[ext_resource type="Texture2D" path="res://gold_albedo.png" id="4_gtex"]

[sub_resource type="StandardMaterial3D" id="mat_inline"]
albedo_texture = ExtResource("2_tex")

[sub_resource type="BoxMesh" id="box_floor"]
size = Vector3(6, 1, 6)
material = SubResource("mat_inline")

[node name="World" type="Node3D"]
[node name="Floor" type="MeshInstance3D" parent="."]
mesh = SubResource("box_floor")
[node name="Crate" parent="." instance=ExtResource("1_glb")]
position = Vector3(1, 0, 2)
material_override = ExtResource("3_mat")
[node name="Sun" type="DirectionalLight3D" parent="."]
light_energy = 1.4
`
    const s3d = extractGodotScene3d(parseGodotText(sceneText, { keepScene3d: true }))!
    const p = fake(
      [
        f(1, 'world.tscn'),
        f(2, 'crate.glb'),
        f(3, 'brick.png'),
        f(4, 'gold.tres'),
        f(5, 'gold_albedo.png'),
      ],
      [
        {
          fileRecordId: '1',
          analyzer: 'godot',
          data: {
            kind: 'scene',
            extResources: [
              { type: 'PackedScene', path: 'res://crate.glb', fileRecordId: 2 },
              { type: 'Texture2D', path: 'res://brick.png', fileRecordId: 3 },
              { type: 'Material', path: 'res://gold.tres', fileRecordId: 4 },
            ],
            scene3d: s3d,
          },
        },
        {
          fileRecordId: '4',
          analyzer: 'godot',
          data: {
            kind: 'resource',
            resourceType: 'StandardMaterial3D',
            extResources: [{ type: 'Texture2D', path: 'res://gold_albedo.png', fileRecordId: 5 }],
            material: {
              materialType: 'StandardMaterial3D',
              previewSupport: 'full',
              albedoColor: [1, 0.85, 0.3, 1],
              albedoTexture: { kind: 'ext', id: '1', path: 'res://gold_albedo.png' },
              metallic: 1,
              metallicSpecular: 0.5,
              metallicTextureChannel: 0,
              roughness: 0.25,
              roughnessTextureChannel: 0,
              normalEnabled: false,
              normalScale: 1,
              emissionEnabled: false,
              emissionColor: [0, 0, 0],
              emissionEnergy: 1,
              emissionOperator: 'add',
              aoEnabled: false,
              aoLightAffect: 0,
              aoTextureChannel: 0,
              clearcoatEnabled: false,
              clearcoat: 1,
              clearcoatRoughness: 0.5,
              rimEnabled: false,
              rim: 1,
              rimTint: 0.5,
              transparency: 'disabled',
              alphaScissorThreshold: 0.5,
              cullMode: 'back',
              shadingMode: 'per-pixel',
              blendMode: 'mix',
              uv1Scale: [1, 1, 1],
              uv1Offset: [0, 0, 0],
              uv1Triplanar: false,
              textureFilter: 'linear-mipmap',
              vertexColorUseAsAlbedo: false,
              unsupportedFeatures: [],
            },
          },
        },
      ],
    )

    const src = await getPreviewSource(p, 1)
    expect(src.kind).toBe('godot-scene')
    if (src.kind !== 'godot-scene') return
    expect(src.stats).toEqual({ nodeCount: 4, meshCount: 2, lightCount: 1, subSceneCount: 0 })
    expect(src.nodes[1]!.primitive).toEqual({ kind: 'box', size: [6, 1, 6] })
    expect(src.nodes[1]!.materialKey).toBe('f1:sub:mat_inline')
    expect(src.materials['f1:sub:mat_inline']!.textures.albedo?.url).toBe('/files/3/raw')
    expect(src.nodes[2]!.model).toEqual({ kind: 'mesh', url: '/files/2/raw', resolveBase: '', fileRecordId: 2 })
    expect(src.nodes[2]!.materialKey).toBe('extfile:4')
    expect(src.materials['extfile:4']!.textures.albedo?.url).toBe('/files/5/raw')
    expect(src.missingAssets).toEqual([])
  })

  it('expands instanced .tscn sub-scenes and blocks cycles cleanly', async () => {
    const mainTxt = `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://prop.tscn" id="1_p"]
[node name="Main" type="Node3D"]
[node name="PropA" parent="." instance=ExtResource("1_p")]
position = Vector3(3, 0, 0)
[node name="PropB" parent="." instance=ExtResource("1_p")]
position = Vector3(-3, 0, 0)
`
    const propTxt = `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://main.tscn" id="1_cycle"]
[sub_resource type="BoxMesh" id="b"]
[node name="Prop" type="Node3D"]
[node name="Mesh" type="MeshInstance3D" parent="."]
mesh = SubResource("b")
[node name="CycleBack" parent="." instance=ExtResource("1_cycle")]
`
    const p = fake(
      [f(10, 'main.tscn'), f(11, 'prop.tscn')],
      [
        {
          fileRecordId: '10',
          analyzer: 'godot',
          data: {
            kind: 'scene',
            extResources: [{ type: 'PackedScene', path: 'res://prop.tscn', fileRecordId: 11 }],
            scene3d: extractGodotScene3d(parseGodotText(mainTxt, { keepScene3d: true })),
          },
        },
        {
          fileRecordId: '11',
          analyzer: 'godot',
          data: {
            kind: 'scene',
            extResources: [{ type: 'PackedScene', path: 'res://main.tscn', fileRecordId: 10 }],
            scene3d: extractGodotScene3d(parseGodotText(propTxt, { keepScene3d: true })),
          },
        },
      ],
    )

    const src = await getPreviewSource(p, 10)
    expect(src.kind).toBe('godot-scene')
    if (src.kind !== 'godot-scene') return
    expect(src.stats.subSceneCount).toBe(2)
    expect(src.stats.meshCount).toBe(2) // 2 expanded BoxMesh nodes (PropA/PropB containers don't double-count)
    expect(src.missingAssets).toEqual([{ path: 'res://main.tscn', reason: 'cyclic scene instance skipped' }])
  })

  it('reports missing or excluded models and returns none when nothing 3D can resolve', async () => {
    const txt = `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://missing.glb" id="1"]
[ext_resource type="PackedScene" path="res://secret.gd" id="2"]
[node name="Root" type="Node3D"]
[node name="Gone" parent="." instance=ExtResource("1")]
[node name="Secret" parent="." instance=ExtResource("2")]
`
    const p = fake(
      [f(20, 'empty.tscn'), f(21, 'missing.glb', { status: 'missing' }), f(22, 'secret.gd', { class: 'code' })],
      [
        {
          fileRecordId: '20',
          analyzer: 'godot',
          data: {
            kind: 'scene',
            extResources: [
              { type: 'PackedScene', path: 'res://missing.glb', fileRecordId: 21 },
              { type: 'PackedScene', path: 'res://secret.gd', fileRecordId: 22 },
            ],
            scene3d: extractGodotScene3d(parseGodotText(txt, { keepScene3d: true })),
          },
        },
      ],
    )
    const src = await getPreviewSource(p, 20)
    expect(src.kind).toBe('none')
    if (src.kind === 'none') expect(src.reason).toContain('composition')
  })
})
