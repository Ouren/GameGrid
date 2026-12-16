/**
 * Server-side preview source builders for Unity `.mat` materials (Material Ball) and
 * Unity `.unity` / `.prefab` 3D hierarchies (Three.js `SceneViewer`), resolving 32-hex
 * GUID references strictly through indexed `file-references` (`usesOf`). Never touches `fs`.
 */
import type { Payload } from 'payload'

import type { GodotPbrMaterialData, MaterialTexRef } from '@/engine/godot/material'
import {
  MAX_SCENE_NESTING_DEPTH,
  MAX_SCENE_TOTAL_NODES,
  MAX_SCENE_TOTAL_SUBSCENES,
  type GodotPrimitiveMesh,
} from '@/engine/godot/scene3d'
import type { UnityPbrMaterialData, UnityPrimitiveKind, UnityScene3dData } from '@/engine/unity/scene3d'
import { DECODED_IMAGE_EXTS } from '@/engine/image/exts'
import { usesOf } from '@/model/references'

import type {
  GodotSceneModelAsset,
  GodotSceneResolvedMaterial,
  GodotSceneResolvedNode,
  PreviewSource,
} from './types'

type Id = string | number
interface FileRow {
  id: Id
  name: string
  relPath?: string
  ext?: string | null
  class: string
  status: string
  size?: number
}

const SCENE_MODEL_MAX_BYTES = 128 * 1024 * 1024
const MODEL_EXTS = new Set(['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'dib', 'tga', 'targa', 'pcx', 'dds', 'tif', 'tiff', 'svg'])
const rawUrl = (id: Id) => `/files/${id}/raw`
const texUrl = (f: FileRow) => (DECODED_IMAGE_EXTS.has(extOf(f)) ? `/files/${f.id}/image` : rawUrl(f.id))
const extOf = (f: { name: string; ext?: string | null }) => (f.ext ?? f.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function toGodotPbr(m: UnityPbrMaterialData): GodotPbrMaterialData {
  const mkRef = (guid: string | undefined): MaterialTexRef | undefined => (guid ? { kind: 'ext', id: guid, path: guid } : undefined)
  return {
    materialType: 'StandardMaterial3D',
    previewSupport: 'full',
    albedoColor: m.baseColor,
    ...(mkRef(m.albedoGuid) ? { albedoTexture: mkRef(m.albedoGuid) } : {}),
    metallic: m.metallic,
    metallicSpecular: 0.5,
    ...(mkRef(m.metallicGuid) ? { metallicTexture: mkRef(m.metallicGuid) } : {}),
    metallicTextureChannel: 0,
    roughness: m.roughness,
    roughnessTextureChannel: 0,
    normalEnabled: Boolean(m.normalGuid),
    normalScale: m.normalScale,
    ...(mkRef(m.normalGuid) ? { normalTexture: mkRef(m.normalGuid) } : {}),
    emissionEnabled: m.emissionEnabled,
    emissionColor: m.emissionColor,
    emissionEnergy: 1,
    emissionOperator: 'add',
    ...(mkRef(m.emissionGuid) ? { emissionTexture: mkRef(m.emissionGuid) } : {}),
    aoEnabled: Boolean(m.aoGuid),
    aoLightAffect: 0,
    ...(mkRef(m.aoGuid) ? { aoTexture: mkRef(m.aoGuid) } : {}),
    aoTextureChannel: 0,
    clearcoatEnabled: false,
    clearcoat: 0,
    clearcoatRoughness: 0.5,
    rimEnabled: false,
    rim: 1,
    rimTint: 0.5,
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

function toGodotPrimitive(kind: UnityPrimitiveKind): GodotPrimitiveMesh {
  if (kind === 'box') return { kind: 'box', size: [1, 1, 1] }
  if (kind === 'sphere') return { kind: 'sphere', radius: 0.5, height: 1 }
  if (kind === 'cylinder') return { kind: 'cylinder', topRadius: 0.5, bottomRadius: 0.5, height: 2 }
  if (kind === 'capsule') return { kind: 'capsule', radius: 0.5, height: 2 }
  if (kind === 'quad') return { kind: 'quad', size: [1, 1] }
  return { kind: 'plane', size: [10, 10] }
}

function modelKindOf(ext: string): GodotSceneModelAsset['kind'] | null {
  if (ext === 'glb' || ext === 'gltf') return 'mesh'
  if (ext === 'fbx' || ext === 'obj' || ext === 'stl' || ext === 'ply' || ext === 'dae') return ext
  return null
}

/** Resolves a Unity `.mat` file into a 3D Material Ball preview source (`godot-material`). */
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
    textures[guid] = { url: texUrl(target), rawPath: target.relPath ?? target.name }
  }

  resolveTex('albedo', uMat.albedoGuid)
  resolveTex('normal', uMat.normalGuid)
  resolveTex('metallic', uMat.metallicGuid)
  resolveTex('ao', uMat.aoGuid)
  resolveTex('emission', uMat.emissionGuid)

  return {
    kind: 'godot-material',
    fileRecordId: rootFile.id,
    material: toGodotPbr(uMat),
    textures,
    missingSlots,
  }
}

/** Resolves a Unity `.unity` scene or `.prefab` file into an interactive 3D `godot-scene` PreviewSource. */
export async function unitySceneSource(
  payload: Payload,
  rootFile: FileRow,
  rootMeta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  if (!isObj(rootMeta.scene3d) || !Array.isArray(rootMeta.scene3d.nodes)) return null

  const fileCache = new Map<string, FileRow | null>()
  const metaCache = new Map<string, Record<string, unknown> | null>()
  const guidCache = new Map<string, Map<string, FileRow>>()

  const getFile = async (id: Id): Promise<FileRow | null> => {
    const key = String(id)
    if (fileCache.has(key)) return fileCache.get(key) ?? null
    const res = await payload
      .find({ collection: 'files', where: { id: { equals: id } }, depth: 0, limit: 1, overrideAccess: true })
      .catch(() => null)
    const doc = (res?.docs[0] as unknown as FileRow | undefined) ?? null
    fileCache.set(key, doc)
    return doc
  }

  const getMeta = async (id: Id): Promise<Record<string, unknown> | null> => {
    const key = String(id)
    if (metaCache.has(key)) return metaCache.get(key) ?? null
    const res = await payload
      .find({
        collection: 'file-metadata',
        where: { and: [{ fileRecordId: { equals: key } }, { analyzer: { equals: 'unity' } }] },
        depth: 0,
        limit: 1,
        pagination: false,
        overrideAccess: true,
      })
      .catch(() => null)
    const row = res?.docs[0] as unknown as { error?: string | null; data?: unknown } | undefined
    const data = row && !row.error && isObj(row.data) ? row.data : null
    metaCache.set(key, data)
    return data
  }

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

  const nodes: GodotSceneResolvedNode[] = []
  const materials: Record<string, GodotSceneResolvedMaterial> = {}
  const missingAssets: { path: string; reason: string }[] = []
  let subSceneCount = 0
  let meshCount = 0
  let lightCount = 0
  let truncated = rootMeta.scene3d.truncated === true

  const resolveMaterialGuid = async (ownerFileId: Id, matGuid: string): Promise<string | undefined> => {
    const cacheKey = `umat:${matGuid}`
    if (materials[cacheKey]) return cacheKey
    const map = await getGuidMap(ownerFileId)
    const matFile = map.get(matGuid.toLowerCase())
    if (!matFile || extOf(matFile) !== 'mat') return undefined
    const matMeta = await getMeta(matFile.id)
    if (!matMeta || !isObj(matMeta.pbrMaterial)) return undefined
    const matSrc = await unityMaterialSource(payload, matFile, matMeta)
    if (!matSrc || matSrc.kind !== 'godot-material') return undefined
    materials[cacheKey] = {
      material: matSrc.material as GodotPbrMaterialData,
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

      let model: GodotSceneModelAsset | undefined
      if (sn.meshGuid) {
        const mf = guidMap.get(sn.meshGuid.toLowerCase())
        if (mf && mf.class !== 'code') {
          const ext = extOf(mf)
          const mk = modelKindOf(ext)
          if (mk && MODEL_EXTS.has(ext) && (typeof mf.size !== 'number' || mf.size <= SCENE_MODEL_MAX_BYTES)) {
            model = {
              kind: mk,
              url: rawUrl(mf.id),
              resolveBase: ext === 'gltf' ? `/files/${mf.id}/sibling?ref=` : '',
              fileRecordId: mf.id,
            }
          }
        } else if (missingAssets.length < 32) {
          missingAssets.push({ path: sn.meshGuid, reason: 'Referenced mesh GUID not found in project.' })
        }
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
        ...(sn.primitive ? { primitive: toGodotPrimitive(sn.primitive) } : {}),
        ...(model ? { model } : {}),
        ...(materialKey ? { materialKey } : {}),
        ...(sn.light ? { light: sn.light } : {}),
      })
      localIdxToGlobal.set(i, globalIdx)
      if (sn.primitive || model) meshCount++
      if (sn.light) lightCount++

      if (sn.prefabGuid && depth < MAX_SCENE_NESTING_DEPTH && subSceneCount < MAX_SCENE_TOTAL_SUBSCENES) {
        const pf = guidMap.get(sn.prefabGuid.toLowerCase())
        if (pf && extOf(pf) === 'prefab' && !stack.has(String(pf.id))) {
          const full = await getFile(pf.id)
          const pfMeta = await getMeta(pf.id)
          if (full && pfMeta && isObj(pfMeta.scene3d) && Array.isArray(pfMeta.scene3d.nodes)) {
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
  if (meshCount === 0 && lightCount === 0) return null

  return {
    kind: 'godot-scene',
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
