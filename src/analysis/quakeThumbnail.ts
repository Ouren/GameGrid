/**
 * The map thumbnail's raw pixels to the cached WebP (docs/engines/quake.md §2.10): drawn at 512 px
 * by the geometry run, scaled to 256 px here to smooth the edges. On the main side only, so that the
 * worker bundle does not carry sharp.
 */
import sharp from 'sharp'

import { QUAKE_THUMBNAIL } from '@/engine/quake'

const THUMB = 256

/** Throws when `pixels` is not one raw RGBA picture of the rasterizer's size, or cannot be encoded. */
export async function encodeQuakeThumbnail(pixels: Uint8Array | null | undefined): Promise<Uint8Array> {
  const size = QUAKE_THUMBNAIL.size
  if (!(pixels instanceof Uint8Array) || pixels.byteLength !== size * size * 4) throw new Error('quake: not a thumbnail picture')
  const input = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  const webp = await sharp(input, { raw: { width: size, height: size, channels: 4 } })
    .removeAlpha()
    .resize(THUMB, THUMB)
    .webp()
    .toBuffer()
  return new Uint8Array(webp)
}
