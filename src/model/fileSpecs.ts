/**
 * Unified, pure, browser-safe artist spec normalization (`FileSpecs`), engine subtype derivation,
 * VRAM estimation, and `v(n-1)` performance delta computation (`diffFileSpecs`).
 */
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

/** The GPU storage of one pixel format: a block of `blockW` x `blockH` pixels takes `blockBytes`. */
interface PixelLayout {
  blockW: number
  blockH: number
  blockBytes: number
}
const plain = (bytesPerPixel: number): PixelLayout => ({ blockW: 1, blockH: 1, blockBytes: bytesPerPixel })
const block4 = (blockBytes: number): PixelLayout => ({ blockW: 4, blockH: 4, blockBytes })
const RGBA8 = plain(4)

/**
 * Bits of an explicit channel-list prefix (`R8G8B8A8_UNORM`, `B5G6R5`, `A32B32G32R32F`), anchored at
 * the start so unrelated names like `KTX2` or `BGRA8` never match a trailing letter+digit pair.
 */
function channelBits(name: string): number | null {
  const run = /^(?:[RGBAXLUVDS]\d+)+(?=$|_|[FUSIN](?!\d))/.exec(name)
  if (!run) return null
  let bits = 0
  for (const m of run[0].matchAll(/[A-Z](\d+)/g)) bits += Number(m[1])
  return bits > 0 ? bits : null
}

/**
 * Layout of a named pixel format: UE `PF_*`, DXGI and short names (`DXT5`, `BC7_UNORM`, `RGBA16F`,
 * `BGRA8`, `RGB10A2`, `R8G8B8A8_UNORM`). Undefined when the name says nothing about the storage (`PNG`,
 * `KTX2`, `none`, `PF_Unknown`).
 */
function formatLayout(raw: string): PixelLayout | undefined {
  const name = raw.trim().toUpperCase().replace(/^DXGI_FORMAT_/, '').replace(/^PF_/, '')
  const astc = /^ASTC_(\d+)X(\d+)/.exec(name)
  if (astc) {
    const blockW = Number(astc[1])
    const blockH = Number(astc[2])
    return blockW > 0 && blockH > 0 ? { blockW, blockH, blockBytes: 16 } : undefined
  }
  if (/^(DXT[2-5]|BC[23567]|ETC2_RGBA|ETC2_RG11|EAC_RG11)/.test(name)) return block4(16)
  if (/^(DXT1|BC[14]|ETC1|ETC2_RGB|ETC2_R11|EAC_R11)/.test(name)) return block4(8)
  // UE's float formats have no channel digits: FloatRGBA is RGBA16F, FloatRGB is R11G11B10.
  if (/^FLOAT_?RGBA(?=$|_)/.test(name)) return plain(8)
  if (/^FLOAT_?RGB(?=$|_)/.test(name)) return plain(4)
  // Strip an optional UE `Float` prefix (e.g. `PF_FloatR11G11B10`) before matching explicit channels.
  const chanName = name.replace(/^FLOAT_?/, '')
  if (/^(RGB|BGR)10A2(?=$|_|[FUSIN](?!\d))/.test(chanName)) return plain(4)
  // Compact uniform-width names: RGBA16F, BGRA8, BGRX8, RG8, R32_FLOAT, A8. Three-channel formats pad to four on a GPU.
  const compact = /^(RGBA|BGRA|BGRX|ARGB|ABGR|RGBX|RGB|BGR|RG|R|G|A|L)(\d+)(?=$|_|[FUSIN](?!\d))/.exec(chanName)
  if (compact) {
    const bitsPerChannel = Number(compact[2])
    if (bitsPerChannel > 0) {
      const ch = compact[1]!
      const channels = ch === 'RGB' || ch === 'BGR' ? 4 : ch.length
      return plain((channels * bitsPerChannel) / 8)
    }
  }
  const bits = channelBits(chanName)
  if (bits !== null) return plain(bits / 8)
  if (name.includes('GRAY')) return plain(1)
  return undefined
}

/**
 * Layout UE gives a `TC_*` compression setting. `TC_Default` and `TC_Masks` choose BC1, or BC3 when the
 * texture has an alpha channel. Undefined for a name this table does not know.
 */
function settingsLayout(raw: string, hasAlpha: boolean | undefined): PixelLayout | undefined {
  const name = raw.trim().toUpperCase()
  switch (name) {
    case 'TC_DEFAULT':
    case 'TC_MASKS':
      return block4(hasAlpha === true ? 16 : 8)
    case 'TC_NORMALMAP':
    case 'TC_BC7':
    case 'TC_HDR_COMPRESSED': // BC5, BC7 and BC6H are all 16 bytes per 4x4 block
      return block4(16)
    case 'TC_ALPHA': // BC4
      return block4(8)
    case 'TC_GRAYSCALE':
    case 'TC_DISPLACEMENTMAP':
    case 'TC_DISTANCEFIELDFONT': // G8
      return plain(1)
    case 'TC_HALFFLOAT': // R16F
      return plain(2)
    case 'TC_SINGLEFLOAT': // R32F
      return plain(4)
    case 'TC_HDR': // uncompressed RGBA16F
      return plain(8)
    case 'TC_VECTORDISPLACEMENTMAP':
    case 'TC_EDITORICON':
      return RGBA8
    default:
      return undefined
  }
}

export interface VramOptions {
  /** One label of unknown kind: a `TC_*` setting, a pixel format name, or an image analyzer's compression or format. */
  compression?: string
  /** UE `Format` (`PF_*`): the stored format, preferred over the compression setting. */
  pixelFormat?: string
  /** UE `CompressionSettings` (`TC_*`). */
  compressionSettings?: string
  /** Picks BC3 over BC1 for `TC_Default`. */
  hasAlpha?: boolean
  frames?: number
  depth?: number
  /** `false` or 1: no mip chain. A number: exactly that many levels. `true` or absent: a full chain (4/3 of the base level, 8/7 for a volume). */
  mipmaps?: boolean | number
  /** Six faces. */
  cubemap?: boolean
  /** `depth` is a volume's depth, which halves with each mip; otherwise it is a layer count. */
  volume?: boolean
}

function layoutOf(o: VramOptions): PixelLayout {
  for (const label of [o.pixelFormat, o.compressionSettings, o.compression]) {
    if (!label) continue
    const hit = /^\s*TC_/i.test(label) ? settingsLayout(label, o.hasAlpha) : formatLayout(label)
    if (hit) return hit
  }
  return RGBA8
}

/**
 * Estimates GPU VRAM (bytes, mip chain included) from dimensions and the storage format: UE `Format` (`PF_*`)
 * first, then its `CompressionSettings` (`TC_*`), then any other format label; RGBA8 when none is known.
 * Compressed formats are counted per whole block, float and HDR formats at their real width, a cube map
 * as six faces and a volume with its depth halving per mip.
 */
export function estimateVramBytes(width: number | undefined, height: number | undefined, opts: VramOptions = {}): number | undefined {
  if (!width || !height || width <= 0 || height <= 0) return undefined
  const layout = layoutOf(opts)
  const depth = Math.max(1, opts.depth ?? 1)
  const layers = Math.max(1, opts.frames ?? 1) * (opts.cubemap ? 6 : 1) * (opts.volume ? 1 : depth)
  const volumeDepth = opts.volume ? depth : 1
  const level = (i: number): number =>
    Math.ceil(Math.max(1, width >> i) / layout.blockW) * Math.ceil(Math.max(1, height >> i) / layout.blockH) * Math.max(1, volumeDepth >> i) * layout.blockBytes
  const chain = Math.floor(Math.log2(Math.max(width, height, volumeDepth))) + 1
  const wanted = opts.mipmaps === false ? 1 : typeof opts.mipmaps === 'number' ? Math.max(1, Math.min(Math.floor(opts.mipmaps), chain)) : undefined
  if (wanted !== undefined) {
    let total = 0
    for (let i = 0; i < wanted; i++) total += level(i)
    return Math.round(total * layers)
  }
  return Math.round(level(0) * (opts.volume ? 8 / 7 : 4 / 3) * layers)
}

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
      const noMips = arSpecs.mipGenSettings === 'TMGS_NoMipmaps' || num(arSpecs.numMips) === 1
      out.estimatedVramBytes =
        num(arSpecs.estimatedVramBytes) ??
        estimateVramBytes(out.width, out.height, {
          pixelFormat: out.pixelFormat,
          compressionSettings: out.compressionSettings,
          // Rows stored before `pixelFormat` and `compressionSettings` were split hold one `compression` label.
          compression: str(arSpecs.compression),
          hasAlpha: out.hasAlpha,
          depth: out.depth,
          mipmaps: noMips ? false : num(arSpecs.numMips),
          cubemap: cls === 'TextureCube',
          volume: cls === 'VolumeTexture',
        })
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
