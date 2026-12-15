/**
 * Server-side preview source builder for Godot `.tscn` 3D scene composition.
 * Expands instanced `.tscn` sub-scenes (with cycle, depth and total node caps), resolves 3D meshes
 * (`.glb`/`.gltf`/`.fbx`/`.obj`/`.stl`/`.ply`/`.dae`), primitive meshes, inline/external PBR
 * materials, and 3D lights into a single JSON-safe `GodotSceneSource`. Never touches `fs`.
 */
import type { Payload } from 'payload'

import { shaderMaterialToPbrPreview, type GodotPbrMaterialData, type GodotShaderMaterialData, type MaterialTexRef } from '@/engine/godot/material'
import {
  MAX_SCENE_NESTING_DEPTH,
  MAX_SCENE_TOTAL_NODES,
  MAX_SCENE_TOTAL_SUBSCENES,
  type GodotScene3dData,
  type GodotSceneMaterialRef,
  type GodotSceneNode,
} from '@/engine/godot/scene3d'
import { usesOf } from '@/model/references'

import { resolveGodotTextureMap } from './godotMaterial'
import type {
  GodotSceneModelAsset,
  GodotSceneResolvedMaterial,
  GodotSceneResolvedNode,
  GodotSceneSource,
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

const MAX_MISSING_ASSETS = 32
const MAX_MATERIALS_TOTAL = 64
const SCENE_MODEL_MAX_BYTES = 128 * 1024 * 1024
const MODEL_EXTS = new Set(['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae'])
const MATERIAL_EXTS = new Set(['tres', 'material'])

const rawUrl = (id: Id) => `/files/${id}/raw`
const extOf = (f: { name: string; ext?: string | null }) => (f.ext ?? f.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function pbrSlotsOf(pbr: GodotPbrMaterialData): { slot: string; ref: MaterialTexRef | undefined }[] {
  return [
    { slot: 'albedo', ref: pbr.albedoTexture },
    { slot: 'orm', ref: pbr.ormTexture },
    { slot: 'metallic', ref: pbr.metallicTexture },
    { slot: 'roughness', ref: pbr.roughnessTexture },
    { slot: 'normal', ref: pbr.normalTexture },
    { slot: 'emission', ref: pbr.emissionTexture },
    { slot: 'ao', ref: pbr.aoTexture },
    { slot: 'clearcoat', ref: pbr.clearcoatTexture },
  ]
}

function modelKindOf(ext: string): GodotSceneModelAsset['kind'] | null {
  if (ext === 'glb' || ext === 'gltf') return 'mesh'
  if (ext === 'fbx' || ext === 'obj' || ext === 'stl' || ext === 'ply' || ext === 'dae') return ext
  return null
}

/**
 * Builds a `godot-scene` PreviewSource for a `.tscn` file with extracted `scene3d` metadata, or
 * returns `null` when no resolvable 3D geometry exists in the composed hierarchy.
 */
export async function godotSceneSource(
  payload: Payload,
  rootFile: FileRow,
  rootMeta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  if (!isObj(rootMeta.scene3d) || !Array.isArray(rootMeta.scene3d.nodes)) return null

  const fileCache = new Map<string, FileRow | null>()
  const metaCache = new Map<string, Record<string, unknown> | null>()
  const usesCache = new Map<string, Map<string, Id>>()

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

  const getMeta = async (id: Id, analyzer: string): Promise<Record<string, unknown> | null> => {
    const key = `${analyzer}:${String(id)}`
    if (metaCache.has(key)) return metaCache.get(key) ?? null
    const res = await payload
      .find({
        collection: 'file-metadata',
        where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: analyzer } }] },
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

  const getUidMap = async (fileId: Id): Promise<Map<string, Id>> => {
    const key = String(fileId)
    if (usesCache.has(key)) return usesCache.get(key)!
    const byUid = new Map<string, Id>()
    const uses = await usesOf(payload, key, { limit: 200 }).catch(() => [])
    for (const u of uses) {
      if (u.target && u.target.status === 'present' && u.targetKey) byUid.set(u.targetKey, u.target.id)
    }
    usesCache.set(key, byUid)
    return byUid
  }

  const nodes: GodotSceneResolvedNode[] = []
  const materials: Record<string, GodotSceneResolvedMaterial> = {}
  const missingAssets: { path: string; reason: string }[] = []
  const missingSeen = new Set<string>()
  const extMatKeyByFile = new Map<string, string | null>()

  let truncated = false
  let meshCount = 0
  let lightCount = 0
  let subSceneCount = 0

  const noteMissing = (assetPath: string, reason: string) => {
    if (missingAssets.length >= MAX_MISSING_ASSETS) return
    const key = `${assetPath}|${reason}`
    if (missingSeen.has(key)) return
    missingSeen.add(key)
    missingAssets.push({ path: assetPath, reason })
  }

  const resolveRefFile = async (
    ownerFileId: Id,
    extResources: Record<string, unknown>[],
    assetPath: string,
    uid?: string,
  ): Promise<FileRow | null> => {
    let targetId: Id | undefined
    for (const e of extResources) {
      if (e.path === assetPath && (typeof e.fileRecordId === 'string' || typeof e.fileRecordId === 'number')) {
        targetId = e.fileRecordId
        break
      }
    }
    if (targetId === undefined && uid) {
      const uidMap = await getUidMap(ownerFileId)
      targetId = uidMap.get(uid)
    }
    if (targetId === undefined) return null
    return await getFile(targetId)
  }

  const ensureSubMaterial = async (
    ownerFileId: Id,
    extResources: Record<string, unknown>[],
    subMaterials: Record<string, GodotPbrMaterialData> | undefined,
    subId: string,
  ): Promise<string | undefined> => {
    const matKey = `f${String(ownerFileId)}:sub:${subId}`
    if (matKey in materials) return matKey
    if (Object.keys(materials).length >= MAX_MATERIALS_TOTAL) {
      truncated = true
      return undefined
    }
    const pbr = subMaterials && isObj(subMaterials[subId]) ? (subMaterials[subId] as GodotPbrMaterialData) : null
    if (!pbr || (pbr.materialType !== 'StandardMaterial3D' && pbr.materialType !== 'ORMMaterial3D')) return undefined
    const { textures, missingSlots } = await resolveGodotTextureMap(payload, ownerFileId, extResources, pbrSlotsOf(pbr))
    materials[matKey] = { material: pbr, textures, missingSlots }
    return matKey
  }

  const ensureExtMaterial = async (
    ownerFileId: Id,
    extResources: Record<string, unknown>[],
    ref: Extract<GodotSceneMaterialRef, { kind: 'ext' }>,
  ): Promise<string | undefined> => {
    const target = await resolveRefFile(ownerFileId, extResources, ref.path, ref.uid)
    if (!target || target.status !== 'present' || target.class === 'code' || !MATERIAL_EXTS.has(extOf(target))) {
      noteMissing(ref.path, !target || target.status !== 'present' ? 'material file not found' : 'excluded or unsupported material file')
      return undefined
    }
    const tid = String(target.id)
    if (extMatKeyByFile.has(tid)) return extMatKeyByFile.get(tid) ?? undefined
    if (Object.keys(materials).length >= MAX_MATERIALS_TOTAL) {
      truncated = true
      return undefined
    }
    const targetMeta = await getMeta(target.id, 'godot')
    const rawMat = targetMeta && isObj(targetMeta.material) ? targetMeta.material : null
    let pbr: GodotPbrMaterialData | null = null
    if (rawMat && (rawMat.materialType === 'StandardMaterial3D' || rawMat.materialType === 'ORMMaterial3D')) {
      pbr = rawMat as unknown as GodotPbrMaterialData
    } else if (rawMat && rawMat.materialType === 'ShaderMaterial') {
      pbr = shaderMaterialToPbrPreview(rawMat as unknown as GodotShaderMaterialData)
    }
    if (!pbr) {
      extMatKeyByFile.set(tid, null)
      return undefined
    }
    const targetExt = Array.isArray(targetMeta?.extResources) ? targetMeta.extResources.filter(isObj) : []
    const { textures, missingSlots } = await resolveGodotTextureMap(payload, target.id, targetExt, pbrSlotsOf(pbr))
    const matKey = `extfile:${tid}`
    materials[matKey] = { material: pbr, textures, missingSlots }
    extMatKeyByFile.set(tid, matKey)
    return matKey
  }

  const resolveModelFile = async (
    ownerFileId: Id,
    extResources: Record<string, unknown>[],
    assetPath: string,
    uid?: string,
  ): Promise<GodotSceneModelAsset | undefined> => {
    const target = await resolveRefFile(ownerFileId, extResources, assetPath, uid)
    if (!target) {
      noteMissing(assetPath, 'file not found in indexed folder')
      return undefined
    }
    if (target.status !== 'present') {
      noteMissing(assetPath, 'file is not present')
      return undefined
    }
    if (target.class === 'code') {
      noteMissing(assetPath, 'excluded (code)')
      return undefined
    }
    const ext = extOf(target)
    const kind = modelKindOf(ext)
    if (!kind || !MODEL_EXTS.has(ext)) {
      noteMissing(assetPath, 'unsupported model format')
      return undefined
    }
    if (kind !== 'mesh' && typeof target.size === 'number' && target.size > SCENE_MODEL_MAX_BYTES) {
      noteMissing(assetPath, 'too large to preview (over 128 MB)')
      return undefined
    }
    const asset: GodotSceneModelAsset = {
      kind,
      url: rawUrl(target.id),
      resolveBase: ext === 'glb' ? '' : `/files/${target.id}/sibling?ref=`,
      fileRecordId: target.id,
    }
    if (kind === 'fbx') {
      const fbxMeta = await getMeta(target.id, 'fbx')
      if (fbxMeta) {
        if (typeof fbxMeta.unitScaleCm === 'number' && Number.isFinite(fbxMeta.unitScaleCm) && fbxMeta.unitScaleCm > 0) {
          asset.unitScaleCm = fbxMeta.unitScaleCm
        }
        if (typeof fbxMeta.upAxis === 'number' && Number.isInteger(fbxMeta.upAxis) && fbxMeta.upAxis >= 0 && fbxMeta.upAxis <= 2) {
          asset.upAxis = fbxMeta.upAxis
        }
      }
    }
    return asset
  }

  const expandScene = async (
    sceneFileId: Id,
    sceneMeta: Record<string, unknown>,
    mountParentIdx: number,
    depth: number,
    ancestors: Set<string>,
  ): Promise<void> => {
    const raw3d = sceneMeta.scene3d as GodotScene3dData | undefined
    if (!isObj(raw3d) || !Array.isArray(raw3d.nodes)) return
    if (raw3d.truncated) truncated = true

    const extResources = Array.isArray(sceneMeta.extResources) ? sceneMeta.extResources.filter(isObj) : []
    const localToGlobal = new Map<number, number>()

    for (let i = 0; i < raw3d.nodes.length; i++) {
      if (nodes.length >= MAX_SCENE_TOTAL_NODES) {
        truncated = true
        break
      }
      const n = raw3d.nodes[i] as GodotSceneNode
      if (!isObj(n) || typeof n.name !== 'string') continue

      const mappedParent = i === 0 || n.parent < 0 ? mountParentIdx : (localToGlobal.get(n.parent) ?? mountParentIdx)
      const resolved: GodotSceneResolvedNode = {
        name: n.name,
        ...(n.type ? { type: n.type } : {}),
        parent: mappedParent,
        ...(n.visible === false ? { visible: false as const } : {}),
        ...(n.transform ? { transform: n.transform } : {}),
        ...(n.primitive ? { primitive: n.primitive } : {}),
        ...(n.subNodePath ? { subNodePath: n.subNodePath } : {}),
        ...(n.light ? { light: n.light } : {}),
      }

      const resolveMatRef = async (ref: GodotSceneMaterialRef) =>
        ref.kind === 'sub'
          ? await ensureSubMaterial(sceneFileId, extResources, raw3d.subMaterials, ref.id)
          : await ensureExtMaterial(sceneFileId, extResources, ref)

      if (n.material) {
        const key = await resolveMatRef(n.material)
        if (key) resolved.materialKey = key
      }
      if (isObj(n.surfaceMaterials)) {
        const surfKeys: Record<number, string> = {}
        for (const [rawIdx, ref] of Object.entries(n.surfaceMaterials)) {
          if (!isObj(ref)) continue
          const idx = Number(rawIdx)
          if (!Number.isInteger(idx) || idx < 0) continue
          const key = await resolveMatRef(ref as GodotSceneMaterialRef)
          if (key) surfKeys[idx] = key
        }
        if (Object.keys(surfKeys).length > 0) resolved.surfaceMaterialKeys = surfKeys
      }

      let subSceneTarget: { file: FileRow; meta: Record<string, unknown> } | null = null

      if (n.instance) {
        if (/\.tscn$/i.test(n.instance.path)) {
          const target = await resolveRefFile(sceneFileId, extResources, n.instance.path, n.instance.uid)
          if (!target || target.status !== 'present' || target.class === 'code') {
            noteMissing(n.instance.path, !target || target.status !== 'present' ? 'scene file not found' : 'excluded (code)')
          } else if (ancestors.has(String(target.id))) {
            noteMissing(n.instance.path, 'cyclic scene instance skipped')
          } else if (depth + 1 > MAX_SCENE_NESTING_DEPTH) {
            truncated = true
            noteMissing(n.instance.path, 'scene nesting limit reached')
          } else if (subSceneCount >= MAX_SCENE_TOTAL_SUBSCENES) {
            truncated = true
            noteMissing(n.instance.path, 'sub-scene limit reached')
          } else {
            const subMeta = await getMeta(target.id, 'godot')
            if (subMeta && isObj(subMeta.scene3d)) {
              subSceneTarget = { file: target, meta: subMeta }
            } else {
              noteMissing(n.instance.path, subMeta ? 'no 3D geometry in instanced scene' : 'instanced scene not analyzed yet')
            }
          }
        } else {
          const model = await resolveModelFile(sceneFileId, extResources, n.instance.path, n.instance.uid)
          if (model) resolved.model = model
        }
      } else if (n.meshExt) {
        const model = await resolveModelFile(sceneFileId, extResources, n.meshExt.path, n.meshExt.uid)
        if (model) resolved.model = model
      }

      const myIdx = nodes.length
      nodes.push(resolved)
      localToGlobal.set(i, myIdx)

      if (resolved.primitive || resolved.model) meshCount++
      if (resolved.light) lightCount++

      if (subSceneTarget) {
        subSceneCount++
        const nextAncestors = new Set(ancestors)
        nextAncestors.add(String(subSceneTarget.file.id))
        await expandScene(subSceneTarget.file.id, subSceneTarget.meta, myIdx, depth + 1, nextAncestors)
      }
    }
  }

  await expandScene(rootFile.id, rootMeta, -1, 0, new Set([String(rootFile.id)]))

  if (meshCount === 0) return null

  return {
    kind: 'godot-scene',
    fileRecordId: rootFile.id,
    nodes,
    materials,
    missingAssets,
    ...(isObj(rootMeta.scene3d.environment) ? { environment: rootMeta.scene3d.environment as GodotSceneSource['environment'] } : {}),
    ...(truncated ? { truncated: true } : {}),
    stats: {
      nodeCount: nodes.length,
      meshCount,
      lightCount,
      subSceneCount,
    },
  }
}
