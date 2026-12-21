/**
 * Unified, pure, browser-safe artist spec normalization (`FileSpecs`), engine subtype derivation,
 * VRAM estimation, and `v(n-1)` performance delta computation (`diffFileSpecs`).
 */
import { UNITY_YAML_EXTS } from '@/engine/unity/yaml'
import type { FileKind } from '@/lib/fileKind'

export type SpecCategory = 'mesh' | 'texture' | 'audio' | 'video' | 'scene' | 'engine' | 'other'
export type SpecScope = 'direct' | 'composed'

export interface FileSpecs {
  category: SpecCategory
  sourceScope: SpecScope
  sizeBytes?: number
  triangles?: number
  vertices?: number
  meshes?: number
  materials?: number
  bones?: number
  lods?: number
  animations?: number
  naniteEnabled?: boolean
  width?: number
  height?: number
  depth?: number
  frames?: number
  hasAlpha?: boolean
  compression?: string
  /** UE `Format` (`PF_*`): the stored GPU pixel format. */
  pixelFormat?: string
  /** UE `CompressionSettings` (`TC_*`): the author's compression choice, kept apart from the pixel format. */
  compressionSettings?: string
  estimatedVramBytes?: number
  textureGroup?: string
  durationS?: number
  sampleRate?: number
  bitrateKbps?: number
  channels?: number
  lossless?: boolean
  fps?: number
  codec?: string
  entityCount?: number
  nodeCount?: number
  missingTextureCount?: number
}

export interface EngineSubtype {
  subtypeLabel?: string
  kindHint?: FileKind
}

export interface SpecDelta {
  key: string
  label: string
  before: string
  after: string
  deltaText: string
  direction: 'better' | 'worse' | 'neutral'
  summary: string
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 128) : undefined)
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)

const GM_SUBTYPES = new Map<string, EngineSubtype>([
  ['sprite', { subtypeLabel: 'GM sprite', kindHint: 'image' }],
  ['tileset', { subtypeLabel: 'GM tileset', kindHint: 'image' }],
  ['room', { subtypeLabel: 'GM room', kindHint: 'scene' }],
  ['object', { subtypeLabel: 'GM object', kindHint: 'engine' }],
  ['project', { subtypeLabel: 'GM project', kindHint: 'engine' }],
  ['sound', { subtypeLabel: 'GM sound', kindHint: 'audio' }],
  ['font', { subtypeLabel: 'GM font', kindHint: 'font' }],
  ['path', { subtypeLabel: 'GM path', kindHint: 'animation' }],
  ['animcurve', { subtypeLabel: 'GM curve', kindHint: 'animation' }],
  ['sequence', { subtypeLabel: 'GM sequence', kindHint: 'animation' }],
  ['timeline', { subtypeLabel: 'GM timeline', kindHint: 'animation' }],
  ['particles', { subtypeLabel: 'GM particles', kindHint: 'engine' }],
  ['shader', { subtypeLabel: 'GM shader', kindHint: 'shader' }],
  ['script', { subtypeLabel: 'GM script', kindHint: 'code' }],
  ['note', { subtypeLabel: 'GM note', kindHint: 'document' }],
  ['extension', { subtypeLabel: 'GM extension', kindHint: 'engine' }],
])

const MATERIAL_TYPE_RE = /(?:Material(2D|3D)?|VisualShader)$/
const ANIMATION_TYPE_RE = /^(?:Animation|AnimationLibrary|SpriteFrames)$/

/** Canonical analyzer ids read by `deriveEngineSubtype` (single source of truth for file-browser subtype queries). */
export const ENGINE_SUBTYPE_ANALYZERS = [
  'godot',
  'godot-shader',
  'gamemaker',
  'unreal',
  'unreal-project',
  'unity',
  'unity-project',
  'blender',
  'usd',
  'audio-middleware',
] as const

/** File extensions whose `file-metadata` rows can produce an engine display subtype. */
export const ENGINE_SUBTYPE_EXTS: ReadonlySet<string> = new Set([
  'tres',
  'material',
  'gdshader',
  'gdshaderinc',
  'yy',
  'yyp',
  'uasset',
  'umap',
  'uproject',
  'uplugin',
  ...UNITY_YAML_EXTS,
  'blend',
  'usd',
  'usda',
  'usdc',
  'usdz',
  'wwu',
  'bnk',
  'fspro',
  'bank',
])

const UNITY_PROJECT_BASENAMES = new Set(['projectversion.txt', 'manifest.json'])

/** True when a file row may carry an engine display subtype without querying unrelated `.txt`/`.json` files. */
export function isEngineSubtypeCandidate(ext: string, name?: string): boolean {
  if (ENGINE_SUBTYPE_EXTS.has(ext.toLowerCase())) return true
  return typeof name === 'string' && UNITY_PROJECT_BASENAMES.has(name.toLowerCase())
}

/** Derives human subtype label and icon kind hint from stored `file-metadata` analyzer blocks. */
export function deriveEngineSubtype(metaByAnalyzer: ReadonlyMap<string, Record<string, unknown>>): EngineSubtype {
  const godot = metaByAnalyzer.get('godot')
  if (godot && typeof godot.resourceType === 'string' && godot.resourceType) {
    const rt = godot.resourceType.slice(0, 64)
    const isMat = MATERIAL_TYPE_RE.test(rt) || godot.material !== undefined
    const isAnim = ANIMATION_TYPE_RE.test(rt)
    return { subtypeLabel: rt, ...(isMat ? { kindHint: 'material' } : isAnim ? { kindHint: 'animation' } : {}) }
  }
  const godotShader = metaByAnalyzer.get('godot-shader')
  if (godotShader) {
    const st =
      typeof godotShader.shaderType === 'string' && godotShader.shaderType
        ? `${godotShader.shaderType} shader`
        : godotShader.isInclude === true
          ? 'shader include'
          : 'gdshader'
    return { subtypeLabel: st, kindHint: 'shader' }
  }
  const gm = metaByAnalyzer.get('gamemaker')
  if (gm && typeof gm.resourceType === 'string' && gm.resourceType) {
    const hit = GM_SUBTYPES.get(gm.resourceType)
    if (hit) return hit
  }
  const ue = metaByAnalyzer.get('unreal')
  if (ue && ue.supported === true) {
    const cls = str(ue.assetClass)
    const isMap = ue.isMap === true || cls === 'World'
    if (isMap) return { subtypeLabel: cls ?? 'World', kindHint: 'scene' }
    if (cls) {
      if (cls === 'StaticMesh' || cls === 'SkeletalMesh') return { subtypeLabel: cls, kindHint: 'model3d' }
      if (cls.startsWith('Texture')) return { subtypeLabel: cls, kindHint: 'image' }
      if (cls.startsWith('Material')) return { subtypeLabel: cls, kindHint: 'material' }
      if (cls.startsWith('Anim') || cls.startsWith('BlendSpace') || cls.startsWith('AimOffset') || cls === 'PoseAsset' || cls.startsWith('ControlRig')) {
        return { subtypeLabel: cls, kindHint: 'animation' }
      }
      if (cls.startsWith('Sound') || cls.startsWith('MetaSound')) return { subtypeLabel: cls, kindHint: 'audio' }
      return { subtypeLabel: cls }
    }
  }
  const ueProj = metaByAnalyzer.get('unreal-project')
  if (ueProj) {
    const isPlugin = ueProj.kind === 'plugin'
    return { subtypeLabel: isPlugin ? 'UE plugin' : 'UE project', kindHint: 'engine' }
  }
  const unity = metaByAnalyzer.get('unity')
  if (unity && typeof unity.assetKind === 'string' && unity.assetKind) {
    const kind = unity.assetKind
    if (kind === 'scene') return { subtypeLabel: 'Unity scene', kindHint: 'scene' }
    if (kind === 'prefab') return { subtypeLabel: 'Unity prefab', kindHint: 'scene' }
    if (kind === 'material') return { subtypeLabel: 'Unity material', kindHint: 'material' }
    if (kind === 'animation' || kind === 'animator-controller' || kind === 'playable') {
      return { subtypeLabel: `Unity ${kind.replace(/-/g, ' ')}`, kindHint: 'animation' }
    }
    return { subtypeLabel: `Unity ${kind.replace(/-/g, ' ')}`, kindHint: 'engine' }
  }
  const unityProj = metaByAnalyzer.get('unity-project')
  if (unityProj) return { subtypeLabel: 'Unity project', kindHint: 'engine' }
  const blender = metaByAnalyzer.get('blender')
  if (blender) {
    const ver = str(blender.version)
    return { subtypeLabel: ver ? `Blender ${ver}` : 'Blender scene', kindHint: 'model3d' }
  }
  const usd = metaByAnalyzer.get('usd')
  if (usd) {
    const fmt = str(usd.format)?.toUpperCase()
    return { subtypeLabel: fmt ? `OpenUSD (${fmt})` : 'OpenUSD', kindHint: 'model3d' }
  }
  const audioMw = metaByAnalyzer.get('audio-middleware')
  if (audioMw) {
    const mw = audioMw.middleware === 'fmod' ? 'FMOD' : 'Wwise'
    const k = str(audioMw.kind)?.replace(/-/g, ' ')
    return { subtypeLabel: k ? `${mw} ${k}` : mw, kindHint: 'engine' }
  }
  return {}
}

import { estimateVramBytes, type VramOptions } from '@/engine/image/vram'

export { estimateVramBytes, type VramOptions }

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`
}

export function formatCountCompact(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) {
    const k = n / 1000
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`
  }
  return `${Number((n / 1_000_000).toFixed(2))}M`
}

/** Normalizes any file's `file-metadata` analyzer rows into a single engine-neutral `FileSpecs`. */
export function extractFileSpecs(
  file: { ext?: string | null; assetType?: string | null; size?: number | null },
  metaRows: readonly { analyzer: string; data?: unknown; error?: string | null }[],
): FileSpecs {
  const byAnalyzer = new Map<string, Record<string, unknown>>()
  for (const row of metaRows) {
    if (!row.error && isObj(row.data)) byAnalyzer.set(row.analyzer, row.data)
  }

  const sizeBytes = num(file.size)
  const ext = (file.ext ?? '').toLowerCase().replace(/^\./, '')
  const out: FileSpecs = {
    category: 'other',
    sourceScope: 'direct',
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  }

  // 1. Direct 3D mesh analyzers
  for (const id of ['gltf', 'fbx', 'obj', 'dae', 'stl', 'ply'] as const) {
    const d = byAnalyzer.get(id)
    if (!d) continue
    out.category = 'mesh'
    out.triangles = num(d.triangles)
    out.vertices = num(d.vertices)
    out.meshes = num(d.meshes) ?? num(d.objects)
    out.materials = num(d.materials) ?? num(d.mtlMaterials)
    out.bones = num(d.bones) ?? num(d.joints)
    out.animations = num(d.animations)
    if (Array.isArray(d.missingImages)) out.missingTextureCount = d.missingImages.length
    else if (Array.isArray(d.textures)) {
      const missing = d.textures.filter((t) => isObj(t) && t.fileRecordId === null).length
      if (missing > 0) out.missingTextureCount = missing
    }
    return out
  }

  // 2. Direct 2D image analyzer
  const img = byAnalyzer.get('image')
  if (img) {
    out.category = 'texture'
    out.width = num(img.width)
    out.height = num(img.height)
    out.depth = num(img.depth)
    out.frames = num(img.frames)
    out.hasAlpha = bool(img.hasAlpha)
    out.compression = str(img.compression) ?? str(img.dxgiFormat) ?? str(img.format)
    const pixelFormat = str(img.dxgiFormat) ?? str(img.pixelFormat)
    if (pixelFormat) out.pixelFormat = pixelFormat
    const mips = num(img.mipmaps)
    out.estimatedVramBytes = estimateVramBytes(out.width, out.height, {
      // The DXGI or HDR float format (when present) is the stored layout; `compression` may only say "none".
      pixelFormat,
      compression: out.compression,
      frames: out.frames,
      depth: out.depth,
      ...(mips !== undefined && mips > 0 ? { mipmaps: mips } : {}),
      cubemap: img.cubemap === true,
    })
    return out
  }

  // 3. Direct audio analyzer
  const aud = byAnalyzer.get('audio')
  if (aud) {
    out.category = 'audio'
    out.durationS = num(aud.durationS)
    out.sampleRate = num(aud.sampleRate)
    out.bitrateKbps = num(aud.bitrateKbps)
    out.channels = num(aud.channels)
    out.lossless = bool(aud.lossless)
    out.codec = str(aud.codec)
    return out
  }

  // 4. Direct video analyzer
  const vid = byAnalyzer.get('video')
  if (vid) {
    out.category = 'video'
    out.durationS = num(vid.durationS)
    out.width = num(vid.width)
    out.height = num(vid.height)
    out.fps = num(vid.fps)
    out.codec = str(vid.codec)
    return out
  }

  // 5. Unreal uasset / umap
  const ue = byAnalyzer.get('unreal')
  if (ue && ue.supported === true) {
    const arSpecs = isObj(ue.specs) ? ue.specs : {}
    const cls = str(ue.assetClass) ?? ''
    const isMap = ue.isMap === true || ext === 'umap' || cls === 'World'
    if (isMap) {
      out.category = 'scene'
      out.sourceScope = 'composed'
      out.entityCount = num(ue.actorCount)
      return out
    }
    if (cls.startsWith('Texture') || (num(arSpecs.width) !== undefined && num(arSpecs.height) !== undefined)) {
      out.category = 'texture'
      out.width = num(arSpecs.width)
      out.height = num(arSpecs.height)
      out.depth = num(arSpecs.depth)
      out.compression = str(arSpecs.pixelFormat) ?? str(arSpecs.compressionSettings) ?? str(arSpecs.compression)
      out.pixelFormat = str(arSpecs.pixelFormat)
      out.compressionSettings = str(arSpecs.compressionSettings)
      out.hasAlpha = bool(arSpecs.hasAlpha)
      const numMips = num(arSpecs.numMips)
      const noMips = arSpecs.mipGenSettings === 'TMGS_NoMipmaps' || numMips === 1
      out.estimatedVramBytes =
        estimateVramBytes(out.width, out.height, {
          pixelFormat: out.pixelFormat,
          compressionSettings: out.compressionSettings,
          // Rows stored before `pixelFormat` and `compressionSettings` were split hold one `compression` label.
          compression: str(arSpecs.compression),
          hasAlpha: out.hasAlpha,
          depth: out.depth,
          mipmaps: noMips ? false : numMips !== undefined && numMips > 0 ? numMips : undefined,
          cubemap: cls === 'TextureCube',
          volume: cls === 'VolumeTexture',
        }) ?? num(arSpecs.estimatedVramBytes)
      return out
    }
    if (cls === 'StaticMesh' || cls === 'SkeletalMesh' || num(arSpecs.triangles) !== undefined || num(arSpecs.vertices) !== undefined) {
      out.category = 'mesh'
      out.triangles = num(arSpecs.triangles)
      out.vertices = num(arSpecs.vertices)
      out.lods = num(arSpecs.lods)
      out.materials = num(arSpecs.materials)
      out.bones = num(arSpecs.bones)
      out.naniteEnabled = bool(arSpecs.naniteEnabled)
      return out
    }
    if (cls.startsWith('Sound') || cls.startsWith('MetaSound') || num(arSpecs.durationS) !== undefined) {
      out.category = 'audio'
      out.durationS = num(arSpecs.durationS)
      out.sampleRate = num(arSpecs.sampleRate)
      out.channels = num(arSpecs.channels)
      return out
    }
    out.category = 'engine'
    return out
  }

  // 6. GameMaker .yy
  const gm = byAnalyzer.get('gamemaker')
  if (gm) {
    const rt = str(gm.resourceType)
    if (rt === 'sprite') {
      out.category = 'texture'
      out.width = num(gm.width)
      out.height = num(gm.height)
      out.frames = num(gm.frames) ?? 1
      out.textureGroup = str(gm.textureGroup) ?? 'Default'
      out.estimatedVramBytes = estimateVramBytes(out.width, out.height, { frames: out.frames, mipmaps: false })
      return out
    }
    if (rt === 'sound') {
      out.category = 'audio'
      out.durationS = num(gm.duration)
      out.sampleRate = num(gm.sampleRate)
      out.bitrateKbps = num(gm.bitRate)
      return out
    }
    if (rt === 'room') {
      out.category = 'scene'
      out.sourceScope = 'composed'
      out.entityCount = num(gm.instances)
      return out
    }
    out.category = 'engine'
    return out
  }

  // 7. Godot .tscn / .tres / .material
  const godot = byAnalyzer.get('godot')
  if (godot) {
    if (godot.kind === 'scene' || ext === 'tscn') {
      out.category = 'scene'
      out.sourceScope = 'composed'
      out.nodeCount = num(godot.nodeCount)
      return out
    }
    out.category = 'engine'
    return out
  }

  // 7b. Unity .unity / .prefab / .mat / .anim / ...
  const unity = byAnalyzer.get('unity')
  if (unity) {
    const kind = str(unity.assetKind)
    if (kind === 'scene' || kind === 'prefab') {
      out.category = 'scene'
      out.sourceScope = 'composed'
      out.entityCount = num(unity.gameObjects)
      if (isObj(unity.scene3d) && Array.isArray(unity.scene3d.nodes)) out.nodeCount = unity.scene3d.nodes.length
      return out
    }
    if (kind === 'material') {
      out.category = 'engine'
      out.materials = 1
      return out
    }
    if (kind === 'animation') {
      out.category = 'engine'
      out.durationS = num(unity.durationS)
      out.fps = num(unity.sampleRate)
      return out
    }
    out.category = 'engine'
    return out
  }

  // 7c. Blender .blend
  const blender = byAnalyzer.get('blender')
  if (blender) {
    out.category = 'mesh'
    const c = isObj(blender.counts) ? blender.counts : null
    if (c) {
      out.meshes = num(c.meshes)
      out.materials = num(c.materials)
      out.bones = num(c.armatures)
      out.animations = num(c.actions)
      out.nodeCount = num(c.objects)
    }
    if (Array.isArray(blender.externalImages)) {
      out.missingTextureCount = blender.externalImages.length > 0 ? undefined : 0
    }
    return out
  }

  // 7d. OpenUSD .usd / .usda / .usdc / .usdz
  const usd = byAnalyzer.get('usd')
  if (usd) {
    out.category = 'scene'
    out.sourceScope = 'composed'
    const c = isObj(usd.primCounts) ? usd.primCounts : null
    out.nodeCount = num(usd.primCount)
    if (c) {
      out.meshes = num(c.mesh)
      out.materials = num(c.material)
      out.bones = num(c.skeleton)
    }
    return out
  }

  // 7e. Audio middleware (Wwise / FMOD)
  const audioMw = byAnalyzer.get('audio-middleware')
  if (audioMw) {
    out.category = 'audio'
    return out
  }

  // 8. Quake .map
  const qm = byAnalyzer.get('quake-map')
  if (qm) {
    out.category = 'scene'
    out.sourceScope = 'composed'
    out.entityCount = num(qm.entities)
    return out
  }

  // 9. Material library .mtl
  const mtl = byAnalyzer.get('mtl')
  if (mtl) {
    out.category = 'engine'
    out.materials = num(mtl.materials)
    if (Array.isArray(mtl.textures)) {
      const missing = mtl.textures.filter((t) => isObj(t) && t.fileRecordId === null).length
      if (missing > 0) out.missingTextureCount = missing
    }
    return out
  }

  return out
}

function pctChange(prev: number, curr: number): string {
  if (prev <= 0) return curr > 0 ? '+new' : '0%'
  const pct = Math.round(((curr - prev) / prev) * 100)
  return pct > 0 ? `+${pct}%` : `${pct}%`
}

function addNumericDelta(
  out: SpecDelta[],
  key: string,
  label: string,
  prev: number | undefined,
  curr: number | undefined,
  format: (n: number) => string,
  lowerIsBetter: boolean,
) {
  if (prev === undefined || curr === undefined || prev === curr) return
  const before = format(prev)
  const after = format(curr)
  const delta = pctChange(prev, curr)
  const direction: SpecDelta['direction'] = curr === prev ? 'neutral' : (curr < prev) === lowerIsBetter ? 'better' : 'worse'
  out.push({
    key,
    label,
    before,
    after,
    deltaText: delta,
    direction,
    summary: `${label}: ${before} → ${after} (${delta})`,
  })
}

/** Computes concise performance deltas between `v(n-1)` and `v(n)` normalized specs. */
export function diffFileSpecs(prev: FileSpecs | null, curr: FileSpecs | null): SpecDelta[] {
  if (!prev || !curr) return []
  const deltas: SpecDelta[] = []
  addNumericDelta(deltas, 'triangles', 'Tris', prev.triangles, curr.triangles, formatCountCompact, true)
  addNumericDelta(deltas, 'vertices', 'Verts', prev.vertices, curr.vertices, formatCountCompact, true)
  addNumericDelta(deltas, 'estimatedVramBytes', 'VRAM', prev.estimatedVramBytes, curr.estimatedVramBytes, formatBytesCompact, true)
  if (
    prev.width !== undefined &&
    prev.height !== undefined &&
    curr.width !== undefined &&
    curr.height !== undefined &&
    (prev.width !== curr.width || prev.height !== curr.height)
  ) {
    const before = `${prev.width}×${prev.height}`
    const after = `${curr.width}×${curr.height}`
    const prevPx = prev.width * prev.height
    const currPx = curr.width * curr.height
    const delta = pctChange(prevPx, currPx)
    deltas.push({
      key: 'dimensions',
      label: 'Res',
      before,
      after,
      deltaText: delta,
      direction: currPx < prevPx ? 'better' : currPx > prevPx ? 'worse' : 'neutral',
      summary: `Res: ${before} → ${after} (${delta})`,
    })
  }
  addNumericDelta(deltas, 'materials', 'Mats', prev.materials, curr.materials, String, true)
  addNumericDelta(deltas, 'bones', 'Bones', prev.bones, curr.bones, String, true)
  addNumericDelta(deltas, 'lods', 'LODs', prev.lods, curr.lods, String, false)
  addNumericDelta(deltas, 'durationS', 'Duration', prev.durationS, curr.durationS, (s) => `${s.toFixed(1)}s`, false)
  addNumericDelta(deltas, 'sizeBytes', 'Size', prev.sizeBytes, curr.sizeBytes, formatBytesCompact, true)
  return deltas
}
