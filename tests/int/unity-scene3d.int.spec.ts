import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { PbrMaterialData } from '@/engine/scene3d'
import { parseUnityMaterialYaml, parseUnityScene3dYaml } from '@/engine/unity/scene3d'
import { getPreviewSource } from '@/preview'
import { unityMaterialSource, unitySceneSource } from '@/preview/unityScene'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-unity-scene3d-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

const SAMPLE_MAT = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!21 &2100000
Material:
  m_Name: CrateMat
  m_SavedProperties:
    m_TexEnvs:
    - _MainTex:
        m_Texture: {fileID: 2800000, guid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, type: 3}
    - _BumpMap:
        m_Texture: {fileID: 2800000, guid: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, type: 3}
    m_Floats:
    - _Metallic: 0.25
    - _Glossiness: 0.7
    - _BumpScale: 1.2
    m_Colors:
    - _Color: {r: 0.8, g: 0.6, b: 0.4, a: 1}
`

const SAMPLE_PREFAB = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &100
GameObject:
  m_Name: CrateRoot
  m_IsActive: 1
--- !u!4 &200
Transform:
  m_GameObject: {fileID: 100}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 1, y: 2, z: 3}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Children:
  - {fileID: 201}
  m_Father: {fileID: 0}
--- !u!1 &101
GameObject:
  m_Name: BoxBody
  m_IsActive: 1
--- !u!4 &201
Transform:
  m_GameObject: {fileID: 101}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 0, y: 0.5, z: -2}
  m_LocalScale: {x: 2, y: 2, z: 2}
  m_Children: []
  m_Father: {fileID: 200}
--- !u!33 &301
MeshFilter:
  m_GameObject: {fileID: 101}
  m_Mesh: {fileID: 10202, guid: 0000000000000000e000000000000000, type: 0}
--- !u!23 &401
MeshRenderer:
  m_GameObject: {fileID: 101}
  m_Enabled: 1
  m_Materials:
  - {fileID: 2100000, guid: cccccccccccccccccccccccccccccccc, type: 2}
--- !u!1 &102
GameObject:
  m_Name: KeyLight
  m_IsActive: 1
--- !u!4 &202
Transform:
  m_GameObject: {fileID: 102}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 0, y: 4, z: 0}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Children: []
  m_Father: {fileID: 0}
--- !u!108 &502
Light:
  m_GameObject: {fileID: 102}
  m_Type: 2
  m_Color: {r: 1, g: 0.9, b: 0.7, a: 1}
  m_Intensity: 2.5
  m_Range: 12
`

describe('Unity 3D prefab/scene & material composition preview', () => {
  it('parses Unity .mat PBR properties and .prefab 3D nodes/primitives/lights with LH->RH Z-flip', () => {
    const mat = parseUnityMaterialYaml(SAMPLE_MAT)
    expect(mat).not.toBeNull()
    expect(mat!.baseColor).toEqual([0.8, 0.6, 0.4, 1])
    expect(mat!.metallic).toBe(0.25)
    expect(mat!.roughness).toBeCloseTo(0.3, 4)
    expect(mat!.albedoGuid).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    expect(mat!.normalGuid).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')

    const scene = parseUnityScene3dYaml(SAMPLE_PREFAB)
    expect(scene).not.toBeNull()
    expect(scene!.nodes.length).toBe(3)
    const root = scene!.nodes.find((n) => n.name === 'CrateRoot')!
    expect(root.transform?.position).toEqual([-1, 2, 3]) // Unity LH -> Three.js RH coordinate conversion
    const body = scene!.nodes.find((n) => n.name === 'BoxBody')!
    expect(body.primitive).toBe('box')
    expect(body.materialGuids).toEqual(['cccccccccccccccccccccccccccccccc'])
    const light = scene!.nodes.find((n) => n.name === 'KeyLight')!
    expect(light.light).toMatchObject({ kind: 'omni', energy: 2.5, range: 12 })
  })

  it('resolves Unity .mat Material Ball and .prefab SceneViewer sources via Payload file-references', async () => {
    const src = await payload.create({
      collection: 'folder-sources',
      data: { name: 'UnitySrc', mappings: { win32: 'C:\\tmp\\u' }, caseSensitive: 'auto', ignore: [] },
    })

    const texAlbedo = await mkFile(payload, { sourceId: String(src.id), relPath: 'Assets/Tex/albedo.png', name: 'albedo.png', ext: 'png', assetType: 'image' })
    const matFile = await mkFile(payload, { sourceId: String(src.id), relPath: 'Assets/Mats/CrateMat.mat', name: 'CrateMat.mat', ext: 'mat', assetType: 'material' })
    const prefabFile = await mkFile(payload, { sourceId: String(src.id), relPath: 'Assets/Prefabs/Crate.prefab', name: 'Crate.prefab', ext: 'prefab', assetType: 'engine' })

    const matData = { assetKind: 'material', serialized: 'text', objectCount: 1, pbrMaterial: parseUnityMaterialYaml(SAMPLE_MAT) }
    const prefabData = { assetKind: 'prefab', serialized: 'text', objectCount: 7, scene3d: parseUnityScene3dYaml(SAMPLE_PREFAB) }

    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(matFile.id), analyzer: 'unity', analyzerVersion: 2, checksum: String(matFile.checksum), analyzedAt: new Date().toISOString(), data: matData },
    })
    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(prefabFile.id), analyzer: 'unity', analyzerVersion: 2, checksum: String(prefabFile.checksum), analyzedAt: new Date().toISOString(), data: prefabData },
    })

    // Create reference links (mat -> albedo texture, prefab -> mat)
    await payload.create({
      collection: 'file-references',
      data: { sourceFileId: String(matFile.id), targetFileId: String(texAlbedo.id), analyzer: 'unity', kind: 'unity-ref', targetPath: 'Assets/Tex/albedo.png', targetKey: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', via: 'key' },
    })
    await payload.create({
      collection: 'file-references',
      data: { sourceFileId: String(prefabFile.id), targetFileId: String(matFile.id), analyzer: 'unity', kind: 'unity-ref', targetPath: 'Assets/Mats/CrateMat.mat', targetKey: 'cccccccccccccccccccccccccccccccc', via: 'key' },
    })

    const matSource = await getPreviewSource(payload, matFile.id)
    expect(matSource.kind).toBe('material')
    if (matSource.kind === 'material') {
      expect(matSource.engine).toBe('unity')
      expect(matSource.textures.albedo?.url).toBe(`/files/${texAlbedo.id}/raw`)
      expect(matSource.textures['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']).toBeUndefined()
      expect((matSource.material as PbrMaterialData).hasAlbedoTexture).toBe(true)
    }

    const prefabSource = await getPreviewSource(payload, prefabFile.id)
    expect(prefabSource.kind).toBe('scene-3d')
    if (prefabSource.kind === 'scene-3d') {
      expect(prefabSource.engine).toBe('unity')
      expect(prefabSource.stats?.meshCount).toBe(1)
      expect(prefabSource.stats?.lightCount).toBe(1)
      expect(Object.keys(prefabSource.materials)).toContain('umat:cccccccccccccccccccccccccccccccc')
    }

    expect(await unityMaterialSource(payload, matFile as never, matData)).not.toBeNull()
    expect(await unitySceneSource(payload, prefabFile as never, prefabData)).not.toBeNull()
  })
})
