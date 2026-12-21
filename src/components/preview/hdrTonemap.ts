/** Pure float/half-float HDR -> 8-bit sRGB RGBA tone-mapping helpers (safe in unit tests and browser). */

export type HdrToneMode = 'aces' | 'reinhard' | 'linear' | 'alpha'

export const HDR_VIEWER_MAX_PIXELS = 64_000_000

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v)

const SRGB_LUT_MAX = 4095
const SRGB_LUT = new Uint8Array(SRGB_LUT_MAX + 1)
for (let i = 0; i <= SRGB_LUT_MAX; i++) {
  const c = i / SRGB_LUT_MAX
  const srgb = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  SRGB_LUT[i] = Math.round(clamp01(srgb) * 255)
}

const toSrgbByte = (linear: number): number => {
  if (linear <= 0) return 0
  if (linear >= 1) return 255
  return SRGB_LUT[(linear * SRGB_LUT_MAX + 0.5) | 0]!
}

let halfToFloatLut: Float32Array | null = null
function getHalfToFloatLut(): Float32Array {
  if (halfToFloatLut) return halfToFloatLut
  const lut = new Float32Array(65536)
  for (let h = 0; h < 65536; h++) {
    const s = (h & 0x8000) !== 0 ? -1 : 1
    const e = (h & 0x7c00) >> 10
    const f = h & 0x03ff
    if (e === 0) lut[h] = f === 0 ? 0 : s * Math.pow(2, -14) * (f / 1024)
    else if (e === 0x1f) lut[h] = 0
    else lut[h] = s * Math.pow(2, e - 15) * (1 + f / 1024)
  }
  halfToFloatLut = lut
  return lut
}

/** Converts IEEE 754 binary16 (Uint16) to float32, clamping NaN/Infinity to 0. */
export function halfToFloat(h: number): number {
  return getHalfToFloatLut()[h & 0xffff]!
}

export interface TonemapHdrOptions {
  exposureEv: number
  mode: HdrToneMode
  flipY: boolean
  /** Optional preallocated RGBA8 output buffer (`width * height * 4`) to avoid per-tick GC churn. */
  out?: Uint8ClampedArray
}

/** Tone-maps linear HDR/EXR pixel buffers (`Float32Array` or float16 `Uint16Array`) into RGBA8 for `<canvas>`. */
export function tonemapHdrToRgba(
  src: Float32Array | Uint16Array,
  width: number,
  height: number,
  channels: number,
  opts: TonemapHdrOptions,
): Uint8ClampedArray {
  const len = width * height * 4
  const out = opts.out && opts.out.length === len ? opts.out : new Uint8ClampedArray(len)
  const stride = Math.max(1, channels)
  const scale = Math.pow(2, opts.exposureEv)
  const isFloat = src instanceof Float32Array
  const halfLut = isFloat ? null : getHalfToFloatLut()
  const mode = opts.mode
  const isAlpha = mode === 'alpha'
  const isAces = mode === 'aces'
  const isReinhard = mode === 'reinhard'

  for (let y = 0; y < height; y++) {
    const sy = opts.flipY ? height - 1 - y : y
    const srcRow = sy * width * stride
    const dstRow = y * width * 4
    for (let x = 0; x < width; x++) {
      const si = srcRow + x * stride
      const di = dstRow + x * 4
      if (isAlpha) {
        let a = 1
        if (stride >= 4) {
          const rawA = isFloat ? src[si + 3]! : halfLut![src[si + 3]! & 0xffff]!
          a = rawA > 0 && Number.isFinite(rawA) ? (rawA >= 1 ? 1 : rawA) : 0
        }
        const byte = (a * 255 + 0.5) | 0
        out[di] = byte
        out[di + 1] = byte
        out[di + 2] = byte
        out[di + 3] = 255
        continue
      }

      const rawR = isFloat ? src[si]! : halfLut![src[si]! & 0xffff]!
      const r0 = rawR > 0 && Number.isFinite(rawR) ? rawR * scale : 0
      let g0 = r0
      let b0 = r0
      if (stride >= 2) {
        const rawG = isFloat ? src[si + 1]! : halfLut![src[si + 1]! & 0xffff]!
        g0 = rawG > 0 && Number.isFinite(rawG) ? rawG * scale : 0
      }
      if (stride >= 3) {
        const rawB = isFloat ? src[si + 2]! : halfLut![src[si + 2]! & 0xffff]!
        b0 = rawB > 0 && Number.isFinite(rawB) ? rawB * scale : 0
      }
      let a = 1
      if (stride >= 4) {
        const rawA = isFloat ? src[si + 3]! : halfLut![src[si + 3]! & 0xffff]!
        a = rawA > 0 && Number.isFinite(rawA) ? (rawA >= 1 ? 1 : rawA) : 0
      }

      let rTm: number
      let gTm: number
      let bTm: number
      if (isAces) {
        rTm = clamp01((r0 * (2.51 * r0 + 0.03)) / (r0 * (2.43 * r0 + 0.59) + 0.14))
        gTm = clamp01((g0 * (2.51 * g0 + 0.03)) / (g0 * (2.43 * g0 + 0.59) + 0.14))
        bTm = clamp01((b0 * (2.51 * b0 + 0.03)) / (b0 * (2.43 * b0 + 0.59) + 0.14))
      } else if (isReinhard) {
        rTm = r0 / (1 + r0)
        gTm = g0 / (1 + g0)
        bTm = b0 / (1 + b0)
      } else {
        rTm = r0 >= 1 ? 1 : r0
        gTm = g0 >= 1 ? 1 : g0
        bTm = b0 >= 1 ? 1 : b0
      }

      out[di] = toSrgbByte(rTm)
      out[di + 1] = toSrgbByte(gTm)
      out[di + 2] = toSrgbByte(bTm)
      out[di + 3] = (a * 255 + 0.5) | 0
    }
  }
  return out
}
