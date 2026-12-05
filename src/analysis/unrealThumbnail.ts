/**
 * Converts a parsed Unreal FObjectThumbnail (PNG, JPEG, or raw uncompressed BGRA) into a 256 px
 * WebP thumbnail via sharp. Kept on the analysis side so `src/engine/unreal/` stays pure and free
 * of native image codecs.
 */
import sharp from 'sharp'

import { UNREAL_THUMBNAIL_LIMITS, type ParsedObjectThumbnail } from '@/engine/unreal'

const THUMB = 256
const MAX_PIXELS = UNREAL_THUMBNAIL_LIMITS.maxDimension * UNREAL_THUMBNAIL_LIMITS.maxDimension

/** Encodes a validated Unreal embedded thumbnail to a WebP fitting within 256x256. */
export async function encodeUnrealThumbnail(thumb: ParsedObjectThumbnail): Promise<Uint8Array> {
  const { width, height, format, data } = thumb
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > UNREAL_THUMBNAIL_LIMITS.maxDimension ||
    height > UNREAL_THUMBNAIL_LIMITS.maxDimension
  ) {
    throw new Error('unreal: thumbnail dimensions out of range')
  }
  if (!(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > UNREAL_THUMBNAIL_LIMITS.maxImageBytes) {
    throw new Error('unreal: thumbnail data out of range')
  }

  if (format === 'bgra') {
    const expected = width * height * 4
    if (data.byteLength !== expected) throw new Error('unreal: raw thumbnail size mismatch')
    // Swizzle BGRA -> RGBA into an owned buffer before handing to sharp.
    const rgba = Buffer.allocUnsafe(expected)
    for (let i = 0; i < expected; i += 4) {
      rgba[i] = data[i + 2]!
      rgba[i + 1] = data[i + 1]!
      rgba[i + 2] = data[i]!
      rgba[i + 3] = data[i + 3]!
    }
    const webp = await sharp(rgba, { raw: { width, height, channels: 4 } })
      .resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer()
    return new Uint8Array(webp)
  }

  const input = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const webp = await sharp(input, { limitInputPixels: MAX_PIXELS })
    .resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true })
    .webp()
    .toBuffer()
  return new Uint8Array(webp)
}
