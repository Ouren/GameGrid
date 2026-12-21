import * as THREE from 'three'
import type { Payload } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildMaterialScene, buildPbrMaterial } from '@/components/preview/scene3d/buildMaterial'
import * as buildScene3dMod from '@/components/preview/scene3d/buildScene3d'
import { fitCamera } from '@/components/preview/loadModel'
import { applySubjectViewMode } from '@/components/preview/viewModeOverride'
import { extractGodotMaterial } from '@/engine/godot/material'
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
    expect(src.kind).toBe('scene-3d')
    if (src.kind !== 'scene-3d') return
    expect(src.engine).toBe('godot')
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
    expect(src.kind).toBe('scene-3d')
    if (src.kind !== 'scene-3d') return
    expect(src.engine).toBe('godot')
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

  it('resolves ShaderMaterial textures and inherited-scene child overrides in godotSceneSource', async () => {
    const tscn = `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://models/hero.glb" id="1_glb"]
[ext_resource type="Material" path="res://mats/body.tres" id="2_mat"]
[ext_resource type="Material" path="res://mats/eyes.tres" id="3_mat"]
[ext_resource type="Material" path="res://mats/util.tres" id="4_util"]

[node name="Hero" instance=ExtResource("1_glb")]

[node name="BodyMesh" parent="." index="0"]
surface_material_override/0 = ExtResource("2_mat")
surface_material_override/2 = ExtResource("3_mat")

[node name="Hands" parent="Armature/Skeleton3D" index="0"]
material_override = ExtResource("2_mat")

[node name="Utility" parent="." index="1"]
material_override = ExtResource("4_util")
`
    const bodyMat = extractGodotMaterial(
      parseGodotText(`[gd_resource type="ShaderMaterial" format=3]
[ext_resource type="Shader" path="res://shaders/toon.gdshader" id="1"]
[ext_resource type="Texture2D" path="res://tex/body.png" id="2"]
[resource]
shader = ExtResource("1")
shader_parameter/albedo = Color(1, 0.9, 0.8, 1)
shader_parameter/albedo_texture = ExtResource("2")
`),
    )
    const eyesMat = extractGodotMaterial(
      parseGodotText(`[gd_resource type="ShaderMaterial" format=3]
[ext_resource type="Shader" path="res://shaders/toon.gdshader" id="1"]
[ext_resource type="Texture2D" path="res://tex/eyes.png" id="2"]
[resource]
shader = ExtResource("1")
shader_parameter/TEX_albedo = ExtResource("2")
`),
    )
    const utilMat = extractGodotMaterial(
      parseGodotText(`[gd_resource type="ShaderMaterial" format=3]
[ext_resource type="Shader" path="res://shaders/util.gdshader" id="1"]
[resource]
shader = ExtResource("1")
shader_parameter/intensity = 2.0
`),
    )

    const p = fake(
      [
        f(100, 'hero.tscn'),
        f(101, 'hero.glb'),
        f(102, 'body.tres'),
        f(103, 'eyes.tres'),
        f(104, 'util.tres'),
        f(105, 'body.png'),
        f(106, 'eyes.png'),
      ],
      [
        {
          fileRecordId: '100',
          analyzer: 'godot',
          data: {
            kind: 'scene',
            extResources: [
              { type: 'PackedScene', path: 'res://models/hero.glb', fileRecordId: 101 },
              { type: 'Material', path: 'res://mats/body.tres', fileRecordId: 102 },
              { type: 'Material', path: 'res://mats/eyes.tres', fileRecordId: 103 },
              { type: 'Material', path: 'res://mats/util.tres', fileRecordId: 104 },
            ],
            scene3d: extractGodotScene3d(parseGodotText(tscn, { keepScene3d: true })),
          },
        },
        {
          fileRecordId: '102',
          analyzer: 'godot',
          data: {
            kind: 'resource',
            resourceType: 'ShaderMaterial',
            extResources: [{ type: 'Texture2D', path: 'res://tex/body.png', fileRecordId: 105 }],
            material: bodyMat,
          },
        },
        {
          fileRecordId: '103',
          analyzer: 'godot',
          data: {
            kind: 'resource',
            resourceType: 'ShaderMaterial',
            extResources: [{ type: 'Texture2D', path: 'res://tex/eyes.png', fileRecordId: 106 }],
            material: eyesMat,
          },
        },
        {
          fileRecordId: '104',
          analyzer: 'godot',
          data: {
            kind: 'resource',
            resourceType: 'ShaderMaterial',
            extResources: [],
            material: utilMat,
          },
        },
      ],
    )

    const src = await getPreviewSource(p, 100)
    expect(src.kind).toBe('scene-3d')
    if (src.kind !== 'scene-3d') return
    expect(src.engine).toBe('godot')
    expect(src.materials['extfile:102']?.textures.albedo?.url).toBe('/files/105/raw')
    expect(src.materials['extfile:103']?.textures.albedo?.url).toBe('/files/106/raw')
    expect(src.materials['extfile:104']).toBeUndefined()

    const bodyNode = src.nodes.find((n) => n.name === 'BodyMesh') as
      | (typeof src.nodes[number] & { subNodePath?: string; surfaceMaterialKeys?: Record<number, string> })
      | undefined
    expect(bodyNode?.subNodePath).toBe('BodyMesh')
    expect(bodyNode?.surfaceMaterialKeys).toEqual({ 0: 'extfile:102', 2: 'extfile:103' })

    const handsNode = src.nodes.find((n) => n.name === 'Hands') as
      | (typeof src.nodes[number] & { subNodePath?: string })
      | undefined
    expect(handsNode?.subNodePath).toBe('Armature/Skeleton3D/Hands')
    expect(handsNode?.materialKey).toBe('extfile:102')
  })

  describe('Three.js sub-mesh overrides and glTF flipY', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('applies material_override through omitted Skeleton3D path and replaces exact surface slots on multi-primitive Groups', () => {
      const applyOverrides = (
        buildScene3dMod as unknown as {
          applySubMeshOverrides?: (
            root: THREE.Object3D,
            subNodePath: string,
            overrideMat: THREE.Material | undefined,
            surfaceMats: Record<number, THREE.Material> | undefined,
          ) => number
        }
      ).applySubMeshOverrides
      expect(typeof applyOverrides).toBe('function')

      const orig0 = new THREE.MeshStandardMaterial({ color: 'gray' })
      const orig1 = new THREE.MeshStandardMaterial({ color: 'gray' })
      const orig2 = new THREE.MeshStandardMaterial({ color: 'gray' })
      const origHands = new THREE.MeshStandardMaterial({ color: 'gray' })
      const mat0 = new THREE.MeshStandardMaterial({ color: 'red' })
      const mat2 = new THREE.MeshStandardMaterial({ color: 'blue' })
      const matHands = new THREE.MeshStandardMaterial({ color: 'green' })

      const root = new THREE.Group()
      const armature = new THREE.Group()
      armature.name = 'Armature'
      const bodyGroup = new THREE.Group()
      bodyGroup.name = 'BodyMesh'
      const prim0 = new THREE.Mesh(new THREE.BoxGeometry(), orig0)
      const prim1 = new THREE.Mesh(new THREE.BoxGeometry(), orig1)
      const prim2 = new THREE.Mesh(new THREE.BoxGeometry(), orig2)
      bodyGroup.add(prim0, prim1, prim2)
      const hands = new THREE.Mesh(new THREE.BoxGeometry(), origHands)
      hands.name = 'Hands'
      armature.add(hands)
      root.add(bodyGroup, armature)

      const updatedBody = applyOverrides!(root, 'BodyMesh', undefined, { 0: mat0, 2: mat2 })
      expect(updatedBody).toBe(2)
      expect(prim0.material).toBe(mat0)
      expect(prim1.material).toBe(orig1)
      expect(prim2.material).toBe(mat2)

      // GLTFLoader omits Godot's Skeleton3D wrapper node under Armature.
      const updatedHands = applyOverrides!(root, 'Armature/Skeleton3D/Hands', matHands, undefined)
      expect(updatedHands).toBe(1)
      expect(hands.material).toBe(matHands)
    })

    it('creates flipY=false textures for glTF material overrides and flipY=true by default for primitives', async () => {
      vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }))
      vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 2, close() {} }))

      const pbr = {
        materialType: 'StandardMaterial3D' as const,
        previewSupport: 'full' as const,
        albedoColor: [1, 1, 1, 1] as [number, number, number, number],
        albedoTexture: { kind: 'ext' as const, id: '1', path: 'res://t.png' },
        metallic: 0,
        metallicSpecular: 0.5,
        metallicTextureChannel: 0,
        roughness: 1,
        roughnessTextureChannel: 0,
        normalEnabled: false,
        normalScale: 1,
        emissionEnabled: false,
        emissionColor: [0, 0, 0] as [number, number, number],
        emissionEnergy: 1,
        emissionOperator: 'add' as const,
        aoEnabled: false,
        aoLightAffect: 0,
        aoTextureChannel: 0,
        clearcoatEnabled: false,
        clearcoat: 1,
        clearcoatRoughness: 0.5,
        rimEnabled: false,
        rim: 1,
        rimTint: 0.5,
        transparency: 'disabled' as const,
        alphaScissorThreshold: 0.5,
        cullMode: 'back' as const,
        shadingMode: 'per-pixel' as const,
        blendMode: 'mix' as const,
        uv1Scale: [1, 1, 1] as [number, number, number],
        uv1Offset: [0, 0, 0] as [number, number, number],
        uv1Triplanar: false,
        textureFilter: 'linear-mipmap' as const,
        vertexColorUseAsAlbedo: false,
        unsupportedFeatures: [],
      }

      const primBuilt = await buildPbrMaterial(pbr, { albedo: { url: '/files/1/raw', rawPath: 'res://t.png' } }, new AbortController().signal)
      expect((primBuilt.material as THREE.MeshStandardMaterial).map?.flipY).toBe(true)
      primBuilt.ownedTextures.forEach((t) => t.dispose())
      primBuilt.material.dispose()

      const gltfBuilt = await (buildPbrMaterial as unknown as (
        m: typeof pbr,
        t: Record<string, { url: string; rawPath: string }>,
        s: AbortSignal,
        o?: { flipY?: boolean },
      ) => Promise<typeof primBuilt>)(pbr, { albedo: { url: '/files/1/raw', rawPath: 'res://t.png' } }, new AbortController().signal, { flipY: false })
      expect((gltfBuilt.material as THREE.MeshStandardMaterial).map?.flipY).toBe(false)
      gltfBuilt.ownedTextures.forEach((t) => t.dispose())
      gltfBuilt.material.dispose()
    })

    it('isolates view-mode overrides to subject meshes, calls cam.lookAt(center) with null controls, disables SkinnedMesh frustum culling, and toggles subNodePath visibility', async () => {
      // 1. Subject-only viewModeOverride leaves scene.overrideMaterial null and shadow catcher untouched
      const scene = new THREE.Scene()
      const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.ShadowMaterial({ opacity: 0.35 }))
      scene.add(shadowCatcher)
      const subject = new THREE.Group()
      const origMat = new THREE.MeshStandardMaterial({ color: 'white' })
      const subjectMesh = new THREE.Mesh(new THREE.BoxGeometry(), origMat)
      subject.add(subjectMesh)
      scene.add(subject)

      const cleanupNormals = applySubjectViewMode(subject, 'normals', () => new THREE.Texture())
      expect(scene.overrideMaterial).toBeNull()
      expect(subjectMesh.material).toBeInstanceOf(THREE.MeshNormalMaterial)
      expect(shadowCatcher.material).toBeInstanceOf(THREE.ShadowMaterial)
      cleanupNormals()
      expect(subjectMesh.material).toBe(origMat)

      const cleanupWire = applySubjectViewMode(subject, 'wireframe', () => new THREE.Texture())
      expect(origMat.wireframe).toBe(true)
      cleanupWire()
      expect(origMat.wireframe).toBe(false)

      // 1b. Channel-isolated 3D lookdev modes (albedo, roughness, metalness, ao, texel-density)
      const texDisposeSpy = vi.fn()
      const albedoMap = new THREE.Texture()
      albedoMap.dispose = texDisposeSpy
      const roughMap = new THREE.Texture()
      roughMap.image = { width: 512, height: 512 }
      const metalMap = new THREE.Texture()
      const aoMap = new THREE.Texture()
      aoMap.channel = 1
      const lookdevMatA = new THREE.MeshStandardMaterial({
        color: '#cc8844',
        map: albedoMap,
        roughness: 0.65,
        roughnessMap: roughMap,
        metalness: 0.85,
        metalnessMap: metalMap,
        aoMap,
        aoMapIntensity: 0.7,
      })
      const lookdevMatB = new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.2 })
      const geoWithUv1 = new THREE.BoxGeometry()
      geoWithUv1.setAttribute('uv1', geoWithUv1.getAttribute('uv'))
      const multiMesh = new THREE.Mesh(geoWithUv1, [lookdevMatA, lookdevMatB])
      const lookdevRoot = new THREE.Group()
      lookdevRoot.add(multiMesh)

      const cleanupAlbedo = applySubjectViewMode(lookdevRoot, 'albedo', () => new THREE.Texture())
      expect(Array.isArray(multiMesh.material)).toBe(true)
      const albedoA = (multiMesh.material as THREE.Material[])[0] as THREE.MeshBasicMaterial
      expect(albedoA).toBeInstanceOf(THREE.MeshBasicMaterial)
      expect(albedoA.toneMapped).toBe(false)
      expect(albedoA.map).toBe(albedoMap)
      cleanupAlbedo()
      expect(multiMesh.material).toEqual([lookdevMatA, lookdevMatB])
      expect(texDisposeSpy).not.toHaveBeenCalled()

      const cleanupRough = applySubjectViewMode(lookdevRoot, 'roughness', () => new THREE.Texture())
      const roughShader = (multiMesh.material as THREE.Material[])[0] as THREE.ShaderMaterial
      expect(roughShader).toBeInstanceOf(THREE.ShaderMaterial)
      expect(roughShader.uniforms.uScalar.value).toBe(0.65)
      expect(roughShader.uniforms.uChannel.value).toBe(1)
      expect(roughShader.uniforms.uHasMap.value).toBe(1)
      const roughShaderB = (multiMesh.material as THREE.Material[])[1] as THREE.ShaderMaterial
      expect(roughShaderB.uniforms.uHasMap.value).toBe(0)
      cleanupRough()
      expect(multiMesh.material).toEqual([lookdevMatA, lookdevMatB])

      const cleanupMetal = applySubjectViewMode(lookdevRoot, 'metalness', () => new THREE.Texture())
      const metalShader = (multiMesh.material as THREE.Material[])[0] as THREE.ShaderMaterial
      expect(metalShader).toBeInstanceOf(THREE.ShaderMaterial)
      expect(metalShader.uniforms.uScalar.value).toBe(0.85)
      expect(metalShader.uniforms.uChannel.value).toBe(2)
      cleanupMetal()

      const cleanupAo = applySubjectViewMode(lookdevRoot, 'ao', () => new THREE.Texture())
      const aoShader = (multiMesh.material as THREE.Material[])[0] as THREE.ShaderMaterial
      expect(aoShader).toBeInstanceOf(THREE.ShaderMaterial)
      expect(aoShader.uniforms.uMode.value).toBe(1)
      expect(aoShader.uniforms.uScalar.value).toBe(0.7)
      expect(aoShader.defines).toMatchObject({ USE_UV1: '' })
      cleanupAo()

      const cleanupAoNoUv1 = applySubjectViewMode(subject, 'ao', () => new THREE.Texture())
      const aoNoUv1 = subjectMesh.material as unknown as THREE.ShaderMaterial
      expect(aoNoUv1).toBeInstanceOf(THREE.ShaderMaterial)
      expect(aoNoUv1.defines?.USE_UV1).toBeUndefined()
      cleanupAoNoUv1()

      const cleanupTd = applySubjectViewMode(lookdevRoot, 'texel-density', () => new THREE.Texture())
      const tdShader = (multiMesh.material as THREE.Material[])[0] as THREE.ShaderMaterial
      expect(tdShader).toBeInstanceOf(THREE.ShaderMaterial)
      expect(tdShader.uniforms.uTexRes.value).toBe(512)
      cleanupTd()
      expect(multiMesh.material).toEqual([lookdevMatA, lookdevMatB])
      expect(texDisposeSpy).not.toHaveBeenCalled()

      // 2. fitCamera calls cam.lookAt(center) even when controls is null
      const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
      const offCenter = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2))
      offCenter.position.set(10, 5, -3)
      fitCamera(cam, offCenter, null)
      const lookDir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)
      const toCenter = new THREE.Vector3(10, 5, -3).sub(cam.position).normalize()
      expect(lookDir.distanceTo(toCenter)).toBeLessThan(1e-4)

      // 3. Minimal GLB with SkinnedMesh verifies frustumCulled=false and subNodePath visibility toggling
      const json = JSON.stringify({
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [
          { name: 'Armature', children: [1, 2] },
          { name: 'Body', mesh: 0, skin: 0 },
          { name: 'Bone', translation: [0, 0, 0] },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
        skins: [{ joints: [2] }],
        buffers: [{ byteLength: 108 }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 24 },
          { buffer: 0, byteOffset: 60, byteLength: 48 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
          { bufferView: 1, componentType: 5123, count: 3, type: 'VEC4' },
          { bufferView: 2, componentType: 5126, count: 3, type: 'VEC4' },
        ],
      })
      const pad = (4 - (json.length % 4)) % 4
      const jsonBytes = Buffer.from(json + ' '.repeat(pad), 'utf8')
      const binBytes = Buffer.alloc(108)
      new Float32Array(binBytes.buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0])
      new Uint16Array(binBytes.buffer, 36, 12).set([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
      new Float32Array(binBytes.buffer, 60, 12).set([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])
      const total = 12 + 8 + jsonBytes.length + 8 + binBytes.length
      const glb = Buffer.alloc(total)
      glb.writeUInt32LE(0x46546c67, 0)
      glb.writeUInt32LE(2, 4)
      glb.writeUInt32LE(total, 8)
      glb.writeUInt32LE(jsonBytes.length, 12)
      glb.writeUInt32LE(0x4e4f534a, 16)
      jsonBytes.copy(glb, 20)
      const binHdr = 20 + jsonBytes.length
      glb.writeUInt32LE(binBytes.length, binHdr)
      glb.writeUInt32LE(0x004e4942, binHdr + 4)
      binBytes.copy(glb, binHdr + 8)

      vi.stubGlobal('fetch', async () => new Response(glb, { status: 200 }))
      const built = await buildScene3dMod.buildScene3d(
        {
          kind: 'scene-3d',
          engine: 'godot',
          fileRecordId: 900,
          nodes: [
            {
              name: 'Hero',
              parent: -1,
              model: { kind: 'mesh', url: '/files/901/raw', resolveBase: '/files/901/sibling?ref=', fileRecordId: 901 },
            },
            {
              name: 'Body',
              parent: 0,
              subNodePath: 'Armature/Skeleton3D/Body',
              visible: false,
            },
          ],
          materials: {},
          missingAssets: [],
          stats: { nodeCount: 2, meshCount: 1, lightCount: 0, subSceneCount: 0 },
        },
        new AbortController().signal,
      )
      const skinned: THREE.SkinnedMesh[] = []
      built.content.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh)
      })
      expect(skinned).toHaveLength(1)
      expect(skinned[0]!.frustumCulled).toBe(false)
      expect(skinned[0]!.visible).toBe(false)

      built.setNodeVisible(1, true)
      expect(skinned[0]!.visible).toBe(true)
      built.setNodeVisible(1, false)
      expect(skinned[0]!.visible).toBe(false)
      built.dispose()
    })

    it('applies single-segment subNodePath surface material overrides without placeholder group shadowing', async () => {
      const json = JSON.stringify({
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ name: 'Enemy_Grunt_Geo', mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 } }] }],
        buffers: [{ byteLength: 60 }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 24 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
          { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2', min: [0, 0], max: [1, 1] },
        ],
      })
      const pad = (4 - (json.length % 4)) % 4
      const jsonBytes = Buffer.from(json + ' '.repeat(pad), 'utf8')
      const binBytes = Buffer.alloc(60)
      new Float32Array(binBytes.buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0])
      new Float32Array(binBytes.buffer, 36, 6).set([0, 0, 1, 0, 0, 1])
      const total = 12 + 8 + jsonBytes.length + 8 + binBytes.length
      const glb = Buffer.alloc(total)
      glb.writeUInt32LE(0x46546c67, 0)
      glb.writeUInt32LE(2, 4)
      glb.writeUInt32LE(total, 8)
      glb.writeUInt32LE(jsonBytes.length, 12)
      glb.writeUInt32LE(0x4e4f534a, 16)
      jsonBytes.copy(glb, 20)
      const binHdr = 20 + jsonBytes.length
      glb.writeUInt32LE(binBytes.length, binHdr)
      glb.writeUInt32LE(0x004e4942, binHdr + 4)
      binBytes.copy(glb, binHdr + 8)

      vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/files/1/raw') return new Response(glb, { status: 200 })
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
      })
      vi.stubGlobal('createImageBitmap', async () => ({ width: 4, height: 4, close() {} }))

      const built = await buildScene3dMod.buildScene3d(
        {
          kind: 'scene-3d',
          engine: 'godot',
          fileRecordId: 910,
          nodes: [
            {
              name: 'pre_enemy_grunt_geo',
              parent: -1,
              model: { kind: 'mesh', url: '/files/1/raw', resolveBase: '', fileRecordId: 1 },
            },
            {
              name: 'Enemy_Grunt_Geo',
              parent: 0,
              subNodePath: 'Enemy_Grunt_Geo',
              surfaceMaterialKeys: { 0: 'extfile:2' },
            },
          ],
          materials: {
            'extfile:2': {
              material: {
                materialType: 'StandardMaterial3D',
                previewSupport: 'partial',
                albedoColor: [1, 1, 1, 1],
                hasAlbedoTexture: true,
                metallic: 0,
                metallicSpecular: 0.5,
                metallicTextureChannel: 0,
                roughness: 0.7,
                roughnessTextureChannel: 0,
                normalEnabled: false,
                normalScale: 1,
                emissionEnabled: false,
                emissionColor: [1, 1, 1],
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
              textures: {
                albedo: { url: '/files/3/raw', rawPath: 'res://steamshark_atlas_colors.png' },
              },
              missingSlots: [],
            },
          },
          missingAssets: [],
          stats: { nodeCount: 2, meshCount: 1, lightCount: 0, subSceneCount: 0 },
        },
        new AbortController().signal,
      )

      const rootObj = built.nodeObjects[0]!
      const placeholderChild = rootObj.children.find((c) => c.name === 'Enemy_Grunt_Geo')
      expect(placeholderChild).toBeUndefined()

      const gruntMeshes: THREE.Mesh[] = []
      built.content.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.name === 'Enemy_Grunt_Geo') gruntMeshes.push(o as THREE.Mesh)
      })
      expect(gruntMeshes).toHaveLength(1)
      const appliedMat = gruntMeshes[0]!.material as THREE.MeshStandardMaterial
      expect(appliedMat).toBeInstanceOf(THREE.MeshStandardMaterial)
      expect(appliedMat.map).toBeDefined()
      expect(appliedMat.map?.flipY).toBe(false)

      built.setNodeVisible(1, false)
      expect(gruntMeshes[0]!.visible).toBe(false)
      built.dispose()
    })

    it('closes decoded ImageBitmaps when a sibling texture fails in buildPbrMaterial', async () => {
      const closeSpy = vi.fn()
      let markDecoded!: () => void
      const decoded = new Promise<void>((r) => {
        markDecoded = r
      })
      vi.stubGlobal(
        'createImageBitmap',
        vi.fn(async () => {
          markDecoded()
          return { width: 2, height: 2, close: closeSpy }
        }),
      )
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (url === '/files/fail/raw') {
            await decoded
            throw new Error('network boom')
          }
          return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
        }),
      )

      try {
        await expect(
          buildPbrMaterial(
            {
              materialType: 'StandardMaterial3D',
              previewSupport: 'full',
              albedoColor: [1, 1, 1, 1],
              metallic: 0,
              metallicSpecular: 0.5,
              metallicTextureChannel: 0,
              roughness: 1,
              roughnessTextureChannel: 0,
              normalEnabled: true,
              normalScale: 1,
              emissionEnabled: false,
              emissionColor: [0, 0, 0],
              emissionEnergy: 1,
              emissionOperator: 'add',
              aoEnabled: false,
              aoTextureChannel: 0,
              aoLightAffect: 0,
              clearcoatEnabled: false,
              clearcoat: 0,
              clearcoatRoughness: 0.5,
              rimEnabled: false,
              rim: 0,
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
            {
              albedo: { url: '/files/ok/raw' },
              normal: { url: '/files/fail/raw' },
            },
            new AbortController().signal,
          ),
        ).rejects.toThrow('network boom')

        expect(closeSpy).toHaveBeenCalledTimes(1)
      } finally {
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
      }
    })

    it('supports normalFormat dx/gl flip, height displacement, and opacity alphaMap in buildPbrMaterial and buildMaterialScene', async () => {
      const closeSpy = vi.fn()
      vi.stubGlobal(
        'createImageBitmap',
        vi.fn(async () => ({ width: 2, height: 2, close: closeSpy })),
      )
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })),
      )

      const pbr = {
        materialType: 'StandardMaterial3D' as const,
        previewSupport: 'full' as const,
        albedoColor: [1, 1, 1, 1] as [number, number, number, number],
        metallic: 0,
        metallicSpecular: 0.5,
        metallicTextureChannel: 2,
        roughness: 0.8,
        roughnessTextureChannel: 1,
        normalEnabled: true,
        normalScale: 1,
        normalFormat: 'dx' as const,
        heightEnabled: true,
        heightScale: 0.12,
        opacityMapEnabled: true,
        emissionEnabled: false,
        emissionColor: [0, 0, 0] as [number, number, number],
        emissionEnergy: 1,
        emissionOperator: 'add' as const,
        aoEnabled: false,
        aoTextureChannel: 0,
        aoLightAffect: 0,
        clearcoatEnabled: false,
        clearcoat: 0,
        clearcoatRoughness: 0.5,
        rimEnabled: false,
        rim: 0,
        rimTint: 0.5,
        transparency: 'alpha' as const,
        alphaScissorThreshold: 0.5,
        cullMode: 'disabled' as const,
        shadingMode: 'per-pixel' as const,
        blendMode: 'mix' as const,
        uv1Scale: [1, 1, 1] as [number, number, number],
        uv1Offset: [0, 0, 0] as [number, number, number],
        uv1Triplanar: false,
        textureFilter: 'linear-mipmap' as const,
        vertexColorUseAsAlbedo: false,
        unsupportedFeatures: [],
      }
      const textures = {
        normal: { url: '/files/n/raw' },
        height: { url: '/files/h/raw' },
        opacity: { url: '/files/o/raw' },
      }

      try {
        const direct = await buildPbrMaterial(pbr, textures, new AbortController().signal)
        const dMat = direct.material as THREE.MeshPhysicalMaterial
        expect(direct.hasNormalMap).toBe(true)
        expect(direct.hasHeightMap).toBe(true)
        expect(dMat.normalScale.y).toBe(-1)
        expect(dMat.displacementMap).toBeTruthy()
        expect(dMat.displacementScale).toBe(0.12)
        expect(dMat.displacementBias).toBe(-0.06)
        expect(dMat.alphaMap).toBeTruthy()
        expect(dMat.transparent).toBe(true)
        dMat.dispose()
        for (const t of direct.ownedTextures) t.dispose()

        const built = await buildMaterialScene(
          { kind: 'material', engine: 'pbr-set', fileRecordId: 1, material: pbr, textures, missingSlots: [] },
          new AbortController().signal,
          'sphere',
        )
        const sMat = built.material as THREE.MeshPhysicalMaterial
        expect(built.hasNormalMap).toBe(true)
        expect(built.hasHeightMap).toBe(true)
        built.setNormalFormat('gl')
        expect(sMat.normalScale.y).toBe(1)
        built.setDisplacementScale(0.2)
        expect(sMat.displacementScale).toBe(0.2)
        expect(sMat.displacementBias).toBe(-0.1)
        built.dispose()
        expect(closeSpy).toHaveBeenCalled()
      } finally {
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
      }
    })

    it('wires transmission, sheen, anisotropy, and detail maps (with secondary UV tiling) in buildPbrMaterial and buildMaterialScene', async () => {
      const closeSpy = vi.fn()
      vi.stubGlobal(
        'createImageBitmap',
        vi.fn(async () => ({ width: 4, height: 4, close: closeSpy })),
      )
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })),
      )

      const pbr = {
        materialType: 'StandardMaterial3D' as const,
        previewSupport: 'full' as const,
        albedoColor: [0.8, 0.8, 0.9, 1] as [number, number, number, number],
        metallic: 0.2,
        metallicSpecular: 0.5,
        metallicTextureChannel: 2,
        roughness: 0.3,
        roughnessTextureChannel: 1,
        normalEnabled: false,
        normalScale: 1,
        emissionEnabled: false,
        emissionColor: [0, 0, 0] as [number, number, number],
        emissionEnergy: 1,
        emissionOperator: 'add' as const,
        aoEnabled: false,
        aoTextureChannel: 0,
        aoLightAffect: 0,
        clearcoatEnabled: false,
        clearcoat: 0,
        clearcoatRoughness: 0.5,
        rimEnabled: true,
        rim: 0.9,
        rimTint: 0.5,
        transmissionEnabled: true,
        transmission: 0.9,
        ior: 1.52,
        thickness: 0.8,
        sheenEnabled: true,
        sheen: 0.75,
        sheenRoughness: 0.6,
        sheenColor: [0.9, 0.5, 0.4] as [number, number, number],
        anisotropyEnabled: true,
        anisotropy: -0.65,
        anisotropyRotation: 0.5,
        detailEnabled: true,
        detailBlendMode: 'mul' as const,
        detailUvScale: [3, 5] as [number, number],
        detailUvOffset: [0.1, 0.2] as [number, number],
        detailNormalScale: 0.8,
        transparency: 'disabled' as const,
        alphaScissorThreshold: 0.5,
        cullMode: 'back' as const,
        shadingMode: 'per-pixel' as const,
        blendMode: 'mix' as const,
        uv1Scale: [1, 1, 1] as [number, number, number],
        uv1Offset: [0, 0, 0] as [number, number, number],
        uv1Triplanar: false,
        textureFilter: 'linear-mipmap' as const,
        vertexColorUseAsAlbedo: false,
        unsupportedFeatures: [],
      }
      const textures = {
        transmission: { url: '/files/tr/raw' },
        sheen: { url: '/files/sh/raw' },
        anisotropy: { url: '/files/an/raw' },
        detailAlbedo: { url: '/files/da/raw' },
        detailMask: { url: '/files/dm/raw' },
        detailNormal: { url: '/files/dn/raw' },
      }

      try {
        const built = await buildMaterialScene(
          { kind: 'material', engine: 'godot', fileRecordId: 2, material: pbr, textures, missingSlots: [] },
          new AbortController().signal,
          'sphere',
        )
        const mat = built.material as THREE.MeshPhysicalMaterial
        expect(mat.transmission).toBeCloseTo(0.9)
        expect(mat.ior).toBeCloseTo(1.52)
        expect(mat.thickness).toBeCloseTo(0.8)
        expect(mat.transmissionMap).toBeTruthy()
        expect(mat.sheen).toBeCloseTo(0.75) // overrides rimEnabled fallback
        expect(mat.sheenRoughness).toBeCloseTo(0.6)
        expect(mat.sheenColorMap).toBeTruthy()
        expect(mat.anisotropy).toBeCloseTo(0.65)
        expect(mat.anisotropyRotation).toBeCloseTo(0.5)
        expect(mat.anisotropyMap).toBeTruthy()
        const du = mat.userData.detailUniforms as {
          uHasDetailAlbedo: { value: number }
          uHasDetailMask: { value: number }
          uHasDetailNormal: { value: number }
          uDetailBlendMode: { value: number }
          uDetailUvScale: { value: THREE.Vector2 }
          uDetailUvOffset: { value: THREE.Vector2 }
          uDetailNormalScale: { value: THREE.Vector2 }
        }
        expect(du).toBeDefined()
        expect(du.uHasDetailAlbedo.value).toBe(1)
        expect(du.uHasDetailMask.value).toBe(1)
        expect(du.uHasDetailNormal.value).toBe(1)
        expect(du.uDetailBlendMode.value).toBe(3)
        expect(du.uDetailUvScale.value.toArray()).toEqual([3, 5])
        expect(du.uDetailUvOffset.value.toArray()).toEqual([0.1, 0.2])
        expect(du.uDetailNormalScale.value.x).toBeCloseTo(0.8)
        expect(du.uDetailNormalScale.value.y).toBeCloseTo(0.8)

        built.setTiling(2)
        expect(du.uDetailUvScale.value.toArray()).toEqual([6, 10])
        built.dispose()
      } finally {
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
      }
    })

    it('regression: detail shader avoids USE_UV, transforms detailMask UV, uses Schüler cotangent frame, flips detail normal for DX, and avoids double-blending refraction', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } })))
      vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4, height: 4, close: vi.fn() })))

      const basePbr = {
        materialType: 'StandardMaterial3D' as const,
        previewSupport: 'full' as const,
        albedoColor: [1, 1, 1, 1] as [number, number, number, number],
        transparency: 'disabled' as const,
        alphaScissorThreshold: 0.5,
        cullMode: 'back' as const,
        depthDrawMode: 'opaque' as const,
        shadingMode: 'per-pixel' as const,
        metallic: 0,
        metallicSpecular: 0.5,
        metallicTextureChannel: 2 as const,
        roughness: 0.5,
        roughnessTextureChannel: 1 as const,
        emissionEnabled: false,
        emissionColor: [0, 0, 0] as [number, number, number],
        emissionEnergy: 1,
        emissionOperator: 'add' as const,
        normalEnabled: false,
        normalScale: 1,
        normalFormat: 'dx' as const,
        detailEnabled: true,
        detailBlendMode: 'mul' as const,
        detailUvScale: [3, 5] as [number, number],
        detailUvOffset: [0.1, 0.2] as [number, number],
        detailNormalScale: 0.8,
        aoEnabled: false,
        aoLightAffect: 0,
        aoTextureChannel: 0 as const,
        clearcoatEnabled: false,
        clearcoat: 1,
        clearcoatRoughness: 0.5,
        rimEnabled: false,
        rim: 1,
        rimTint: 0.5,
        blendMode: 'mix' as const,
        uv1Scale: [2, 2, 1] as [number, number, number],
        uv1Offset: [0.25, 0.5, 0] as [number, number, number],
        uv1Triplanar: false,
        textureFilter: 'linear-mipmap' as const,
        vertexColorUseAsAlbedo: false,
        unsupportedFeatures: [],
      }

      try {
        const built = await buildMaterialScene(
          {
            kind: 'material',
            engine: 'godot',
            fileRecordId: 3,
            material: basePbr,
            textures: {
              detailAlbedo: { url: '/files/da/raw' },
              detailMask: { url: '/files/dm/raw' },
              detailNormal: { url: '/files/dn/raw' },
            },
            missingSlots: [],
          },
          new AbortController().signal,
          'sphere',
        )
        expect(built.hasNormalMap).toBe(true)
        const mat = built.material as THREE.MeshStandardMaterial
        const fakeShader = {
          uniforms: {} as Record<string, THREE.IUniform>,
          vertexShader: '#include <common>\n#include <uv_vertex>\nvoid main() {}',
          fragmentShader: '#include <common>\n#include <map_fragment>\n#include <normal_fragment_maps>\nvoid main() {}',
        }
        mat.onBeforeCompile(fakeShader as never, {} as never)

        expect(fakeShader.vertexShader).not.toContain('#ifdef USE_UV')
        expect(fakeShader.vertexShader).toContain('uBaseUvScale')
        expect(fakeShader.vertexShader).toContain('uBaseUvOffset')
        expect(fakeShader.fragmentShader).toContain('-vViewPosition')
        expect(fakeShader.uniforms.uDetailNormalScale.value).toBeInstanceOf(THREE.Vector2)
        expect((fakeShader.uniforms.uDetailNormalScale.value as THREE.Vector2).y).toBeCloseTo(-0.8)
        built.setNormalFormat('gl')
        expect((fakeShader.uniforms.uDetailNormalScale.value as THREE.Vector2).y).toBeCloseTo(0.8)
        built.setTiling(2)
        expect((fakeShader.uniforms.uBaseUvScale.value as THREE.Vector2).toArray()).toEqual([4, 4])
        expect((fakeShader.uniforms.uDetailUvScale.value as THREE.Vector2).toArray()).toEqual([6, 10])
        built.dispose()

        const glass = await buildPbrMaterial(
          {
            ...basePbr,
            detailEnabled: false,
            transparency: 'alpha',
            albedoColor: [0.85, 0.95, 1, 0.15],
            transmissionEnabled: true,
            transmission: 0.85,
          },
          {},
          new AbortController().signal,
        )
        expect(glass.material.transparent).toBe(false)
        expect(glass.material.opacity).toBe(1)
        expect((glass.material as THREE.MeshPhysicalMaterial).transmission).toBeCloseTo(0.85)
        glass.material.dispose()
      } finally {
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
      }
    })

    it('regression: lookdev AO omits duplicate attribute vec2 uv1, respects Texture.channel, and preserves manual texture matrices', () => {
      const geo = new THREE.BoxGeometry()
      geo.setAttribute('uv1', geo.getAttribute('uv'))
      const aoCh0 = new THREE.Texture()
      aoCh0.channel = 0
      const roughCh1 = new THREE.Texture()
      roughCh1.channel = 1
      const manualMap = new THREE.Texture()
      manualMap.matrixAutoUpdate = false
      const expectedMatrix = new THREE.Matrix3().set(2, 0, 0.3, 0, 3, 0.4, 0, 0, 1)
      manualMap.matrix.copy(expectedMatrix)

      const mat0 = new THREE.MeshStandardMaterial({ map: manualMap, aoMap: aoCh0, roughnessMap: roughCh1 })
      const mesh0 = new THREE.Mesh(geo, mat0)
      const root0 = new THREE.Group()
      root0.add(mesh0)

      const cleanAo0 = applySubjectViewMode(root0, 'ao', () => new THREE.Texture())
      const aoMat0 = mesh0.material as unknown as THREE.ShaderMaterial
      expect(aoMat0.vertexShader).not.toMatch(/attribute\s+vec2\s+uv1\s*;/)
      expect(aoMat0.defines?.USE_UV1).toBeUndefined()
      cleanAo0()

      const cleanRough = applySubjectViewMode(root0, 'roughness', () => new THREE.Texture())
      const roughMat = mesh0.material as unknown as THREE.ShaderMaterial
      expect(roughMat.defines).toMatchObject({ USE_UV1: '' })
      cleanRough()

      const cleanAlbedo = applySubjectViewMode(root0, 'albedo', () => new THREE.Texture())
      expect(manualMap.matrix.elements).toEqual(expectedMatrix.elements)
      cleanAlbedo()

      const aoCh1 = new THREE.Texture()
      aoCh1.channel = 1
      const mat1 = new THREE.MeshStandardMaterial({ aoMap: aoCh1 })
      const mesh1 = new THREE.Mesh(geo, mat1)
      const root1 = new THREE.Group()
      root1.add(mesh1)
      const cleanAo1 = applySubjectViewMode(root1, 'ao', () => new THREE.Texture())
      const aoMat1 = mesh1.material as unknown as THREE.ShaderMaterial
      expect(aoMat1.vertexShader).not.toMatch(/attribute\s+vec2\s+uv1\s*;/)
      expect(aoMat1.defines).toMatchObject({ USE_UV1: '' })
      cleanAo1()
    })
  })
})
