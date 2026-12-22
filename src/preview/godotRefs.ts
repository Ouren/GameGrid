/**
 * Godot Reference Resolver (`src/preview/godotRefs.ts`).
 * Single server-side seam for resolving `ext_resource` paths, `uid://` references (`usesOf`),
 * `SpriteFrames` frame/region lookups, and decoded-image preview URLs across all Godot preview
 * builders (`godotScene`, `godotScene2d`, `godotMaterial`, `godotShader`, `preview/index`).
 * Caches path maps, file rows, metadata rows, and UID maps per pass for O(1) repeated lookups.
 * Never touches `fs`.
 */
import type { Payload } from 'payload'

import { HDR_IMAGE_EXTS } from '@/engine/image/exts'
import { usesOf } from '@/model/references'

import {
  createPreviewLoader,
  imagePreviewUrl,
  isPreviewableImageExt,
  isSceneObj as isObj,
  sceneExtOf as extOf,
  type PreviewId as Id,
  type SceneFileRow as FileRow,
} from './scene3d'

export { imagePreviewUrl }

/** Alias kept for clarity inside Godot preview modules. */
export const godotTextureUrl = imagePreviewUrl

/** Shared guard for instanced `.tscn`/`.escn` sub-scenes across `godotScene` and `godotScene2d`. */
export async function resolveGodotSubScene(opts: {
  resolver: GodotRefResolver
  ownerFileId: Id
  extResources: readonly Record<string, unknown>[]
  ref: { path: string; uid?: string }
  ancestors: ReadonlySet<string>
  canNestMore: boolean
  canAddSubScene: boolean
  metaKey: 'scene3d' | 'scene2d'
  emptyReason: string
  noteMissing: (path: string, reason: string) => void
  noteSubSceneSkip: (path: string, reason: 'cycle' | 'depth' | 'cap') => void
}): Promise<{ id: Id; ref: string; payload: Record<string, unknown> } | undefined> {
  const target = await opts.resolver.resolveRefFile(opts.ownerFileId, opts.extResources, opts.ref.path, opts.ref.uid)
  if (!target || target.status !== 'present' || target.class === 'code') {
    opts.noteMissing(opts.ref.path, !target || target.status !== 'present' ? 'scene file not found' : 'excluded (code)')
    return undefined
  }
  if (opts.ancestors.has(String(target.id))) {
    opts.noteSubSceneSkip(opts.ref.path, 'cycle')
    return undefined
  }
  if (!opts.canNestMore) {
    opts.noteSubSceneSkip(opts.ref.path, 'depth')
    return undefined
  }
  if (!opts.canAddSubScene) {
    opts.noteSubSceneSkip(opts.ref.path, 'cap')
    return undefined
  }
  const subMeta = await opts.resolver.getMeta(target.id, 'godot')
  if (subMeta && isObj(subMeta[opts.metaKey])) {
    return { id: target.id, ref: opts.ref.path, payload: subMeta }
  }
  opts.noteMissing(opts.ref.path, subMeta ? opts.emptyReason : 'instanced scene not analyzed yet')
  return undefined
}

/** True when a texture file extension can be decoded in the browser (directly or via `/image`). */
export function isPreviewableGodotTexture(ext: string, allowHdr = false): boolean {
  return isPreviewableImageExt(ext, { includeHdr: allowHdr })
}

export interface GodotRefResolver {
  getFile: (id: Id) => Promise<FileRow | null>
  getMeta: (id: Id, analyzer: string) => Promise<Record<string, unknown> | null>
  getUidMap: (ownerFileId: Id) => Promise<Map<string, Id>>
  resolveRefFile: (
    ownerFileId: Id,
    extResources: readonly Record<string, unknown>[],
    assetPath: string,
    uid?: string,
    opts?: { kinds?: readonly string[] },
  ) => Promise<FileRow | null>
  resolveTextureRef: (
    ownerFileId: Id,
    extResources: readonly Record<string, unknown>[],
    ref: { path: string; uid?: string },
    opts?: { allowHdr?: boolean },
  ) => Promise<{ url: string; file: FileRow } | { reason: string }>
  resolveSpriteFramesFrame: (
    ownerFileId: Id,
    extResources: readonly Record<string, unknown>[],
    ref: { path: string; uid?: string; animation?: string; frame?: number },
  ) => Promise<{ url: string; region?: { x: number; y: number; w: number; h: number } } | { reason: string }>
}

/** Creates a per-request cached Godot reference resolver over Payload's `files`, `file-metadata`, and `usesOf`. */
export function createGodotRefResolver(payload: Payload): GodotRefResolver {
  const { getFile, getMeta } = createPreviewLoader(payload)
  const usesRowsCache = new Map<string, { kind?: string | null; targetKey?: string | null; targetPath?: string | null; targetId: Id }[]>()
  const uidMapCache = new Map<string, Map<string, Id>>()
  const extPathCache = new WeakMap<readonly Record<string, unknown>[], Map<string, Id>>()

  const getPathMap = (extResources: readonly Record<string, unknown>[]): Map<string, Id> => {
    const cached = extPathCache.get(extResources)
    if (cached) return cached
    const map = new Map<string, Id>()
    for (const e of extResources) {
      if (typeof e.path === 'string' && !map.has(e.path) && (typeof e.fileRecordId === 'string' || typeof e.fileRecordId === 'number')) {
        map.set(e.path, e.fileRecordId)
      }
    }
    extPathCache.set(extResources, map)
    return map
  }

  const getUseRows = async (ownerFileId: Id) => {
    const key = String(ownerFileId)
    const cached = usesRowsCache.get(key)
    if (cached) return cached
    const uses = await usesOf(payload, key, { limit: 500 }).catch(() => [])
    const rows: { kind?: string | null; targetKey?: string | null; targetPath?: string | null; targetId: Id }[] = []
    for (const u of uses) {
      if (u.target && u.target.status === 'present') {
        rows.push({ kind: u.kind, targetKey: u.targetKey, targetPath: u.targetPath, targetId: u.target.id })
      }
    }
    usesRowsCache.set(key, rows)
    return rows
  }

  const getUidMap = async (ownerFileId: Id): Promise<Map<string, Id>> => {
    const key = String(ownerFileId)
    let byUid = uidMapCache.get(key)
    if (!byUid) {
      byUid = new Map<string, Id>()
      for (const r of await getUseRows(ownerFileId)) {
        if (r.targetKey) byUid.set(r.targetKey, r.targetId)
      }
      uidMapCache.set(key, byUid)
    }
    return new Map(byUid)
  }

  const isUsableFile = (f: FileRow | null): f is FileRow => Boolean(f && f.status === 'present' && f.class !== 'code')

  const resolveRefFile: GodotRefResolver['resolveRefFile'] = async (ownerFileId, extResources, assetPath, uid, opts) => {
    const directId = getPathMap(extResources).get(assetPath)
    if (directId !== undefined) {
      const directFile = await getFile(directId)
      if (isUsableFile(directFile)) return directFile
    }
    const rawRows = await getUseRows(ownerFileId)
    const kindSet = opts?.kinds && opts.kinds.length > 0 ? new Set(opts.kinds) : null
    const rows = kindSet ? rawRows.filter((r) => Boolean(r.kind && kindSet.has(r.kind))) : rawRows
    if (uid) {
      const hit = rows.find((r) => r.targetKey === uid)
      if (hit) {
        const f = await getFile(hit.targetId)
        if (isUsableFile(f)) return f
      }
    }
    const clean = assetPath.replace(/^res:\/\//i, '').replace(/^\.?\//, '').toLowerCase()
    if (clean) {
      const pathHit = rows.find((r) => {
        const tp = r.targetPath?.replace(/^\.?\//, '').toLowerCase()
        return Boolean(tp && (tp === clean || tp.endsWith(`/${clean}`)))
      })
      if (pathHit) {
        const f = await getFile(pathHit.targetId)
        if (isUsableFile(f)) return f
      }
      const tail = clean.replace(/^(?:\.\.\/)+/, '')
      if (tail && tail !== clean) {
        const tailHit = rows.find((r) => {
          const tp = r.targetPath?.replace(/^\.?\//, '').toLowerCase()
          return Boolean(tp && (tp === tail || tp.endsWith(`/${tail}`)))
        })
        if (tailHit) {
          const f = await getFile(tailHit.targetId)
          if (isUsableFile(f)) return f
        }
      }
    }
    return null
  }

  const resolveTextureRef: GodotRefResolver['resolveTextureRef'] = async (ownerFileId, extResources, ref, opts) => {
    const file = await resolveRefFile(ownerFileId, extResources, ref.path, ref.uid)
    if (!file || file.status !== 'present' || file.class === 'code') {
      return { reason: 'file not found in indexed folder' }
    }
    const ext = extOf(file)
    if (!isPreviewableGodotTexture(ext, opts?.allowHdr)) {
      return { reason: `.${ext || 'unknown'} textures cannot be decoded in the browser` }
    }
    const url = opts?.allowHdr && HDR_IMAGE_EXTS.has(ext) ? `/files/${file.id}/raw` : godotTextureUrl(file)
    return { url, file }
  }

  const resolveSpriteFramesFrame: GodotRefResolver['resolveSpriteFramesFrame'] = async (ownerFileId, extResources, ref) => {
    const sfFile = await resolveRefFile(ownerFileId, extResources, ref.path, ref.uid)
    if (!sfFile || sfFile.status !== 'present' || sfFile.class === 'code') {
      return { reason: 'SpriteFrames resource not found' }
    }
    const sfMeta = await getMeta(sfFile.id, 'godot')
    const sfExt = Array.isArray(sfMeta?.extResources) ? sfMeta.extResources.filter(isObj) : []
    const anims = Array.isArray(sfMeta?.spriteFrames) ? sfMeta.spriteFrames.filter(isObj) : []
    const targetAnim = (ref.animation ? anims.find((a) => a.name === ref.animation) : undefined) ?? anims[0]
    const frames = targetAnim && Array.isArray(targetAnim.frames) ? targetAnim.frames.filter(isObj) : []
    const rawFrame = typeof ref.frame === 'number' && Number.isFinite(ref.frame) ? Math.floor(ref.frame) : 0
    const chosen = frames[Math.min(Math.max(0, rawFrame), Math.max(0, frames.length - 1))]
    const frId = chosen && (typeof chosen.fileRecordId === 'string' || typeof chosen.fileRecordId === 'number') ? chosen.fileRecordId : undefined
    let texFile: FileRow | null = frId !== undefined ? await getFile(frId) : null
    if (!isUsableFile(texFile) && typeof chosen?.path === 'string') {
      texFile = await resolveRefFile(sfFile.id, sfExt, chosen.path, typeof chosen.uid === 'string' ? chosen.uid : undefined)
    }
    if (!isUsableFile(texFile)) {
      return { reason: frId !== undefined ? 'SpriteFrames frame texture not found' : 'SpriteFrames has no resolved frame texture' }
    }
    const ext = extOf(texFile)
    if (!isPreviewableGodotTexture(ext)) {
      return { reason: `.${ext || 'unknown'} textures cannot be decoded in the browser` }
    }
    const reg =
      isObj(chosen?.region) &&
      typeof chosen.region.x === 'number' &&
      typeof chosen.region.y === 'number' &&
      typeof chosen.region.w === 'number' &&
      typeof chosen.region.h === 'number'
        ? { x: chosen.region.x, y: chosen.region.y, w: chosen.region.w, h: chosen.region.h }
        : undefined
    return { url: godotTextureUrl(texFile), ...(reg ? { region: reg } : {}) }
  }

  return {
    getFile,
    getMeta,
    getUidMap,
    resolveRefFile,
    resolveTextureRef,
    resolveSpriteFramesFrame,
  }
}
