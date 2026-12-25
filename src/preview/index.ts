/**
 * getPreviewSource: decides what to draw for a file record, from `files` and `file-metadata` rows.
 * Never reads file bytes and never touches code files. Contract: docs/contracts/step-7-preview.md §3.
 * One exception for a Quake .map: finding its FuncGodot texture folder reads its `.map.import`.
 * A .map and a .wad need `deps.access`, to find files beside them.
 */
import type { Payload } from 'payload'

import { FONT_EXTS } from '../engine/font/header'
import { DECODED_IMAGE_EXTS, HDR_IMAGE_EXTS } from '../engine/image/exts'
import { scriptPreviewLanguageForExt } from '../lib/codeFiles'
import { audioSource } from './audio'
import { blenderMaterialSource, mtlMaterialSource, usdMaterialSource } from './extraMaterials'
import { gamemakerPreviewSource } from './gamemaker'
import { godotPreviewSource } from './godot'
import { godotShaderFileSource } from './godotShader'
import { PREVIEW_AUDIO_EXTS, PREVIEW_IMAGE_EXTS } from './loader'
import { MODEL_PREVIEW_MAX_BYTES } from './posterPolicy'
import { quakeMapSource, quakeWadSource, type QuakePreviewDeps } from './quake'
import { isSceneObj as isObj, sceneExtOf as extOf, sceneRawUrl as rawUrl } from './scene3d'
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
const SIMPLE_MODEL_EXTS = new Set(['obj', 'stl', 'ply', 'dae', 'vox', 'bbmodel'])

const IMAGE_EXTS = PREVIEW_IMAGE_EXTS
/** Largest TGA, DDS, PCX, BMP or TIFF decoded for the preview (the /files/:id/image cap). */
const DECODED_IMAGE_MAX_BYTES = 256 * 1024 * 1024
/** Tighter cap for SVG rasterization via /files/:id/image. */
const SVG_DECODE_MAX_BYTES = 16 * 1024 * 1024
/** Largest .hdr / .exr loaded into the browser's tone-mapped HDR preview. */
export const HDR_PREVIEW_MAX_BYTES = 128 * 1024 * 1024
/** Largest .ktx2 loaded into the browser's interactive KTX2 texture viewer. */
export const KTX2_PREVIEW_MAX_BYTES = 128 * 1024 * 1024
/** Largest .psd / .psb decoded via /files/:id/image. */
export const PSD_PREVIEW_MAX_BYTES = 128 * 1024 * 1024
/** Largest .ase / .aseprite decoded by AsepriteViewer. */
export const ASEPRITE_PREVIEW_MAX_BYTES = 64 * 1024 * 1024
/** Largest font file loaded into the browser's FontFace specimen preview. */
export const FONT_PREVIEW_MAX_BYTES = 32 * 1024 * 1024
/** Largest Tiled `.tmx` / `.tmj` / `.tsj` loaded into TiledMapViewer. */
export const TILED_PREVIEW_MAX_BYTES = 16 * 1024 * 1024
/** Largest LDtk `.ldtk` / `.ldtkl` loaded into LdtkViewer. */
export const LDTK_PREVIEW_MAX_BYTES = 32 * 1024 * 1024
/** Largest Spine JSON skeleton loaded into SpineViewer. */
export const SPINE_PREVIEW_MAX_BYTES = 16 * 1024 * 1024
const MESH_EXTS = new Set(['glb', 'gltf'])
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov'])
const AUDIO_EXTS = PREVIEW_AUDIO_EXTS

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

/** OBJ, STL, PLY, DAE, VOX, BBMODEL and USD, loaded with the matching three.js loader. */
function simpleModel(file: FileRow, kind: 'obj' | 'stl' | 'ply' | 'dae' | 'vox' | 'bbmodel' | 'usd'): PreviewSource {
  const cap =
    kind === 'vox' || kind === 'usd'
      ? 64 * 1024 * 1024
      : kind === 'bbmodel'
        ? 32 * 1024 * 1024
        : MODEL_PREVIEW_MAX_BYTES
  if (typeof file.size === 'number' && file.size > cap) return none(`too large to preview (over ${Math.round(cap / (1024 * 1024))} MB)`)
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
    // Allow stale imageAnalyzer v1 rows for BC6H/BC7 DDS to decode immediately without forcing a library rescan.
    const isNowDecodableBptc =
      extOf(file) === 'dds' &&
      ((typeof meta.dxgiFormat === 'number' && meta.dxgiFormat >= 94 && meta.dxgiFormat <= 99) ||
        (typeof meta.compression === 'string' && /^(?:BC6H|BC7)\b/i.test(meta.compression)))
    if (!isNowDecodableBptc) {
      const what = typeof meta.compression === 'string' ? meta.compression.slice(0, 40) : 'this format'
      return none(`${what} textures are not previewed`)
    }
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
  if (ext === 'psd' || ext === 'psb') {
    if (typeof file.size === 'number' && file.size > PSD_PREVIEW_MAX_BYTES) return none(TOO_LARGE)
    const meta = await getMetadata(payload, file.id, 'image').catch(() => null)
    if (meta?.compositeDecoded === false) {
      return none('this Photoshop file has no decodable composite image')
    }
    return { kind: 'image', url: `/files/${file.id}/image` }
  }
  if (ext === 'ase' || ext === 'aseprite') {
    if (typeof file.size === 'number' && file.size > ASEPRITE_PREVIEW_MAX_BYTES) return none('too large to preview (over 64 MB)')
    const meta = await getMetadata(payload, file.id, 'image').catch(() => null)
    const out: Extract<PreviewSource, { kind: 'aseprite' }> = { kind: 'aseprite', url: rawUrl(file.id) }
    if (meta) {
      if (typeof meta.width === 'number' && Number.isFinite(meta.width) && meta.width > 0) out.width = meta.width
      if (typeof meta.height === 'number' && Number.isFinite(meta.height) && meta.height > 0) out.height = meta.height
      if (typeof meta.frames === 'number' && Number.isInteger(meta.frames) && meta.frames > 0) out.frames = meta.frames
    }
    return out
  }
  if (ext === 'ktx2') {
    if (typeof file.size === 'number' && file.size > KTX2_PREVIEW_MAX_BYTES) return none(TOO_LARGE)
    const meta = await getMetadata(payload, file.id, 'image').catch(() => null)
    const out: Extract<PreviewSource, { kind: 'ktx2-image' }> = { kind: 'ktx2-image', url: rawUrl(file.id) }
    if (meta) {
      if (typeof meta.width === 'number' && Number.isFinite(meta.width) && meta.width > 0) out.width = meta.width
      if (typeof meta.height === 'number' && Number.isFinite(meta.height) && meta.height > 0) out.height = meta.height
      if (typeof meta.pixelFormat === 'string' && meta.pixelFormat) out.pixelFormat = meta.pixelFormat
      if (typeof meta.compression === 'string' && meta.compression) out.compression = meta.compression
      if (typeof meta.mipmaps === 'number' && Number.isInteger(meta.mipmaps) && meta.mipmaps > 0) out.mipmaps = meta.mipmaps
      if (meta.cubemap === true) out.cubemap = true
    }
    return out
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
    if (SIMPLE_MODEL_EXTS.has(ext)) return simpleModel(file, ext as 'obj' | 'stl' | 'ply' | 'dae' | 'vox' | 'bbmodel')
    if (ext === 'yy') return await gamemakerPreviewSource(payload, file, { inCompare: deps.inCompare })
    if (ext === 'tscn' || ext === 'escn' || ext === 'tres' || ext === 'material') return await godotPreviewSource(payload, file, deps)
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
      const primCounts = meta && isObj(meta.primCounts) ? meta.primCounts : null
      const hasMesh = Boolean(primCounts && typeof primCounts.mesh === 'number' && primCounts.mesh > 0)
      if (hasMesh || meta?.format === 'usdc' || meta?.format === 'usdz' || meta?.truncated === true || (!meta && (ext === 'usdz' || ext === 'usdc' || ext === 'usd'))) {
        return simpleModel(file, 'usd')
      }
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
    if ((ext === 'tmx' || ext === 'tmj' || ext === 'tsj') && (typeof file.size !== 'number' || file.size <= TILED_PREVIEW_MAX_BYTES)) {
      const tiledMeta = ext === 'tmx' ? null : await getMetadata(payload, file.id, 'tiled').catch(() => null)
      if (ext === 'tmx' || tiledMeta) {
        return { kind: 'tiled-map', url: rawUrl(file.id), resolveBase: `/files/${file.id}/sibling?ref=`, format: ext, fileRecordId: file.id }
      }
    }
    if ((ext === 'ldtk' || ext === 'ldtkl') && (typeof file.size !== 'number' || file.size <= LDTK_PREVIEW_MAX_BYTES)) {
      const ldtkRow = await getAnalysisRow(payload, file.id, 'ldtk').catch(() => null)
      if (!ldtkRow?.error) {
        return { kind: 'ldtk', url: rawUrl(file.id), resolveBase: `/files/${file.id}/sibling?ref=`, ext, fileRecordId: file.id }
      }
    }
    if (ext === 'json' && (typeof file.size !== 'number' || file.size <= SPINE_PREVIEW_MAX_BYTES)) {
      const spineMeta = await getMetadata(payload, file.id, 'spine').catch(() => null)
      if (spineMeta && typeof spineMeta.boneCount === 'number' && spineMeta.boneCount > 0 && spineMeta.binary !== true) {
        const version = typeof spineMeta.version === 'string' && spineMeta.version ? spineMeta.version : undefined
        return { kind: 'spine', url: rawUrl(file.id), fileRecordId: file.id, ...(version ? { version } : {}) }
      }
    }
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
