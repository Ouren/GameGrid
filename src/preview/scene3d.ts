/**
 * Engine-neutral server-side 3D scene preview helpers shared by `godotScene.ts` and `unityScene.ts`.
 * Provides cached per-pass `files` / `file-metadata` loading, bounded `missingAssets` tracking,
 * and shared model validation (`glb`/`gltf`/`fbx`/`obj`/`stl`/`ply`/`dae` + FBX metadata).
 * Never touches `fs` or imports Three.js.
 */
import type { Payload } from 'payload'

import { BROWSER_IMAGE_EXTS, DECODED_IMAGE_EXTS, HDR_IMAGE_EXTS } from '@/engine/image/exts'
import { SCENE_MODEL_MAX_BYTES } from '@/engine/scene3d'

import type { SceneModelAsset } from './types'

export type PreviewId = string | number

export interface SceneFileRow {
  id: PreviewId
  name: string
  relPath?: string
  ext?: string | null
  class: string
  status: string
  size?: number
}

export const MAX_MISSING_ASSETS = 32
export const MAX_MATERIALS_TOTAL = 64
export const MODEL_EXTS = new Set(['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae'])

export const sceneRawUrl = (id: PreviewId): string => `/files/${id}/raw`

/** True when a file extension can be rendered directly in the browser or decoded via `/files/:id/image`. */
export function isPreviewableImageExt(ext: string, opts?: { includeHdr?: boolean }): boolean {
  const clean = ext.replace(/^\./, '').toLowerCase()
  if (opts?.includeHdr && HDR_IMAGE_EXTS.has(clean)) return true
  return BROWSER_IMAGE_EXTS.has(clean) || DECODED_IMAGE_EXTS.has(clean)
}

export type SubSceneSkipReason = 'missing' | 'cycle' | 'depth' | 'cap'

export interface ExpandSceneNodeResult<OutNode, SubScene> {
  node: OutNode
  subScene?: {
    id: PreviewId
    ref: string
    payload: SubScene
  }
}

export interface ExpandSceneGraphOptions<ScenePayload, RawNode, OutNode> {
  rootId: PreviewId
  rootPayload: ScenePayload
  maxNodes: number
  maxDepth: number
  maxSubScenes: number
  getNodes: (payload: ScenePayload) => readonly RawNode[] | null | undefined
  isTruncated?: (payload: ScenePayload) => boolean
  getNodeParent: (node: RawNode, localIndex: number) => number
  processNode: (ctx: {
    sceneId: PreviewId
    payload: ScenePayload
    node: RawNode
    localIndex: number
    mappedParent: number
    depth: number
    ancestors: ReadonlySet<string>
    canNestMore: boolean
    canAddSubScene: boolean
    noteSubSceneSkip: (ref: string, reason: SubSceneSkipReason) => void
  }) => Promise<ExpandSceneNodeResult<OutNode, ScenePayload> | null>
  onNodeAdded?: (node: OutNode, globalIndex: number) => void
  onMissingSubScene?: (ref: string, reason: SubSceneSkipReason) => void
}

/**
 * Engine-neutral bounded recursive scene-graph expander shared by Godot 3D, Godot 2D, and Unity 3D.
 * Enforces total node, nesting depth, and sub-scene caps, tracks ancestor cycles, remaps local parent
 * indices to global indices, and reports uniform skip reasons.
 */
export async function expandSceneGraph<ScenePayload, RawNode, OutNode>(
  opts: ExpandSceneGraphOptions<ScenePayload, RawNode, OutNode>,
): Promise<{ nodes: OutNode[]; subSceneCount: number; truncated: boolean }> {
  const nodes: OutNode[] = []
  let subSceneCount = 0
  let truncated = false

  const noteSkip = (ref: string, reason: SubSceneSkipReason) => {
    if (reason === 'depth' || reason === 'cap') truncated = true
    opts.onMissingSubScene?.(ref, reason)
  }

  const walk = async (
    sceneId: PreviewId,
    payload: ScenePayload,
    mountParentIdx: number,
    depth: number,
    ancestors: Set<string>,
  ): Promise<void> => {
    const rawNodes = opts.getNodes(payload)
    if (!rawNodes || !Array.isArray(rawNodes)) return
    if (opts.isTruncated?.(payload)) truncated = true

    const localToGlobal = new Map<number, number>()
    for (let i = 0; i < rawNodes.length; i++) {
      if (nodes.length >= opts.maxNodes) {
        truncated = true
        break
      }
      const rawNode = rawNodes[i]!
      const rawParent = opts.getNodeParent(rawNode, i)
      const mappedParent = i === 0 || rawParent < 0 ? mountParentIdx : (localToGlobal.get(rawParent) ?? mountParentIdx)
      const res = await opts.processNode({
        sceneId,
        payload,
        node: rawNode,
        localIndex: i,
        mappedParent,
        depth,
        ancestors,
        canNestMore: depth + 1 <= opts.maxDepth,
        canAddSubScene: subSceneCount < opts.maxSubScenes,
        noteSubSceneSkip: noteSkip,
      })
      if (!res) continue

      const globalIdx = nodes.length
      nodes.push(res.node)
      localToGlobal.set(i, globalIdx)
      opts.onNodeAdded?.(res.node, globalIdx)

      if (res.subScene) {
        const childId = String(res.subScene.id)
        if (ancestors.has(childId)) {
          noteSkip(res.subScene.ref, 'cycle')
        } else if (depth + 1 > opts.maxDepth) {
          noteSkip(res.subScene.ref, 'depth')
        } else if (subSceneCount >= opts.maxSubScenes) {
          noteSkip(res.subScene.ref, 'cap')
        } else {
          subSceneCount++
          const nextAncestors = new Set(ancestors)
          nextAncestors.add(childId)
          await walk(res.subScene.id, res.subScene.payload, globalIdx, depth + 1, nextAncestors)
        }
      }
    }
  }

  await walk(opts.rootId, opts.rootPayload, -1, 0, new Set([String(opts.rootId)]))
  return { nodes, subSceneCount, truncated }
}

/** Returns `/files/:id/image` for formats needing server PNG decoding, otherwise `/files/:id/raw`. */
export function imagePreviewUrl(file: { id: PreviewId; name: string; ext?: string | null }): string {
  return DECODED_IMAGE_EXTS.has(sceneExtOf(file)) ? `/files/${file.id}/image` : `/files/${file.id}/raw`
}

export const sceneExtOf = (f: { name: string; ext?: string | null }): string => {
  const rawExt = f.ext?.trim()
  const fromName = !rawExt && f.name.includes('.') ? f.name.slice(f.name.lastIndexOf('.') + 1) : ''
  return (rawExt || fromName).replace(/^\./, '').toLowerCase()
}

export const isSceneObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function modelKindOf(ext: string): SceneModelAsset['kind'] | null {
  if (ext === 'glb' || ext === 'gltf') return 'mesh'
  if (ext === 'fbx' || ext === 'obj' || ext === 'stl' || ext === 'ply' || ext === 'dae') return ext
  return null
}

/** Per-request cached loader for `files` and `file-metadata` docs during 3D scene resolution. */
export function createPreviewLoader(payload: Payload) {
  const fileCache = new Map<string, SceneFileRow | null>()
  const metaCache = new Map<string, Record<string, unknown> | null>()

  const getFile = async (id: PreviewId): Promise<SceneFileRow | null> => {
    const key = String(id)
    if (fileCache.has(key)) return fileCache.get(key) ?? null
    const res = await payload
      .find({ collection: 'files', where: { id: { equals: id } }, depth: 0, limit: 1, overrideAccess: true })
      .catch(() => null)
    const doc = (res?.docs[0] as unknown as SceneFileRow | undefined) ?? null
    fileCache.set(key, doc)
    return doc
  }

  const getMeta = async (id: PreviewId, analyzer: string): Promise<Record<string, unknown> | null> => {
    const key = `${analyzer}:${String(id)}`
    if (metaCache.has(key)) return metaCache.get(key) ?? null
    const res = await payload
      .find({
        collection: 'file-metadata',
        where: { and: [{ fileRecordId: { equals: keyId(id) } }, { analyzer: { equals: analyzer } }] },
        depth: 0,
        limit: 1,
        pagination: false,
        overrideAccess: true,
      })
      .catch(() => null)
    const row = res?.docs[0] as unknown as { error?: string | null; data?: unknown } | undefined
    const data = row && !row.error && isSceneObj(row.data) ? row.data : null
    metaCache.set(key, data)
    return data
  }

  const preloadFiles = async (ids: readonly PreviewId[]): Promise<void> => {
    const missing = [...new Set(ids.map(String))].filter((k) => !fileCache.has(k))
    for (let i = 0; i < missing.length; i += 400) {
      const chunk = missing.slice(i, i + 400)
      const res = await payload
        .find({
          collection: 'files',
          where: { id: { in: chunk } },
          depth: 0,
          limit: chunk.length,
          pagination: false,
          overrideAccess: true,
        })
        .catch(() => null)
      for (const k of chunk) fileCache.set(k, null)
      for (const d of res?.docs ?? []) {
        fileCache.set(String(d.id), d as unknown as SceneFileRow)
      }
    }
  }

  return { getFile, getMeta, preloadFiles }
}

const keyId = (id: PreviewId) => (typeof id === 'string' || typeof id === 'number' ? String(id) : id)

/** Deduplicated bounded collector for unresolved scene assets. */
export function createMissingTracker(max: number = MAX_MISSING_ASSETS) {
  const missingAssets: { path: string; reason: string }[] = []
  const seen = new Set<string>()
  const noteMissing = (assetPath: string, reason: string) => {
    if (missingAssets.length >= max) return
    const key = `${assetPath}|${reason}`
    if (seen.has(key)) return
    seen.add(key)
    missingAssets.push({ path: assetPath, reason })
  }
  return { missingAssets, noteMissing }
}

/** Validates an external 3D model file record and resolves FBX unit/axis metadata. */
export async function resolveSceneModelFile(
  target: SceneFileRow | null | undefined,
  assetPath: string,
  getMeta: (id: PreviewId, analyzer: string) => Promise<Record<string, unknown> | null>,
  noteMissing: (assetPath: string, reason: string) => void,
): Promise<SceneModelAsset | undefined> {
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
  const ext = sceneExtOf(target)
  const kind = modelKindOf(ext)
  if (!kind || !MODEL_EXTS.has(ext)) {
    noteMissing(assetPath, 'unsupported model format')
    return undefined
  }
  if (kind !== 'mesh' && typeof target.size === 'number' && target.size > SCENE_MODEL_MAX_BYTES) {
    noteMissing(assetPath, 'too large to preview (over 128 MB)')
    return undefined
  }
  const asset: SceneModelAsset = {
    kind,
    url: sceneRawUrl(target.id),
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
