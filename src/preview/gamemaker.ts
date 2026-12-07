/**
 * GameMaker preview source resolution for sprites, objects, sounds, tilesets, fonts, paths,
 * animation curves, and 2D rooms. Reads only `files`, `file-metadata`, and `file-references`
 * rows (never opens files on disk and never serves code files).
 */
import type { Payload } from 'payload'

import { outgoingForMany } from '@/model/references'

import { audioSource } from './audio'
import { deadline, within } from './quakeDeadline'
import type { PreviewSource } from './types'

type Id = string | number
export interface GmFileRow {
  id: Id
  name: string
  relPath?: string
  ext?: string | null
  class: string
  status: string
  size?: number
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const AUDIO_EXTS = new Set(['wav', 'wave', 'ogg', 'opus', 'mp3', 'flac', 'aif', 'aiff', 'aifc', 'm4a'])
const DEFAULT_GM_FPS = 15
const MAX_FRAMES = 1024
const MAX_PARENT_HOPS = 8
const ROOM_DEADLINE_MS = 4000
const ROOM_MAX_ASSETS = 512

const rawUrl = (id: Id) => `/files/${id}/raw`
const none = (reason: string): PreviewSource => ({ kind: 'none', reason })
const extOf = (f: GmFileRow) => (f.ext ?? f.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const usable = (f: GmFileRow | null): f is GmFileRow => !!f && f.status === 'present' && f.class !== 'code'
const clampFps = (n: number) => Math.min(60, Math.max(1, n))
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

async function getFile(payload: Payload, id: Id): Promise<GmFileRow | null> {
  const res = await payload.find({ collection: 'files', where: { id: { equals: id } }, depth: 0, limit: 1, overrideAccess: true })
  return (res.docs[0] as unknown as GmFileRow | undefined) ?? null
}

async function getMetadata(payload: Payload, id: Id, analyzer: string): Promise<Record<string, unknown> | null> {
  const res = await payload.find({
    collection: 'file-metadata',
    where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: analyzer } }] },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })
  const row = res.docs[0] as unknown as { data?: unknown; error?: string | null } | undefined
  if (!row || row.error || !isObj(row.data)) return null
  return row.data
}

async function getMetadataMany(payload: Payload, ids: readonly string[], analyzer: string): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>()
  const unique = [...new Set(ids)]
  for (let i = 0; i < unique.length; i += 400) {
    const batch = unique.slice(i, i + 400)
    const res = await payload.find({
      collection: 'file-metadata',
      where: { and: [{ fileRecordId: { in: batch } }, { analyzer: { equals: analyzer } }] },
      depth: 0,
      limit: batch.length,
      pagination: false,
      overrideAccess: true,
    })
    for (const row of res.docs as unknown as { fileRecordId: string; data?: unknown; error?: string | null }[]) {
      if (!row.error && isObj(row.data)) out.set(String(row.fileRecordId), row.data)
    }
  }
  return out
}

async function usableRefsById(payload: Payload, rawIds: readonly unknown[], exts: Set<string>): Promise<Map<string, GmFileRow>> {
  const unique = [...new Set(rawIds.filter((id): id is string | number => typeof id === 'string' || typeof id === 'number'))]
  const out = new Map<string, GmFileRow>()
  for (let i = 0; i < unique.length; i += 400) {
    const batch = unique.slice(i, i + 400)
    const res = await payload.find({
      collection: 'files',
      where: { id: { in: batch } },
      depth: 0,
      limit: batch.length,
      pagination: false,
      overrideAccess: true,
    })
    for (const doc of res.docs as unknown as GmFileRow[]) {
      if (usable(doc) && exts.has(extOf(doc))) out.set(String(doc.id), doc)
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

async function resolvedRefsOf(payload: Payload, sourceFileIds: readonly string[], kinds?: readonly string[]): Promise<RefRow[]> {
  if (!sourceFileIds.length) return []
  const bySource = await outgoingForMany(payload, sourceFileIds, { kinds, excludeKinds: [] })
  const out: RefRow[] = []
  for (const id of sourceFileIds) {
    for (const e of bySource.get(id) ?? []) {
      out.push({ sourceFileId: e.sourceFileId, kind: e.kind, targetPath: e.targetPath ?? '', targetFileId: e.targetFileId })
    }
  }
  return out
}

function parseBox(raw: unknown): { left: number; top: number; right: number; bottom: number } | undefined {
  if (!isObj(raw)) return undefined
  const left = finite(raw.left)
  const top = finite(raw.top)
  const right = finite(raw.right)
  const bottom = finite(raw.bottom)
  return left !== undefined && top !== undefined && right !== undefined && bottom !== undefined ? { left, top, right, bottom } : undefined
}

async function spritePreviewFromMeta(
  payload: Payload,
  meta: Record<string, unknown>,
  extra: { maskBbox?: { left: number; top: number; right: number; bottom: number } } = {},
): Promise<PreviewSource> {
  if (meta.spriteType === 1) return none('SWF vector sprites are not previewed')
  if (meta.spriteType === 2) return none('Spine skeletal sprites are not previewed')
  const entries = Array.isArray(meta.frameFiles) ? meta.frameFiles.slice(0, MAX_FRAMES) : []
  const rawLayerFiles = Array.isArray(meta.layerFiles) ? meta.layerFiles.filter(isObj) : []
  const allIds: unknown[] = entries.map((e) => (isObj(e) ? e.fileRecordId : undefined))
  for (const lf of rawLayerFiles) {
    if (Array.isArray(lf.frames)) allIds.push(...lf.frames.slice(0, MAX_FRAMES))
  }
  const byId = await usableRefsById(payload, allIds, IMAGE_EXTS)
  const frames: string[] = []
  const keptIndices: number[] = []
  const compositeMissingFrames: number[] = []
  entries.forEach((e, idx) => {
    if (!isObj(e)) return
    const id = e.fileRecordId
    const f = typeof id === 'string' || typeof id === 'number' ? byId.get(String(id)) : undefined
    if (f) {
      if (e.fromLayer === true) compositeMissingFrames.push(frames.length)
      frames.push(rawUrl(f.id))
      keptIndices.push(idx)
    }
  })
  if (!frames.length) return none('sprite has no resolvable frames')
  const speed = meta.playbackSpeed
  const type = meta.playbackSpeedType
  const perSecond = type === 0 || type === '0'
  const fps = perSecond && typeof speed === 'number' && Number.isFinite(speed) ? clampFps(speed) : DEFAULT_GM_FPS
  const out: Extract<PreviewSource, { kind: 'sprite' }> = { kind: 'sprite', frames, fps }
  if (typeof meta.width === 'number' && meta.width > 0) out.width = meta.width
  if (typeof meta.height === 'number' && meta.height > 0) out.height = meta.height
  const xo = finite(meta.xorigin)
  const yo = finite(meta.yorigin)
  if (xo !== undefined && yo !== undefined) out.origin = { x: xo, y: yo }
  const bbox = parseBox(meta.bbox)
  if (bbox) out.bbox = bbox
  if (isObj(meta.nineSlice) && meta.nineSlice.enabled === true) {
    const ns = parseBox(meta.nineSlice)
    if (ns) out.nineSlice = ns
  }
  if (meta.playback === 0) out.playback = 'once'
  else if (meta.playback === 1) out.playback = 'loop'
  else if (meta.playback === 2) out.playback = 'pingpong'
  if (Array.isArray(meta.frameDurations)) {
    const durs = keptIndices.map((idx) => {
      const v = finite((meta.frameDurations as unknown[])[idx])
      return v !== undefined && v > 0 ? v : 1
    })
    if (durs.some((d) => Math.abs(d - 1) > 1e-4)) out.frameDurations = durs
  }
  if (type === 1 || type === '1') out.speedNote = 'Speed is set per game step; previewed at 15 fps'
  if (extra.maskBbox) out.maskBbox = extra.maskBbox
  if (rawLayerFiles.length > 0 && (rawLayerFiles.length > 1 || compositeMissingFrames.length > 0)) {
    const layers = rawLayerFiles
      .map((lf) => ({
        name: typeof lf.name === 'string' ? lf.name : 'layer',
        ...(typeof lf.displayName === 'string' && lf.displayName ? { displayName: lf.displayName } : {}),
        visible: lf.visible !== false,
        opacity: finite(lf.opacity) ?? 100,
        frames: keptIndices.map((idx) => {
          const id = Array.isArray(lf.frames) ? lf.frames[idx] : null
          const f = typeof id === 'string' || typeof id === 'number' ? byId.get(String(id)) : undefined
          return f ? rawUrl(f.id) : null
        }),
      }))
      .filter((l) => l.frames.some((u) => u !== null))
    if (layers.length > 1 || (layers.length > 0 && compositeMissingFrames.length > 0)) {
      out.layers = layers
      if (compositeMissingFrames.length > 0) out.compositeMissingFrames = compositeMissingFrames
    }
  }
  return out
}

/** Walks `sprite` / `parent-object` references to find the sprite file ID an object renders with. */
async function resolveObjectSpriteId(payload: Payload, objectFileId: Id): Promise<{ spriteId: string | null; maskId: string | null }> {
  let cur = String(objectFileId)
  const visited = new Set<string>([cur])
  let spriteId: string | null = null
  let maskId: string | null = null
  for (let hop = 0; hop <= MAX_PARENT_HOPS; hop++) {
    const refs = await resolvedRefsOf(payload, [cur], ['sprite', 'mask', 'parent-object'])
    if (hop === 0) maskId = refs.find((r) => r.kind === 'mask' && r.targetFileId)?.targetFileId ?? null
    const spr = refs.find((r) => r.kind === 'sprite' && r.targetFileId)?.targetFileId ?? null
    if (spr) {
      spriteId = spr
      break
    }
    const parent = refs.find((r) => r.kind === 'parent-object' && r.targetFileId)?.targetFileId ?? null
    if (!parent || visited.has(parent)) break
    visited.add(parent)
    cur = parent
  }
  return { spriteId, maskId }
}

async function objectPreview(payload: Payload, file: GmFileRow): Promise<PreviewSource> {
  const { spriteId, maskId } = await resolveObjectSpriteId(payload, file.id)
  if (!spriteId) return none('object has no resolvable sprite')
  const spriteMeta = await getMetadata(payload, spriteId, 'gamemaker')
  if (!spriteMeta || spriteMeta.resourceType !== 'sprite') return none('object sprite is not analyzed yet')
  let maskBbox: { left: number; top: number; right: number; bottom: number } | undefined
  if (maskId) {
    const maskMeta = await getMetadata(payload, maskId, 'gamemaker')
    if (maskMeta?.resourceType === 'sprite') maskBbox = parseBox(maskMeta.bbox)
  }
  return spritePreviewFromMeta(payload, spriteMeta, { maskBbox })
}

async function soundPreview(payload: Payload, meta: Record<string, unknown>): Promise<PreviewSource> {
  const sid = meta.soundFileRecordId
  if (typeof sid !== 'string' && typeof sid !== 'number') return none('sound has no resolvable audio file')
  const audioFile = await getFile(payload, sid)
  if (!usable(audioFile) || !AUDIO_EXTS.has(extOf(audioFile))) return none('sound file is unavailable or unsupported')
  const audioMeta = await getMetadata(payload, audioFile.id, 'audio').catch(() => null)
  return audioSource(rawUrl(audioFile.id), extOf(audioFile), audioMeta)
}

async function tilesetPreview(payload: Payload, file: GmFileRow, meta: Record<string, unknown>): Promise<PreviewSource> {
  const refs = await resolvedRefsOf(payload, [String(file.id)], ['tileset-sprite'])
  const spriteId = refs.find((r) => r.targetFileId)?.targetFileId
  if (!spriteId) return none('tileset sprite could not be resolved')
  const spriteMeta = await getMetadata(payload, spriteId, 'gamemaker')
  if (!spriteMeta || spriteMeta.resourceType !== 'sprite') return none('tileset sprite is not analyzed yet')
  const entries = Array.isArray(spriteMeta.frameFiles) ? spriteMeta.frameFiles.filter(isObj) : []
  const byId = await usableRefsById(payload, entries.map((e) => e.fileRecordId), IMAGE_EXTS)
  const firstFrame = entries.map((e) => (typeof e.fileRecordId === 'string' || typeof e.fileRecordId === 'number' ? byId.get(String(e.fileRecordId)) : undefined)).find(Boolean)
  if (!firstFrame) return none('tileset sprite image could not be found')
  const tileWidth = finite(meta.tileWidth)
  const tileHeight = finite(meta.tileHeight)
  if (!tileWidth || !tileHeight || tileWidth <= 0 || tileHeight <= 0) return none('tileset has invalid tile dimensions')
  const animations = Array.isArray(meta.animations)
    ? meta.animations
        .filter(isObj)
        .map((a) => ({
          name: typeof a.name === 'string' ? a.name : 'anim',
          frames: Array.isArray(a.frames) ? a.frames.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0) : [],
        }))
        .filter((a) => a.frames.length > 0)
    : undefined
  return {
    kind: 'gm-tileset',
    name: typeof meta.name === 'string' && meta.name ? meta.name : file.name,
    imageUrl: rawUrl(firstFrame.id),
    ...(typeof spriteMeta.width === 'number' && spriteMeta.width > 0 ? { width: spriteMeta.width } : {}),
    ...(typeof spriteMeta.height === 'number' && spriteMeta.height > 0 ? { height: spriteMeta.height } : {}),
    tileWidth,
    tileHeight,
    xoff: finite(meta.tilexoff) ?? 0,
    yoff: finite(meta.tileyoff) ?? 0,
    hsep: finite(meta.tilehsep) ?? 0,
    vsep: finite(meta.tilevsep) ?? 0,
    ...(finite(meta.tileCount) !== undefined ? { tileCount: finite(meta.tileCount) } : {}),
    ...(animations?.length ? { animations } : {}),
    ...(finite(meta.animationSpeed) !== undefined ? { animationSpeed: finite(meta.animationSpeed) } : {}),
  }
}

async function fontPreview(payload: Payload, file: GmFileRow, meta: Record<string, unknown>): Promise<PreviewSource> {
  const aid = meta.atlasFileRecordId
  if (typeof aid !== 'string' && typeof aid !== 'number') return none('font atlas image could not be found')
  const atlas = await getFile(payload, aid)
  if (!usable(atlas) || !IMAGE_EXTS.has(extOf(atlas))) return none('font atlas image is unavailable')
  const glyphs = Array.isArray(meta.glyphs)
    ? meta.glyphs
        .filter(isObj)
        .map((g) => ({
          ch: finite(g.ch) ?? -1,
          x: finite(g.x) ?? 0,
          y: finite(g.y) ?? 0,
          w: finite(g.w) ?? 0,
          h: finite(g.h) ?? 0,
          shift: finite(g.shift) ?? 0,
          offset: finite(g.offset) ?? 0,
        }))
        .filter((g) => g.ch >= 0 && g.w >= 0 && g.h >= 0)
    : []
  return {
    kind: 'gm-font',
    name: typeof meta.name === 'string' && meta.name ? meta.name : file.name,
    ...(typeof meta.fontName === 'string' && meta.fontName ? { fontName: meta.fontName } : {}),
    ...(finite(meta.size) !== undefined ? { size: finite(meta.size) } : {}),
    atlasUrl: rawUrl(atlas.id),
    glyphs,
  }
}

function pathPreview(file: GmFileRow, meta: Record<string, unknown>): PreviewSource {
  const points = Array.isArray(meta.points)
    ? meta.points
        .filter(isObj)
        .map((p) => ({ x: finite(p.x), y: finite(p.y), speed: finite(p.speed) ?? 100 }))
        .filter((p): p is { x: number; y: number; speed: number } => p.x !== undefined && p.y !== undefined)
    : []
  if (!points.length) return none('path has no points')
  return {
    kind: 'gm-path',
    name: typeof meta.name === 'string' && meta.name ? meta.name : file.name,
    closed: meta.closed === true,
    pathKind: finite(meta.kind) ?? 0,
    precision: finite(meta.precision) ?? 4,
    points,
  }
}

function curvePreview(file: GmFileRow, meta: Record<string, unknown>): PreviewSource {
  const channels = Array.isArray(meta.channels)
    ? meta.channels
        .filter(isObj)
        .map((ch) => ({
          name: typeof ch.name === 'string' && ch.name ? ch.name : 'channel',
          colour: finite(ch.colour) ?? 0xff0000ff,
          points: Array.isArray(ch.points)
            ? ch.points
                .filter(isObj)
                .map((p) => ({ x: finite(p.x), y: finite(p.y) }))
                .filter((p): p is { x: number; y: number } => p.x !== undefined && p.y !== undefined)
            : [],
        }))
        .filter((ch) => ch.points.length > 0)
    : []
  if (!channels.length) return none('animation curve has no channels')
  return {
    kind: 'gm-curve',
    name: typeof meta.name === 'string' && meta.name ? meta.name : file.name,
    curveFunction: finite(meta.curveFunction) ?? 0,
    channels,
  }
}

/** Strips the project folder prefix from a stored targetPath to obtain the GameMaker project-relative path ("sprites/s_a/s_a.yy"). */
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

function sequencePreview(file: GmFileRow, meta: Record<string, unknown>): PreviewSource {
  const tracks = Array.isArray(meta.tracks)
    ? meta.tracks
        .filter(isObj)
        .map((t) => ({
          name: typeof t.name === 'string' && t.name ? t.name : 'track',
          trackType: typeof t.trackType === 'string' && t.trackType ? t.trackType : 'Unknown',
          keyframes: finite(t.keyframes) ?? 0,
        }))
    : []
  return {
    kind: 'gm-sequence',
    name: typeof meta.name === 'string' && meta.name ? meta.name : file.name,
    length: finite(meta.length) ?? 60,
    playback: finite(meta.playback) ?? 1,
    playbackSpeed: finite(meta.playbackSpeed) ?? 30,
    ...(typeof meta.playbackSpeedType === 'number' || typeof meta.playbackSpeedType === 'string' ? { playbackSpeedType: meta.playbackSpeedType } : {}),
    ...(finite(meta.xorigin) !== undefined ? { xorigin: finite(meta.xorigin) } : {}),
    ...(finite(meta.yorigin) !== undefined ? { yorigin: finite(meta.yorigin) } : {}),
    trackCount: finite(meta.trackCount) ?? tracks.length,
    trackKinds: isObj(meta.trackKinds)
      ? Object.fromEntries(
          Object.entries(meta.trackKinds).filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1])),
        )
      : {},
    tracks,
  }
}

async function resolveParentRoomChain(
  payload: Payload,
  startId: Id,
): Promise<{ parentIds: string[]; fallbackWidth?: number; fallbackHeight?: number }> {
  const visited = new Set<string>([String(startId)])
  const childFirst: string[] = []
  let cur = String(startId)
  let fallbackWidth: number | undefined
  let fallbackHeight: number | undefined
  for (let hop = 0; hop < MAX_PARENT_HOPS; hop++) {
    const refs = await resolvedRefsOf(payload, [cur], ['parent-room'])
    const parentId = refs.find((r) => r.targetFileId)?.targetFileId
    if (!parentId || visited.has(parentId)) break
    visited.add(parentId)
    childFirst.push(parentId)
    if (fallbackWidth === undefined || fallbackHeight === undefined) {
      const pMeta = await getMetadata(payload, parentId, 'gamemaker')
      const pw = finite(pMeta?.width)
      const ph = finite(pMeta?.height)
      if (fallbackWidth === undefined && pw && pw > 0) fallbackWidth = pw
      if (fallbackHeight === undefined && ph && ph > 0) fallbackHeight = ph
    }
    cur = parentId
  }
  return { parentIds: childFirst.reverse(), fallbackWidth, fallbackHeight }
}

async function roomPreview(payload: Payload, file: GmFileRow, meta: Record<string, unknown>): Promise<PreviewSource> {
  const chain = typeof meta.parentRoomPath === 'string' && meta.parentRoomPath
    ? await resolveParentRoomChain(payload, file.id)
    : { parentIds: [] }
  const width = finite(meta.width) ?? chain.fallbackWidth
  const height = finite(meta.height) ?? chain.fallbackHeight
  if (!width || !height || width <= 0 || height <= 0) return none('GameMaker rooms without readable dimensions cannot be previewed')

  const check = deadline(ROOM_DEADLINE_MS)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), ROOM_DEADLINE_MS)
  let incomplete = false
  const missingSprites = new Set<string>()
  const sprites: Record<string, { url: string; width?: number; height?: number; xorigin?: number; yorigin?: number }> = Object.create(null)
  const tilesets: Record<string, { spritePath: string; tileWidth: number; tileHeight: number; xoff: number; yoff: number; hsep: number; vsep: number; outColumns?: number }> = Object.create(null)
  const objects: Record<string, { name: string; spritePath: string | null; visible?: boolean; fileId: string | number }> = Object.create(null)
  const paths: Record<string, { closed: boolean; kind: number; precision: number; points: { x: number; y: number; speed: number }[] }> = Object.create(null)

  const runBounded = async <T>(work: Promise<T>): Promise<T | null> => {
    try {
      await check()
      return await within(work, ac.signal)
    } catch {
      incomplete = true
      return null
    }
  }

  try {
    // 1. Direct and inherited parentRoom references emitted by the room analyzer.
    const roomSourceIds = [...chain.parentIds, String(file.id)]
    const allRefs = (await runBounded(resolvedRefsOf(payload, roomSourceIds, ['background', 'tileset', 'asset-sprite', 'instance', 'path']))) ?? []
    const refsBySource = new Map<string, RefRow[]>()
    for (const r of allRefs) {
      const list = refsBySource.get(r.sourceFileId)
      if (list) list.push(r)
      else refsBySource.set(r.sourceFileId, [r])
    }

    const spriteFileIds = new Map<string, string>() // projectRel -> fileRecordId
    const tilesetFileIds = new Map<string, string>()
    const objectFileIds = new Map<string, string>()
    const pathFileIds = new Map<string, string>()

    for (const srcId of roomSourceIds) {
      for (const r of refsBySource.get(srcId) ?? []) {
        const rel = toProjectRelPath(file.relPath, r.targetPath)
        if (!r.targetFileId) {
          if (r.kind === 'background' || r.kind === 'asset-sprite') missingSprites.add(rel)
          continue
        }
        if ((r.kind === 'background' || r.kind === 'asset-sprite') && spriteFileIds.size < ROOM_MAX_ASSETS) spriteFileIds.set(rel, r.targetFileId)
        else if (r.kind === 'tileset' && tilesetFileIds.size < 64) tilesetFileIds.set(rel, r.targetFileId)
        else if (r.kind === 'instance' && objectFileIds.size < ROOM_MAX_ASSETS) objectFileIds.set(rel, r.targetFileId)
        else if (r.kind === 'path' && pathFileIds.size < 64) pathFileIds.set(rel, r.targetFileId)
      }
    }

    // 2. Resolve tilesets -> their metadata & sprite refs; objects -> their metadata & sprite/parent refs; paths -> metadata.
    const secondHopIds = [...tilesetFileIds.values(), ...objectFileIds.values(), ...pathFileIds.values()]
    const secondMeta = secondHopIds.length && !incomplete ? (await runBounded(getMetadataMany(payload, secondHopIds, 'gamemaker'))) ?? new Map<string, Record<string, unknown>>() : new Map<string, Record<string, unknown>>()
    const secondRefs =
      (tilesetFileIds.size || objectFileIds.size) && !incomplete
        ? (await runBounded(resolvedRefsOf(payload, [...tilesetFileIds.values(), ...objectFileIds.values()], ['tileset-sprite', 'sprite', 'parent-object']))) ?? []
        : []

    const refBySource = new Map<string, RefRow[]>()
    for (const r of secondRefs) {
      const list = refBySource.get(r.sourceFileId)
      if (list) list.push(r)
      else refBySource.set(r.sourceFileId, [r])
    }

    // Populate tilesets and collect their sprites.
    for (const [rel, tid] of tilesetFileIds) {
      const tm = secondMeta.get(tid)
      if (!tm || tm.resourceType !== 'tileset') continue
      const tw = finite(tm.tileWidth)
      const th = finite(tm.tileHeight)
      if (!tw || !th || tw <= 0 || th <= 0) continue
      const sRef = (refBySource.get(tid) ?? []).find((r) => r.kind === 'tileset-sprite' && r.targetFileId)
      if (!sRef?.targetFileId) continue
      const sRel = toProjectRelPath(file.relPath, sRef.targetPath)
      if (spriteFileIds.size < ROOM_MAX_ASSETS) spriteFileIds.set(sRel, sRef.targetFileId)
      tilesets[rel] = {
        spritePath: sRel,
        tileWidth: tw,
        tileHeight: th,
        xoff: finite(tm.tilexoff) ?? 0,
        yoff: finite(tm.tileyoff) ?? 0,
        hsep: finite(tm.tilehsep) ?? 0,
        vsep: finite(tm.tilevsep) ?? 0,
        ...(finite(tm.outColumns) !== undefined ? { outColumns: finite(tm.outColumns) } : {}),
      }
    }

    // Populate paths.
    for (const [rel, pid] of pathFileIds) {
      const pm = secondMeta.get(pid)
      if (!pm || pm.resourceType !== 'path' || !Array.isArray(pm.points)) continue
      const pts = pm.points
        .filter(isObj)
        .map((p) => ({ x: finite(p.x), y: finite(p.y), speed: finite(p.speed) ?? 100 }))
        .filter((p): p is { x: number; y: number; speed: number } => p.x !== undefined && p.y !== undefined)
      if (pts.length) paths[rel] = { closed: pm.closed === true, kind: finite(pm.kind) ?? 0, precision: finite(pm.precision) ?? 4, points: pts }
    }

    // Populate objects; if an object has no direct sprite, follow parent-object (bounded) to inherit one.
    for (const [rel, oid] of objectFileIds) {
      const om = secondMeta.get(oid)
      const objName = typeof om?.name === 'string' && om.name ? om.name : rel.split('/').pop()?.replace(/\.yy$/i, '') ?? 'object'
      const ownRefs = refBySource.get(oid) ?? []
      let sprRef = ownRefs.find((r) => r.kind === 'sprite' && r.targetFileId)
      if (!sprRef && !incomplete) {
        const parentRef = ownRefs.find((r) => r.kind === 'parent-object' && r.targetFileId)
        if (parentRef?.targetFileId) {
          const inherited = await runBounded(resolveObjectSpriteId(payload, parentRef.targetFileId))
          if (inherited?.spriteId) {
            const pMeta = await runBounded(getMetadata(payload, inherited.spriteId, 'gamemaker'))
            if (pMeta?.resourceType === 'sprite') {
              const nm = typeof pMeta.name === 'string' ? pMeta.name : inherited.spriteId
              sprRef = { sourceFileId: oid, kind: 'sprite', targetPath: `sprites/${nm}/${nm}.yy`, targetFileId: inherited.spriteId }
            }
          }
        }
      }
      let spritePath: string | null = null
      if (sprRef?.targetFileId) {
        spritePath = toProjectRelPath(file.relPath, sprRef.targetPath)
        if (spriteFileIds.size < ROOM_MAX_ASSETS) spriteFileIds.set(spritePath, sprRef.targetFileId)
      }
      objects[rel] = {
        name: objName,
        spritePath,
        ...(typeof om?.visible === 'boolean' ? { visible: om.visible } : {}),
        fileId: oid,
      }
    }

    // 3. Batch-load metadata & first frame image file for every needed sprite.
    if (spriteFileIds.size && !incomplete) {
      const sprMeta = (await runBounded(getMetadataMany(payload, [...spriteFileIds.values()], 'gamemaker'))) ?? new Map<string, Record<string, unknown>>()
      const firstFrameIds: unknown[] = []
      const spriteToFirstFrame = new Map<string, string | number>()
      for (const [rel, sid] of spriteFileIds) {
        const sm = sprMeta.get(sid)
        if (!sm || sm.resourceType !== 'sprite' || !Array.isArray(sm.frameFiles)) {
          missingSprites.add(rel)
          continue
        }
        const first = sm.frameFiles.find((e) => isObj(e) && (typeof e.fileRecordId === 'string' || typeof e.fileRecordId === 'number')) as
          | { fileRecordId: string | number }
          | undefined
        if (!first) {
          missingSprites.add(rel)
          continue
        }
        spriteToFirstFrame.set(rel, first.fileRecordId)
        firstFrameIds.push(first.fileRecordId)
      }
      const imageFiles = firstFrameIds.length && !incomplete ? (await runBounded(usableRefsById(payload, firstFrameIds, IMAGE_EXTS))) ?? new Map<string, GmFileRow>() : new Map<string, GmFileRow>()
      for (const [rel, fid] of spriteToFirstFrame) {
        const img = imageFiles.get(String(fid))
        const sid = spriteFileIds.get(rel)!
        const sm = sprMeta.get(sid)
        if (!img) {
          missingSprites.add(rel)
          continue
        }
        sprites[rel] = {
          url: rawUrl(img.id),
          ...(typeof sm?.width === 'number' && sm.width > 0 ? { width: sm.width } : {}),
          ...(typeof sm?.height === 'number' && sm.height > 0 ? { height: sm.height } : {}),
          ...(finite(sm?.xorigin) !== undefined ? { xorigin: finite(sm?.xorigin) } : {}),
          ...(finite(sm?.yorigin) !== undefined ? { yorigin: finite(sm?.yorigin) } : {}),
        }
      }
    }
  } finally {
    clearTimeout(timer)
  }

  return {
    kind: 'gm-room',
    name: typeof meta.name === 'string' && meta.name ? meta.name : file.name,
    url: rawUrl(file.id),
    fileRecordId: file.id,
    width,
    height,
    ...(chain.parentIds.length ? { parentUrls: chain.parentIds.map(rawUrl) } : {}),
    sprites: { ...sprites },
    tilesets: { ...tilesets },
    objects: { ...objects },
    paths: { ...paths },
    missingSprites: [...missingSprites].slice(0, 64),
    ...(incomplete ? { incomplete: true } : {}),
  }
}

export async function gamemakerPreviewSource(payload: Payload, file: GmFileRow, _opts: { inCompare?: boolean } = {}): Promise<PreviewSource> {
  const meta = await getMetadata(payload, file.id, 'gamemaker')
  if (!meta) return none('not analyzed yet')
  switch (meta.resourceType) {
    case 'sprite':
      return spritePreviewFromMeta(payload, meta)
    case 'object':
      return objectPreview(payload, file)
    case 'sound':
      return soundPreview(payload, meta)
    case 'tileset':
      return tilesetPreview(payload, file, meta)
    case 'font':
      return fontPreview(payload, file, meta)
    case 'path':
      return pathPreview(file, meta)
    case 'animcurve':
      return curvePreview(file, meta)
    case 'sequence':
      return sequencePreview(file, meta)
    case 'room':
      return roomPreview(payload, file, meta)
    default:
      return none('no preview for this GameMaker resource')
  }
}
