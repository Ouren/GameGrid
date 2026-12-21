/**
 * Server-side preview source builder for Godot 2D / UI / TileMap `.tscn` & `.escn` scenes.
 * Expands nested 2D sub-scenes (with cycle, depth, sub-scene, and node caps), resolves textures
 * (including `uid://` fallback via `usesOf`), external `SpriteFrames` `.tres`, and external
 * `TileSet` `.tres` atlas textures. Never touches `fs`.
 */
import type { Payload } from 'payload'

import {
  MAX_SCENE2D_NESTING_DEPTH,
  MAX_SCENE2D_SUBSCENES,
  MAX_SCENE2D_TOTAL_NODES,
  type GodotScene2dData,
  type GodotScene2dNode,
  type GodotScene2dTexRef,
  type GodotTileSetData,
} from '@/engine/godot/scene2d'
import { createGodotRefResolver } from './godotRefs'
import {
  createMissingTracker,
  expandSceneGraph,
  isSceneObj as isObj,
  type PreviewId as Id,
  type SceneFileRow as FileRow,
} from './scene3d'
import type { GodotScene2dSource, PreviewSource, Scene2dResolvedNode, Scene2dResolvedTex } from './types'

/**
 * Builds a `godot-scene-2d` PreviewSource for a `.tscn`/`.escn` file with extracted `scene2d`
 * metadata, or returns `null` when no meaningful 2D/UI nodes exist.
 */
export async function godotScene2dSource(
  payload: Payload,
  rootFile: FileRow,
  rootMeta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  const root2d = rootMeta.scene2d as GodotScene2dData | undefined
  if (!isObj(root2d) || !Array.isArray(root2d.nodes) || root2d.nodes.length === 0) return null

  const { getMeta, resolveRefFile, resolveSpriteFramesFrame, resolveTextureRef } = createGodotRefResolver(payload)

  const { missingAssets, noteMissing } = createMissingTracker()
  let truncated = false
  let spriteCount = 0
  let controlCount = 0
  let tileCount = 0
  let shapeCount = 0
  let colliderCount = 0

  const resolveTexRef = async (
    ownerFileId: Id,
    extResources: Record<string, unknown>[],
    ref: GodotScene2dTexRef | undefined,
  ): Promise<Scene2dResolvedTex | undefined> => {
    if (!ref) return undefined
    if (ref.kind === 'ext') {
      const res = await resolveTextureRef(ownerFileId, extResources, ref)
      if ('url' in res) {
        return { url: res.url, ...(ref.region ? { region: ref.region } : {}) }
      }
      noteMissing(ref.path, 'texture not found')
      return undefined
    }
    const res = await resolveSpriteFramesFrame(ownerFileId, extResources, ref)
    if ('url' in res) return res
    noteMissing(ref.path, res.reason)
    return undefined
  }

  const extResCache = new WeakMap<Record<string, unknown>, Record<string, unknown>[]>()
  const extResourcesOf = (sceneMeta: Record<string, unknown>): Record<string, unknown>[] => {
    const cached = extResCache.get(sceneMeta)
    if (cached) return cached
    const list = Array.isArray(sceneMeta.extResources) ? sceneMeta.extResources.filter(isObj) : []
    extResCache.set(sceneMeta, list)
    return list
  }

  const { nodes, subSceneCount, truncated: expandedTruncated } = await expandSceneGraph<Record<string, unknown>, GodotScene2dNode, Scene2dResolvedNode>({
    rootId: rootFile.id,
    rootPayload: rootMeta,
    maxNodes: MAX_SCENE2D_TOTAL_NODES,
    maxDepth: MAX_SCENE2D_NESTING_DEPTH,
    maxSubScenes: MAX_SCENE2D_SUBSCENES,
    getNodes: (meta) => {
      const raw2d = meta.scene2d as GodotScene2dData | undefined
      return isObj(raw2d) && Array.isArray(raw2d.nodes) ? (raw2d.nodes as GodotScene2dNode[]) : null
    },
    isTruncated: (meta) => Boolean((meta.scene2d as GodotScene2dData | undefined)?.truncated),
    getNodeParent: (n) => (isObj(n) && typeof n.parent === 'number' ? n.parent : -1),
    onMissingSubScene: (ref, reason) => {
      if (reason === 'cycle') noteMissing(ref, 'cyclic scene instance skipped')
      else if (reason === 'depth') noteMissing(ref, 'scene nesting limit reached')
      else if (reason === 'cap') noteMissing(ref, 'sub-scene limit reached')
      else noteMissing(ref, 'scene file not found')
    },
    processNode: async ({ sceneId: sceneFileId, payload: sceneMeta, node: n, mappedParent, ancestors, canNestMore, canAddSubScene, noteSubSceneSkip }) => {
      if (!isObj(n) || typeof n.name !== 'string') return null
      const extResources = extResourcesOf(sceneMeta)

      const resolved: Scene2dResolvedNode = {
        name: n.name,
        ...(n.type ? { type: n.type } : {}),
        parent: mappedParent,
        ...(n.visible === false ? { visible: false as const } : {}),
        ...(n.zIndex !== undefined ? { zIndex: n.zIndex } : {}),
        ...(n.layer !== undefined ? { layer: n.layer } : {}),
        ...(n.modulate ? { modulate: n.modulate } : {}),
        ...(n.transform ? { transform: n.transform } : {}),
        ...(n.rect ? { rect: n.rect } : {}),
        ...(n.collider ? { collider: n.collider } : {}),
        ...(n.camera ? { camera: n.camera } : {}),
      }

      if (n.sprite) {
        const tex = await resolveTexRef(sceneFileId, extResources, n.sprite.tex)
        resolved.sprite = {
          ...(tex ? { tex } : {}),
          ...(n.sprite.hframes ? { hframes: n.sprite.hframes } : {}),
          ...(n.sprite.vframes ? { vframes: n.sprite.vframes } : {}),
          ...(n.sprite.frame !== undefined ? { frame: n.sprite.frame } : {}),
          centered: n.sprite.centered,
          ...(n.sprite.offset ? { offset: n.sprite.offset } : {}),
          ...(n.sprite.flipH ? { flipH: true } : {}),
          ...(n.sprite.flipV ? { flipV: true } : {}),
        }
        spriteCount++
      }

      if (n.control) {
        const tex = await resolveTexRef(sceneFileId, extResources, n.control.tex)
        resolved.control = {
          kind: n.control.kind,
          ...(n.control.color ? { color: n.control.color } : {}),
          ...(n.control.text !== undefined ? { text: n.control.text } : {}),
          ...(tex ? { tex } : {}),
        }
        controlCount++
      }

      if (n.polygon) {
        const tex = await resolveTexRef(sceneFileId, extResources, n.polygon.tex)
        resolved.polygon = {
          points: n.polygon.points,
          ...(n.polygon.color ? { color: n.polygon.color } : {}),
          ...(tex ? { tex } : {}),
        }
        shapeCount++
      }

      if (n.line) {
        resolved.line = n.line
        shapeCount++
      }

      if (n.collider) colliderCount++

      if (n.tileMap) {
        let tileSize = n.tileMap.tileSize
        const resolvedSources: Record<number, { url?: string; regionSize: [number, number] }> = {}
        if (n.tileMap.sources) {
          for (const [sidStr, src] of Object.entries(n.tileMap.sources)) {
            const tex = await resolveTexRef(sceneFileId, extResources, src.tex)
            resolvedSources[Number(sidStr)] = { ...(tex ? { url: tex.url } : {}), regionSize: src.regionSize }
          }
        } else if (n.tileMap.tileSetExt) {
          const tsFile = await resolveRefFile(sceneFileId, extResources, n.tileMap.tileSetExt.path, n.tileMap.tileSetExt.uid)
          if (!tsFile || tsFile.status !== 'present' || tsFile.class === 'code') {
            noteMissing(n.tileMap.tileSetExt.path, 'TileSet resource not found')
          } else {
            const tsMeta = await getMeta(tsFile.id, 'godot')
            const tsData = tsMeta && isObj(tsMeta.tileSet) ? (tsMeta.tileSet as unknown as GodotTileSetData) : null
            if (tsData && Array.isArray(tsData.tileSize)) {
              tileSize = tsData.tileSize
              const tsExt = Array.isArray(tsMeta?.extResources) ? tsMeta.extResources.filter(isObj) : []
              if (isObj(tsData.sources)) {
                for (const [sidStr, src] of Object.entries(tsData.sources)) {
                  const tex = await resolveTexRef(tsFile.id, tsExt, src.tex)
                  resolvedSources[Number(sidStr)] = { ...(tex ? { url: tex.url } : {}), regionSize: src.regionSize }
                }
              }
            }
          }
        }
        resolved.tileMap = {
          tileSize,
          sources: resolvedSources,
          cells: n.tileMap.cells,
        }
        tileCount += n.tileMap.cells.length
      }

      let subScene: { id: Id; ref: string; payload: Record<string, unknown> } | undefined
      if (n.instance && /\.(tscn|escn)$/i.test(n.instance.path)) {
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
          if (subMeta && isObj(subMeta.scene2d)) {
            subScene = { id: target.id, ref: n.instance.path, payload: subMeta }
          } else {
            noteMissing(n.instance.path, subMeta ? 'no 2D nodes in instanced scene' : 'instanced scene not analyzed yet')
          }
        }
      }

      return { node: resolved, ...(subScene ? { subScene } : {}) }
    },
  })

  if (expandedTruncated) truncated = true
  if (nodes.length === 0) return null

  const out: GodotScene2dSource = {
    kind: 'godot-scene-2d',
    sceneKind: root2d.sceneKind,
    fileRecordId: rootFile.id,
    nodes,
    missingAssets,
    ...(truncated ? { truncated: true } : {}),
    stats: {
      nodeCount: nodes.length,
      spriteCount,
      controlCount,
      tileCount,
      shapeCount,
      colliderCount,
      subSceneCount,
    },
  }
  return out
}
