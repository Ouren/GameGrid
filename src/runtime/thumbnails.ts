/**
 * Unified server-side thumbnail resolver (`src/runtime/thumbnails.ts`).
 * Single seam resolving direct cached WebPs, GameMaker `.yy` delegated/room thumbnails,
 * and Godot `.tres` SpriteFrames first-frame thumbnails.
 */
import { createHash } from 'node:crypto'
import type { Payload } from 'payload'

import { thumbnailKeyFor } from '../lib/thumbnailKeys'
import { POSTER_ENGINE_ANALYZER } from '../preview/posterPolicy'
import type { CacheStore, FileAccess, FileDoc } from '../storage'
import { resolveGameMakerThumbnail } from './gmThumbnail'
import { sharedCache, sharedFileAccess } from './shared'

export { thumbnailKeyFor }

export interface ResolvedThumbnail {
  bytes: Uint8Array
  etag: string
}

/** Delegates a Godot SpriteFrames `.tres` thumbnail to the first resolved frame image's cached 256px WebP. */
export async function resolveGodotSpriteFramesThumbnail(
  payload: Payload,
  access: FileAccess,
  cache: CacheStore,
  doc: FileDoc,
): Promise<ResolvedThumbnail | null> {
  const res = await payload.find({
    collection: 'file-metadata',
    where: { and: [{ fileRecordId: { equals: String(doc.id) } }, { analyzer: { equals: 'godot' } }] },
    select: { data: true, error: true },
    limit: 1,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const row = res.docs[0] as { data?: unknown; error?: string | null } | undefined
  if (!row || row.error || !row.data || typeof row.data !== 'object') return null
  const data = row.data as Record<string, unknown>
  if (Array.isArray(data.spriteFrames) && data.spriteFrames.length > 0) {
    for (const anim of data.spriteFrames) {
      if (!anim || typeof anim !== 'object') continue
      const frames = (anim as { frames?: unknown }).frames
      if (!Array.isArray(frames)) continue
      for (const frame of frames) {
        if (!frame || typeof frame !== 'object') continue
        const fid = (frame as { fileRecordId?: unknown }).fileRecordId
        if (typeof fid !== 'string' && typeof fid !== 'number') continue
        const target = await access.get(fid).catch(() => null)
        if (!target || target.status !== 'present' || target.class === 'code' || !target.checksum) continue
        const tKey = thumbnailKeyFor(target.checksum)
        if (!tKey) continue
        const bytes = await cache.get(tKey)
        if (bytes) return { bytes, etag: `"${target.checksum}-256"` }
      }
    }
  }
  if (data.resourceType === 'SpriteFrames' && Array.isArray(data.extResources)) {
    for (const ext of data.extResources) {
      if (!ext || typeof ext !== 'object') continue
      const rec = ext as { type?: unknown; fileRecordId?: unknown }
      if (rec.type !== 'Texture2D') continue
      const fid = rec.fileRecordId
      if (typeof fid !== 'string' && typeof fid !== 'number') continue
      const target = await access.get(fid).catch(() => null)
      if (!target || target.status !== 'present' || target.class === 'code' || !target.checksum) continue
      const tKey = thumbnailKeyFor(target.checksum)
      if (!tKey) continue
      const bytes = await cache.get(tKey)
      if (bytes) return { bytes, etag: `"${target.checksum}-256"` }
    }
  }
  return null
}

/**
 * Resolves a file's cached 256px WebP thumbnail bytes & ETag across:
 * 1. Direct `thumbnails/<sha256>-256.webp` cache entry
 * 2. GameMaker `.yy` delegated/room overview thumbnail
 * 3. Godot `.tres` SpriteFrames first-frame thumbnail
 */
export async function resolveThumbnailBytes(
  payload: Payload,
  cache: CacheStore,
  doc: FileDoc,
  opts?: { access?: FileAccess | null },
): Promise<ResolvedThumbnail | null> {
  const key = doc.checksum ? thumbnailKeyFor(doc.checksum) : null
  let etag = doc.checksum ? `"${doc.checksum}-256"` : null
  const direct = key ? await cache.get(key) : null

  const ext = (doc.ext ?? doc.name?.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()
  if (direct && etag) {
    if (ext in POSTER_ENGINE_ANALYZER) {
      const bytesHash = createHash('sha256').update(direct).digest('hex').slice(0, 12)
      etag = `"${doc.checksum}-256-${bytesHash}"`
    }
    return { bytes: direct, etag }
  }

  const access = opts?.access ?? sharedFileAccess(payload)
  if (ext === 'yy') {
    return await resolveGameMakerThumbnail(payload, access, cache, doc).catch(() => null)
  }
  if (ext === 'tres') {
    return await resolveGodotSpriteFramesThumbnail(payload, access, cache, doc).catch(() => null)
  }
  return null
}

/** Convenience wrapper that resolves a file's thumbnail bytes by ID using the shared cache and FileAccess. */
export async function resolveThumbnailBytesById(payload: Payload, fileId: string | number): Promise<Uint8Array | null> {
  const cache = sharedCache()
  if (!cache) return null
  const access = sharedFileAccess(payload)
  const doc = await access.get(fileId).catch(() => null)
  if (!doc) return null
  const resolved = await resolveThumbnailBytes(payload, cache, doc, { access })
  return resolved?.bytes ?? null
}
