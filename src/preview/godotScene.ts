/**
 * Server-side preview source builder for Godot `.tscn` 3D scene composition.
 * Expands instanced `.tscn` sub-scenes (with cycle, depth and total node caps), resolves 3D meshes
 * (`.glb`/`.gltf`/`.fbx`/`.obj`/`.stl`/`.ply`/`.dae`), primitive meshes, inline/external PBR
 * materials, and 3D lights into a single JSON-safe `GodotSceneSource`. Never touches `fs`.
 */
import type { Payload } from 'payload'

import { shaderMaterialToPbrPreview, type GodotPbrMaterialData, type GodotShaderMaterialData } from '@/engine/godot/material'
import {
  MAX_SCENE_NESTING_DEPTH,
  MAX_SCENE_TOTAL_NODES,
  MAX_SCENE_TOTAL_SUBSCENES,
  type GodotScene3dData,
  type GodotSceneMaterialRef,
  type GodotSceneNode,
  type GodotSceneSprite3dRef,
} from '@/engine/godot/scene3d'
import type { SceneEnvironment, ScenePrimitiveMesh, SceneSprite3d } from '@/engine/scene3d'

import { godotPbrTextureSlots, resolveGodotTextureMap, withNeutralPbrFlags } from './godotMaterial'
import { createGodotRefResolver } from './godotRefs'
import {
  createMissingTracker,
  expandSceneGraph,
  isSceneObj as isObj,
  MAX_MATERIALS_TOTAL,
  resolveSceneModelFile,
  sceneExtOf as extOf,
  type PreviewId as Id,
  type SceneFileRow as FileRow,
} from './scene3d'
import type {
  PreviewSource,
  Scene3dSource,
  SceneModelAsset,
  SceneResolvedMaterial,
  SceneResolvedNode,
} from './types'

const MATERIAL_EXTS = new Set(['tres', 'material'])

/**
 * Builds an engine-neutral `scene-3d` PreviewSource (`engine: 'godot'`) for a `.tscn` file with
 * extracted `scene3d` metadata, or returns `null` when no resolvable 3D geometry exists.
 */
export async function godotSceneSource(
  payload: Payload,
  rootFile: FileRow,
  rootMeta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  if (!isObj(rootMeta.scene3d) || !Array.isArray(rootMeta.scene3d.nodes)) return null

  const resolver = createGodotRefResolver(payload)
  const { getMeta, resolveRefFile, resolveSpriteFramesFrame, resolveTextureRef } = resolver

  const materials: Record<string, SceneResolvedMaterial> = {}
  const { missingAssets, noteMissing } = createMissingTracker()
  const extMatKeyByFile = new Map<string, string | null>()

  let truncated = false
  let meshCount = 0
  let lightCount = 0
  let colliderCount = 0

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
    const { textures, missingSlots } = await resolveGodotTextureMap(payload, ownerFileId, extResources, godotPbrTextureSlots(pbr), resolver)
    materials[matKey] = { material: withNeutralPbrFlags(pbr), textures, missingSlots }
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
    const { textures, missingSlots } = await resolveGodotTextureMap(payload, target.id, targetExt, godotPbrTextureSlots(pbr), resolver)
    const matKey = `extfile:${tid}`
    materials[matKey] = { material: withNeutralPbrFlags(pbr), textures, missingSlots }
    extMatKeyByFile.set(tid, matKey)
    return matKey
  }

  const resolveModelFile = async (
    ownerFileId: Id,
    extResources: Record<string, unknown>[],
    assetPath: string,
    uid?: string,
  ): Promise<SceneModelAsset | undefined> => {
    const target = await resolveRefFile(ownerFileId, extResources, assetPath, uid)
    return await resolveSceneModelFile(target, assetPath, getMeta, noteMissing)
  }

  const resolveSprite3d = async (
    ownerFileId: Id,
    extResources: Record<string, unknown>[],
    raw: GodotSceneSprite3dRef,
  ): Promise<SceneSprite3d> => {
    const out: SceneSprite3d = {
      pixelSize: raw.pixelSize,
      centered: raw.centered,
      ...(raw.hframes ? { hframes: raw.hframes } : {}),
      ...(raw.vframes ? { vframes: raw.vframes } : {}),
      ...(raw.frame !== undefined ? { frame: raw.frame } : {}),
      ...(raw.offset ? { offset: raw.offset } : {}),
      ...(raw.flipH ? { flipH: true } : {}),
      ...(raw.flipV ? { flipV: true } : {}),
      ...(raw.modulate ? { modulate: raw.modulate } : {}),
      ...(raw.billboard ? { billboard: raw.billboard } : {}),
    }
    if (!raw.texture) return out
    if (raw.texture.kind === 'ext') {
      const res = await resolveTextureRef(ownerFileId, extResources, raw.texture)
      if ('url' in res) out.textureUrl = res.url
      else noteMissing(raw.texture.path, 'sprite texture not found')
      if (raw.texture.region) out.region = raw.texture.region
    } else {
      const res = await resolveSpriteFramesFrame(ownerFileId, extResources, raw.texture)
      if ('url' in res) {
        out.textureUrl = res.url
        if (res.region) out.region = res.region
      } else {
        noteMissing(raw.texture.path, res.reason)
      }
    }
    return out
  }

  const extResCache = new WeakMap<Record<string, unknown>, Record<string, unknown>[]>()
  const extResourcesOf = (sceneMeta: Record<string, unknown>): Record<string, unknown>[] => {
    const cached = extResCache.get(sceneMeta)
    if (cached) return cached
    const list = Array.isArray(sceneMeta.extResources) ? sceneMeta.extResources.filter(isObj) : []
    extResCache.set(sceneMeta, list)
    return list
  }

  const { nodes, subSceneCount, truncated: expandedTruncated } = await expandSceneGraph<Record<string, unknown>, GodotSceneNode, SceneResolvedNode>({
    rootId: rootFile.id,
    rootPayload: rootMeta,
    maxNodes: MAX_SCENE_TOTAL_NODES,
    maxDepth: MAX_SCENE_NESTING_DEPTH,
    maxSubScenes: MAX_SCENE_TOTAL_SUBSCENES,
    getNodes: (meta) => {
      const raw3d = meta.scene3d as GodotScene3dData | undefined
      return isObj(raw3d) && Array.isArray(raw3d.nodes) ? (raw3d.nodes as GodotSceneNode[]) : null
    },
    isTruncated: (meta) => Boolean((meta.scene3d as GodotScene3dData | undefined)?.truncated),
    getNodeParent: (n) => (isObj(n) && typeof n.parent === 'number' ? n.parent : -1),
    onMissingSubScene: (ref, reason) => {
      if (reason === 'cycle') noteMissing(ref, 'cyclic scene instance skipped')
      else if (reason === 'depth') noteMissing(ref, 'scene nesting limit reached')
      else if (reason === 'cap') noteMissing(ref, 'sub-scene limit reached')
      else noteMissing(ref, 'scene file not found')
    },
    onNodeAdded: (resolved) => {
      if (resolved.collider && (resolved.primitive || resolved.model)) colliderCount++
      else if (resolved.primitive || resolved.model || resolved.sprite3d || resolved.label3d) meshCount++
      if (resolved.light) lightCount++
    },
    processNode: async ({ sceneId: sceneFileId, payload: sceneMeta, node: n, mappedParent, ancestors, canNestMore, canAddSubScene, noteSubSceneSkip }) => {
      if (!isObj(n) || typeof n.name !== 'string') return null
      const raw3d = sceneMeta.scene3d as GodotScene3dData
      const extResources = extResourcesOf(sceneMeta)

      const resolved: SceneResolvedNode = {
        name: n.name,
        ...(n.type ? { type: n.type } : {}),
        parent: mappedParent,
        ...(n.visible === false ? { visible: false as const } : {}),
        ...(n.transform ? { transform: n.transform } : {}),
        ...(n.primitive ? { primitive: n.primitive } : {}),
        ...(n.label3d ? { label3d: n.label3d } : {}),
        ...(Array.isArray(n.instances) && n.instances.length > 0 ? { instances: n.instances } : {}),
        ...(n.collider ? { collider: true as const } : {}),
        ...(n.subNodePath ? { subNodePath: n.subNodePath } : {}),
        ...(n.light ? { light: n.light } : {}),
      }

      if (n.sprite3d) {
        resolved.sprite3d = await resolveSprite3d(sceneFileId, extResources, n.sprite3d)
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

      let subScene: { id: Id; ref: string; payload: Record<string, unknown> } | undefined

      if (n.instance) {
        if (/\.(tscn|escn)$/i.test(n.instance.path)) {
          const target = await resolveRefFile(sceneFileId, extResources, n.instance.path, n.instance.uid)
          if (!target || target.status !== 'present' || target.class === 'code') {
            noteMissing(n.instance.path, !target || target.status !== 'present' ? 'scene file not found' : 'excluded (code)')
          } else if (ancestors.has(String(target.id))) {
            noteSubSceneSkip(n.instance.path, 'cycle')
          } else if (!canNestMore) {
            noteSubSceneSkip(n.instance.path, 'depth')
          } else if (!canAddSubScene) {
            noteSubSceneSkip(n.instance.path, 'cap')
          } else {
            const subMeta = await getMeta(target.id, 'godot')
            if (subMeta && isObj(subMeta.scene3d)) {
              subScene = { id: target.id, ref: n.instance.path, payload: subMeta }
            } else {
              noteMissing(n.instance.path, subMeta ? 'no 3D geometry in instanced scene' : 'instanced scene not analyzed yet')
            }
          }
        } else {
          const model = await resolveModelFile(sceneFileId, extResources, n.instance.path, n.instance.uid)
          if (model) resolved.model = model
        }
      } else if (n.meshExt) {
        if (/\.tres$/i.test(n.meshExt.path)) {
          const target = await resolveRefFile(sceneFileId, extResources, n.meshExt.path, n.meshExt.uid)
          if (!target || target.status !== 'present' || target.class === 'code') {
            noteMissing(n.meshExt.path, !target || target.status !== 'present' ? 'mesh resource not found' : 'excluded (code)')
          } else {
            const resMeta = await getMeta(target.id, 'godot')
            if (resMeta && isObj(resMeta.primitiveMesh) && typeof resMeta.primitiveMesh.kind === 'string') {
              resolved.primitive = resMeta.primitiveMesh as unknown as ScenePrimitiveMesh
            } else {
              noteMissing(n.meshExt.path, 'unsupported external mesh resource')
            }
          }
        } else {
          const model = await resolveModelFile(sceneFileId, extResources, n.meshExt.path, n.meshExt.uid)
          if (model) resolved.model = model
        }
      }

      return { node: resolved, ...(subScene ? { subScene } : {}) }
    },
  })

  if (expandedTruncated) truncated = true
  if (meshCount === 0 && colliderCount === 0) return null

  let environment: SceneEnvironment | undefined = isObj(rootMeta.scene3d.environment)
    ? (rootMeta.scene3d.environment as Scene3dSource['environment'])
    : undefined
  if (!environment && isObj(rootMeta.scene3d.environmentExt)) {
    const ee = rootMeta.scene3d.environmentExt as { path?: unknown; uid?: unknown }
    if (typeof ee.path === 'string') {
      const rootExt = Array.isArray(rootMeta.extResources) ? rootMeta.extResources.filter(isObj) : []
      const envFile = await resolveRefFile(rootFile.id, rootExt, ee.path, typeof ee.uid === 'string' ? ee.uid : undefined)
      if (envFile && envFile.status === 'present' && envFile.class !== 'code') {
        const envMeta = await getMeta(envFile.id, 'godot')
        if (envMeta && isObj(envMeta.environment)) {
          environment = envMeta.environment as SceneEnvironment
        }
      }
    }
  }

  return {
    kind: 'scene-3d',
    engine: 'godot',
    fileRecordId: rootFile.id,
    nodes,
    materials,
    missingAssets,
    ...(environment ? { environment } : {}),
    ...(truncated ? { truncated: true } : {}),
    stats: {
      nodeCount: nodes.length,
      meshCount,
      lightCount,
      subSceneCount,
      ...(colliderCount > 0 ? { colliderCount } : {}),
    },
  }
}
