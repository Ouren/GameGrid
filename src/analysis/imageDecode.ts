/**
 * Opens any image GameGrid reads as a sharp pipeline: sharp's own formats (PNG, JPEG, WebP, GIF,
 * TIFF) directly, the older ones (BMP, TGA, PCX, DDS) through our decoders in src/engine/image.
 * Shared by the image analyzer and the decoded-image route. No fs: bytes come from the caller.
 */
import sharp from 'sharp'

import { decodeLegacyImage, type LegacyImageInfo, readLegacyImageInfo, sniffLegacyFormat } from '@/engine/image'

// Bound libvips internal thread pool so parallel JobQueue workers do not oversubscribe CPU cores.
sharp.concurrency(1)

export { BROWSER_IMAGE_EXTS, DECODED_IMAGE_EXTS, IMAGE_ANALYSIS_EXTS } from '@/engine/image/exts'

export interface OpenedImage {
  /** A fresh pipeline each call (sharp pipelines are single use). null when the pixels cannot be decoded. */
  pipeline: (() => ReturnType<typeof sharp>) | null
  /** Header facts of an older format; absent for sharp's own formats. */
  legacy?: LegacyImageInfo
  /** For older formats: at least one decoded pixel is not opaque. */
  transparent?: boolean
}

/**
 * Picks the reader from the content (the extension only breaks ties for TGA). Throws on files that
 * are damaged or unsupported. A DDS in a format not decoded here (BC7, ...) returns `pipeline: null`
 * with its header facts, so it can still be described.
 */
export function openImage(bytes: Uint8Array, ext: string): OpenedImage {
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const legacyFormat = sniffLegacyFormat(bytes, ext)
  if (!legacyFormat) {
    // limitInputPixels stays at sharp's default (268,402,689); failOn 'error' rejects damaged files.
    const normalizedExt = ext.replace(/^\./, '').toLowerCase()
    if (normalizedExt === 'svg') {
      return { pipeline: () => sharp(input, { failOn: 'error', density: 144 }) }
    }
    return { pipeline: () => sharp(input, { failOn: 'error' }) }
  }
  const info = readLegacyImageInfo(legacyFormat, bytes)
  if (!info.decodable) return { pipeline: null, legacy: info }
  const img = decodeLegacyImage(legacyFormat, bytes)
  const raw = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength)
  return {
    pipeline: () => sharp(raw, { raw: { width: img.width, height: img.height, channels: 4 } }),
    legacy: img.info,
    transparent: img.hasAlpha,
  }
}
