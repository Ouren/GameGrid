/**
 * Pure per-pixel RGBA visual difference calculator for CompareView Diff Heatmap mode.
 */

export interface ImageDiffResult {
  pixels: Uint8ClampedArray
  width: number
  height: number
  totalPixels: number
  changedPixels: number
  changedPercent: number
  maxChannelDelta: number
}

const clampByte = (v: number): number => Math.max(0, Math.min(255, Math.round(v)))

/**
 * Compares equal-dimension RGBA buffers `a` and `b`. Unchanged pixels render dimmed grayscale for
 * spatial orientation; changed pixels map `min(255, delta * gain)` to a warm amber-red-magenta ramp.
 */
export function computePixelDiff(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  width: number,
  height: number,
  gain = 4,
  threshold = 0,
): ImageDiffResult {
  const safeW = Math.max(0, Math.trunc(width))
  const safeH = Math.max(0, Math.trunc(height))
  const totalPixels = Math.min(safeW * safeH, Math.floor(Math.min(a.length, b.length) / 4))
  const pixels = new Uint8ClampedArray(totalPixels * 4)

  const amp = Math.max(1, gain)
  let changedPixels = 0
  let maxChannelDelta = 0

  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4
    const ar = a[i] ?? 0
    const ag = a[i + 1] ?? 0
    const ab = a[i + 2] ?? 0
    const aa = a[i + 3] ?? 255
    const br = b[i] ?? 0
    const bg = b[i + 1] ?? 0
    const bb = b[i + 2] ?? 0
    const ba = b[i + 3] ?? 255

    const delta = Math.max(Math.abs(ar - br), Math.abs(ag - bg), Math.abs(ab - bb), Math.abs(aa - ba))
    if (delta > maxChannelDelta) maxChannelDelta = delta

    if (delta <= threshold) {
      const luma = clampByte((0.2126 * br + 0.7152 * bg + 0.0722 * bb) * 0.25)
      pixels[i] = luma
      pixels[i + 1] = luma
      pixels[i + 2] = luma
      pixels[i + 3] = 255
    } else {
      changedPixels++
      const t = Math.min(1, (delta * amp) / 255)
      if (t < 0.5) {
        const k = t * 2
        pixels[i] = 255
        pixels[i + 1] = clampByte(210 - k * 140)
        pixels[i + 2] = 32
      } else {
        const k = (t - 0.5) * 2
        pixels[i] = 255
        pixels[i + 1] = clampByte(70 * (1 - k))
        pixels[i + 2] = clampByte(32 + k * 210)
      }
      pixels[i + 3] = 255
    }
  }

  return {
    pixels,
    width: safeW,
    height: safeH,
    totalPixels,
    changedPixels,
    changedPercent: totalPixels > 0 ? (changedPixels / totalPixels) * 100 : 0,
    maxChannelDelta,
  }
}

/** Formats pixel diff stats into a concise single-line summary. */
export function formatDiffSummary(
  res: Pick<ImageDiffResult, 'changedPixels' | 'totalPixels' | 'changedPercent' | 'maxChannelDelta'>,
): string {
  if (res.changedPixels === 0) return 'Pixel-identical (0 changed pixels)'
  return `${res.changedPercent.toFixed(2)}% changed (${res.changedPixels.toLocaleString('en-US')} / ${res.totalPixels.toLocaleString('en-US')} px) · max delta ${res.maxChannelDelta}/255`
}
