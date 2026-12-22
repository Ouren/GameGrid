/**
 * Resolves and caches 256px WebP thumbnails for GameMaker `.yy` resources:
 * - sprite -> first resolved frame PNG's cached thumbnail
 * - font -> atlas PNG's cached thumbnail
 * - tileset / object -> referenced sprite's first frame PNG (walking parent objects safely)
 * - room -> cached server-side composited 256px WebP overview rendered via sharp from sanitized
 *   background colour, background/tile/asset/instance sprites (all read strictly through FileAccess
 *   and stored only in CacheStore), with clean fallback to a representative layer sprite.
 */
import { createHash } from 'node:crypto'
import type { Payload } from 'payload'
import sharp, { type OverlayOptions } from 'sharp'

import { gmAbgrToRgba, isObj } from '../engine/gamemaker/helpers'
import { decodeRoomForRender, decodeTileCell, type DecodedTileLayer } from '../engine/gamemaker/roomDecode'
import { getJobQueue, type JobHandle, type JobQueue } from '../jobs'
import { chunked } from '../model/tx'
import { outgoingForMany } from '../model/references'
import type { CacheStore, FileAccess, FileDoc } from '../storage'
import type { RuntimeEvent } from './events'

type RoomThumbResult = { bytes: Uint8Array; etag: string; fromCache?: boolean } | null
const GM_G = globalThis as unknown as { __ggGmRoomThumbInflight?: Map<string, Promise<RoomThumbResult>> }
const roomThumbInflight = (): Map<string, Promise<RoomThumbResult>> => (GM_G.__ggGmRoomThumbInflight ??= new Map())

const MAX_PARENT_HOPS = 8
const ROOM_THUMB_VERSION = 'v1'
const ROOM_THUMB_SIZE = 256
const MAX_ROOM_YY_BYTES = 4 * 1024 * 1024
const MAX_ROOM_SPRITE_BYTES = 8 * 1024 * 1024
const MAX_ROOM_LAYERS_RENDER = 64
const MAX_ROOM_COMPOSITES = 64
const MAX_ROOM_SPRITES = 32
const MAX_ROOM_TILE_LAYERS = 8
const MAX_ROOM_OBJECTS_RESOLVE = 64
const MAX_ROOM_REFS = 256
const MAX_INPUT_PIXELS = 4096 * 4096
const MAX_SCALE_ABS = 100
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const DEFAULT_BACKDROP = { r: 28, g: 31, b: 38 }

const validId = (v: unknown): string | number | null => (typeof v === 'string' && v.length > 0 ? v : typeof v === 'number' && Number.isFinite(v) ? v : null)
const finiteNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const extOf = (doc: { ext?: string | null; name?: string }): string =>
  (doc.ext ?? doc.name?.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

function sha256HexOf(checksum: string | null | undefined): string | null {
  if (!checksum) return null
  const m = /^sha256:([0-9a-f]{64})$/.exec(checksum)
  return m ? m[1]! : null
}

/** Versioned CacheStore key for a GameMaker room's composited 256px WebP overview thumbnail. */
export function roomThumbnailHashFor(checksum: string | null | undefined, depChecksums?: readonly string[]): string | null {
  const hex = sha256HexOf(checksum)
  if (!hex) return null
  const deps = (depChecksums ?? []).filter(Boolean).sort()
  if (deps.length === 0) return hex
  return createHash('sha256').update(hex).update('\0').update(deps.join('\0')).digest('hex')
}

export function roomThumbnailKeyFor(checksum: string | null | undefined, depChecksums?: readonly string[]): string | null {
  const hash = roomThumbnailHashFor(checksum, depChecksums)
  return hash ? `thumbnails/gm-room-${ROOM_THUMB_VERSION}-${hash}-${ROOM_THUMB_SIZE}.webp` : null
}

function delegatedThumbnailKeyFor(checksum: string | null | undefined): string | null {
  const hex = sha256HexOf(checksum)
  return hex ? `thumbnails/${hex}-${ROOM_THUMB_SIZE}.webp` : null
}

/**
 * Sanitizes a GameMaker room background colour (32-bit unsigned ABGR integer or strict `#rrggbb`
 * string) into bounded RGBA values, or returns null for untrusted/unparseable values.
 */
export function sanitizeRoomBgColor(raw: unknown): { r: number; g: number; b: number; alpha: number } | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const { r, g, b, a } = gmAbgrToRgba(raw, true)
    return { r, g, b, alpha: a / 255 }
  }
  if (typeof raw === 'string') {
    const m = /^#([0-9a-fA-F]{6})$/.exec(raw.trim())
    if (!m) return null
    const hex = m[1]!
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      alpha: 1,
    }
  }
  return null
}

/** Rejects path-traversal, drive letters, leading slashes, control characters, and oversized paths. */
export function isSafeRoomRefPath(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return false
  if (/[\u0000-\u001f\\]/.test(raw)) return false
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return false
  const segs = raw.split('/')
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..') return false
  }
  return true
}

/** Computes aspect-preserving thumbnail canvas dimensions strictly within `ROOM_THUMB_SIZE` (256px). */
export function computeRoomThumbDimensions(
  width: number,
  height: number,
): { outW: number; outH: number; scaleX: number; scaleY: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const scale = Math.min(ROOM_THUMB_SIZE / width, ROOM_THUMB_SIZE / height)
  const outW = Math.max(1, Math.min(ROOM_THUMB_SIZE, Math.round(width * scale)))
  const outH = Math.max(1, Math.min(ROOM_THUMB_SIZE, Math.round(height * scale)))
  return { outW, outH, scaleX: outW / width, scaleY: outH / height }
}

/** Strips any leading subfolder prefix above the GameMaker project root from a stored reference targetPath. */
function toProjectRelPath(roomRelPath: string | undefined, targetPath: string): string {
  const norm = targetPath.replace(/\\/g, '/')
  if (roomRelPath) {
    const parts = roomRelPath.replace(/\\/g, '/').split('/')
    if (parts.length > 3) {
      const prefix = parts.slice(0, -3).join('/') + '/'
      if (norm.startsWith(prefix)) return norm.slice(prefix.length)
    }
  }
  const idx = norm.search(/(?:^|\/)(?:sprites|objects|tilesets|paths|rooms|sequences)\//)
  return idx >= 0 ? norm.slice(idx === 0 ? 0 : idx + 1) : norm
}

async function gmMetaOf(payload: Payload, fileId: string | number): Promise<Record<string, unknown> | null> {
  const res = await payload.find({
    collection: 'file-metadata',
    where: { and: [{ fileRecordId: { equals: String(fileId) } }, { analyzer: { equals: 'gamemaker' } }] },
    select: { data: true, error: true },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })
  const row = res.docs[0] as unknown as { data?: unknown; error?: string | null } | undefined
  if (!row || row.error || !isObj(row.data)) return null
  return row.data
}

async function gmMetaMany(payload: Payload, fileIds: readonly string[]): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>()
  const unique = [...new Set(fileIds)]
  if (!unique.length) return out
  for (const part of chunked(unique, 400)) {
    const res = await payload.find({
      collection: 'file-metadata',
      where: { and: [{ fileRecordId: { in: part } }, { analyzer: { equals: 'gamemaker' } }] },
      select: { fileRecordId: true, data: true, error: true },
      depth: 0,
      limit: part.length,
      pagination: false,
      overrideAccess: true,
    })
    for (const row of res.docs as unknown as { fileRecordId?: string; data?: unknown; error?: string | null }[]) {
      if (row.fileRecordId && !row.error && isObj(row.data)) out.set(String(row.fileRecordId), row.data)
    }
  }
  return out
}

interface RefRow {
  sourceFileId: string
  kind: string
  targetPath: string
  targetFileId?: string | null
}

async function resolvedRefsOf(
  payload: Payload,
  sourceFileIds: readonly string[],
  kinds: readonly string[],
  limit = MAX_ROOM_REFS,
): Promise<RefRow[]> {
  const unique = [...new Set(sourceFileIds)]
  if (!unique.length) return []
  const bySource = await outgoingForMany(payload, unique, { kinds, excludeKinds: [] })
  const out: RefRow[] = []
  for (const id of unique) {
    for (const e of bySource.get(id) ?? []) {
      if (typeof e.targetFileId !== 'string' || e.targetFileId.length === 0) continue
      out.push({ sourceFileId: e.sourceFileId, kind: e.kind, targetPath: e.targetPath ?? '', targetFileId: e.targetFileId })
      if (out.length >= limit) return out
    }
  }
  return out
}

async function firstResolvedRefTarget(payload: Payload, sourceFileId: string | number, kind: string): Promise<string | null> {
  const rows = await resolvedRefsOf(payload, [String(sourceFileId)], [kind], 1)
  return rows[0]?.targetFileId ?? null
}

function firstFrameIdFromSpriteMeta(meta: Record<string, unknown>): string | number | null {
  if (!Array.isArray(meta.frameFiles)) return null
  for (const entry of meta.frameFiles) {
    if (!isObj(entry)) continue
    const id = validId(entry.fileRecordId)
    if (id !== null) return id
  }
  return null
}

async function firstFrameOfSpriteFile(payload: Payload, spriteFileId: string): Promise<string | number | null> {
  const meta = await gmMetaOf(payload, spriteFileId)
  if (!meta || meta.resourceType !== 'sprite') return null
  return firstFrameIdFromSpriteMeta(meta)
}

async function resolveObjectSpriteFileId(payload: Payload, objectFileId: string | number): Promise<string | null> {
  let cur = String(objectFileId)
  const visited = new Set<string>([cur])
  for (let hop = 0; hop <= MAX_PARENT_HOPS; hop++) {
    const spriteFileId = await firstResolvedRefTarget(payload, cur, 'sprite')
    if (spriteFileId) return spriteFileId
    const parentFileId = await firstResolvedRefTarget(payload, cur, 'parent-object')
    if (!parentFileId || visited.has(parentFileId)) break
    visited.add(parentFileId)
    cur = parentFileId
  }
  return null
}

function hasInvalidRoomMetaDims(meta: Record<string, unknown>): boolean {
  const w = finiteNum(meta.width)
  const h = finiteNum(meta.height)
  return (w !== undefined && w <= 0) || (h !== undefined && h <= 0)
}

async function resolveRoomFallbackSpriteFrame(payload: Payload, roomFileId: string | number): Promise<string | number | null> {
  const refs = await resolvedRefsOf(payload, [String(roomFileId)], ['background', 'asset-sprite', 'tileset', 'instance'], 64)
  for (const kind of ['background', 'asset-sprite'] as const) {
    for (const r of refs) {
      if (r.kind !== kind || !r.targetFileId) continue
      const frameId = await firstFrameOfSpriteFile(payload, r.targetFileId)
      if (frameId !== null) return frameId
    }
  }
  for (const r of refs) {
    if (r.kind !== 'tileset' || !r.targetFileId) continue
    const spriteId = await firstResolvedRefTarget(payload, r.targetFileId, 'tileset-sprite')
    if (spriteId) {
      const frameId = await firstFrameOfSpriteFile(payload, spriteId)
      if (frameId !== null) return frameId
    }
  }
  let tried = 0
  for (const r of refs) {
    if (r.kind !== 'instance' || !r.targetFileId) continue
    if (++tried > 16) break
    const spriteId = await resolveObjectSpriteFileId(payload, r.targetFileId)
    if (spriteId) {
      const frameId = await firstFrameOfSpriteFile(payload, spriteId)
      if (frameId !== null) return frameId
    }
  }
  return null
}

/**
 * Returns the fileRecordId of the image file whose thumbnail should represent a GameMaker `.yy`
 * file (sprite -> first frame, font -> atlas, tileset/object -> referenced sprite first frame,
 * room -> representative background/asset/tileset/instance sprite first frame), or null.
 */
export async function resolveGameMakerThumbnailTarget(
  payload: Payload,
  fileId: string | number,
  preloadedMeta?: Record<string, unknown> | null,
): Promise<string | number | null> {
  const meta = preloadedMeta !== undefined ? preloadedMeta : await gmMetaOf(payload, fileId)
  if (!meta || typeof meta.resourceType !== 'string') return null

  switch (meta.resourceType) {
    case 'sprite':
      return firstFrameIdFromSpriteMeta(meta)
    case 'font':
      return validId(meta.atlasFileRecordId)
    case 'tileset': {
      const spriteFileId = await firstResolvedRefTarget(payload, fileId, 'tileset-sprite')
      return spriteFileId ? firstFrameOfSpriteFile(payload, spriteFileId) : null
    }
    case 'object': {
      const spriteFileId = await resolveObjectSpriteFileId(payload, fileId)
      return spriteFileId ? firstFrameOfSpriteFile(payload, spriteFileId) : null
    }
    case 'room': {
      if (hasInvalidRoomMetaDims(meta)) return null
      return resolveRoomFallbackSpriteFrame(payload, fileId)
    }
    default:
      return null
  }
}

interface LoadedSprite {
  bytes: Buffer
  width: number
  height: number
  xorigin: number
  yorigin: number
}

interface RawRgbaImage {
  data: Buffer
  width: number
  height: number
}

interface TilesetInfo {
  spritePath: string
  tileWidth: number
  tileHeight: number
  xoff: number
  yoff: number
  hsep: number
  vsep: number
}

function blendRgb(
  base: { r: number; g: number; b: number },
  over: { r: number; g: number; b: number; alpha: number },
): { r: number; g: number; b: number } {
  const a = Math.max(0, Math.min(1, over.alpha))
  return {
    r: Math.round(over.r * a + base.r * (1 - a)),
    g: Math.round(over.g * a + base.g * (1 - a)),
    b: Math.round(over.b * a + base.b * (1 - a)),
  }
}

async function buildClippedSpriteOverlay(
  sprite: LoadedSprite,
  spriteKey: string,
  leftRoom: number,
  topRoom: number,
  wRoom: number,
  hRoom: number,
  flop: boolean,
  flip: boolean,
  dims: { outW: number; outH: number; scaleX: number; scaleY: number },
  resizeCache: Map<string, RawRgbaImage>,
): Promise<OverlayOptions | null> {
  const dx = Math.round(leftRoom * dims.scaleX)
  const dy = Math.round(topRoom * dims.scaleY)
  const dw = Math.max(1, Math.round(wRoom * dims.scaleX))
  const dh = Math.max(1, Math.round(hRoom * dims.scaleY))

  const visLeft = Math.max(0, dx)
  const visTop = Math.max(0, dy)
  const visRight = Math.min(dims.outW, dx + dw)
  const visBottom = Math.min(dims.outH, dy + dh)
  const visW = visRight - visLeft
  const visH = visBottom - visTop
  if (visW <= 0 || visH <= 0) return null

  const unclipped = visW === dw && visH === dh
  if (unclipped) {
    const cacheKey = `${spriteKey}|${visW}x${visH}|${flop ? 1 : 0}${flip ? 1 : 0}`
    let img = resizeCache.get(cacheKey)
    if (!img) {
      let pipe = sharp(sprite.bytes, { limitInputPixels: MAX_INPUT_PIXELS })
      if (flop) pipe = pipe.flop()
      if (flip) pipe = pipe.flip()
      const { data, info } = await pipe.resize(visW, visH, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      img = { data, width: info.width, height: info.height }
      if (resizeCache.size < 128) resizeCache.set(cacheKey, img)
    }
    return {
      input: img.data,
      raw: { width: img.width, height: img.height, channels: 4 },
      left: visLeft,
      top: visTop,
    }
  }

  // Clipped placement: extract only the visible source sub-rectangle so oversized sprites never allocate huge buffers.
  const cropX = visLeft - dx
  const cropY = visTop - dy
  const srcLeft = Math.max(0, Math.min(sprite.width - 1, Math.floor((cropX / dw) * sprite.width)))
  const srcTop = Math.max(0, Math.min(sprite.height - 1, Math.floor((cropY / dh) * sprite.height)))
  const srcRight = Math.max(srcLeft + 1, Math.min(sprite.width, Math.ceil(((cropX + visW) / dw) * sprite.width)))
  const srcBottom = Math.max(srcTop + 1, Math.min(sprite.height, Math.ceil(((cropY + visH) / dh) * sprite.height)))
  const srcW = srcRight - srcLeft
  const srcH = srcBottom - srcTop
  const exLeft = flop ? sprite.width - srcRight : srcLeft
  const exTop = flip ? sprite.height - srcBottom : srcTop

  let pipe = sharp(sprite.bytes, { limitInputPixels: MAX_INPUT_PIXELS }).extract({ left: exLeft, top: exTop, width: srcW, height: srcH })
  if (flop) pipe = pipe.flop()
  if (flip) pipe = pipe.flip()
  const { data, info } = await pipe.resize(visW, visH, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return {
    input: data,
    raw: { width: info.width, height: info.height, channels: 4 },
    left: visLeft,
    top: visTop,
  }
}

/** Rasterizes a GameMaker tile layer by sampling each output thumbnail pixel (bounded to <= 256x256 iterations). */
function rasterizeTileLayer(
  layer: DecodedTileLayer,
  ts: TilesetInfo,
  sheet: RawRgbaImage,
  dims: { outW: number; outH: number; scaleX: number; scaleY: number },
): Buffer | null {
  const tw = ts.tileWidth
  const th = ts.tileHeight
  const stepX = tw + ts.hsep
  const stepY = th + ts.vsep
  const sheetCols = Math.max(1, Math.floor((sheet.width - ts.xoff + ts.hsep) / Math.max(1, stepX)))
  const out = Buffer.alloc(dims.outW * dims.outH * 4)
  let drew = false

  for (let py = 0; py < dims.outH; py++) {
    const ry = (py + 0.5) / dims.scaleY - layer.y
    const row = Math.floor(ry / th)
    if (row < 0 || row >= layer.rows) continue
    const localY = ry - row * th
    const rowOff = row * layer.cols
    for (let px = 0; px < dims.outW; px++) {
      const rx = (px + 0.5) / dims.scaleX - layer.x
      const col = Math.floor(rx / tw)
      if (col < 0 || col >= layer.cols) continue
      const rawCell = layer.data[rowOff + col]
      if (!rawCell) continue
      const cell = decodeTileCell(rawCell)
      if (cell.index === 0) continue

      let u = Math.max(0, Math.min(tw - 1, Math.floor(rx - col * tw)))
      let v = Math.max(0, Math.min(th - 1, Math.floor(localY)))
      if (cell.rotate) {
        const tmp = u
        u = Math.max(0, Math.min(tw - 1, Math.floor((v / th) * tw)))
        v = Math.max(0, Math.min(th - 1, th - 1 - Math.floor((tmp / tw) * th)))
      }
      if (cell.mirror) u = tw - 1 - u
      if (cell.flip) v = th - 1 - v

      const sc = cell.index % sheetCols
      const sr = Math.floor(cell.index / sheetCols)
      const sx = ts.xoff + sc * stepX + u
      const sy = ts.yoff + sr * stepY + v
      if (sx < 0 || sy < 0 || sx >= sheet.width || sy >= sheet.height) continue

      const sIdx = (sy * sheet.width + sx) * 4
      const alpha = sheet.data[sIdx + 3]!
      if (alpha === 0) continue
      const dIdx = (py * dims.outW + px) * 4
      out[dIdx] = sheet.data[sIdx]!
      out[dIdx + 1] = sheet.data[sIdx + 1]!
      out[dIdx + 2] = sheet.data[sIdx + 2]!
      out[dIdx + 3] = alpha
      drew = true
    }
  }
  return drew ? out : null
}

/**
 * Renders (or loads from CacheStore) a composited 256px WebP overview thumbnail for a GameMaker
 * room `.yy` file. Reads only through `FileAccess` and writes only to `CacheStore`.
 */
export async function renderGameMakerRoomThumbnail(opts: {
  payload: Payload
  access: FileAccess
  cache: CacheStore
  doc: FileDoc
  meta?: Record<string, unknown> | null
}): Promise<RoomThumbResult> {
  const { payload, access, cache, doc } = opts
  if (!doc.checksum || !sha256HexOf(doc.checksum)) return null

  const gmMeta = opts.meta !== undefined ? opts.meta : await gmMetaOf(payload, doc.id)
  if (!gmMeta || gmMeta.resourceType !== 'room') return null
  if (hasInvalidRoomMetaDims(gmMeta)) return null

  const initialDims = computeRoomThumbDimensions(finiteNum(gmMeta.width) ?? 0, finiteNum(gmMeta.height) ?? 0)

  // Resolve room -> sprite/tileset/object references strictly through indexed DB tables BEFORE reading any
  // files from disk so a cached room overview performs zero FileAccess reads while invalidating immediately
  // whenever any referenced sprite PNG checksum changes.
  const roomRefs = await resolvedRefsOf(payload, [String(doc.id)], ['background', 'asset-sprite', 'tileset', 'instance'], MAX_ROOM_REFS)

  const spriteFileIds = new Map<string, string>() // projectRel -> sprite .yy fileRecordId
  const tilesetFileIds = new Map<string, string>()
  const objectFileIds = new Map<string, string>()
  for (const r of roomRefs) {
    if (!r.targetFileId) continue
    const rel = toProjectRelPath(doc.relPath, r.targetPath)
    if (!isSafeRoomRefPath(rel)) continue
    if ((r.kind === 'background' || r.kind === 'asset-sprite') && spriteFileIds.size < MAX_ROOM_SPRITES) {
      spriteFileIds.set(rel, r.targetFileId)
    } else if (r.kind === 'tileset' && tilesetFileIds.size < MAX_ROOM_TILE_LAYERS) {
      tilesetFileIds.set(rel, r.targetFileId)
    } else if (r.kind === 'instance' && objectFileIds.size < MAX_ROOM_OBJECTS_RESOLVE) {
      objectFileIds.set(rel, r.targetFileId)
    }
  }

  // Resolve tilesets -> tile dimensions + tileset sprite.
  const tilesetInfoByRel = new Map<string, TilesetInfo>()
  if (tilesetFileIds.size > 0) {
    const tsMeta = await gmMetaMany(payload, [...tilesetFileIds.values()])
    const tsRefs = await resolvedRefsOf(payload, [...tilesetFileIds.values()], ['tileset-sprite'], 64)
    const tsSpriteRefBySource = new Map<string, RefRow>()
    for (const r of tsRefs) {
      if (!tsSpriteRefBySource.has(r.sourceFileId)) tsSpriteRefBySource.set(r.sourceFileId, r)
    }
    for (const [rel, tid] of tilesetFileIds) {
      const tm = tsMeta.get(tid)
      if (!tm || tm.resourceType !== 'tileset') continue
      const tw = finiteNum(tm.tileWidth)
      const th = finiteNum(tm.tileHeight)
      if (!tw || !th || tw <= 0 || th <= 0) continue
      const sRef = tsSpriteRefBySource.get(tid)
      if (!sRef?.targetFileId) continue
      const sRel = toProjectRelPath(doc.relPath, sRef.targetPath)
      if (!isSafeRoomRefPath(sRel)) continue
      if (spriteFileIds.size < MAX_ROOM_SPRITES) spriteFileIds.set(sRel, sRef.targetFileId)
      tilesetInfoByRel.set(rel, {
        spritePath: sRel,
        tileWidth: tw,
        tileHeight: th,
        xoff: finiteNum(tm.tilexoff) ?? 0,
        yoff: finiteNum(tm.tileyoff) ?? 0,
        hsep: finiteNum(tm.tilehsep) ?? 0,
        vsep: finiteNum(tm.tilevsep) ?? 0,
      })
    }
  }

  // Resolve objects -> sprite file ID (direct or inherited up to MAX_PARENT_HOPS).
  const objectSpriteKey = new Map<string, string>() // objectRel -> spriteKey
  if (objectFileIds.size > 0) {
    for (const [objRel, oid] of objectFileIds) {
      const sid = await resolveObjectSpriteFileId(payload, oid)
      if (!sid) continue
      const key = `obj-sprite:${sid}`
      if (!spriteFileIds.has(key) && spriteFileIds.size < MAX_ROOM_SPRITES) spriteFileIds.set(key, sid)
      if (spriteFileIds.has(key)) objectSpriteKey.set(objRel, key)
    }
  }

  // Resolve frame FileDocs upfront so sprite PNG checksum changes invalidate cached room posters before decoding bytes.
  const sprMeta = spriteFileIds.size > 0 ? await gmMetaMany(payload, [...new Set(spriteFileIds.values())].slice(0, MAX_ROOM_SPRITES)) : new Map<string, Record<string, unknown>>()
  const frameDocById = new Map<string, FileDoc | null>()
  const depChecksums: string[] = []
  for (const sid of new Set(spriteFileIds.values())) {
    const sm = sprMeta.get(sid)
    if (!sm || sm.resourceType !== 'sprite') continue
    const frameId = firstFrameIdFromSpriteMeta(sm)
    if (frameId === null) continue
    const fKey = String(frameId)
    if (frameDocById.has(fKey)) continue
    const imgDoc = await access.get(frameId).catch(() => null)
    frameDocById.set(fKey, imgDoc)
    if (imgDoc?.checksum) depChecksums.push(imgDoc.checksum)
  }

  const compositeHash = roomThumbnailHashFor(doc.checksum, depChecksums)
  const cacheKey = roomThumbnailKeyFor(doc.checksum, depChecksums)
  if (!compositeHash || !cacheKey) return null
  const etag = `"sha256:${compositeHash}-gm-room-${ROOM_THUMB_VERSION}-${ROOM_THUMB_SIZE}"`

  const cached = await cache.get(cacheKey)
  if (cached) return { bytes: cached, etag, fromCache: true }

  const inflight = roomThumbInflight()
  const running = inflight.get(cacheKey)
  if (running) return running

  const task: Promise<RoomThumbResult> = (async () => {
    let room: ReturnType<typeof decodeRoomForRender>
  try {
    const rawBytes = await access.readBytes(doc.id, MAX_ROOM_YY_BYTES)
    room = decodeRoomForRender(new TextDecoder('utf-8').decode(rawBytes))
  } catch {
    return null
  }

  const dims = initialDims ?? computeRoomThumbDimensions(room.width, room.height)
  if (!dims) return null

  const visibleLayers = room.layers.filter((l) => l.visible).slice(0, MAX_ROOM_LAYERS_RENDER)
  if (visibleLayers.length === 0) return null

  // Batch-load sprite metadata and read bounded, non-code image files via FileAccess.
  const loadedSprites = new Map<string, LoadedSprite>()
  if (spriteFileIds.size > 0) {
    const loadedByFrameId = new Map<string, { bytes: Buffer; width: number; height: number } | null>()

    for (const [key, sid] of spriteFileIds) {
      const sm = sprMeta.get(sid)
      if (!sm || sm.resourceType !== 'sprite') continue
      const frameId = firstFrameIdFromSpriteMeta(sm)
      if (frameId === null) continue
      const fKey = String(frameId)
      let decoded = loadedByFrameId.get(fKey)
      if (decoded === undefined) {
        decoded = null
        try {
          const imgDoc = frameDocById.get(fKey)
          if (imgDoc && imgDoc.status === 'present' && imgDoc.class !== 'code' && IMAGE_EXTS.has(extOf(imgDoc))) {
            const raw = await access.readBytes(imgDoc.id, MAX_ROOM_SPRITE_BYTES)
            const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
            const info = await sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()
            if (info.width && info.height && info.width > 0 && info.height > 0) {
              decoded = { bytes: buf, width: info.width, height: info.height }
            }
          }
        } catch {
          // Missing, code, oversize, or corrupt sprite degrades cleanly.
        }
        loadedByFrameId.set(fKey, decoded)
      }
      if (!decoded) continue
      loadedSprites.set(key, {
        bytes: decoded.bytes,
        width: decoded.width,
        height: decoded.height,
        xorigin: finiteNum(sm.xorigin) ?? 0,
        yorigin: finiteNum(sm.yorigin) ?? 0,
      })
    }
  }

  // Composite visible layers back-to-front into an <= 256px WebP poster.
  let bg = { ...DEFAULT_BACKDROP }
  let hasExplicitBg = false
  const overlays: OverlayOptions[] = []
  const resizeCache = new Map<string, RawRgbaImage>()
  const rawSheetCache = new Map<string, RawRgbaImage>()
  let tileLayersRendered = 0

  for (const layer of visibleLayers) {
    if (layer.kind === 'Background') {
      const col = sanitizeRoomBgColor(layer.colour)
      const bgSprite = layer.spritePath && isSafeRoomRefPath(layer.spritePath) ? loadedSprites.get(layer.spritePath) : undefined
      if (bgSprite && overlays.length < MAX_ROOM_COMPOSITES) {
        try {
          if (layer.stretch) {
            const { data, info } = await sharp(bgSprite.bytes, { limitInputPixels: MAX_INPUT_PIXELS })
              .resize(dims.outW, dims.outH, { fit: 'fill' })
              .ensureAlpha()
              .raw()
              .toBuffer({ resolveWithObject: true })
            overlays.push({ input: data, raw: { width: info.width, height: info.height, channels: 4 }, left: 0, top: 0 })
          } else if (layer.htiled && layer.vtiled) {
            const sw = Math.max(1, Math.min(dims.outW, Math.round(bgSprite.width * dims.scaleX)))
            const sh = Math.max(1, Math.min(dims.outH, Math.round(bgSprite.height * dims.scaleY)))
            const { data, info } = await sharp(bgSprite.bytes, { limitInputPixels: MAX_INPUT_PIXELS })
              .resize(sw, sh, { fit: 'fill' })
              .ensureAlpha()
              .raw()
              .toBuffer({ resolveWithObject: true })
            overlays.push({ input: data, raw: { width: info.width, height: info.height, channels: 4 }, tile: true })
          } else {
            const ov = await buildClippedSpriteOverlay(
              bgSprite,
              layer.spritePath!,
              layer.x,
              layer.y,
              bgSprite.width,
              bgSprite.height,
              false,
              false,
              dims,
              resizeCache,
            )
            if (ov) overlays.push(ov)
          }
          continue
        } catch {
          // Fall through to background colour if background sprite fails to composite.
        }
      }
      if (col && col.alpha > 0) {
        if (overlays.length === 0) {
          bg = blendRgb(bg, col)
          hasExplicitBg = true
        } else if (overlays.length < MAX_ROOM_COMPOSITES) {
          const fill = Buffer.alloc(dims.outW * dims.outH * 4)
          const aByte = Math.round(col.alpha * 255)
          for (let i = 0; i < fill.length; i += 4) {
            fill[i] = col.r
            fill[i + 1] = col.g
            fill[i + 2] = col.b
            fill[i + 3] = aByte
          }
          overlays.push({ input: fill, raw: { width: dims.outW, height: dims.outH, channels: 4 }, left: 0, top: 0 })
          hasExplicitBg = true
        }
      }
    } else if (layer.kind === 'Tile') {
      if (
        tileLayersRendered >= MAX_ROOM_TILE_LAYERS ||
        overlays.length >= MAX_ROOM_COMPOSITES ||
        !layer.tilesetPath ||
        !isSafeRoomRefPath(layer.tilesetPath) ||
        layer.data.length === 0
      ) {
        continue
      }
      const ts = tilesetInfoByRel.get(layer.tilesetPath)
      const spr = ts ? loadedSprites.get(ts.spritePath) : undefined
      if (!ts || !spr) continue
      try {
        let sheet = rawSheetCache.get(ts.spritePath)
        if (!sheet) {
          const { data, info } = await sharp(spr.bytes, { limitInputPixels: MAX_INPUT_PIXELS }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
          sheet = { data, width: info.width, height: info.height }
          rawSheetCache.set(ts.spritePath, sheet)
        }
        const tileBuf = rasterizeTileLayer(layer, ts, sheet, dims)
        if (tileBuf) {
          overlays.push({ input: tileBuf, raw: { width: dims.outW, height: dims.outH, channels: 4 }, left: 0, top: 0 })
          tileLayersRendered++
        }
      } catch {
        // Ignore broken tileset image.
      }
    } else if (layer.kind === 'Asset') {
      for (const a of layer.assets) {
        if (overlays.length >= MAX_ROOM_COMPOSITES) break
        if (!isSafeRoomRefPath(a.spritePath)) continue
        const spr = loadedSprites.get(a.spritePath)
        if (!spr) continue
        const absSx = Math.min(MAX_SCALE_ABS, Math.max(0.01, Math.abs(a.scaleX)))
        const absSy = Math.min(MAX_SCALE_ABS, Math.max(0.01, Math.abs(a.scaleY)))
        const flop = a.scaleX < 0
        const flip = a.scaleY < 0
        const leftRoom = layer.x + a.x - (flop ? spr.width - spr.xorigin : spr.xorigin) * absSx
        const topRoom = layer.y + a.y - (flip ? spr.height - spr.yorigin : spr.yorigin) * absSy
        try {
          const ov = await buildClippedSpriteOverlay(spr, a.spritePath, leftRoom, topRoom, spr.width * absSx, spr.height * absSy, flop, flip, dims, resizeCache)
          if (ov) overlays.push(ov)
        } catch {
          // Skip failing sprite placement.
        }
      }
    } else if (layer.kind === 'Instance') {
      for (const inst of layer.instances) {
        if (overlays.length >= MAX_ROOM_COMPOSITES) break
        if (!isSafeRoomRefPath(inst.objectPath)) continue
        const sprKey = objectSpriteKey.get(inst.objectPath)
        const spr = sprKey ? loadedSprites.get(sprKey) : undefined
        if (!sprKey || !spr) continue
        const absSx = Math.min(MAX_SCALE_ABS, Math.max(0.01, Math.abs(inst.scaleX)))
        const absSy = Math.min(MAX_SCALE_ABS, Math.max(0.01, Math.abs(inst.scaleY)))
        const flop = inst.scaleX < 0
        const flip = inst.scaleY < 0
        const leftRoom = layer.x + inst.x - (flop ? spr.width - spr.xorigin : spr.xorigin) * absSx
        const topRoom = layer.y + inst.y - (flip ? spr.height - spr.yorigin : spr.yorigin) * absSy
        try {
          const ov = await buildClippedSpriteOverlay(spr, sprKey, leftRoom, topRoom, spr.width * absSx, spr.height * absSy, flop, flip, dims, resizeCache)
          if (ov) overlays.push(ov)
        } catch {
          // Skip failing instance placement.
        }
      }
    }
  }

  if (overlays.length === 0 && !hasExplicitBg) return null

  try {
    let base = sharp({
      create: {
        width: dims.outW,
        height: dims.outH,
        channels: 4,
        background: { r: bg.r, g: bg.g, b: bg.b, alpha: 1 },
      },
    })
    if (overlays.length > 0) base = base.composite(overlays)
    const webp = await base.webp({ quality: 80 }).toBuffer()
    const bytes = new Uint8Array(webp.buffer, webp.byteOffset, webp.byteLength)
    await cache.put(cacheKey, bytes)
    return { bytes, etag, fromCache: false }
  } catch {
    return null
  }
  })()
  inflight.set(cacheKey, task)
  try {
    return await task
  } finally {
    if (inflight.get(cacheKey) === task) inflight.delete(cacheKey)
  }
}

/**
 * Enqueues background pre-warming of GameMaker room overview thumbnails for a folder source.
 * Fast-returns `[]` when the source has no `.yy` files (zero overhead for non-GameMaker projects).
 */
export async function enqueueGameMakerRoomThumbnails(
  deps: { payload: Payload; access: FileAccess; cache: CacheStore },
  opts: { sourceId: string; queue?: JobQueue; publish?: (e: RuntimeEvent) => void },
): Promise<JobHandle<boolean>[]> {
  const byId = new Map<string, FileDoc>()
  for (let page = 1; ; page++) {
    const yyRes = await deps.payload.find({
      collection: 'files',
      where: {
        and: [
          { sourceId: { equals: opts.sourceId } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
          { ext: { equals: 'yy' } },
        ],
      },
      limit: 500,
      page,
      pagination: true,
      depth: 0,
    })
    for (const d of yyRes.docs) byId.set(String(d.id), d as unknown as FileDoc)
    if (!yyRes.hasNextPage || yyRes.docs.length === 0) break
  }
  if (byId.size === 0) return []
  const metaMap = await gmMetaMany(deps.payload, [...byId.keys()])
  const q = opts.queue ?? getJobQueue()
  const handles: JobHandle<boolean>[] = []
  for (const [idStr, meta] of metaMap) {
    if (meta.resourceType !== 'room') continue
    const doc = byId.get(idStr)
    if (!doc || !doc.checksum) continue
    handles.push(
      q.enqueue('analysis-small', { key: `gm-room:${idStr}`, priority: 2 }, async ({ signal }) => {
        if (signal.aborted) return false
        const rendered = await renderGameMakerRoomThumbnail({
          payload: deps.payload,
          access: deps.access,
          cache: deps.cache,
          doc,
          meta,
        }).catch(() => null)
        if (rendered && !rendered.fromCache && !signal.aborted && opts.publish) {
          opts.publish({ name: 'analysisDone', data: { sourceId: opts.sourceId, fileId: doc.id } })
        }
        return Boolean(rendered)
      }),
    )
  }
  return handles
}

/**
 * Resolves thumbnail bytes + ETag for a GameMaker `.yy` resource:
 * - For rooms, renders/serves the cached 256px WebP room overview first, falling back to a
 *   representative layer sprite's cached thumbnail when the room has no renderable layers.
 * - For sprites, fonts, tilesets, and objects, delegates to the underlying image's cached thumbnail.
 */
export async function resolveGameMakerThumbnail(
  payload: Payload,
  access: FileAccess,
  cache: CacheStore,
  doc: FileDoc,
): Promise<{ bytes: Uint8Array; etag: string } | null> {
  const meta = await gmMetaOf(payload, doc.id)
  if (!meta || typeof meta.resourceType !== 'string') return null

  if (meta.resourceType === 'room') {
    const rendered = await renderGameMakerRoomThumbnail({ payload, access, cache, doc, meta }).catch(() => null)
    if (rendered) return rendered
    if (hasInvalidRoomMetaDims(meta)) return null
  }

  const targetId = await resolveGameMakerThumbnailTarget(payload, doc.id, meta).catch(() => null)
  if (targetId === null) return null
  const target = await access.get(targetId).catch(() => null)
  if (!target || !target.checksum) return null
  const tKey = delegatedThumbnailKeyFor(target.checksum)
  if (!tKey) return null
  const bytes = await cache.get(tKey)
  if (!bytes) return null
  return { bytes, etag: `"${target.checksum}-256"` }
}
