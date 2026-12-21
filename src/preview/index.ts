/**
 * getPreviewSource: decides what to draw for a file record, from `files` and `file-metadata` rows.
 * Never reads file bytes and never touches code files. Contract: docs/contracts/step-7-preview.md §3.
 * One exception for a Quake .map: finding its FuncGodot texture folder reads its `.map.import`.
 * A .map and a .wad need `deps.access`, to find files beside them.
 */
import type { Payload } from 'payload'

import { FONT_EXTS } from '../engine/font/header'
import { BROWSER_IMAGE_EXTS, DECODED_IMAGE_EXTS, HDR_IMAGE_EXTS } from '../engine/image/exts'
import { scriptPreviewLanguageForExt } from '../lib/codeFiles'
import { audioSource } from './audio'
import { blenderMaterialSource, mtlMaterialSource, usdMaterialSource } from './extraMaterials'
import { gamemakerPreviewSource } from './gamemaker'
import { godotMaterialSource } from './godotMaterial'
import { createGodotRefResolver } from './godotRefs'
import { imagePreviewUrl, isPreviewableImageExt, isSceneObj as isObj, sceneExtOf as extOf, sceneRawUrl as rawUrl } from './scene3d'
import { godotSceneSource } from './godotScene'
import { godotScene2dSource } from './godotScene2d'
import { godotShaderFileSource, godotShaderMaterialSource } from './godotShader'
import { MODEL_PREVIEW_MAX_BYTES } from './posterPolicy'
import { quakeMapSource, quakeWadSource, type QuakePreviewDeps } from './quake'
import { textLanguageForExt } from './textDocument'
import type { PreviewSource } from './types'
import { unityMaterialSource, unitySceneSource } from './unityScene'

export type { PreviewSource, QuakePaletteFields, QuakePaletteProblem } from './types'
export type { QuakePreviewDeps as PreviewDeps } from './quake'
export { mapGltfUri } from './uri'

type Id = string | number
interface FileRow {
  id: Id
  name: string
  relPath?: string
  ext?: string | null
  class: string
  status: string
  size?: number
  checksum?: string | null
  mtimeMs?: number | null
}

/** Model files (FBX, OBJ, STL, PLY, DAE) above this size are not loaded in the browser (contract: docs/contracts/fbx-support.md §3). */
export { MODEL_PREVIEW_MAX_BYTES }
export const FBX_PREVIEW_MAX_BYTES = MODEL_PREVIEW_MAX_BYTES
const TOO_LARGE = 'too large to preview (over 128 MB)'
const SIMPLE_MODEL_EXTS = new Set(['obj', 'stl', 'ply', 'dae'])

const IMAGE_EXTS = BROWSER_IMAGE_EXTS
const GODOT_SPRITE_EXTS = { has: (ext: string) => isPreviewableImageExt(ext) }
/** Largest TGA, DDS, PCX, BMP or TIFF decoded for the preview (the /files/:id/image cap). */
const DECODED_IMAGE_MAX_BYTES = 256 * 1024 * 1024
/** Tighter cap for SVG rasterization via /files/:id/image. */
const SVG_DECODE_MAX_BYTES = 16 * 1024 * 1024
/** Largest .hdr / .exr loaded into the browser's tone-mapped HDR preview. */
export const HDR_PREVIEW_MAX_BYTES = 128 * 1024 * 1024
/** Largest font file loaded into the browser's FontFace specimen preview. */
export const FONT_PREVIEW_MAX_BYTES = 32 * 1024 * 1024
const MESH_EXTS = new Set(['glb', 'gltf'])
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov'])
const AUDIO_EXTS = new Set(['wav', 'wave', 'ogg', 'opus', 'mp3', 'flac', 'aif', 'aiff', 'aifc', 'm4a'])
const DEFAULT_GODOT_FPS = 5
const MAX_FRAMES = 1024

const spriteTextureUrl = (f: FileRow) => imagePreviewUrl(f)
const none = (reason: string): PreviewSource => ({ kind: 'none', reason })

function meshSource(f: FileRow): PreviewSource {
  return { kind: 'mesh', glbUrl: rawUrl(f.id), resolveBase: extOf(f) === 'gltf' ? `/files/${f.id}/sibling?ref=` : '', fileRecordId: f.id }
}

async function getFile(payload: Payload, id: Id): Promise<FileRow | null> {
  const res = await payload.find({ collection: 'files', where: { id: { equals: id } }, depth: 0, limit: 1, overrideAccess: true })
  return (res.docs[0] as unknown as FileRow | undefined) ?? null
}

async function getAnalysisRow(
  payload: Payload,
  id: Id,
  analyzer: string,
): Promise<{ analyzer: string; data?: unknown; error?: string | null; thumbnailKey?: string | null } | null> {
  const res = await payload.find({
    collection: 'file-metadata',
    where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: analyzer } }] },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })
  return (res.docs[0] as unknown as { analyzer: string; data?: unknown; error?: string | null; thumbnailKey?: string | null } | undefined) ?? null
}

/** The analyzer's metadata, or null when it has not run or failed. */
async function getMetadata(payload: Payload, id: Id, analyzer: string): Promise<Record<string, unknown> | null> {
  const row = await getAnalysisRow(payload, id, analyzer)
  if (!row || row.error || !isObj(row.data)) return null
  return row.data
}

const usable = (f: FileRow | null): f is FileRow => !!f && f.status === 'present' && f.class !== 'code'

/** A referenced file that exists, is present, is not code, and has one of the wanted extensions. */
async function usableRef(payload: Payload, id: unknown, exts: ReadonlySet<string>): Promise<FileRow | null> {
  if (typeof id !== 'string' && typeof id !== 'number') return null
  const f = await getFile(payload, id)
  return usable(f) && exts.has(extOf(f)) ? f : null
}

async function godot(payload: Payload, file: FileRow, deps: QuakePreviewDeps): Promise<PreviewSource> {
  const refs = createGodotRefResolver(payload)
  const meta = await refs.getMeta(file.id, 'godot')
  if (!meta) return none('not analyzed yet')
  const ext = Array.isArray(meta.extResources) ? meta.extResources.filter(isObj) : []

  const usableRefCached = async (id: unknown, exts: { has: (e: string) => boolean }): Promise<FileRow | null> => {
    if (typeof id !== 'string' && typeof id !== 'number') return null
    const f = await refs.getFile(id)
    return usable(f) && exts.has(extOf(f)) ? f : null
  }

  // Godot material resource (.tres / .material): StandardMaterial3D, ORMMaterial3D, CanvasItemMaterial, Sky, or ShaderMaterial.
  if (isObj(meta.material)) {
    if (meta.material.materialType === 'ShaderMaterial') {
      return await godotShaderMaterialSource(payload, file, meta, deps.access, refs)
    }
    const matSrc = await godotMaterialSource(payload, file, meta)
    if (matSrc) return matSrc
  }

  // Scene composition: 3D (instanced .glb/.tscn/.escn, primitives, sprites, lights, colliders) or 2D/UI/TileMap.
  const fileExt = extOf(file)
  if (fileExt === 'tscn' || fileExt === 'escn') {
    if (isObj(meta.scene3d)) {
      const sceneSrc = await godotSceneSource(payload, file, meta)
      if (sceneSrc) return sceneSrc
    }
    if (isObj(meta.scene2d)) {
      const scene2dSrc = await godotScene2dSource(payload, file, meta)
      if (scene2dSrc) return scene2dSrc
    }
    if (isObj(meta.scene3d)) {
      return none('Godot scene composition has no resolvable 3D meshes')
    }
    // FuncGodot wrapper scene: delegate to the referenced Quake .map when no 3D/2D scene geometry exists.
    if (Array.isArray(meta.mapNodes) && meta.mapNodes.length > 0 && deps.access && typeof file.relPath === 'string') {
      let mapFile: FileRow | null = null
      const mapPathExt = ext.find((e) => typeof e.path === 'string' && /\.map$/i.test(e.path))
      if (mapPathExt) {
        mapFile = await usableRef(payload, mapPathExt.fileRecordId, new Set(['map']))
      }
      if (!mapFile) {
        const firstNode = meta.mapNodes.find((m): m is Record<string, unknown> => isObj(m) && typeof m.localMapFile === 'string')
        const rawMap = firstNode?.localMapFile as string | undefined
        if (rawMap && rawMap.startsWith('res://') && !rawMap.includes('%') && !rawMap.includes('..')) {
          const rest = rawMap.slice(6).replace(/^\/+/, '')
          const folders = file.relPath.split('/').length - 1
          for (let k = 0; k <= Math.min(folders, 32); k++) {
            try {
              const hasProj = await deps.access.resolveSibling(file.id, '../'.repeat(k) + 'project.godot')
              if (!hasProj) continue
              const resolved = await deps.access.resolveSibling(file.id, '../'.repeat(k) + rest)
              if (resolved && extOf(resolved) === 'map') {
                mapFile = await usableRef(payload, resolved.id, new Set(['map']))
              }
              break
            } catch {
              break
            }
          }
        }
      }
      if (mapFile && typeof mapFile.relPath === 'string') {
        const delegated = await quakeMapSource(payload, mapFile as FileRow & { relPath: string; sourceId: string }, deps)
        if (delegated.kind === 'quake-map') return delegated
      }
    }
    // Pre-v7 metadata fallback: the first resolved .glb/.gltf resource.
    for (const e of ext) {
      if (typeof e.path !== 'string' || !/\.(glb|gltf)$/i.test(e.path)) continue
      const f = await usableRef(payload, e.fileRecordId, MESH_EXTS)
      if (f) return meshSource(f)
    }
  }

  // SpriteFrames (real animation order, speed, loop, durations, AtlasTexture regions) or a sprite scene.
  const isSpriteFrames = meta.resourceType === 'SpriteFrames'
  const nodeTypes = isObj(meta.nodeTypes) ? Object.keys(meta.nodeTypes) : []
  const hasSpriteNode = nodeTypes.some((t) => t === 'Sprite2D' || t === 'Sprite3D' || t === 'AnimatedSprite2D' || t === 'AnimatedSprite3D')
  if (isSpriteFrames && Array.isArray(meta.spriteFrames)) {
    const clampFps = (n: number) => Math.min(60, Math.max(1, n))
    type SfAnimOut = {
      name: string
      frames: string[]
      fps: number
      playback?: 'loop' | 'once'
      frameDurations?: number[]
      frameRegions?: ({ x: number; y: number; w: number; h: number } | null)[]
    }
    const resolvedAnims: SfAnimOut[] = []
    for (const rawAnim of meta.spriteFrames) {
      if (!isObj(rawAnim) || !Array.isArray(rawAnim.frames)) continue
      const urls: string[] = []
      const durations: number[] = []
      const regions: ({ x: number; y: number; w: number; h: number } | null)[] = []
      for (const rawFrame of rawAnim.frames.slice(0, MAX_FRAMES)) {
        if (!isObj(rawFrame)) continue
        let f = await usableRefCached(rawFrame.fileRecordId, GODOT_SPRITE_EXTS)
        if (!f && typeof rawFrame.path === 'string') {
          const hit = await refs.resolveRefFile(
            file.id,
            ext,
            rawFrame.path,
            typeof rawFrame.uid === 'string' ? rawFrame.uid : undefined,
          )
          if (hit && GODOT_SPRITE_EXTS.has(extOf(hit))) f = hit
        }
        if (!f) continue
        urls.push(spriteTextureUrl(f))
        const dur = typeof rawFrame.duration === 'number' && Number.isFinite(rawFrame.duration) && rawFrame.duration > 0 ? rawFrame.duration : 1
        durations.push(dur)
        const reg = isObj(rawFrame.region) && typeof rawFrame.region.x === 'number' && typeof rawFrame.region.y === 'number' && typeof rawFrame.region.w === 'number' && typeof rawFrame.region.h === 'number'
          ? { x: rawFrame.region.x, y: rawFrame.region.y, w: rawFrame.region.w, h: rawFrame.region.h }
          : null
        regions.push(reg)
      }
      if (!urls.length) continue
      const spd = typeof rawAnim.speed === 'number' && Number.isFinite(rawAnim.speed) && rawAnim.speed > 0 ? clampFps(rawAnim.speed) : DEFAULT_GODOT_FPS
      const animOut: SfAnimOut = {
        name: typeof rawAnim.name === 'string' && rawAnim.name ? rawAnim.name : `anim_${resolvedAnims.length}`,
        frames: urls,
        fps: spd,
        playback: rawAnim.loop === false ? 'once' : 'loop',
      }
      if (durations.some((d) => Math.abs(d - 1) > 1e-4)) animOut.frameDurations = durations
      if (regions.some((r) => r !== null)) animOut.frameRegions = regions
      resolvedAnims.push(animOut)
    }
    if (resolvedAnims.length > 0) {
      const primary = resolvedAnims[0]!
      const out: Extract<PreviewSource, { kind: 'sprite' }> = {
        kind: 'sprite',
        frames: primary.frames,
        fps: primary.fps,
        ...(primary.playback ? { playback: primary.playback } : {}),
        ...(primary.frameDurations ? { frameDurations: primary.frameDurations } : {}),
        ...(primary.frameRegions ? { frameRegions: primary.frameRegions } : {}),
        ...(resolvedAnims.length > 1 ? { animations: resolvedAnims } : {}),
      }
      return out
    }
  }
  if (isSpriteFrames || hasSpriteNode) {
    const urls: string[] = []
    for (const e of ext) {
      if (e.type !== 'Texture2D' || urls.length >= MAX_FRAMES) continue
      const f = await usableRefCached(e.fileRecordId, GODOT_SPRITE_EXTS)
      if (f) urls.push(spriteTextureUrl(f))
    }
    if (urls.length > 1 && (isSpriteFrames || nodeTypes.some((t) => t.startsWith('AnimatedSprite')))) return { kind: 'sprite', frames: urls, fps: DEFAULT_GODOT_FPS }
    if (urls.length >= 1) return { kind: 'image', url: urls[0]! }
    return none('no resolvable texture')
  }
  if (extOf(file) === 'tscn' || extOf(file) === 'escn') return none('Godot scene composition has no 3D meshes or instanced scenes')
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
  const cacheKey = file.checksum ?? (file.size !== undefined || file.mtimeMs !== undefined ? `${file.size ?? ''}:${file.mtimeMs ?? ''}` : undefined)
  return audioSource(rawUrl(file.id), extOf(file), meta, cacheKey)
}

/** OBJ, STL, PLY and DAE, loaded with the matching three.js loader (OBJ, STL and PLY carry no units or axes). */
function simpleModel(file: FileRow, kind: 'obj' | 'stl' | 'ply' | 'dae'): PreviewSource {
  if (typeof file.size === 'number' && file.size > MODEL_PREVIEW_MAX_BYTES) return none(TOO_LARGE)
  return { kind, url: rawUrl(file.id), resolveBase: `/files/${file.id}/sibling?ref=`, fileRecordId: file.id }
}

/**
 * Images the browser cannot show (TGA, DDS, PCX, TIFF; BMP too, so every variant shows): a PNG made by
 * /files/:id/image. A DDS the analyzer found in a format not decoded here (BC7, ...) says so instead.
 */
async function decodedImage(payload: Payload, file: FileRow): Promise<PreviewSource> {
  if (extOf(file) === 'svg' && typeof file.size === 'number' && file.size > SVG_DECODE_MAX_BYTES) {
    return none('too large to preview (over 16 MB)')
  }
  if (typeof file.size === 'number' && file.size > DECODED_IMAGE_MAX_BYTES) return none('too large to preview (over 256 MB)')
  const meta = await getMetadata(payload, file.id, 'image').catch(() => null)
  if (meta?.decodable === false) {
    const what = typeof meta.compression === 'string' ? meta.compression.slice(0, 40) : 'this format'
    return none(`${what} textures are not previewed`)
  }
  return { kind: 'image', url: `/files/${file.id}/image` }
}

/** Unreal .uasset and .umap packages: show the embedded WebP thumbnail cached by the analyzer, when present. */
async function unreal(payload: Payload, file: FileRow): Promise<PreviewSource> {
  const row = await getAnalysisRow(payload, file.id, 'unreal').catch(() => null)
  if (!row) return none('not analyzed yet')
  if (row.error) return none(`could not analyse this file: ${String(row.error).slice(0, 200)}`)
  const meta = isObj(row.data) ? row.data : null
  if (!meta) return none('not analyzed yet')
  if (meta.supported === false) {
    if (meta.unsupportedReason === 'unversioned') return none('unversioned cooked Unreal package has no preview')
    if (meta.unsupportedReason === 'legacy-ue4') return none('Unreal Engine 4 packages are not previewed')
    return none('unsupported Unreal package version')
  }
  if ((typeof row.thumbnailKey === 'string' && row.thumbnailKey.length > 0) || meta.hasThumbnail === true) {
    return { kind: 'image', url: `/files/${file.id}/thumbnail` }
  }
  return none('no embedded thumbnail in this Unreal package')
}

async function unity(payload: Payload, file: FileRow, ext: string): Promise<PreviewSource> {
  const meta = await getMetadata(payload, file.id, 'unity').catch(() => null)
  if (!meta) return none('not analyzed yet')
  if (ext === 'mat') {
    return (await unityMaterialSource(payload, file, meta)) ?? none('no PBR properties found in this Unity material')
  }
  return (await unitySceneSource(payload, file, meta)) ?? none('Unity scene or prefab has no 3D meshes or lights')
}

/** `deps` matter only to a .map and a .wad: without `access` they have no preview. */
export async function getPreviewSource(payload: Payload, fileRecordId: Id, deps: QuakePreviewDeps = {}): Promise<PreviewSource> {
  const file = await getFile(payload, fileRecordId)
  if (!file) return none('file not found')
  if (file.status !== 'present') return none('file is not present')
  const ext = extOf(file)
  if (file.class === 'code') {
    const scriptLang = scriptPreviewLanguageForExt(ext)
    if (!scriptLang) return none('excluded (code)')
    return {
      kind: 'text',
      url: `/files/${file.id}/text-preview`,
      fileName: file.name,
      ext,
      language: scriptLang,
      ...(typeof file.size === 'number' && Number.isFinite(file.size) ? { size: file.size } : {}),
    }
  }
  if (MESH_EXTS.has(ext)) return meshSource(file)
  if (IMAGE_EXTS.has(ext)) return { kind: 'image', url: rawUrl(file.id) }
  if (HDR_IMAGE_EXTS.has(ext)) {
    if (typeof file.size === 'number' && file.size > HDR_PREVIEW_MAX_BYTES) return none(TOO_LARGE)
    return { kind: 'hdr-image', url: rawUrl(file.id), format: ext as 'hdr' | 'exr' }
  }
  if (FONT_EXTS.has(ext)) {
    if (typeof file.size === 'number' && file.size > FONT_PREVIEW_MAX_BYTES) return none('too large to preview (over 32 MB)')
    const meta = await getMetadata(payload, file.id, 'font').catch(() => null)
    const out: Extract<PreviewSource, { kind: 'font' }> = {
      kind: 'font',
      url: rawUrl(file.id),
      format: ext as 'ttf' | 'otf' | 'woff' | 'woff2',
    }
    if (meta) {
      if (typeof meta.family === 'string' && meta.family) out.family = meta.family
      if (typeof meta.subfamily === 'string' && meta.subfamily) out.subfamily = meta.subfamily
      if (typeof meta.glyphs === 'number' && Number.isFinite(meta.glyphs)) out.glyphs = meta.glyphs
      if (typeof meta.weightClass === 'number' && Number.isFinite(meta.weightClass)) out.weightClass = meta.weightClass
      if (meta.variable === true) out.variable = true
    }
    return out
  }
  try {
    if (DECODED_IMAGE_EXTS.has(ext)) return await decodedImage(payload, file)
    if (VIDEO_EXTS.has(ext)) return await video(payload, file)
    if (AUDIO_EXTS.has(ext)) return await audio(payload, file)
    if (ext === 'fbx') return await fbx(payload, file)
    if (SIMPLE_MODEL_EXTS.has(ext)) return simpleModel(file, ext as 'obj' | 'stl' | 'ply' | 'dae')
    if (ext === 'yy') return await gamemakerPreviewSource(payload, file, { inCompare: deps.inCompare })
    if (ext === 'tscn' || ext === 'escn' || ext === 'tres' || ext === 'material') return await godot(payload, file, deps)
    if (ext === 'mat' || ext === 'unity' || ext === 'prefab') return await unity(payload, file, ext)
    if (ext === 'mtl') {
      const meta = await getMetadata(payload, file.id, 'mtl').catch(() => null)
      if (meta) {
        const matSrc = await mtlMaterialSource(payload, file, meta)
        if (matSrc) return matSrc
      }
    }
    if (ext === 'usd' || ext === 'usda' || ext === 'usdc' || ext === 'usdz') {
      const meta = await getMetadata(payload, file.id, 'usd').catch(() => null)
      if (meta) {
        const matSrc = await usdMaterialSource(payload, file, meta)
        if (matSrc) return matSrc
      }
    }
    if (ext === 'blend') {
      const meta = await getMetadata(payload, file.id, 'blender').catch(() => null)
      if (meta) {
        const matSrc = await blenderMaterialSource(payload, file, meta)
        if (matSrc) return matSrc
      }
      return none('no resolvable external textures for Blender material preview')
    }
    if (ext === 'gdshader' || ext === 'gdshaderinc') return await godotShaderFileSource(payload, file)
    if (ext === 'uasset' || ext === 'umap') return await unreal(payload, file)
    if (ext === 'map') return await quakeMapSource(payload, file as FileRow & { relPath: string; sourceId: string }, deps)
    if (ext === 'wad') return await quakeWadSource(payload, file as FileRow & { relPath: string; sourceId: string }, deps)
  } catch {
    return none('preview unavailable')
  }
  const textLang = textLanguageForExt(ext)
  if (textLang) {
    return {
      kind: 'text',
      url: rawUrl(file.id),
      fileName: file.name,
      ext,
      language: textLang,
      ...(typeof file.size === 'number' && Number.isFinite(file.size) ? { size: file.size } : {}),
    }
  }
  return none('no preview for this file type')
}
