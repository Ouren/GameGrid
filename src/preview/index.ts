/**
 * getPreviewSource: decides what to draw for a file record, from `files` and `file-metadata` rows.
 * Never reads file bytes and never touches code files. Contract: docs/contracts/step-7-preview.md §3.
 * One exception for a Quake .map: finding its FuncGodot texture folder reads its `.map.import`.
 * A .map and a .wad need `deps.access`, to find files beside them.
 */
import type { Payload } from 'payload'

import { audioSource } from './audio'
import { quakeMapSource, quakeWadSource, type QuakePreviewDeps } from './quake'
import type { PreviewSource } from './types'

export type { PreviewSource, QuakePaletteFields, QuakePaletteProblem } from './types'
export type { QuakePreviewDeps as PreviewDeps } from './quake'
export { mapGltfUri } from './uri'

type Id = string | number
interface FileRow {
  id: Id
  name: string
  ext?: string | null
  class: string
  status: string
  size?: number
}

/** Model files (FBX, OBJ, STL, PLY) above this size are not loaded in the browser (contract: docs/contracts/fbx-support.md §3). */
export const MODEL_PREVIEW_MAX_BYTES = 128 * 1024 * 1024
export const FBX_PREVIEW_MAX_BYTES = MODEL_PREVIEW_MAX_BYTES
const TOO_LARGE = 'too large to preview (over 128 MB)'
const SIMPLE_MODEL_EXTS = new Set(['obj', 'stl', 'ply'])

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const MESH_EXTS = new Set(['glb', 'gltf'])
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov'])
const AUDIO_EXTS = new Set(['wav', 'wave', 'ogg', 'opus', 'mp3', 'flac', 'aif', 'aiff', 'aifc', 'm4a'])
const DEFAULT_GM_FPS = 15
const DEFAULT_GODOT_FPS = 5
const MAX_FRAMES = 1024

const rawUrl = (id: Id) => `/files/${id}/raw`
const none = (reason: string): PreviewSource => ({ kind: 'none', reason })
const extOf = (f: FileRow) => (f.ext ?? f.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function meshSource(f: FileRow): PreviewSource {
  return { kind: 'mesh', glbUrl: rawUrl(f.id), resolveBase: extOf(f) === 'gltf' ? `/files/${f.id}/sibling?ref=` : '', fileRecordId: f.id }
}

async function getFile(payload: Payload, id: Id): Promise<FileRow | null> {
  const res = await payload.find({ collection: 'files', where: { id: { equals: id } }, depth: 0, limit: 1, overrideAccess: true })
  return (res.docs[0] as unknown as FileRow | undefined) ?? null
}

async function getAnalysisRow(payload: Payload, id: Id, analyzer: string): Promise<{ analyzer: string; data?: unknown; error?: string | null } | null> {
  const res = await payload.find({
    collection: 'file-metadata',
    where: { fileRecordId: { equals: String(id) } },
    depth: 0,
    limit: 0,
    pagination: false,
    overrideAccess: true,
  })
  return (res.docs as unknown as { analyzer: string; data?: unknown; error?: string | null }[]).find((r) => r.analyzer === analyzer) ?? null
}

/** The analyzer's metadata, or null when it has not run or failed. */
async function getMetadata(payload: Payload, id: Id, analyzer: string): Promise<Record<string, unknown> | null> {
  const row = await getAnalysisRow(payload, id, analyzer)
  if (!row || row.error || !isObj(row.data)) return null
  return row.data
}

const usable = (f: FileRow | null): f is FileRow => !!f && f.status === 'present' && f.class !== 'code'

/** A referenced file that exists, is present, is not code, and has one of the wanted extensions. */
async function usableRef(payload: Payload, id: unknown, exts: Set<string>): Promise<FileRow | null> {
  if (typeof id !== 'string' && typeof id !== 'number') return null
  const f = await getFile(payload, id)
  return usable(f) && exts.has(extOf(f)) ? f : null
}

const clampFps = (n: number) => Math.min(60, Math.max(1, n))

async function gamemaker(payload: Payload, file: FileRow): Promise<PreviewSource> {
  const meta = await getMetadata(payload, file.id, 'gamemaker')
  if (!meta) return none('not analyzed yet')
  if (meta.resourceType === 'room') return none('GameMaker rooms are not previewed in v1')
  if (meta.resourceType !== 'sprite') return none('only GameMaker sprites are previewed')
  const entries = Array.isArray(meta.frameFiles) ? meta.frameFiles.slice(0, MAX_FRAMES) : []
  const frames: string[] = []
  for (const e of entries) {
    if (!isObj(e)) continue
    const f = await usableRef(payload, e.fileRecordId, IMAGE_EXTS)
    if (f) frames.push(rawUrl(f.id))
  }
  if (!frames.length) return none('sprite has no resolvable frames')
  const speed = meta.playbackSpeed
  const type = meta.playbackSpeedType
  const perSecond = type === 0 || type === '0'
  const fps = perSecond && typeof speed === 'number' && Number.isFinite(speed) ? clampFps(speed) : DEFAULT_GM_FPS
  const out: PreviewSource = { kind: 'sprite', frames, fps }
  if (typeof meta.width === 'number' && meta.width > 0) out.width = meta.width
  if (typeof meta.height === 'number' && meta.height > 0) out.height = meta.height
  return out
}

async function godot(payload: Payload, file: FileRow): Promise<PreviewSource> {
  const meta = await getMetadata(payload, file.id, 'godot')
  if (!meta) return none('not analyzed yet')
  const ext = Array.isArray(meta.extResources) ? meta.extResources.filter(isObj) : []

  // Scene with a mesh: the first resolved .glb/.gltf resource.
  if (extOf(file) === 'tscn') {
    for (const e of ext) {
      if (typeof e.path !== 'string' || !/\.(glb|gltf)$/i.test(e.path)) continue
      const f = await usableRef(payload, e.fileRecordId, MESH_EXTS)
      if (f) return meshSource(f)
    }
  }

  // SpriteFrames (first animation only: textures in file order) or a sprite scene.
  const isSpriteFrames = meta.resourceType === 'SpriteFrames'
  const nodeTypes = isObj(meta.nodeTypes) ? Object.keys(meta.nodeTypes) : []
  const hasSpriteNode = nodeTypes.some((t) => t === 'Sprite2D' || t === 'Sprite3D' || t === 'AnimatedSprite2D' || t === 'AnimatedSprite3D')
  if (isSpriteFrames || hasSpriteNode) {
    const urls: string[] = []
    for (const e of ext) {
      if (e.type !== 'Texture2D' || urls.length >= MAX_FRAMES) continue
      const f = await usableRef(payload, e.fileRecordId, IMAGE_EXTS)
      if (f) urls.push(rawUrl(f.id))
    }
    if (urls.length > 1 && (isSpriteFrames || nodeTypes.some((t) => t.startsWith('AnimatedSprite')))) return { kind: 'sprite', frames: urls, fps: DEFAULT_GODOT_FPS }
    if (urls.length >= 1) return { kind: 'image', url: urls[0]! }
    return none('no resolvable texture')
  }
  if (extOf(file) === 'tscn') return none('Godot scene composition is not previewed in v1')
  return none('no preview for this Godot resource')
}

async function fbx(payload: Payload, file: FileRow): Promise<PreviewSource> {
  if (typeof file.size === 'number' && file.size > MODEL_PREVIEW_MAX_BYTES) return none(TOO_LARGE)
  const out: PreviewSource = { kind: 'fbx', url: rawUrl(file.id), resolveBase: `/files/${file.id}/sibling?ref=`, fileRecordId: file.id }
  // A file the analyzer refused is not handed to FBXLoader: show the analyzer's reason instead.
  const row = await getAnalysisRow(payload, file.id, 'fbx').catch(() => null)
  if (row?.error) return none(`could not analyse this file: ${String(row.error).slice(0, 200)}`)
  // Units and up axis come from the analyzer when it has run; without them the viewer shows the file as is.
  const meta = row && isObj(row.data) ? row.data : null
  if (meta) {
    if (typeof meta.unitScaleCm === 'number' && Number.isFinite(meta.unitScaleCm) && meta.unitScaleCm > 0) out.unitScaleCm = meta.unitScaleCm
    if (typeof meta.upAxis === 'number' && Number.isInteger(meta.upAxis) && meta.upAxis >= 0 && meta.upAxis <= 2) out.upAxis = meta.upAxis
  }
  return out
}

/**
 * Video plays in the browser's own player straight from /raw (Range requests, so no size cap). The
 * analyzer's numbers are hints only: a failed analysis still lets the browser try the file.
 */
async function video(payload: Payload, file: FileRow): Promise<PreviewSource> {
  const out: Extract<PreviewSource, { kind: 'video' }> = { kind: 'video', url: rawUrl(file.id) }
  const meta = await getMetadata(payload, file.id, 'video').catch(() => null)
  if (!meta) return out
  const positive = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)
  const fps = positive(meta.fps)
  if (fps !== undefined && fps <= 1000) out.fps = fps
  const width = positive(meta.width)
  if (width !== undefined) out.width = width
  const height = positive(meta.height)
  if (height !== undefined) out.height = height
  const durationS = positive(meta.durationS)
  if (durationS !== undefined) out.durationS = durationS
  return out
}

/** Audio, like video: the browser's own player over /raw; the analyzer's facts are hints only. */
async function audio(payload: Payload, file: FileRow): Promise<PreviewSource> {
  const meta = await getMetadata(payload, file.id, 'audio').catch(() => null)
  return audioSource(rawUrl(file.id), extOf(file), meta)
}

/** OBJ, STL and PLY: raw units and axes (these formats carry none), loaded with the matching three.js loader. */
function simpleModel(file: FileRow, kind: 'obj' | 'stl' | 'ply'): PreviewSource {
  if (typeof file.size === 'number' && file.size > MODEL_PREVIEW_MAX_BYTES) return none(TOO_LARGE)
  return { kind, url: rawUrl(file.id), resolveBase: `/files/${file.id}/sibling?ref=`, fileRecordId: file.id }
}

/** `deps` matter only to a .map and a .wad: without `access` they have no preview. */
export async function getPreviewSource(payload: Payload, fileRecordId: Id, deps: QuakePreviewDeps = {}): Promise<PreviewSource> {
  const file = await getFile(payload, fileRecordId)
  if (!file) return none('file not found')
  if (file.class === 'code') return none('excluded (code)')
  if (file.status !== 'present') return none('file is not present')
  const ext = extOf(file)
  if (MESH_EXTS.has(ext)) return meshSource(file)
  if (IMAGE_EXTS.has(ext)) return { kind: 'image', url: rawUrl(file.id) }
  try {
    if (VIDEO_EXTS.has(ext)) return await video(payload, file)
    if (AUDIO_EXTS.has(ext)) return await audio(payload, file)
    if (ext === 'fbx') return await fbx(payload, file)
    if (SIMPLE_MODEL_EXTS.has(ext)) return simpleModel(file, ext as 'obj' | 'stl' | 'ply')
    if (ext === 'yy') return await gamemaker(payload, file)
    if (ext === 'tscn' || ext === 'tres') return await godot(payload, file)
    if (ext === 'map') return await quakeMapSource(payload, file as FileRow & { relPath: string; sourceId: string }, deps)
    if (ext === 'wad') return await quakeWadSource(payload, file as FileRow & { relPath: string; sourceId: string }, deps)
  } catch {
    return none('preview unavailable')
  }
  return none('no preview for this file type')
}
