/** Pure float/half-float HDR -> 8-bit sRGB RGBA tone-mapping helpers (safe in unit tests and browser). */

export type HdrToneMode = 'aces' | 'reinhard' | 'linear' | 'alpha'

export const HDR_VIEWER_MAX_PIXELS = 64_000_000

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v)

const toSrgbByte = (linear: number): number => {
  const c = clamp01(linear)
  const srgb = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  return Math.round(clamp01(srgb) * 255)
}

/** Converts IEEE 754 binary16 (Uint16) to float32, clamping NaN/Infinity to 0. */
export function halfToFloat(h: number): number {
  const s = (h & 0x8000) !== 0 ? -1 : 1
  const e = (h & 0x7c00) >> 10
  const f = h & 0x03ff
  if (e === 0) return f === 0 ? 0 : s * Math.pow(2, -14) * (f / 1024)
  if (e === 0x1f) return 0
  return s * Math.pow(2, e - 15) * (1 + f / 1024)
}

function tonemapScalar(v: number, mode: Exclude<HdrToneMode, 'alpha'>): number {
  const x = v > 0 && Number.isFinite(v) ? v : 0
  if (mode === 'aces') {
    const num = x * (2.51 * x + 0.03)
    const den = x * (2.43 * x + 0.59) + 0.14
    return clamp01(num / den)
  }
  if (mode === 'reinhard') return x / (1 + x)
  return clamp01(x)
}

export interface TonemapHdrOptions {
  exposureEv: number
  mode: HdrToneMode
  flipY: boolean
}

/** Tone-maps linear HDR/EXR pixel buffers (`Float32Array` or float16 `Uint16Array`) into RGBA8 for `<canvas>`. */
export function tonemapHdrToRgba(
  src: Float32Array | Uint16Array,
  width: number,
  height: number,
  channels: number,
  opts: TonemapHdrOptions,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4)
  const stride = Math.max(1, channels)
  const scale = Math.pow(2, opts.exposureEv)
  const isFloat = src instanceof Float32Array
  const sample = (idx: number): number => {
    const v = isFloat ? src[idx]! : halfToFloat(src[idx]!)
    return Number.isFinite(v) ? v : 0
  }

  for (let y = 0; y < height; y++) {
    const sy = opts.flipY ? height - 1 - y : y
    const srcRow = sy * width * stride
    const dstRow = y * width * 4
    for (let x = 0; x < width; x++) {
      const si = srcRow + x * stride
      const di = dstRow + x * 4
      if (opts.mode === 'alpha') {
        const a = stride >= 4 ? clamp01(sample(si + 3)) : 1
        const byte = Math.round(a * 255)
        out[di] = byte
        out[di + 1] = byte
        out[di + 2] = byte
        out[di + 3] = 255
        continue
      }

      const rLin = Math.max(0, sample(si)) * scale
      const gLin = (stride >= 2 ? Math.max(0, sample(si + 1)) : Math.max(0, sample(si))) * scale
      const bLin = (stride >= 3 ? Math.max(0, sample(si + 2)) : Math.max(0, sample(si))) * scale
      const a = stride >= 4 ? clamp01(sample(si + 3)) : 1

      out[di] = toSrgbByte(tonemapScalar(rLin, opts.mode))
      out[di + 1] = toSrgbByte(tonemapScalar(gLin, opts.mode))
      out[di + 2] = toSrgbByte(tonemapScalar(bLin, opts.mode))
      out[di + 3] = Math.round(a * 255)
    }
  }
  return out
}
