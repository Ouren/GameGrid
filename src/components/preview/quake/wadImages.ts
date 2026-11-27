/**
 * WAD textures as the viewer holds them: the decoded pixels themselves, straight alpha, as the
 * worker moved them here. They are not made into ImageBitmaps, so that nothing premultiplies them
 * and loses the colour under their see-through texels. Plain TypeScript.
 */
import type { DecodedImage } from './loadTextures'

export class PixelImage implements DecodedImage {
  constructor(
    readonly width: number,
    readonly height: number,
    /** width x height x 4, first row first. Empty once closed. */
    public pixels: Uint8ClampedArray<ArrayBuffer>,
  ) {}

  close(): void {
    this.pixels = new Uint8ClampedArray(0)
  }
}

export const isPixelImage = (image: DecodedImage): image is PixelImage => image instanceof PixelImage

/** A copy at `width` x `height`, each texel taken from the nearest one: for a sheet's tile. */
export function shrinkRgba(rgba: Uint8ClampedArray, fromWidth: number, fromHeight: number, width: number, height: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(width * height * 4)
  if (rgba.length !== fromWidth * fromHeight * 4) return out
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y * fromHeight) / height) * fromWidth
    for (let x = 0; x < width; x++) {
      const from = (row + Math.floor((x * fromWidth) / width)) * 4
      out.set(rgba.subarray(from, from + 4), (y * width + x) * 4)
    }
  }
  return out
}
