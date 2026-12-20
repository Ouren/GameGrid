import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { godotAnalyzer } from '@/analysis/godot'
import type { FileDoc } from '@/analysis/types'
import { applySceneNodeTransform, buildScene3d, makePrimitiveGeometry } from '@/components/preview/scene3d/buildScene3d'
import { parseGodotText } from '@/engine/godot/parse'
import { extractGodotScene3d, MAX_SCENE_NODES } from '@/engine/godot/scene3d'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

const SECRET = 'GG_SECRET_GDSCRIPT_SCENE_9e4b'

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

const RICH_SCENE = `[gd_scene load_steps=6 format=3 uid="uid://richscene"]

[ext_resource type="PackedScene" uid="uid://crate" path="res://models/crate.glb" id="1_glb"]
[ext_resource type="Material" path="res://mats/brick.tres" id="2_mat"]
[ext_resource type="Texture2D" path="res://textures/wood.png" id="3_tex"]
[ext_resource type="Script" path="res://scripts/room.gd" id="4_scr"]

[sub_resource type="StandardMaterial3D" id="StandardMaterial3D_inline"]
albedo_color = Color(0.2, 0.6, 0.9, 1)
albedo_texture = ExtResource("3_tex")
metallic = 0.4
roughness = 0.3

[sub_resource type="BoxMesh" id="BoxMesh_floor"]
size = Vector3(10, 0.5, 8)
material = SubResource("StandardMaterial3D_inline")

[sub_resource type="SphereMesh" id="SphereMesh_orb"]
radius = 0.75
height = 1.5

[sub_resource type="GDScript" id="GDScript_secret"]
script/source = "const SECRET = '${SECRET}'\n"

[node name="Level" type="Node3D"]
script = ExtResource("4_scr")

[node name="Floor" type="MeshInstance3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -0.25, 0)
mesh = SubResource("BoxMesh_floor")
surface_material_override/0 = ExtResource("2_mat")

[node name="Props" type="Node3D" parent="."]
position = Vector3(2, 0, -1)

[node name="Crate" parent="Props" instance=ExtResource("1_glb")]
transform = Transform3D(0, 0, 1, 0, 1, 0, -1, 0, 0, 1.5, 0.5, -2)

[node name="HiddenOrb" type="MeshInstance3D" parent="Props"]
visible = false
mesh = SubResource("SphereMesh_orb")
material_override = SubResource("StandardMaterial3D_inline")

[node name="EmptyHelper" type="Node3D" parent="Props"]

[node name="Sun" type="DirectionalLight3D" parent="."]
rotation = Vector3(-0.785, 0.5, 0)
light_color = Color(1, 0.95, 0.85, 1)
light_energy = 1.6
shadow_enabled = true

[node name="Camera" type="Camera3D" parent="."]
`

describe('extractGodotScene3d & parser allowlist', () => {
  it('extracts transforms, instances, primitives, materials, lights, prunes empty branches, and skips code', async () => {
    const doc = parseGodotText(RICH_SCENE, { keepScene3d: true })
    expect(doc.embeddedCodeSkipped).toBe(1)
    expect(JSON.stringify(doc)).not.toContain(SECRET)

    const scene = extractGodotScene3d(doc)
    expect(scene).not.toBeNull()
    expect(scene!.truncated).toBeUndefined()
    // EmptyHelper and Camera are pruned; Level and Props stay as ancestor groups.
    expect(scene!.nodes.map((n) => n.name)).toEqual(['Level', 'Floor', 'Props', 'Crate', 'HiddenOrb', 'Sun'])

    const floor = scene!.nodes[1]!
    expect(floor.parent).toBe(0)
    expect(floor.primitive).toEqual({ kind: 'box', size: [10, 0.5, 8] })
    // surface_material_override/0 wins over mesh's inline material.
    expect(floor.material).toEqual({ kind: 'ext', id: '2_mat', path: 'res://mats/brick.tres' })

    const props = scene!.nodes[2]!
    expect(props.transform).toEqual({ position: [2, 0, -1] })

    const crate = scene!.nodes[3]!
    expect(crate.parent).toBe(2)
    expect(crate.instance).toEqual({ extId: '1_glb', path: 'res://models/crate.glb', uid: 'uid://crate' })
    expect(crate.transform?.matrix).toEqual([0, 0, 1, 0, 1, 0, -1, 0, 0, 1.5, 0.5, -2])

    const orb = scene!.nodes[4]!
    expect(orb.visible).toBe(false)
    expect(orb.primitive).toEqual({ kind: 'sphere', radius: 0.75, height: 1.5 })
    expect(orb.material).toEqual({ kind: 'sub', id: 'StandardMaterial3D_inline' })
    expect(scene!.subMaterials?.['StandardMaterial3D_inline']).toMatchObject({
      materialType: 'StandardMaterial3D',
      metallic: 0.4,
      roughness: 0.3,
    })

    const sun = scene!.nodes[5]!
    expect(sun.light).toEqual({
      kind: 'directional',
      color: [1, 0.95, 0.85],
      energy: 1.6,
      shadow: true,
    })

    const { access, docOf } = fakeAccess({
      'project.godot': '',
      'levels/rich.tscn': RICH_SCENE,
      'models/crate.glb': 'glb',
      'mats/brick.tres': 'mat',
      'textures/wood.png': 'png',
    })
    const res = await godotAnalyzer.analyze({ file: docOf('levels/rich.tscn'), access })
    expect(godotAnalyzer.version).toBe(10)
    expect(res.metadata.scene3d).toEqual(scene)
    expect(JSON.stringify(res.metadata)).not.toContain(SECRET)
  })

  it('extracts all primitive mesh variants and omni/spot lights', () => {
    const src = `[gd_scene format=3]
[sub_resource type="PlaneMesh" id="p"]
size = Vector2(6, 4)
[sub_resource type="QuadMesh" id="q"]
size = Vector2(3, 2)
[sub_resource type="CylinderMesh" id="c"]
top_radius = 0.25
bottom_radius = 0.75
height = 3.0
[sub_resource type="CapsuleMesh" id="cap"]
radius = 0.4
height = 1.8
[sub_resource type="TorusMesh" id="t"]
inner_radius = 0.3
outer_radius = 0.9
[sub_resource type="PrismMesh" id="pr"]
size = Vector3(2, 1.5, 1)
[node name="Root" type="Node3D"]
[node name="Plane" type="MeshInstance3D" parent="."]
mesh = SubResource("p")
[node name="Quad" type="MeshInstance3D" parent="."]
mesh = SubResource("q")
[node name="Cyl" type="MeshInstance3D" parent="."]
mesh = SubResource("c")
[node name="Cap" type="MeshInstance3D" parent="."]
mesh = SubResource("cap")
[node name="Torus" type="MeshInstance3D" parent="."]
mesh = SubResource("t")
[node name="Prism" type="MeshInstance3D" parent="."]
mesh = SubResource("pr")
[node name="Bulb" type="OmniLight3D" parent="."]
omni_range = 12.5
light_energy = 2.5
[node name="Lamp" type="SpotLight3D" parent="."]
spot_range = 15
spot_angle = 35
`
    const s = extractGodotScene3d(parseGodotText(src, { keepScene3d: true }))!
    expect(s.nodes.find((n) => n.name === 'Plane')?.primitive).toEqual({ kind: 'plane', size: [6, 4] })
    expect(s.nodes.find((n) => n.name === 'Quad')?.primitive).toEqual({ kind: 'quad', size: [3, 2] })
    expect(s.nodes.find((n) => n.name === 'Cyl')?.primitive).toEqual({ kind: 'cylinder', topRadius: 0.25, bottomRadius: 0.75, height: 3 })
    expect(s.nodes.find((n) => n.name === 'Cap')?.primitive).toEqual({ kind: 'capsule', radius: 0.4, height: 1.8 })
    expect(s.nodes.find((n) => n.name === 'Torus')?.primitive).toEqual({ kind: 'torus', innerRadius: 0.3, outerRadius: 0.9 })
    expect(s.nodes.find((n) => n.name === 'Prism')?.primitive).toEqual({ kind: 'prism', size: [2, 1.5, 1] })
    expect(s.nodes.find((n) => n.name === 'Bulb')?.light).toMatchObject({ kind: 'omni', range: 12.5, energy: 2.5 })
    expect(s.nodes.find((n) => n.name === 'Lamp')?.light).toMatchObject({ kind: 'spot', range: 15, spotAngle: 35 })
  })

  it('returns null for pure 2D or camera/light-only scenes without 3D meshes', () => {
    const onlyCam = parseGodotText(`[gd_scene format=3]\n[node name="Root" type="Node3D"]\n[node name="Cam" type="Camera3D" parent="."]\n[node name="Sun" type="DirectionalLight3D" parent="."]\n`, { keepScene3d: true })
    expect(extractGodotScene3d(onlyCam)).toBeNull()

    const ui2d = parseGodotText(`[gd_scene format=3]\n[node name="UI" type="Control"]\n[node name="Btn" type="Button" parent="."]\n`, { keepScene3d: true })
    expect(extractGodotScene3d(ui2d)).toBeNull()

    expect(parseGodotText(RICH_SCENE).nodes[1]?.props).toBeUndefined()
  })

  it('caps scenes exceeding MAX_SCENE_NODES and marks truncated', () => {
    const lines = ['[gd_scene format=3]', '[sub_resource type="BoxMesh" id="b"]', '[node name="Root" type="Node3D"]']
    for (let i = 0; i < MAX_SCENE_NODES + 20; i++) {
      lines.push(`[node name="B${i}" type="MeshInstance3D" parent="."]`, 'mesh = SubResource("b")')
    }
    const s = extractGodotScene3d(parseGodotText(lines.join('\n'), { keepScene3d: true }))!
    expect(s.nodes).toHaveLength(MAX_SCENE_NODES)
    expect(s.truncated).toBe(true)
  })

  it('preserves inherited-scene child material overrides, multi-surface indices, and inline ShaderMaterial textures', () => {
    const src = `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://models/hero.glb" id="1_glb"]
[ext_resource type="Material" path="res://mats/body.tres" id="2_mat"]
[ext_resource type="Material" path="res://mats/eyes.tres" id="3_mat"]
[ext_resource type="Texture2D" path="res://tex/inline_albedo.png" id="4_tex"]

[sub_resource type="ShaderMaterial" id="ShaderMaterial_inline"]
shader_parameter/albedo_texture = ExtResource("4_tex")
shader_parameter/albedo = Color(0.8, 0.4, 0.2, 1)

[node name="Hero" instance=ExtResource("1_glb")]

[node name="BodyMesh" parent="." index="0"]
surface_material_override/0 = ExtResource("2_mat")
surface_material_override/2 = ExtResource("3_mat")

[node name="Hands" parent="Armature/Skeleton3D" index="0"]
material_override = SubResource("ShaderMaterial_inline")
`
    const doc = parseGodotText(src, { keepScene3d: true })
    const bodyNode = doc.nodes.find((n) => n.name === 'BodyMesh')
    expect(bodyNode?.props?.['surface_material_override/2']).toEqual({ ref: 'ext', id: '3_mat' })
    expect(doc.subResources.find((s) => s.id === 'ShaderMaterial_inline')?.props).toBeDefined()

    const s = extractGodotScene3d(doc)!
    expect(s).not.toBeNull()
    const bodyOut = s.nodes.find((n) => n.name === 'BodyMesh') as
      | (typeof s.nodes[number] & { subNodePath?: string; surfaceMaterials?: Record<number, unknown> })
      | undefined
    expect(bodyOut).toBeDefined()
    expect(bodyOut?.subNodePath).toBe('BodyMesh')
    expect(bodyOut?.material).toBeUndefined()
    expect(bodyOut?.surfaceMaterials).toEqual({
      0: { kind: 'ext', id: '2_mat', path: 'res://mats/body.tres' },
      2: { kind: 'ext', id: '3_mat', path: 'res://mats/eyes.tres' },
    })

    const handsOut = s.nodes.find((n) => n.name === 'Hands') as
      | (typeof s.nodes[number] & { subNodePath?: string })
      | undefined
    expect(handsOut).toBeDefined()
    expect(handsOut?.subNodePath).toBe('Armature/Skeleton3D/Hands')
    expect(handsOut?.material).toEqual({ kind: 'sub', id: 'ShaderMaterial_inline' })
    expect(s.subMaterials?.ShaderMaterial_inline?.albedoTexture).toEqual({
      kind: 'ext',
      id: '4_tex',
      path: 'res://tex/inline_albedo.png',
    })
  })

  it('extracts Sprite3D, Label3D, Decal, MultiMeshInstance3D, GridMap, CollisionShape3D, TextMesh, Tube/RibbonTrailMesh, CSG subtract, external Environment/Mesh, and Godot 3 aliases', async () => {
    const src = `[gd_scene format=3]
[ext_resource type="Texture2D" path="res://tex/hero.png" id="1_tex"]
[ext_resource type="Environment" path="res://env/sunset.tres" id="2_env"]
[ext_resource type="BoxMesh" path="res://meshes/crate.tres" id="3_mesh"]

[sub_resource type="BoxMesh" id="mm_box"]
size = Vector3(0.5, 0.5, 0.5)

[sub_resource type="MultiMesh" id="mm_1"]
mesh = SubResource("mm_box")
buffer = PackedFloat32Array(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 3)

[sub_resource type="BoxShape3D" id="col_box"]
size = Vector3(2, 3, 4)

[sub_resource type="TextMesh" id="tm_1"]
text = "EXIT"

[sub_resource type="TubeTrailMesh" id="tube_1"]
radius = 0.2
section_length = 0.5
sections = 4

[sub_resource type="RibbonTrailMesh" id="rib_1"]
size = 0.6
section_length = 0.5
sections = 4

[node name="Root" type="Node3D"]
[node name="Env" type="WorldEnvironment" parent="."]
environment = ExtResource("2_env")
[node name="Billboard" type="Sprite3D" parent="."]
texture = ExtResource("1_tex")
hframes = 4
vframes = 2
frame = 3
billboard = 2
[node name="Title" type="Label3D" parent="."]
text = "Checkpoint"
pixel_size = 0.01
font_size = 48
[node name="Scorch" type="Decal" parent="."]
size = Vector3(3, 1, 3)
[node name="Rocks" type="MultiMeshInstance3D" parent="."]
multimesh = SubResource("mm_1")
[node name="Tiles" type="GridMap" parent="."]
cell_size = Vector3(2, 2, 2)
data = {
"cells": PackedInt32Array(0, 0, 0, 65537, 2, 0)
}
[node name="Hitbox" type="CollisionShape3D" parent="."]
shape = SubResource("col_box")
[node name="Sign" type="MeshInstance3D" parent="."]
mesh = SubResource("tm_1")
[node name="Tube" type="MeshInstance3D" parent="."]
mesh = SubResource("tube_1")
[node name="Ribbon" type="MeshInstance3D" parent="."]
mesh = SubResource("rib_1")
[node name="Cutout" type="CSGBox3D" parent="."]
operation = 2
size = Vector3(1, 2, 1)
[node name="ExtBox" type="MeshInstance3D" parent="."]
mesh = ExtResource("3_mesh")
`
    const s = extractGodotScene3d(parseGodotText(src, { keepScene3d: true }))!
    expect(s).not.toBeNull()
    expect(s.environmentExt).toEqual({ id: '2_env', path: 'res://env/sunset.tres' })
    expect(s.nodes.find((n) => n.name === 'Billboard')?.sprite3d).toMatchObject({ hframes: 4, vframes: 2, frame: 3, billboard: 'fixed-y' })
    expect(s.nodes.find((n) => n.name === 'Title')?.label3d).toMatchObject({ text: 'Checkpoint', pixelSize: 0.01, fontSize: 48 })
    expect(s.nodes.find((n) => n.name === 'Scorch')?.collider).toBe(true)
    expect(s.nodes.find((n) => n.name === 'Rocks')?.instances).toHaveLength(2)
    const gm = s.nodes.find((n) => n.name === 'Tiles')
    expect(gm?.primitive).toEqual({ kind: 'box', size: [2, 2, 2] })
    expect(gm?.instances).toHaveLength(2)
    expect(s.nodes.find((n) => n.name === 'Hitbox')).toMatchObject({ primitive: { kind: 'box', size: [2, 3, 4] }, collider: true })
    expect(s.nodes.find((n) => n.name === 'Sign')?.label3d?.text).toBe('EXIT')
    expect(s.nodes.find((n) => n.name === 'Tube')?.primitive).toEqual({ kind: 'cylinder', topRadius: 0.2, bottomRadius: 0.2, height: 2 })
    expect(s.nodes.find((n) => n.name === 'Ribbon')?.primitive).toEqual({ kind: 'quad', size: [0.6, 2] })
    expect(s.nodes.find((n) => n.name === 'Cutout')?.collider).toBe(true)
    expect(s.nodes.find((n) => n.name === 'ExtBox')?.meshExt?.path).toBe('res://meshes/crate.tres')

    // Godot 3 Spatial/MeshInstance/Transform/SpatialMaterial/CSGBox/DirectionalLight + .escn
    const g3 = `[gd_scene format=2]
[sub_resource type="SpatialMaterial" id=1]
albedo_color = Color(0.9, 0.2, 0.2, 1)
[sub_resource type="BoxShape" id=2]
extents = Vector3(1, 2, 3)
[node name="World" type="Spatial"]
[node name="Block" type="CSGBox" parent="."]
transform = Transform(1, 0, 0, 0, 1, 0, 0, 0, 1, 4, 0, -2)
material = SubResource(1)
[node name="Sun" type="DirectionalLight" parent="."]
[node name="Col" type="CollisionShape" parent="."]
shape = SubResource(2)
`
    const s3 = extractGodotScene3d(parseGodotText(g3, { keepScene3d: true }))!
    expect(s3.nodes.find((n) => n.name === 'Block')?.transform?.matrix).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1, 4, 0, -2])
    expect(s3.subMaterials?.['1']?.materialType).toBe('StandardMaterial3D')
    expect(s3.nodes.find((n) => n.name === 'Sun')?.light?.kind).toBe('directional')
    expect(s3.nodes.find((n) => n.name === 'Col')).toMatchObject({ primitive: { kind: 'box', size: [2, 4, 6] }, collider: true })

    // Analyzer accepts .escn and extracts tags + standalone .tres primitiveMesh/environment
    const { access, docOf } = fakeAccess({
      'project.godot': '',
      'levels/exported.escn': g3,
      'meshes/crate.tres': `[gd_resource type="BoxMesh" format=3]\n[resource]\nsize = Vector3(3, 2, 1)\n`,
      'env/sunset.tres': `[gd_resource type="Environment" format=3]\n[sub_resource type="ProceduralSkyMaterial" id="ps"]\nsky_top_color = Color(0.1, 0.2, 0.5, 1)\nsky_horizon_color = Color(0.9, 0.5, 0.3, 1)\n[sub_resource type="Sky" id="s"]\nsky_material = SubResource("ps")\n[resource]\nsky = SubResource("s")\nambient_light_energy = 0.8\n`,
    })
    expect(godotAnalyzer.accepts(docOf('levels/exported.escn'))).toBe(true)
    const escnRes = await godotAnalyzer.analyze({ file: docOf('levels/exported.escn'), access })
    expect(escnRes.tags).toContain('has-csg')
    expect(escnRes.tags).toContain('has-collider')
    expect(escnRes.tags).toContain('has-mesh')
    const meshRes = await godotAnalyzer.analyze({ file: docOf('meshes/crate.tres'), access })
    expect(meshRes.metadata.primitiveMesh).toEqual({ kind: 'box', size: [3, 2, 1] })
    const envRes = await godotAnalyzer.analyze({ file: docOf('env/sunset.tres'), access })
    expect(envRes.metadata.environment).toEqual({
      ambientEnergy: 0.8,
      skyTopColor: [0.1, 0.2, 0.5],
      skyHorizonColor: [0.9, 0.5, 0.3],
    })
  })

  it('keeps collider-only 3D prefabs previewable and toggles collider visibility in buildScene3d', async () => {
    const colOnly = `[gd_scene format=3]
[sub_resource type="CapsuleShape3D" id="c1"]
radius = 0.4
height = 1.8
[node name="Trigger" type="Area3D"]
[node name="Shape" type="CollisionShape3D" parent="."]
shape = SubResource("c1")
`
    const s = extractGodotScene3d(parseGodotText(colOnly, { keepScene3d: true }))!
    expect(s).not.toBeNull()
    expect(s.nodes.find((n) => n.name === 'Shape')?.collider).toBe(true)

    const built = await buildScene3d(
      {
        kind: 'scene-3d',
        engine: 'godot',
        fileRecordId: 99,
        nodes: s.nodes,
        materials: {},
        missingAssets: [],
        stats: { nodeCount: s.nodes.length, meshCount: 0, lightCount: 0, subSceneCount: 0, colliderCount: 1 },
      },
      new AbortController().signal,
    )
    expect(built.empty).toBe(false)
    expect(built.colliderCount).toBe(1)
    built.setCollidersVisible(false)
    const meshChild = built.content.children[0]?.children[0]?.children[0]
    expect(meshChild?.visible).toBe(false)
    built.setCollidersVisible(true)
    expect(meshChild?.visible).toBe(true)
    built.dispose()
  })

  it('batches primitive MultiMeshInstance3D and GridMap instances into a single THREE.InstancedMesh draw call', async () => {
    const built = await buildScene3d(
      {
        kind: 'scene-3d',
        engine: 'godot',
        fileRecordId: 123,
        nodes: [
          {
            name: 'Grid',
            parent: -1,
            primitive: { kind: 'box', size: [1, 1, 1] },
            instances: [
              { position: [0, 0, 0] },
              { position: [2, 0, 0] },
              { position: [4, 0, 0] },
            ],
          },
        ],
        materials: {},
        missingAssets: [],
        stats: { nodeCount: 1, meshCount: 1, lightCount: 0, subSceneCount: 0 },
      },
      new AbortController().signal,
    )
    const instanced: THREE.InstancedMesh[] = []
    built.content.traverse((o) => {
      if ((o as THREE.InstancedMesh).isInstancedMesh) instanced.push(o as THREE.InstancedMesh)
    })
    expect(instanced).toHaveLength(1)
    expect(instanced[0]!.count).toBe(3)
    expect(built.empty).toBe(false)
    const disposeSpy = vi.spyOn(instanced[0]!, 'dispose')
    // fitBounds must honor InstancedMesh.boundingBox (instances at x = 0, 2, 4 -> centered at x = 2)
    expect(built.scene.position.x).toBeCloseTo(-2, 3)
    expect(built.radius).toBeGreaterThan(2)
    built.dispose()
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })

  it('excludes hidden colliders from fitBounds staging and radius', async () => {
    const built = await buildScene3d(
      {
        kind: 'scene-3d',
        engine: 'godot',
        fileRecordId: 124,
        nodes: [
          { name: 'UnitBox', parent: -1, primitive: { kind: 'box', size: [1, 1, 1] } },
          { name: 'HugeCol', parent: -1, primitive: { kind: 'box', size: [100, 100, 100] }, collider: true },
        ],
        materials: {},
        missingAssets: [],
        stats: { nodeCount: 2, meshCount: 1, lightCount: 0, subSceneCount: 0, colliderCount: 1 },
      },
      new AbortController().signal,
    )
    expect(built.radius).toBeLessThan(2)
    built.dispose()
  })

  it('swizzles Godot 4 MultiMesh.buffer row-major 3x4 matrices, honors color/custom_data stride 20, and reads GridMap item from c2', () => {
    const mmSrc = `[gd_scene format=3]
[sub_resource type="BoxMesh" id="mm_box"]
size = Vector3(1, 1, 1)
[sub_resource type="MultiMesh" id="mm_4"]
mesh = SubResource("mm_box")
transform_format = 1
use_colors = true
use_custom_data = true
buffer = PackedFloat32Array(
  1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30, 1, 1, 1, 1, 0, 0, 0, 0,
  1, 0, 0, -5, 0, 1, 0, 6, 0, 0, 1, -7, 1, 0, 0, 1, 0, 0, 0, 0
)
[node name="Root" type="Node3D"]
[node name="Rocks" type="MultiMeshInstance3D" parent="."]
multimesh = SubResource("mm_4")
[node name="Tiles" type="GridMap" parent="."]
cell_size = Vector3(2, 2, 2)
data = {
"cells": PackedInt32Array(0, 0, 65535, 0, -1, 0)
}
`
    const s = extractGodotScene3d(parseGodotText(mmSrc, { keepScene: true }))!
    const rocks = s.nodes.find((n) => n.name === 'Rocks')
    expect(rocks?.instances).toHaveLength(2)
    const obj0 = new THREE.Group()
    applySceneNodeTransform(obj0, rocks?.instances?.[0])
    expect(obj0.position.toArray()).toEqual([10, 20, 30])
    expect(obj0.scale.toArray().map((v) => Math.round(v * 1000) / 1000)).toEqual([1, 1, 1])

    const obj1 = new THREE.Group()
    applySceneNodeTransform(obj1, rocks?.instances?.[1])
    expect(obj1.position.toArray()).toEqual([-5, 6, -7])

    const gm = s.nodes.find((n) => n.name === 'Tiles')
    expect(gm?.instances).toHaveLength(1)
    expect(gm?.instances?.[0]?.position).toEqual([1, 1, -1])
  })
})

describe('Three.js Godot scene helpers', () => {
  it('applies Transform3D row-major matrix and YXZ rotation / scale faithfully', () => {
    const obj = new THREE.Group()
    applySceneNodeTransform(obj, {
      matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0, 3, 4, -5],
    })
    expect(obj.position.toArray()).toEqual([3, 4, -5])
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(obj.quaternion)
    expect(forward.x).toBeCloseTo(1, 5)
    expect(forward.z).toBeCloseTo(0, 5)

    const obj2 = new THREE.Group()
    applySceneNodeTransform(obj2, { position: [1, 2, 3], rotation: [0.2, 0.5, 0], scale: [2, 3, 4] })
    expect(obj2.position.toArray()).toEqual([1, 2, 3])
    expect(obj2.rotation.order).toBe('YXZ')
    expect(obj2.scale.toArray()).toEqual([2, 3, 4])
  })

  it('orients Godot PlaneMesh horizontally on XZ and QuadMesh on XY', () => {
    const plane = makePrimitiveGeometry({ kind: 'plane', size: [4, 2] })
    plane.computeBoundingBox()
    expect(plane.boundingBox!.max.y - plane.boundingBox!.min.y).toBeCloseTo(0, 5)
    expect(plane.boundingBox!.max.x - plane.boundingBox!.min.x).toBeCloseTo(4, 4)
    expect(plane.boundingBox!.max.z - plane.boundingBox!.min.z).toBeCloseTo(2, 4)
    plane.dispose()

    const quad = makePrimitiveGeometry({ kind: 'quad', size: [4, 2] })
    quad.computeBoundingBox()
    expect(quad.boundingBox!.max.z - quad.boundingBox!.min.z).toBeCloseTo(0, 5)
    quad.dispose()
  })
})
