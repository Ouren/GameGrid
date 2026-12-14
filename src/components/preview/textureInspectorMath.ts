export type TextureChannel = 'rgba' | 'r' | 'g' | 'b' | 'a'
export type PreviewBg = 'checker' | 'dark' | 'light'

/** Textures up to this size (either side) are treated as pixel art and shown with nearest-neighbour scaling. */
export const PIXEL_ART_MAX_SIDE = 256

/** True for small images, where crisp pixels matter; large textures and photos scale smoothly. */
export const isPixelArtSize = (naturalWidth: number, naturalHeight: number) =>
  naturalWidth > 0 && naturalHeight > 0 && naturalWidth <= PIXEL_ART_MAX_SIDE && naturalHeight <= PIXEL_ART_MAX_SIDE

export interface TexturePixelSample {
  x: number
  y: number
  r: number
  g: number
  b: number
  a: number
  hex: string
}

export interface TextureChannelStats {
  width: number
  height: number
  isPowerOfTwo: boolean
  hasVaryingAlpha: boolean
  minLuma: number
  maxLuma: number
}

const CHANNEL_OFFSET: Readonly<Record<Exclude<TextureChannel, 'rgba'>, number>> = {
  r: 0,
  g: 1,
  b: 2,
  a: 3,
}

const toHexByte = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')

/** True when `n` is a positive integer power of two. */
export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0
}

/**
 * Isolates a single RGBA channel as opaque grayscale (`(v, v, v, 255)`) for inspecting packed PBR
 * maps, normal channels, and alpha masks, or returns a clean copy of `rgba`.
 */
export function extractChannelPixels(rgba: Uint8ClampedArray, channel: TextureChannel): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length)
  if (channel === 'rgba') {
    out.set(rgba)
    return out
  }
  const offset = CHANNEL_OFFSET[channel]
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const v = rgba[i + offset] ?? 0
    out[i] = v
    out[i + 1] = v
    out[i + 2] = v
    out[i + 3] = 255
  }
  return out
}

/** Summarizes texture power-of-two readiness, varying alpha presence, and luminance dynamic range. */
export function analyzeTextureStats(rgba: Uint8ClampedArray, width: number, height: number): TextureChannelStats {
  const pot = isPowerOfTwo(width) && isPowerOfTwo(height)
  const pixelCount = Math.min(width * height, Math.floor(rgba.length / 4))
  if (pixelCount <= 0) {
    return { width, height, isPowerOfTwo: pot, hasVaryingAlpha: false, minLuma: 0, maxLuma: 0 }
  }

  let minLuma = 255
  let maxLuma = 0
  let firstAlpha: number | null = null
  let hasTransparent = false
  let alphaVaries = false

  for (let p = 0; p < pixelCount; p++) {
    const i = p * 4
    const r = rgba[i] ?? 0
    const g = rgba[i + 1] ?? 0
    const b = rgba[i + 2] ?? 0
    const a = rgba[i + 3] ?? 255

    const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)
    if (luma < minLuma) minLuma = luma
    if (luma > maxLuma) maxLuma = luma

    if (a < 255) hasTransparent = true
    if (firstAlpha === null) firstAlpha = a
    else if (a !== firstAlpha) alphaVaries = true
  }

  return {
    width,
    height,
    isPowerOfTwo: pot,
    hasVaryingAlpha: hasTransparent || alphaVaries,
    minLuma,
    maxLuma,
  }
}

/** Samples `(x, y)` inside `width x height` RGBA buffer, returning `null` when out of bounds. */
export function samplePixel(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
): TexturePixelSample | null {
  if (width <= 0 || height <= 0) return null
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  if (ix < 0 || iy < 0 || ix >= width || iy >= height) return null
  const idx = (iy * width + ix) * 4
  if (idx + 3 >= rgba.length) return null
  const r = rgba[idx]!
  const g = rgba[idx + 1]!
  const b = rgba[idx + 2]!
  const a = rgba[idx + 3]!
  return {
    x: ix,
    y: iy,
    r,
    g,
    b,
    a,
    hex: `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`,
  }
}
