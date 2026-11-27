/**
 * The map viewer's textures (docs/engines/quake.md §6). Each file is untrusted: its pixel size is
 * read from the header and checked BEFORE anything is decoded, the file and the decoded total are
 * capped, and only a few load at once. A texture that is refused or fails is simply left out: the
 * viewer draws a checker for it.
 */
import { imageSize, type ImageSize } from '@/engine/quake/imageSize'
import { QUAKE_LIMITS } from '@/engine/quake/limits'

import { fetchCapped } from './fetchCapped'

export const TEXTURE_LOAD_LIMITS = {
  concurrency: 6,
  fileBytes: 16 * 1024 * 1024,
  side: QUAKE_LIMITS.textureSide,
  pixels: QUAKE_LIMITS.texturePixels,
  /** Four bytes per pixel, over all textures of one preview: WAD textures are charged to it first. */
  totalBytes: QUAKE_LIMITS.textureDecodedBytes,
  /** Time for all textures together; what has not arrived by then is left out. */
  allMs: 60_000,
} as const

/** An ImageBitmap, as far as the viewer needs one. */
export interface DecodedImage {
  width: number
  height: number
  close(): void
}

export interface LoadTextureOptions {
  signal: AbortSignal
  fetchImpl?: typeof fetch
  decode?: (blob: Blob) => Promise<DecodedImage>
  totalBytes?: number
  allMs?: number
}

/** Rows stay in file order (top row first, at v = 0), colours and alpha stay as they are in the file. */
const decodeBitmap = (blob: Blob): Promise<DecodedImage> => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })

const withinCaps = (width: number, height: number): boolean =>
  width > 0 && height > 0 && width <= TEXTURE_LOAD_LIMITS.side && height <= TEXTURE_LOAD_LIMITS.side && width * height <= TEXTURE_LOAD_LIMITS.pixels

/** The pictures that loaded, by texture name. Rejects only when `signal` aborts, with every picture closed. */
export async function loadTextures(list: readonly { name: string; url: string }[], options: LoadTextureOptions): Promise<Map<string, DecodedImage>> {
  const { signal, fetchImpl, decode = decodeBitmap } = options
  const limit = options.totalBytes ?? TEXTURE_LOAD_LIMITS.totalBytes
  const loaded = new Map<string, DecodedImage>()
  const inTime = AbortSignal.any([signal, AbortSignal.timeout(options.allMs ?? TEXTURE_LOAD_LIMITS.allMs)])
  let reserved = 0
  let next = 0

  const one = async ({ name, url }: { name: string; url: string }): Promise<void> => {
    const bytes = await fetchCapped(url, TEXTURE_LOAD_LIMITS.fileBytes, inTime, fetchImpl)
    const header: ImageSize | null = imageSize(bytes)
    if (!header || !withinCaps(header.width, header.height)) return
    const cost = header.width * header.height * 4
    if (reserved + cost > limit) return
    reserved += cost
    const image = await decode(new Blob([bytes], { type: `image/${header.format}` }))
    // A picture may come out turned (a JPEG says so in its own data), but never another size.
    const same = (image.width === header.width && image.height === header.height) || (image.width === header.height && image.height === header.width)
    if (!same || !withinCaps(image.width, image.height) || signal.aborted || loaded.has(name)) return image.close()
    loaded.set(name, image)
  }

  const worker = async () => {
    while (next < list.length && !inTime.aborted) {
      const item = list[next++]!
      await one(item).catch(() => undefined)
    }
  }
  await Promise.all(Array.from({ length: Math.min(TEXTURE_LOAD_LIMITS.concurrency, list.length) }, worker))

  if (signal.aborted) {
    closeAll(loaded)
    signal.throwIfAborted()
  }
  return loaded
}

export function closeAll(images: ReadonlyMap<string, DecodedImage>): void {
  for (const image of images.values()) image.close()
}
