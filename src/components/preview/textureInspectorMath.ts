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

export interface DominantColorSwatch {
  hex: string
  r: number
  g: number
  b: number
  share: number
}

export interface SpriteFrameRect {
  sx: number
  sy: number
  sw: number
  sh: number
  frameIndex: number
  frameCount: number
  col: number
  row: number
}

/**
 * Computes source crop rectangle `(sx, sy, sw, sh)` for a uniform `cols x rows` sprite sheet grid.
 * Wraps `frameIndex` cleanly modulo `cols * rows`. Returns `null` for invalid or sub-1px cells.
 */
export function computeSpriteFrameRect(
  width: number,
  height: number,
  cols: number,
  rows: number,
  frameIndex: number,
): SpriteFrameRect | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const c = Math.floor(cols)
  const r = Math.floor(rows)
  if (!Number.isInteger(c) || !Number.isInteger(r) || c < 1 || r < 1) return null

  const frameCount = c * r
  const safeIndex = Number.isFinite(frameIndex) ? Math.floor(frameIndex) : 0
  const idx = ((safeIndex % frameCount) + frameCount) % frameCount
  const col = idx % c
  const row = Math.floor(idx / c)
  const sw = Math.floor(width / c)
  const sh = Math.floor(height / r)
  if (sw < 1 || sh < 1) return null

  return {
    sx: col * sw,
    sy: row * sh,
    sw,
    sh,
    frameIndex: idx,
    frameCount,
    col,
    row,
  }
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

const MAX_SAMPLE_PIXELS = 65_536
const MIN_CLUSTER_DISTANCE_SQ = 36 * 36

/**
 * Extracts up to `maxColors` dominant opaque colors from an RGBA raster using 5-bit quantization
 * and greedy perceptual merging. Subsamples large images so extraction stays under a few ms.
 */
export function extractDominantColors(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxColors = 6,
): DominantColorSwatch[] {
  const pixelCount = Math.min(width * height, Math.floor(rgba.length / 4))
  if (pixelCount <= 0 || maxColors <= 0) return []

  const stride = Math.max(1, Math.floor(pixelCount / MAX_SAMPLE_PIXELS))
  const buckets = new Map<number, { count: number; sumR: number; sumG: number; sumB: number }>()
  let opaqueCount = 0

  for (let p = 0; p < pixelCount; p += stride) {
    const i = p * 4
    const a = rgba[i + 3] ?? 255
    if (a < 32) continue
    const r = rgba[i] ?? 0
    const g = rgba[i + 1] ?? 0
    const b = rgba[i + 2] ?? 0
    opaqueCount++

    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
    const bucket = buckets.get(key)
    if (bucket) {
      bucket.count++
      bucket.sumR += r
      bucket.sumG += g
      bucket.sumB += b
    } else {
      buckets.set(key, { count: 1, sumR: r, sumG: g, sumB: b })
    }
  }

  if (opaqueCount === 0) return []

  const sorted = [...buckets.values()].sort((a, b) => b.count - a.count)
  const clusters: { count: number; sumR: number; sumG: number; sumB: number; r: number; g: number; b: number }[] = []

  for (const bucket of sorted) {
    const br = bucket.sumR / bucket.count
    const bg = bucket.sumG / bucket.count
    const bb = bucket.sumB / bucket.count

    let merged = false
    for (const c of clusters) {
      const dr = br - c.r
      const dg = bg - c.g
      const db = bb - c.b
      if (dr * dr + dg * dg + db * db < MIN_CLUSTER_DISTANCE_SQ) {
        c.count += bucket.count
        c.sumR += bucket.sumR
        c.sumG += bucket.sumG
        c.sumB += bucket.sumB
        c.r = c.sumR / c.count
        c.g = c.sumG / c.count
        c.b = c.sumB / c.count
        merged = true
        break
      }
    }

    if (!merged && clusters.length < maxColors) {
      clusters.push({
        count: bucket.count,
        sumR: bucket.sumR,
        sumG: bucket.sumG,
        sumB: bucket.sumB,
        r: br,
        g: bg,
        b: bb,
      })
    }
  }

  return clusters
    .sort((a, b) => b.count - a.count)
    .map((c) => {
      const r = Math.round(c.r)
      const g = Math.round(c.g)
      const b = Math.round(c.b)
      return {
        hex: `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`,
        r,
        g,
        b,
        share: c.count / opaqueCount,
      }
    })
}
