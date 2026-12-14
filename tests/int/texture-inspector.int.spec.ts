import { describe, expect, it } from 'vitest'

import { computePixelDiff, formatDiffSummary } from '@/components/preview/imageDiff'
import {
  analyzeTextureStats,
  extractChannelPixels,
  isPixelArtSize,
  isPowerOfTwo,
  samplePixel,
} from '@/components/preview/textureInspectorMath'

describe('textureInspectorMath', () => {
  it('checks power-of-two and pixel-art thresholds accurately', () => {
    expect(isPowerOfTwo(1)).toBe(true)
    expect(isPowerOfTwo(256)).toBe(true)
    expect(isPowerOfTwo(2048)).toBe(true)
    expect(isPowerOfTwo(1920)).toBe(false)
    expect(isPowerOfTwo(0)).toBe(false)
    expect(isPowerOfTwo(-128)).toBe(false)

    expect(isPixelArtSize(64, 64)).toBe(true)
    expect(isPixelArtSize(256, 256)).toBe(true)
    expect(isPixelArtSize(512, 512)).toBe(false)
  })

  it('isolates RGBA, R, G, B, and A channels as opaque grayscale maps', () => {
    const src = new Uint8ClampedArray([
      10, 80, 200, 128,
      250, 40, 15, 255,
    ])

    expect(Array.from(extractChannelPixels(src, 'rgba'))).toEqual(Array.from(src))
    expect(Array.from(extractChannelPixels(src, 'r'))).toEqual([10, 10, 10, 255, 250, 250, 250, 255])
    expect(Array.from(extractChannelPixels(src, 'g'))).toEqual([80, 80, 80, 255, 40, 40, 40, 255])
    expect(Array.from(extractChannelPixels(src, 'b'))).toEqual([200, 200, 200, 255, 15, 15, 15, 255])
    expect(Array.from(extractChannelPixels(src, 'a'))).toEqual([128, 128, 128, 255, 255, 255, 255, 255])
  })

  it('analyzes texture stats and samples pixel hex/RGBA coordinates safely', () => {
    const rgba = new Uint8ClampedArray([
      0, 0, 0, 255,
      255, 128, 16, 200,
      10, 20, 30, 255,
      200, 210, 220, 255,
    ])

    const stats = analyzeTextureStats(rgba, 2, 2)
    expect(stats.isPowerOfTwo).toBe(true)
    expect(stats.hasVaryingAlpha).toBe(true)
    expect(stats.minLuma).toBe(0)
    expect(stats.maxLuma).toBeGreaterThan(200)

    expect(samplePixel(rgba, 2, 2, 1, 0)).toEqual({
      x: 1,
      y: 0,
      r: 255,
      g: 128,
      b: 16,
      a: 200,
      hex: '#ff8010',
    })
    expect(samplePixel(rgba, 2, 2, -1, 0)).toBeNull()
    expect(samplePixel(rgba, 2, 2, 2, 0)).toBeNull()
  })
})

describe('imageDiff', () => {
  it('reports pixel-identical images with zero changed pixels', () => {
    const a = new Uint8ClampedArray([
      120, 120, 120, 255,
      40, 80, 160, 255,
    ])
    const res = computePixelDiff(a, new Uint8ClampedArray(a), 2, 1, 4)
    expect(res.changedPixels).toBe(0)
    expect(res.changedPercent).toBe(0)
    expect(res.maxChannelDelta).toBe(0)
    expect(formatDiffSummary(res)).toBe('Pixel-identical (0 changed pixels)')
  })

  it('highlights changed pixels, computes max delta, and amplifies intensity with gain', () => {
    const a = new Uint8ClampedArray([
      100, 100, 100, 255,
      20, 20, 20, 255,
      200, 200, 200, 255,
      50, 50, 50, 255,
    ])
    const b = new Uint8ClampedArray([
      100, 100, 100, 255,
      20, 20, 20, 255,
      200, 200, 200, 255,
      50, 90, 50, 255,
    ])

    const res = computePixelDiff(a, b, 2, 2, 4)
    expect(res.totalPixels).toBe(4)
    expect(res.changedPixels).toBe(1)
    expect(res.changedPercent).toBeCloseTo(25, 2)
    expect(res.maxChannelDelta).toBe(40)
    // Unchanged pixel 0 dimmed grayscale
    expect(res.pixels[0]).toBeLessThan(40)
    expect(res.pixels[3]).toBe(255)
    // Changed pixel 3 bright red channel in heatmap
    expect(res.pixels[12]).toBe(255)
    expect(formatDiffSummary(res)).toContain('25.00% changed')
    expect(formatDiffSummary(res)).toContain('max delta 40/255')
  })
})
