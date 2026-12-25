/**
 * Clean-room pure-TypeScript Aseprite (`.ase` / `.aseprite`) multi-frame composited decoder.
 * Authored strictly from the public Aseprite Binary File Format Specification (no Aseprite EULA
 * source read or referenced). Accepts an injected `inflate` function so server uses Node's `zlib`
 * and client uses `fflate.unzlibSync`. Zero external dependencies.
 */

export const MAX_ASE_BYTES = 64 * 1024 * 1024
export const MAX_ASE_FRAMES = 256
export const MAX_ASE_LAYERS = 256
export const MAX_ASE_TOTAL_PIXELS = 64_000_000
export const MAX_ASE_CHUNKS_PER_FRAME = 1024

const ASE_MAGIC = 0xa5e0
const FRAME_MAGIC = 0xf1fa

export type AseInflateFn = (compressed: Uint8Array, maxOutputBytes: number) => Uint8Array

export interface AseLayerInfo {
  index: number
  name: string
  visible: boolean
  opacity: number
  isGroup: boolean
  isBackground: boolean
}

export interface AseTagInfo {
  name: string
  fromFrame: number
  toFrame: number
  direction: 'forward' | 'reverse' | 'pingpong' | 'pingpong_reverse'
}

export interface AseCelData {
  layerIndex: number
  x: number
  y: number
  width: number
  height: number
  opacity: number
  /** Pre-converted RGBA8 pixels of size `width * height * 4`. */
  rgba: Uint8Array
}

export interface AseDecodedFrame {
  index: number
  durationMs: number
  rgba: Uint8Array
  cels: AseCelData[]
}

export interface AseDecodedResult {
  width: number
  height: number
  colorMode: 'RGBA' | 'Grayscale' | 'Indexed'
  layers: AseLayerInfo[]
  tags: AseTagInfo[]
  frames: AseDecodedFrame[]
  hasAlpha: boolean
}

const utf8Decoder = new TextDecoder('utf-8')

function readAseString(bytes: Uint8Array, dv: DataView, pos: number, end: number): { value: string; next: number } {
  if (pos + 2 > end) return { value: '', next: end }
  const len = dv.getUint16(pos, true)
  const strEnd = Math.min(end, pos + 2 + len)
  const value = utf8Decoder.decode(bytes.subarray(pos + 2, strEnd)).replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  return { value, next: pos + 2 + len }
}

function directionFromCode(code: number): AseTagInfo['direction'] {
  if (code === 1) return 'reverse'
  if (code === 2) return 'pingpong'
  if (code === 3) return 'pingpong_reverse'
  return 'forward'
}

function pixelsToRgba(
  raw: Uint8Array,
  width: number,
  height: number,
  colorDepth: 32 | 16 | 8,
  palette: Uint8Array,
  transparentIndex: number,
  isBackground: boolean,
): Uint8Array {
  const pxCount = width * height
  const out = new Uint8Array(pxCount * 4)
  if (colorDepth === 32) {
    out.set(raw.subarray(0, pxCount * 4))
    return out
  }
  if (colorDepth === 16) {
    for (let i = 0; i < pxCount; i++) {
      const v = raw[i * 2]!
      const a = raw[i * 2 + 1]!
      const o = i * 4
      out[o] = v
      out[o + 1] = v
      out[o + 2] = v
      out[o + 3] = a
    }
    return out
  }
  // 8-bit indexed
  for (let i = 0; i < pxCount; i++) {
    const idx = raw[i]!
    const o = i * 4
    if (!isBackground && idx === transparentIndex) {
      out[o + 3] = 0
      continue
    }
    const p = idx * 4
    out[o] = palette[p]!
    out[o + 1] = palette[p + 1]!
    out[o + 2] = palette[p + 2]!
    out[o + 3] = palette[p + 3]!
  }
  return out
}

/** Alpha-over composites `cels` onto a fresh `width x height` RGBA8 buffer filtered by `visibleLayers`. */
export function compositeAseFrame(
  width: number,
  height: number,
  layers: readonly AseLayerInfo[],
  cels: readonly AseCelData[],
  visibleOverride?: readonly boolean[],
): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  const ordered = [...cels].sort((a, b) => a.layerIndex - b.layerIndex)
  for (const cel of ordered) {
    const layer = layers[cel.layerIndex]
    if (!layer || layer.isGroup) continue
    const isVisible = visibleOverride ? visibleOverride[cel.layerIndex] !== false : layer.visible
    if (!isVisible) continue
    const multA = (layer.opacity * cel.opacity) / (255 * 255)
    if (multA <= 0) continue

    const x0 = Math.max(0, cel.x)
    const y0 = Math.max(0, cel.y)
    const x1 = Math.min(width, cel.x + cel.width)
    const y1 = Math.min(height, cel.y + cel.height)
    for (let y = y0; y < y1; y++) {
      const sy = y - cel.y
      for (let x = x0; x < x1; x++) {
        const sx = x - cel.x
        const si = (sy * cel.width + sx) * 4
        const sa = (cel.rgba[si + 3]! / 255) * multA
        if (sa <= 0) continue
        const di = (y * width + x) * 4
        const da = out[di + 3]! / 255
        const oa = sa + da * (1 - sa)
        if (oa <= 0) continue
        out[di] = Math.round((cel.rgba[si]! * sa + out[di]! * da * (1 - sa)) / oa)
        out[di + 1] = Math.round((cel.rgba[si + 1]! * sa + out[di + 1]! * da * (1 - sa)) / oa)
        out[di + 2] = Math.round((cel.rgba[si + 2]! * sa + out[di + 2]! * da * (1 - sa)) / oa)
        out[di + 3] = Math.round(oa * 255)
      }
    }
  }
  return out
}

/**
 * Decodes an Aseprite `.ase` / `.aseprite` file into layers, tags, and composited RGBA8 frames.
 * Pass `{ maxFrames: 1 }` for fast server-side frame-0 thumbnail generation.
 */
export function decodeAseprite(
  bytes: Uint8Array,
  inflate: AseInflateFn,
  opts: { maxFrames?: number } = {},
): AseDecodedResult {
  if (bytes.byteLength < 128) throw new Error('Truncated Aseprite header')
  if (bytes.byteLength > MAX_ASE_BYTES) throw new Error('Aseprite file exceeds the 64 MiB cap')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint16(4, true) !== ASE_MAGIC) throw new Error('Not an Aseprite file')

  const totalFrames = dv.getUint16(6, true)
  const width = dv.getUint16(8, true)
  const height = dv.getUint16(10, true)
  const colorDepth = dv.getUint16(12, true)
  const headerFlags = dv.getUint32(14, true)
  const defaultSpeed = dv.getUint16(16, true) || 100
  const transparentIndex = bytes[28]!

  if (width <= 0 || height <= 0 || width > 16_384 || height > 16_384) {
    throw new Error('Aseprite dimensions are out of range')
  }
  if (colorDepth !== 32 && colorDepth !== 16 && colorDepth !== 8) {
    throw new Error(`Invalid Aseprite color depth ${colorDepth}`)
  }
  const bpp = colorDepth >> 3
  const frameLimit = Math.min(Math.max(1, totalFrames), opts.maxFrames ?? MAX_ASE_FRAMES)
  if (width * height * frameLimit > MAX_ASE_TOTAL_PIXELS) {
    throw new Error('Aseprite decoded frame pixels exceed cap')
  }
  const hasLayerOpacity = (headerFlags & 1) !== 0

  const palette = new Uint8Array(256 * 4)
  // Default opaque grayscale ramp until a palette chunk overrides it.
  for (let i = 0; i < 256; i++) {
    palette[i * 4] = i
    palette[i * 4 + 1] = i
    palette[i * 4 + 2] = i
    palette[i * 4 + 3] = 255
  }

  const layers: AseLayerInfo[] = []
  const tags: AseTagInfo[] = []
  const frames: AseDecodedFrame[] = []
  const celsByFrameLayer = new Map<string, AseCelData>()
  const rawCelsByFrame: { durationMs: number; cels: { layerIndex: number; x: number; y: number; opacity: number; w: number; h: number; raw?: Uint8Array; linkedFrame?: number }[] }[] = []

  let pos = 128
  let totalCelPixels = 0
  let hasModernPalette = false
  for (let f = 0; f < frameLimit && pos + 16 <= bytes.length; f++) {
    const frameBytes = dv.getUint32(pos, true)
    const frameMagic = dv.getUint16(pos + 4, true)
    if (frameMagic !== FRAME_MAGIC) throw new Error('Invalid Aseprite frame magic')
    if (frameBytes < 16 || pos + frameBytes > bytes.length) throw new Error('Truncated Aseprite frame')
    const oldChunks = dv.getUint16(pos + 6, true)
    const durationRaw = dv.getUint16(pos + 8, true)
    const newChunks = dv.getUint32(pos + 12, true)
    const chunkCount = Math.min(newChunks > 0 ? newChunks : oldChunks, MAX_ASE_CHUNKS_PER_FRAME)
    const durationMs = durationRaw > 0 ? durationRaw : defaultSpeed
    const frameEnd = pos + frameBytes

    let cp = pos + 16
    const frameCels: typeof rawCelsByFrame[number]['cels'] = []

    for (let c = 0; c < chunkCount && cp + 6 <= frameEnd; c++) {
      const chunkSize = dv.getUint32(cp, true)
      const chunkType = dv.getUint16(cp + 4, true)
      if (chunkSize < 6 || cp + chunkSize > frameEnd) break
      const ds = cp + 6
      const de = cp + chunkSize

      if (chunkType === 0x2004 && layers.length < MAX_ASE_LAYERS) {
        // Layer chunk
        if (ds + 16 <= de) {
          const lFlags = dv.getUint16(ds, true)
          const lType = dv.getUint16(ds + 2, true)
          const rawOpacity = bytes[ds + 12]!
          const { value: name } = readAseString(bytes, dv, ds + 16, de)
          layers.push({
            index: layers.length,
            name: name || `Layer ${layers.length + 1}`,
            visible: (lFlags & 1) !== 0,
            opacity: hasLayerOpacity ? rawOpacity : 255,
            isGroup: lType === 1,
            isBackground: (lFlags & 8) !== 0,
          })
        }
      } else if (chunkType === 0x2018) {
        // Tags chunk
        if (ds + 10 <= de) {
          const numTags = Math.min(dv.getUint16(ds, true), 256)
          let tp = ds + 10
          for (let ti = 0; ti < numTags && tp + 17 <= de; ti++) {
            const fromFrame = dv.getUint16(tp, true)
            const toFrame = dv.getUint16(tp + 2, true)
            const dir = bytes[tp + 4]!
            const { value: name, next } = readAseString(bytes, dv, tp + 17, de)
            tags.push({
              name: name || `Tag ${ti + 1}`,
              fromFrame,
              toFrame,
              direction: directionFromCode(dir),
            })
            tp = next
          }
        }
      } else if (chunkType === 0x2019) {
        // Palette chunk
        hasModernPalette = true
        if (ds + 20 <= de) {
          const firstIdx = dv.getUint32(ds + 4, true)
          const lastIdx = dv.getUint32(ds + 8, true)
          let pp = ds + 20
          for (let idx = firstIdx; idx <= lastIdx && idx < 256 && pp + 6 <= de; idx++) {
            const pFlags = dv.getUint16(pp, true)
            const p = idx * 4
            palette[p] = bytes[pp + 2]!
            palette[p + 1] = bytes[pp + 3]!
            palette[p + 2] = bytes[pp + 4]!
            palette[p + 3] = bytes[pp + 5]!
            pp += 6
            if (pFlags & 1) {
              pp = readAseString(bytes, dv, pp, de).next
            }
          }
        }
      } else if (chunkType === 0x0004) {
        // Old palette chunk (0..255 entries) — ignore once 0x2019 has been seen so alpha is preserved.
        if (!hasModernPalette && ds + 2 <= de) {
          const packets = dv.getUint16(ds, true)
          let pp = ds + 2
          let idx = 0
          for (let pk = 0; pk < packets && pp + 2 <= de; pk++) {
            idx += bytes[pp++]!
            const rawCount = bytes[pp++]!
            const count = rawCount === 0 ? 256 : rawCount
            for (let k = 0; k < count && idx < 256 && pp + 3 <= de; k++, idx++) {
              const p = idx * 4
              palette[p] = bytes[pp]!
              palette[p + 1] = bytes[pp + 1]!
              palette[p + 2] = bytes[pp + 2]!
              palette[p + 3] = 255
              pp += 3
            }
          }
        }
      } else if (chunkType === 0x2005) {
        // Cel chunk
        if (ds + 16 <= de) {
          const layerIndex = dv.getUint16(ds, true)
          const x = dv.getInt16(ds + 2, true)
          const y = dv.getInt16(ds + 4, true)
          const opacity = bytes[ds + 6]!
          const celType = dv.getUint16(ds + 7, true)
          if (celType === 0 && ds + 20 <= de) {
            const w = dv.getUint16(ds + 16, true)
            const h = dv.getUint16(ds + 18, true)
            const celPx = w * h
            const expected = celPx * bpp
            if (w > 0 && h > 0 && ds + 20 + expected <= de) {
              if (celPx > MAX_ASE_TOTAL_PIXELS || totalCelPixels + celPx > MAX_ASE_TOTAL_PIXELS) {
                throw new Error('Aseprite cel pixel budget exceeded')
              }
              totalCelPixels += celPx
              frameCels.push({ layerIndex, x, y, opacity, w, h, raw: bytes.subarray(ds + 20, ds + 20 + expected) })
            }
          } else if (celType === 1 && ds + 18 <= de) {
            const linkedFrame = dv.getUint16(ds + 16, true)
            frameCels.push({ layerIndex, x, y, opacity, w: 0, h: 0, linkedFrame })
          } else if (celType === 2 && ds + 20 <= de) {
            const w = dv.getUint16(ds + 16, true)
            const h = dv.getUint16(ds + 18, true)
            const celPx = w * h
            const expected = celPx * bpp
            if (w > 0 && h > 0) {
              if (celPx > MAX_ASE_TOTAL_PIXELS || totalCelPixels + celPx > MAX_ASE_TOTAL_PIXELS) {
                throw new Error('Aseprite cel pixel budget exceeded')
              }
              totalCelPixels += celPx
              const inflated = inflate(bytes.subarray(ds + 20, de), expected)
              if (inflated.byteLength >= expected) {
                frameCels.push({ layerIndex, x, y, opacity, w, h, raw: inflated.subarray(0, expected) })
              }
            }
          }
        }
      }

      cp += chunkSize
    }
    rawCelsByFrame.push({ durationMs, cels: frameCels })
    pos = frameEnd
  }

  let hasAlpha = false
  for (let f = 0; f < rawCelsByFrame.length; f++) {
    const rf = rawCelsByFrame[f]!
    const resolved: AseCelData[] = []
    for (const rc of rf.cels) {
      if (rc.linkedFrame !== undefined) {
        const linked = celsByFrameLayer.get(`${rc.linkedFrame}:${rc.layerIndex}`)
        if (linked) {
          const cel: AseCelData = { ...linked, opacity: rc.opacity }
          resolved.push(cel)
          celsByFrameLayer.set(`${f}:${rc.layerIndex}`, cel)
        }
        continue
      }
      if (!rc.raw) continue
      const isBg = layers[rc.layerIndex]?.isBackground === true
      const rgba = pixelsToRgba(rc.raw, rc.w, rc.h, colorDepth as 32 | 16 | 8, palette, transparentIndex, isBg)
      const cel: AseCelData = { layerIndex: rc.layerIndex, x: rc.x, y: rc.y, width: rc.w, height: rc.h, opacity: rc.opacity, rgba }
      resolved.push(cel)
      celsByFrameLayer.set(`${f}:${rc.layerIndex}`, cel)
    }
    const rgba = compositeAseFrame(width, height, layers, resolved)
    if (!hasAlpha) {
      for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] !== 255) {
          hasAlpha = true
          break
        }
      }
    }
    frames.push({ index: f, durationMs: rf.durationMs, rgba, cels: resolved })
  }

  if (frames.length === 0) throw new Error('Aseprite file contains no frames')

  return {
    width,
    height,
    colorMode: colorDepth === 32 ? 'RGBA' : colorDepth === 16 ? 'Grayscale' : 'Indexed',
    layers,
    tags,
    frames,
    hasAlpha,
  }
}
