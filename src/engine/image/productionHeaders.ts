/**
 * Clean-room, bounded header readers for production 2D formats:
 * Khronos KTX2 (`.ktx2`), Adobe Photoshop (`.psd`/`.psb`), and Aseprite (`.ase`/`.aseprite`).
 * Browser-safe and server-safe (no Node `fs`); reads at most 64 KiB without decoding pixels.
 */

export const PRODUCTION_HEADER_MAX_BYTES = 64 * 1024
export const PRODUCTION_MAX_DIM = 65_535
const PSB_MAX_DIM = 300_000

const KTX2_MAGIC = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a] as const
const ASEPRITE_MAGIC = 0xa5e0

const KTX2_SUPERCOMPRESSION: Readonly<Record<number, string>> = {
  0: 'none',
  1: 'BasisLZ',
  2: 'Zstd',
  3: 'Zlib',
}

interface VkFormatDesc {
  pixelFormat: string
  channels: number
  hasAlpha: boolean
  bitsPerPixel: number
}

const VK_FORMAT_TABLE: Readonly<Record<number, VkFormatDesc>> = {
  9: { pixelFormat: 'R8', channels: 1, hasAlpha: false, bitsPerPixel: 8 },
  15: { pixelFormat: 'R8', channels: 1, hasAlpha: false, bitsPerPixel: 8 },
  16: { pixelFormat: 'RG8', channels: 2, hasAlpha: false, bitsPerPixel: 16 },
  22: { pixelFormat: 'RG8', channels: 2, hasAlpha: false, bitsPerPixel: 16 },
  37: { pixelFormat: 'RGBA8', channels: 4, hasAlpha: true, bitsPerPixel: 32 },
  43: { pixelFormat: 'RGBA8', channels: 4, hasAlpha: true, bitsPerPixel: 32 },
  44: { pixelFormat: 'BGRA8', channels: 4, hasAlpha: true, bitsPerPixel: 32 },
  50: { pixelFormat: 'BGRA8', channels: 4, hasAlpha: true, bitsPerPixel: 32 },
  76: { pixelFormat: 'R16F', channels: 1, hasAlpha: false, bitsPerPixel: 16 },
  83: { pixelFormat: 'RG16F', channels: 2, hasAlpha: false, bitsPerPixel: 32 },
  97: { pixelFormat: 'RGBA16F', channels: 4, hasAlpha: true, bitsPerPixel: 64 },
  100: { pixelFormat: 'R32F', channels: 1, hasAlpha: false, bitsPerPixel: 32 },
  103: { pixelFormat: 'RG32F', channels: 2, hasAlpha: false, bitsPerPixel: 64 },
  109: { pixelFormat: 'RGBA32F', channels: 4, hasAlpha: true, bitsPerPixel: 128 },
  131: { pixelFormat: 'BC1', channels: 3, hasAlpha: false, bitsPerPixel: 4 },
  132: { pixelFormat: 'BC1', channels: 3, hasAlpha: false, bitsPerPixel: 4 },
  133: { pixelFormat: 'BC1', channels: 4, hasAlpha: true, bitsPerPixel: 4 },
  134: { pixelFormat: 'BC1', channels: 4, hasAlpha: true, bitsPerPixel: 4 },
  135: { pixelFormat: 'BC2', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  136: { pixelFormat: 'BC2', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  137: { pixelFormat: 'BC3', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  138: { pixelFormat: 'BC3', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  139: { pixelFormat: 'BC4', channels: 1, hasAlpha: false, bitsPerPixel: 4 },
  140: { pixelFormat: 'BC4', channels: 1, hasAlpha: false, bitsPerPixel: 4 },
  141: { pixelFormat: 'BC5', channels: 2, hasAlpha: false, bitsPerPixel: 8 },
  142: { pixelFormat: 'BC5', channels: 2, hasAlpha: false, bitsPerPixel: 8 },
  143: { pixelFormat: 'BC6H', channels: 3, hasAlpha: false, bitsPerPixel: 8 },
  144: { pixelFormat: 'BC6H', channels: 3, hasAlpha: false, bitsPerPixel: 8 },
  145: { pixelFormat: 'BC7', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  146: { pixelFormat: 'BC7', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  147: { pixelFormat: 'ETC2_RGB', channels: 3, hasAlpha: false, bitsPerPixel: 4 },
  148: { pixelFormat: 'ETC2_RGB', channels: 3, hasAlpha: false, bitsPerPixel: 4 },
  149: { pixelFormat: 'ETC2_RGBA', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  150: { pixelFormat: 'ETC2_RGBA', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  151: { pixelFormat: 'ETC2_RGBA', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  152: { pixelFormat: 'ETC2_RGBA', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  153: { pixelFormat: 'EAC_R11', channels: 1, hasAlpha: false, bitsPerPixel: 4 },
  154: { pixelFormat: 'EAC_R11', channels: 1, hasAlpha: false, bitsPerPixel: 4 },
  155: { pixelFormat: 'EAC_RG11', channels: 2, hasAlpha: false, bitsPerPixel: 8 },
  156: { pixelFormat: 'EAC_RG11', channels: 2, hasAlpha: false, bitsPerPixel: 8 },
  157: { pixelFormat: 'ASTC_4x4', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  158: { pixelFormat: 'ASTC_4x4', channels: 4, hasAlpha: true, bitsPerPixel: 8 },
  159: { pixelFormat: 'ASTC_5x4', channels: 4, hasAlpha: true, bitsPerPixel: 6 },
  160: { pixelFormat: 'ASTC_5x4', channels: 4, hasAlpha: true, bitsPerPixel: 6 },
  161: { pixelFormat: 'ASTC_5x5', channels: 4, hasAlpha: true, bitsPerPixel: 5 },
  162: { pixelFormat: 'ASTC_5x5', channels: 4, hasAlpha: true, bitsPerPixel: 5 },
  163: { pixelFormat: 'ASTC_6x5', channels: 4, hasAlpha: true, bitsPerPixel: 4 },
  164: { pixelFormat: 'ASTC_6x5', channels: 4, hasAlpha: true, bitsPerPixel: 4 },
  165: { pixelFormat: 'ASTC_6x6', channels: 4, hasAlpha: true, bitsPerPixel: 4 },
  166: { pixelFormat: 'ASTC_6x6', channels: 4, hasAlpha: true, bitsPerPixel: 4 },
  167: { pixelFormat: 'ASTC_8x5', channels: 4, hasAlpha: true, bitsPerPixel: 3 },
  168: { pixelFormat: 'ASTC_8x5', channels: 4, hasAlpha: true, bitsPerPixel: 3 },
  169: { pixelFormat: 'ASTC_8x6', channels: 4, hasAlpha: true, bitsPerPixel: 3 },
  170: { pixelFormat: 'ASTC_8x6', channels: 4, hasAlpha: true, bitsPerPixel: 3 },
  171: { pixelFormat: 'ASTC_8x8', channels: 4, hasAlpha: true, bitsPerPixel: 2 },
  172: { pixelFormat: 'ASTC_8x8', channels: 4, hasAlpha: true, bitsPerPixel: 2 },
  173: { pixelFormat: 'ASTC_10x5', channels: 4, hasAlpha: true, bitsPerPixel: 3 },
  174: { pixelFormat: 'ASTC_10x5', channels: 4, hasAlpha: true, bitsPerPixel: 3 },
  175: { pixelFormat: 'ASTC_10x6', channels: 4, hasAlpha: true, bitsPerPixel: 2 },
  176: { pixelFormat: 'ASTC_10x6', channels: 4, hasAlpha: true, bitsPerPixel: 2 },
  177: { pixelFormat: 'ASTC_10x8', channels: 4, hasAlpha: true, bitsPerPixel: 2 },
  178: { pixelFormat: 'ASTC_10x8', channels: 4, hasAlpha: true, bitsPerPixel: 2 },
  179: { pixelFormat: 'ASTC_10x10', channels: 4, hasAlpha: true, bitsPerPixel: 1 },
  180: { pixelFormat: 'ASTC_10x10', channels: 4, hasAlpha: true, bitsPerPixel: 1 },
  181: { pixelFormat: 'ASTC_12x10', channels: 4, hasAlpha: true, bitsPerPixel: 1 },
  182: { pixelFormat: 'ASTC_12x10', channels: 4, hasAlpha: true, bitsPerPixel: 1 },
  183: { pixelFormat: 'ASTC_12x12', channels: 4, hasAlpha: true, bitsPerPixel: 1 },
  184: { pixelFormat: 'ASTC_12x12', channels: 4, hasAlpha: true, bitsPerPixel: 1 },
}

const PSD_COLOR_MODES: Readonly<Record<number, string>> = {
  0: 'Bitmap',
  1: 'Grayscale',
  2: 'Indexed',
  3: 'RGB',
  4: 'CMYK',
  7: 'Multichannel',
  8: 'Duotone',
  9: 'Lab',
}

export interface ProductionImageInfo {
  format: 'ktx2' | 'psd' | 'psb' | 'aseprite'
  tag: 'ktx2' | 'psd' | 'aseprite'
  width: number
  height: number
  channels: number
  hasAlpha: boolean
  frames: number
  bitsPerPixel?: number
  bitDepth?: number
  compression?: string
  pixelFormat?: string
  colorMode?: string
  mipmaps?: number
  cubemap?: boolean
  depth?: number
  arraySize?: number
  layerCount?: number
  colorCount?: number
  gridWidth?: number
  gridHeight?: number
}

function validDims(width: number, height: number, maxDim = PRODUCTION_MAX_DIM): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width > maxDim || height > maxDim) {
    throw new Error('Image header has invalid dimensions')
  }
}

function hasKtx2Magic(bytes: Uint8Array): boolean {
  if (bytes.length < KTX2_MAGIC.length) return false
  for (let i = 0; i < KTX2_MAGIC.length; i++) {
    if (bytes[i] !== KTX2_MAGIC[i]) return false
  }
  return true
}

/** Parses a Khronos KTX2 (`.ktx2`) 80-byte container header. */
export function readKtx2Info(bytes: Uint8Array): ProductionImageInfo {
  if (bytes.length < 80 || !hasKtx2Magic(bytes)) throw new Error('Not a KTX2 image')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  const vkFormat = dv.getUint32(12, true)
  const pixelWidth = dv.getUint32(20, true)
  const rawHeight = dv.getUint32(24, true)
  const height = rawHeight === 0 && pixelWidth > 0 ? 1 : rawHeight
  const pixelDepth = dv.getUint32(28, true)
  const layerCount = dv.getUint32(32, true)
  const faceCount = dv.getUint32(36, true)
  const levelCount = dv.getUint32(40, true)
  const superScheme = dv.getUint32(44, true)

  validDims(pixelWidth, height)
  if (faceCount !== 1 && faceCount !== 6) throw new Error('Invalid KTX2 faceCount')

  const superName = KTX2_SUPERCOMPRESSION[superScheme]
  const known = VK_FORMAT_TABLE[vkFormat]
  let pixelFormat: string | undefined
  let channels = 4
  let hasAlpha = false
  let bitsPerPixel: number | undefined

  if (vkFormat === 0) {
    pixelFormat = superScheme === 1 ? 'ETC1S' : 'UASTC'
    hasAlpha = true
  } else if (known) {
    pixelFormat = known.pixelFormat
    channels = known.channels
    hasAlpha = known.hasAlpha
    bitsPerPixel = known.bitsPerPixel
  }

  const compression = superScheme > 0 && superName ? superName : pixelFormat ?? `vk-${vkFormat}`

  return {
    format: 'ktx2',
    tag: 'ktx2',
    width: pixelWidth,
    height,
    channels,
    hasAlpha,
    frames: 1,
    ...(bitsPerPixel !== undefined ? { bitsPerPixel } : {}),
    compression,
    ...(pixelFormat ? { pixelFormat } : {}),
    ...(levelCount > 1 ? { mipmaps: levelCount } : {}),
    ...(faceCount === 6 ? { cubemap: true } : {}),
    ...(pixelDepth > 1 ? { depth: pixelDepth } : {}),
    ...(layerCount > 0 ? { arraySize: layerCount } : {}),
  }
}

/** Parses an Adobe Photoshop (`.psd`/`.psb`) header and optional layer count within 64 KiB. */
export function readPsdInfo(bytes: Uint8Array): ProductionImageInfo {
  if (bytes.length < 26) throw new Error('Truncated Photoshop header')
  if (bytes[0] !== 0x38 || bytes[1] !== 0x42 || bytes[2] !== 0x50 || bytes[3] !== 0x53) {
    throw new Error('Not a Photoshop PSD/PSB image')
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = dv.getUint16(4, false)
  if (version !== 1 && version !== 2) throw new Error(`Unsupported Photoshop version ${version}`)

  const channels = dv.getUint16(12, false)
  const height = dv.getUint32(14, false)
  const width = dv.getUint32(18, false)
  const bitDepth = dv.getUint16(22, false)
  const colorModeCode = dv.getUint16(24, false)

  if (channels < 1 || channels > 56) throw new Error('Invalid Photoshop channel count')
  if (bitDepth !== 1 && bitDepth !== 8 && bitDepth !== 16 && bitDepth !== 32) throw new Error('Invalid Photoshop bit depth')
  validDims(width, height, version === 2 ? PSB_MAX_DIM : 30_000)

  let layerCount: number | undefined
  let mergedAlpha = false
  const limit = Math.min(bytes.length, PRODUCTION_HEADER_MAX_BYTES)
  let pos = 26

  if (pos + 4 <= limit) {
    const colorLen = dv.getUint32(pos, false)
    pos += 4 + colorLen
    if (pos + 4 <= limit) {
      const resLen = dv.getUint32(pos, false)
      pos += 4 + resLen
      const lenSize = version === 2 ? 8 : 4
      if (pos + lenSize <= limit) {
        const layerMaskLen = version === 2 ? Number(dv.getBigUint64(pos, false)) : dv.getUint32(pos, false)
        pos += lenSize
        if (layerMaskLen > 0 && pos + lenSize <= limit) {
          const layerInfoLen = version === 2 ? Number(dv.getBigUint64(pos, false)) : dv.getUint32(pos, false)
          pos += lenSize
          if (layerInfoLen > 0 && pos + 2 <= limit) {
            const rawCount = dv.getInt16(pos, false)
            layerCount = Math.abs(rawCount)
            if (rawCount < 0) mergedAlpha = true
          }
        } else if (layerMaskLen === 0) {
          layerCount = 0
        }
      }
    }
  }

  const hasAlpha =
    mergedAlpha ||
    (colorModeCode === 3 && channels >= 4) ||
    (colorModeCode === 1 && channels >= 2) ||
    (colorModeCode === 4 && channels >= 5)

  return {
    format: version === 2 ? 'psb' : 'psd',
    tag: 'psd',
    width,
    height,
    channels,
    hasAlpha,
    frames: 1,
    bitsPerPixel: channels * bitDepth,
    bitDepth,
    colorMode: PSD_COLOR_MODES[colorModeCode] ?? `mode-${colorModeCode}`,
    ...(layerCount !== undefined ? { layerCount } : {}),
  }
}

/** Parses an Aseprite (`.ase`/`.aseprite`) 128-byte header. */
export function readAsepriteInfo(bytes: Uint8Array): ProductionImageInfo {
  if (bytes.length < 128) throw new Error('Truncated Aseprite header')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint16(4, true) !== ASEPRITE_MAGIC) throw new Error('Not an Aseprite file')

  const frames = dv.getUint16(6, true)
  const width = dv.getUint16(8, true)
  const height = dv.getUint16(10, true)
  const colorDepth = dv.getUint16(12, true)
  const flags = dv.getUint32(14, true)
  const colorCount = dv.getUint16(32, true)
  const gridWidth = dv.getUint16(52, true)
  const gridHeight = dv.getUint16(54, true)

  validDims(width, height)
  if (colorDepth !== 32 && colorDepth !== 16 && colorDepth !== 8) {
    throw new Error(`Invalid Aseprite color depth ${colorDepth}`)
  }

  const channels = colorDepth === 32 ? 4 : colorDepth === 16 ? 2 : 1
  const colorMode = colorDepth === 32 ? 'RGBA' : colorDepth === 16 ? 'Grayscale' : 'Indexed'
  const hasAlpha = colorDepth === 32 || colorDepth === 16 || (flags & 1) !== 0

  return {
    format: 'aseprite',
    tag: 'aseprite',
    width,
    height,
    channels,
    hasAlpha,
    frames: Math.max(1, frames),
    bitsPerPixel: colorDepth,
    bitDepth: 8,
    colorMode,
    ...(colorDepth === 8 ? { colorCount: colorCount > 0 ? colorCount : 256 } : {}),
    ...(gridWidth > 0 ? { gridWidth } : {}),
    ...(gridHeight > 0 ? { gridHeight } : {}),
  }
}

/** Dispatches KTX2, PSD/PSB, or Aseprite by magic bytes first, falling back to extension. */
export function readProductionImageInfo(bytes: Uint8Array, ext = ''): ProductionImageInfo {
  if (hasKtx2Magic(bytes)) return readKtx2Info(bytes)
  if (bytes.length >= 4 && bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53) {
    return readPsdInfo(bytes)
  }
  if (bytes.length >= 6) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (dv.getUint16(4, true) === ASEPRITE_MAGIC) return readAsepriteInfo(bytes)
  }
  const clean = ext.replace(/^\./, '').toLowerCase()
  if (clean === 'ktx2') return readKtx2Info(bytes)
  if (clean === 'psd' || clean === 'psb') return readPsdInfo(bytes)
  if (clean === 'ase' || clean === 'aseprite') return readAsepriteInfo(bytes)
  throw new Error('Unsupported production image format')
}
