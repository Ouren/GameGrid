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
  type GodotSceneSprite3dRef,
} from '@/engine/godot/scene3d'
import type { SceneEnvironment, ScenePrimitiveMesh, SceneSprite3d } from '@/engine/scene3d'

import { resolveGodotTextureMap, withNeutralPbrFlags } from './godotMaterial'
import { createGodotRefResolver } from './godotRefs'
import {
  createMissingTracker,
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

  const nodes: SceneResolvedNode[] = []
  const materials: Record<string, SceneResolvedMaterial> = {}
  const { missingAssets, noteMissing } = createMissingTracker()
  const extMatKeyByFile = new Map<string, string | null>()

  let truncated = false
  let meshCount = 0
  let lightCount = 0
  let subSceneCount = 0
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
    const { textures, missingSlots } = await resolveGodotTextureMap(payload, ownerFileId, extResources, pbrSlotsOf(pbr), resolver)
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
    const { textures, missingSlots } = await resolveGodotTextureMap(payload, target.id, targetExt, pbrSlotsOf(pbr), resolver)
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

      let subSceneTarget: { file: FileRow; meta: Record<string, unknown> } | null = null

      if (n.instance) {
        if (/\.(tscn|escn)$/i.test(n.instance.path)) {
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

      const myIdx = nodes.length
      nodes.push(resolved)
      localToGlobal.set(i, myIdx)

      if (resolved.collider && (resolved.primitive || resolved.model)) colliderCount++
      else if (resolved.primitive || resolved.model || resolved.sprite3d || resolved.label3d) meshCount++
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
