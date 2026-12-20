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

  const nodes: Scene2dResolvedNode[] = []
  const { missingAssets, noteMissing } = createMissingTracker()
  let truncated = false
  let spriteCount = 0
  let controlCount = 0
  let tileCount = 0
  let shapeCount = 0
  let colliderCount = 0
  let subSceneCount = 0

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

  const expandScene = async (
    sceneFileId: Id,
    sceneMeta: Record<string, unknown>,
    mountParentIdx: number,
    depth: number,
    ancestors: Set<string>,
  ): Promise<void> => {
    const raw2d = sceneMeta.scene2d as GodotScene2dData | undefined
    if (!isObj(raw2d) || !Array.isArray(raw2d.nodes)) return
    if (raw2d.truncated) truncated = true
    const extResources = Array.isArray(sceneMeta.extResources) ? sceneMeta.extResources.filter(isObj) : []
    const localToGlobal = new Map<number, number>()

    for (let i = 0; i < raw2d.nodes.length; i++) {
      if (nodes.length >= MAX_SCENE2D_TOTAL_NODES) {
        truncated = true
        break
      }
      const n = raw2d.nodes[i] as GodotScene2dNode
      if (!isObj(n) || typeof n.name !== 'string') continue
      const mappedParent = i === 0 || n.parent < 0 ? mountParentIdx : (localToGlobal.get(n.parent) ?? mountParentIdx)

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

      let subSceneTarget: { file: FileRow; meta: Record<string, unknown> } | null = null
      if (n.instance && /\.(tscn|escn)$/i.test(n.instance.path)) {
        const target = await resolveRefFile(sceneFileId, extResources, n.instance.path, n.instance.uid)
        if (!target || target.status !== 'present' || target.class === 'code') {
          noteMissing(n.instance.path, !target || target.status !== 'present' ? 'scene file not found' : 'excluded (code)')
        } else if (ancestors.has(String(target.id))) {
          noteMissing(n.instance.path, 'cyclic scene instance skipped')
        } else if (depth + 1 > MAX_SCENE2D_NESTING_DEPTH) {
          truncated = true
          noteMissing(n.instance.path, 'scene nesting limit reached')
        } else if (subSceneCount >= MAX_SCENE2D_SUBSCENES) {
          truncated = true
          noteMissing(n.instance.path, 'sub-scene limit reached')
        } else {
          const subMeta = await getMeta(target.id, 'godot')
          if (subMeta && isObj(subMeta.scene2d)) {
            subSceneTarget = { file: target, meta: subMeta }
          } else {
            noteMissing(n.instance.path, subMeta ? 'no 2D nodes in instanced scene' : 'instanced scene not analyzed yet')
          }
        }
      }

      const myIdx = nodes.length
      nodes.push(resolved)
      localToGlobal.set(i, myIdx)

      if (subSceneTarget) {
        subSceneCount++
        const nextAncestors = new Set(ancestors)
        nextAncestors.add(String(subSceneTarget.file.id))
        await expandScene(subSceneTarget.file.id, subSceneTarget.meta, myIdx, depth + 1, nextAncestors)
      }
    }
  }

  await expandScene(rootFile.id, rootMeta, -1, 0, new Set([String(rootFile.id)]))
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
