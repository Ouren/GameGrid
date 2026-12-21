/**
 * Engine-neutral server-side 3D scene preview helpers shared by `godotScene.ts` and `unityScene.ts`.
 * Provides cached per-pass `files` / `file-metadata` loading, bounded `missingAssets` tracking,
 * and shared model validation (`glb`/`gltf`/`fbx`/`obj`/`stl`/`ply`/`dae` + FBX metadata).
 * Never touches `fs` or imports Three.js.
 */
import type { Payload } from 'payload'

import { DECODED_IMAGE_EXTS } from '@/engine/image/exts'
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

  return { getFile, getMeta }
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
