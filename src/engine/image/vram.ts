/**
 * Pure, zero-dependency GPU texture pixel-layout and VRAM estimator shared by
 * `src/model/fileSpecs.ts` and `src/engine/unreal/assetRegistry.ts`.
 * Safe in headless `dist-cli/` bundles (zero Node/DB/native imports).
 */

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
  if (!Number.isFinite(width) || !Number.isFinite(height) || !width || !height || width <= 0 || height <= 0) return undefined
  const layout = layoutOf(opts)
  const depth = typeof opts.depth === 'number' && Number.isFinite(opts.depth) && opts.depth > 0 ? opts.depth : 1
  const frames = typeof opts.frames === 'number' && Number.isFinite(opts.frames) && opts.frames > 0 ? opts.frames : 1
  const layers = frames * (opts.cubemap ? 6 : 1) * (opts.volume ? 1 : depth)
  const volumeDepth = opts.volume ? depth : 1
  const level = (i: number): number => {
    const scale = 2 ** i
    return (
      Math.ceil(Math.max(1, Math.floor(width / scale)) / layout.blockW) *
      Math.ceil(Math.max(1, Math.floor(height / scale)) / layout.blockH) *
      Math.max(1, Math.floor(volumeDepth / scale)) *
      layout.blockBytes
    )
  }
  const chain = Math.floor(Math.log2(Math.max(width, height, volumeDepth))) + 1
  const wanted =
    opts.mipmaps === false
      ? 1
      : typeof opts.mipmaps === 'number' && Number.isFinite(opts.mipmaps) && opts.mipmaps > 0
        ? Math.max(1, Math.min(Math.floor(opts.mipmaps), chain))
        : undefined
  if (wanted !== undefined) {
    let total = 0
    for (let i = 0; i < wanted; i++) total += level(i)
    return Math.round(total * layers)
  }
  return Math.round(level(0) * (opts.volume ? 8 / 7 : 4 / 3) * layers)
}
