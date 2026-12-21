/**
 * Server-side preview source builders for Unity `.mat` materials (Material Ball) and
 * Unity `.unity` / `.prefab` 3D hierarchies (Three.js `SceneViewer`), resolving 32-hex
 * GUID references strictly through indexed `file-references` (`usesOf`). Never touches `fs`.
 */
import type { Payload } from 'payload'

import {
  MAX_SCENE_NESTING_DEPTH,
  MAX_SCENE_TOTAL_NODES,
  MAX_SCENE_TOTAL_SUBSCENES,
  type PbrMaterialData,
  type ScenePrimitiveMesh,
} from '@/engine/scene3d'
import type { UnityPbrMaterialData, UnityPrimitiveKind, UnityScene3dData } from '@/engine/unity/scene3d'
import { usesOf } from '@/model/references'

import {
  createMissingTracker,
  createPreviewLoader,
  imagePreviewUrl,
  isSceneObj as isObj,
  MAX_MATERIALS_TOTAL,
  resolveSceneModelFile,
  sceneExtOf as extOf,
  type PreviewId as Id,
  type SceneFileRow as FileRow,
} from './scene3d'
import type {
  PreviewSource,
  SceneModelAsset,
  SceneResolvedMaterial,
  SceneResolvedNode,
} from './types'

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'dib', 'tga', 'targa', 'pcx', 'dds', 'tif', 'tiff', 'svg'])
const texUrl = (f: FileRow) => imagePreviewUrl(f)

function toNeutralPbr(m: UnityPbrMaterialData): PbrMaterialData {
  return {
    materialType: 'StandardMaterial3D',
    previewSupport: 'full',
    albedoColor: m.baseColor,
    ...(m.albedoGuid ? { hasAlbedoTexture: true } : {}),
    metallic: m.metallicGuid ? 1 : m.metallic,
    metallicSpecular: 0.5,
    metallicTextureChannel: 0,
    roughness: m.roughness,
    roughnessTextureChannel: 0,
    normalEnabled: Boolean(m.normalGuid),
    normalScale: m.normalScale,
    emissionEnabled: m.emissionEnabled,
    emissionColor: m.emissionColor,
    emissionEnergy: 1,
    emissionOperator: 'add',
    aoEnabled: Boolean(m.aoGuid),
    aoLightAffect: 0,
    aoTextureChannel: 0,
    clearcoatEnabled: false,
    clearcoat: 0,
    clearcoatRoughness: 0.5,
    rimEnabled: false,
    rim: 1,
    rimTint: 0.5,
    ...(m.heightGuid
      ? { heightEnabled: true, heightScale: m.heightScale ?? 0.04 }
      : {}),
    ...(m.transmission !== undefined && m.transmission > 0
      ? { transmissionEnabled: true, transmission: m.transmission, ior: m.ior ?? 1.5, thickness: 0.5 }
      : {}),
    ...(m.sheenGuid || (m.sheenColor && (m.sheenColor[0] > 0 || m.sheenColor[1] > 0 || m.sheenColor[2] > 0))
      ? {
          sheenEnabled: true,
          sheen: 1,
          sheenRoughness: m.sheenRoughness ?? 0.5,
          ...(m.sheenColor ? { sheenColor: m.sheenColor } : {}),
        }
      : {}),
    ...(m.anisotropyGuid || (m.anisotropy !== undefined && m.anisotropy > 0)
      ? {
          anisotropyEnabled: true,
          anisotropy: m.anisotropy ?? 0.5,
          anisotropyRotation: 0,
        }
      : {}),
    ...(m.detailAlbedoGuid || m.detailNormalGuid
      ? {
          detailEnabled: true,
          detailBlendMode: 'mul' as const,
          detailUvScale: m.detailUvScale ?? [4, 4],
          detailUvOffset: m.detailUvOffset ?? [0, 0],
          detailNormalScale: m.detailNormalScale ?? 1,
        }
      : {}),
    transparency: m.transparent ? 'alpha' : m.alphaCutoff !== undefined ? 'alpha-scissor' : 'disabled',
    alphaScissorThreshold: m.alphaCutoff ?? 0.5,
    cullMode: 'back',
    shadingMode: 'per-pixel',
    blendMode: 'mix',
    uv1Scale: [1, 1, 1],
    uv1Offset: [0, 0, 0],
    uv1Triplanar: false,
    textureFilter: 'linear-mipmap',
    vertexColorUseAsAlbedo: false,
    unsupportedFeatures: [],
  }
}

function toNeutralPrimitive(kind: UnityPrimitiveKind): ScenePrimitiveMesh {
  if (kind === 'box') return { kind: 'box', size: [1, 1, 1] }
  if (kind === 'sphere') return { kind: 'sphere', radius: 0.5, height: 1 }
  if (kind === 'cylinder') return { kind: 'cylinder', topRadius: 0.5, bottomRadius: 0.5, height: 2 }
  if (kind === 'capsule') return { kind: 'capsule', radius: 0.5, height: 2 }
  if (kind === 'quad') return { kind: 'quad', size: [1, 1] }
  return { kind: 'plane', size: [10, 10] }
}

/** Resolves a Unity `.mat` file into an engine-neutral `material` preview source (`engine: 'unity'`). */
export async function unityMaterialSource(
  payload: Payload,
  rootFile: FileRow,
  rootMeta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  if (!isObj(rootMeta.pbrMaterial)) return null
  const uMat = rootMeta.pbrMaterial as unknown as UnityPbrMaterialData
  const uses = await usesOf(payload, String(rootFile.id), { limit: 64 }).catch(() => [])
  const byGuid = new Map<string, FileRow>()
  for (const u of uses) {
    if (u.target && u.target.status === 'present' && u.targetKey) {
      byGuid.set(u.targetKey.toLowerCase(), u.target as unknown as FileRow)
    }
  }

  const textures: Record<string, { url?: string; rawPath?: string }> = {}
  const missingSlots: { slot: string; rawPath: string; reason: string }[] = []

  const resolveTex = (slot: string, guid: string | undefined) => {
    if (!guid) return
    const target = byGuid.get(guid.toLowerCase())
    if (!target) {
      missingSlots.push({ slot, rawPath: guid, reason: 'Texture GUID not found in project index.' })
      return
    }
    if (!IMAGE_EXTS.has(extOf(target))) {
      missingSlots.push({ slot, rawPath: target.relPath ?? guid, reason: 'Unsupported texture format for WebGL preview.' })
      return
    }
    textures[slot] = { url: texUrl(target), rawPath: target.relPath ?? target.name }
  }

  resolveTex('albedo', uMat.albedoGuid)
  resolveTex('normal', uMat.normalGuid)
  resolveTex('metallic', uMat.metallicGuid)
  resolveTex('ao', uMat.aoGuid)
  resolveTex('emission', uMat.emissionGuid)
  resolveTex('height', uMat.heightGuid)
  resolveTex('detailAlbedo', uMat.detailAlbedoGuid)
  resolveTex('detailNormal', uMat.detailNormalGuid)
  resolveTex('detailMask', uMat.detailMaskGuid)
  resolveTex('anisotropy', uMat.anisotropyGuid)
  resolveTex('sheen', uMat.sheenGuid)

  return {
    kind: 'material',
    engine: 'unity',
    fileRecordId: rootFile.id,
    material: toNeutralPbr(uMat),
    textures,
    missingSlots,
  }
}

/** Resolves a Unity `.unity` scene or `.prefab` file into an engine-neutral `scene-3d` PreviewSource. */
export async function unitySceneSource(
  payload: Payload,
  rootFile: FileRow,
  rootMeta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  if (!isObj(rootMeta.scene3d) || !Array.isArray(rootMeta.scene3d.nodes)) return null

  const { getFile, getMeta } = createPreviewLoader(payload)
  const guidCache = new Map<string, Map<string, FileRow>>()

  const getGuidMap = async (fileId: Id): Promise<Map<string, FileRow>> => {
    const key = String(fileId)
    if (guidCache.has(key)) return guidCache.get(key)!
    const m = new Map<string, FileRow>()
    const uses = await usesOf(payload, key, { limit: 400 }).catch(() => [])
    for (const u of uses) {
      if (u.target && u.target.status === 'present' && u.targetKey) {
        m.set(u.targetKey.toLowerCase(), u.target as unknown as FileRow)
      }
    }
    guidCache.set(key, m)
    return m
  }

  const nodes: SceneResolvedNode[] = []
  const materials: Record<string, SceneResolvedMaterial> = {}
  const { missingAssets, noteMissing } = createMissingTracker()
  let subSceneCount = 0
  let meshCount = 0
  let lightCount = 0
  let truncated = rootMeta.scene3d.truncated === true

  const resolveMaterialGuid = async (ownerFileId: Id, matGuid: string): Promise<string | undefined> => {
    const cacheKey = `umat:${matGuid.toLowerCase()}`
    if (materials[cacheKey]) return cacheKey
    if (Object.keys(materials).length >= MAX_MATERIALS_TOTAL) {
      truncated = true
      return undefined
    }
    const map = await getGuidMap(ownerFileId)
    const matFile = map.get(matGuid.toLowerCase())
    if (!matFile || extOf(matFile) !== 'mat') return undefined
    const matMeta = await getMeta(matFile.id, 'unity')
    if (!matMeta || !isObj(matMeta.pbrMaterial)) return undefined
    const matSrc = await unityMaterialSource(payload, matFile, matMeta)
    if (!matSrc || matSrc.kind !== 'material') return undefined
    materials[cacheKey] = {
      material: matSrc.material as PbrMaterialData,
      textures: matSrc.textures,
      missingSlots: matSrc.missingSlots,
    }
    return cacheKey
  }

  const expandScene = async (
    file: FileRow,
    sceneData: UnityScene3dData,
    parentIdxOffset: number,
    depth: number,
    stack: Set<string>,
  ) => {
    const guidMap = await getGuidMap(file.id)
    const localIdxToGlobal = new Map<number, number>()

    for (let i = 0; i < sceneData.nodes.length; i++) {
      if (nodes.length >= MAX_SCENE_TOTAL_NODES) {
        truncated = true
        return
      }
      const sn = sceneData.nodes[i]!
      const globalParent = sn.parent === -1 ? parentIdxOffset : (localIdxToGlobal.get(sn.parent) ?? parentIdxOffset)

      let model: SceneModelAsset | undefined
      if (sn.meshGuid) {
        const mf = guidMap.get(sn.meshGuid.toLowerCase())
        const fullMf = mf ? await getFile(mf.id) : null
        model = await resolveSceneModelFile(fullMf ?? undefined, sn.meshGuid, getMeta, noteMissing)
      }

      let materialKey: string | undefined
      if (sn.materialGuids?.length) {
        materialKey = await resolveMaterialGuid(file.id, sn.materialGuids[0]!)
      }

      const globalIdx = nodes.length
      nodes.push({
        name: sn.name,
        parent: globalParent,
        ...(sn.visible === false ? { visible: false } : {}),
        ...(sn.transform ? { transform: sn.transform } : {}),
        ...(sn.primitive ? { primitive: toNeutralPrimitive(sn.primitive) } : {}),
        ...(model ? { model } : {}),
        ...(materialKey ? { materialKey } : {}),
        ...(sn.light ? { light: sn.light } : {}),
      })
      localIdxToGlobal.set(i, globalIdx)
      if (sn.primitive || model) meshCount++
      if (sn.light) lightCount++

      if (sn.prefabGuid) {
        if (depth >= MAX_SCENE_NESTING_DEPTH || subSceneCount >= MAX_SCENE_TOTAL_SUBSCENES) {
          truncated = true
          continue
        }
        const pf = guidMap.get(sn.prefabGuid.toLowerCase())
        if (pf && extOf(pf) === 'prefab' && !stack.has(String(pf.id))) {
          const full = await getFile(pf.id)
          const pfMeta = await getMeta(pf.id, 'unity')
          if (full && pfMeta && isObj(pfMeta.scene3d) && Array.isArray(pfMeta.scene3d.nodes)) {
            if (pfMeta.scene3d.truncated === true) truncated = true
            subSceneCount++
            stack.add(String(pf.id))
            await expandScene(full, pfMeta.scene3d as unknown as UnityScene3dData, globalIdx, depth + 1, stack)
            stack.delete(String(pf.id))
          }
        }
      }
    }
  }

  await expandScene(rootFile, rootMeta.scene3d as unknown as UnityScene3dData, -1, 0, new Set([String(rootFile.id)]))
  if (meshCount === 0) return null

  return {
    kind: 'scene-3d',
    engine: 'unity',
    fileRecordId: rootFile.id,
    nodes,
    materials,
    missingAssets,
    ...(truncated ? { truncated: true } : {}),
    stats: {
      nodeCount: nodes.length,
      meshCount,
      lightCount,
      subSceneCount,
    },
  }
}
