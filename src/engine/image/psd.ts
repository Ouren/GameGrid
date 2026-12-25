/**
 * Clean-room pure-TypeScript Adobe Photoshop (`.psd` / `.psb`) composite decoder & layer reader.
 * Supports PSD v1 and PSB v2, Raw (0) and PackBits RLE (1) compression, and Bitmap / Grayscale /
 * Indexed / RGB / CMYK color modes. Gracefully returns `null` when Section 5 uses unsupported
 * compression (e.g. ZIP) or is absent so header-only metadata still succeeds.
 * Zero external dependencies; browser-safe and Node-safe.
 */

export const MAX_PSD_DECODE_BYTES = 128 * 1024 * 1024
export const MAX_PSD_LAYERS = 512
export const MAX_PSD_PIXELS = 8192 * 8192

export interface PsdLayerSummary {
  name: string
  visible: boolean
  opacity: number
  width: number
  height: number
}

export interface PsdDecodedResult {
  width: number
  height: number
  data: Uint8Array
  hasAlpha: boolean
  layers: PsdLayerSummary[]
}

const latin1Decoder = new TextDecoder('latin1')

function isPsdMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 26 && bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53
}

function parseLayerRecords(
  bytes: Uint8Array,
  dv: DataView,
  version: 1 | 2,
  layerInfoStart: number,
  layerInfoEnd: number,
): { layers: PsdLayerSummary[]; mergedAlpha: boolean } {
  if (layerInfoStart + 2 > layerInfoEnd) return { layers: [], mergedAlpha: false }
  const rawCount = dv.getInt16(layerInfoStart, false)
  const mergedAlpha = rawCount < 0
  const count = Math.min(Math.abs(rawCount), MAX_PSD_LAYERS)
  const chLenSize = version === 2 ? 8 : 4
  let pos = layerInfoStart + 2

  // First pass over fixed-ish record headers; extra data holds name, opacity & flags sit right before extraLen.
  const layers: PsdLayerSummary[] = []
  for (let i = 0; i < count; i++) {
    if (pos + 18 > layerInfoEnd) break
    const top = dv.getInt32(pos, false)
    const left = dv.getInt32(pos + 4, false)
    const bottom = dv.getInt32(pos + 8, false)
    const right = dv.getInt32(pos + 12, false)
    const numCh = dv.getUint16(pos + 16, false)
    pos += 18
    const chTableBytes = numCh * (2 + chLenSize)
    if (pos + chTableBytes + 16 > layerInfoEnd) break
    pos += chTableBytes
    // Signature ('8BIM' or '8B64') + 4-byte blend mode key
    const sig = dv.getUint32(pos, false)
    if (sig !== 0x3842494d && sig !== 0x38423634) break
    const opacity = bytes[pos + 8]!
    const flags = bytes[pos + 10]!
    const extraLen = dv.getUint32(pos + 12, false)
    pos += 16
    const extraStart = pos
    const extraEnd = Math.min(layerInfoEnd, extraStart + extraLen)

    let name = `Layer ${i + 1}`
    if (extraStart + 4 <= extraEnd) {
      const maskLen = dv.getUint32(extraStart, false)
      const rangePos = extraStart + 4 + maskLen
      if (rangePos + 4 <= extraEnd) {
        const rangeLen = dv.getUint32(rangePos, false)
        const namePos = rangePos + 4 + rangeLen
        if (namePos < extraEnd) {
          const nameLen = bytes[namePos]!
          const nameEnd = namePos + 1 + nameLen
          if (nameEnd <= extraEnd && nameLen > 0) {
            const decoded = latin1Decoder.decode(bytes.subarray(namePos + 1, nameEnd)).replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
            if (decoded) name = decoded.slice(0, 120)
          }
        }
      }
    }

    layers.push({
      name,
      visible: (flags & 2) === 0,
      opacity,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    })
    pos = extraEnd
  }
  return { layers, mergedAlpha }
}

function decodePackBitsRow(
  src: Uint8Array,
  srcStart: number,
  srcLen: number,
  dst: Uint8Array,
  dstOffset: number,
  expectedLen: number,
): boolean {
  let sp = srcStart
  const sEnd = srcStart + srcLen
  if (sEnd > src.length) return false
  let dp = 0
  while (dp < expectedLen && sp < sEnd) {
    let n = src[sp++]!
    if (n > 127) n -= 256
    if (n >= 0) {
      const count = n + 1
      if (sp + count > sEnd || dp + count > expectedLen) return false
      dst.set(src.subarray(sp, sp + count), dstOffset + dp)
      sp += count
      dp += count
    } else if (n >= -127) {
      if (sp >= sEnd) return false
      const count = 1 - n
      const val = src[sp++]!
      if (dp + count > expectedLen) return false
      dst.fill(val, dstOffset + dp, dstOffset + dp + count)
      dp += count
    }
    // n === -128 is a no-op per PackBits spec.
  }
  return dp === expectedLen
}

/** Extracts layer summaries from a PSD/PSB buffer without decoding composite pixels. */
export function readPsdLayers(bytes: Uint8Array): PsdLayerSummary[] {
  if (!isPsdMagic(bytes)) return []
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = dv.getUint16(4, false)
  if (version !== 1 && version !== 2) return []
  let pos = 26
  if (pos + 4 > bytes.length) return []
  pos += 4 + dv.getUint32(pos, false)
  if (pos + 4 > bytes.length) return []
  pos += 4 + dv.getUint32(pos, false)
  const lenSize = version === 2 ? 8 : 4
  if (pos + lenSize > bytes.length) return []
  const layerMaskLen = version === 2 ? Number(dv.getBigUint64(pos, false)) : dv.getUint32(pos, false)
  pos += lenSize
  if (layerMaskLen === 0 || pos + lenSize > bytes.length) return []
  const layerMaskEnd = Math.min(bytes.length, pos + layerMaskLen)
  const layerInfoLen = version === 2 ? Number(dv.getBigUint64(pos, false)) : dv.getUint32(pos, false)
  pos += lenSize
  if (layerInfoLen === 0) return []
  return parseLayerRecords(bytes, dv, version, pos, Math.min(layerMaskEnd, pos + layerInfoLen)).layers
}

/**
 * Decodes Section 5 (merged composite image) of a PSD/PSB file into RGBA8.
 * Returns `null` when compression is unsupported (ZIP) or Section 5 is missing/truncated.
 */
export function decodePsdComposite(bytes: Uint8Array): PsdDecodedResult | null {
  if (!isPsdMagic(bytes) || bytes.byteLength > MAX_PSD_DECODE_BYTES) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = dv.getUint16(4, false)
  if (version !== 1 && version !== 2) return null

  const channels = dv.getUint16(12, false)
  const height = dv.getUint32(14, false)
  const width = dv.getUint32(18, false)
  const bitDepth = dv.getUint16(22, false)
  const colorMode = dv.getUint16(24, false)

  if (channels < 1 || channels > 56 || width <= 0 || height <= 0) return null
  if (width * height > MAX_PSD_PIXELS) return null
  if (colorMode === 0 && bitDepth !== 1) return null
  if (colorMode === 2 && bitDepth !== 8) return null
  if ((colorMode === 1 || colorMode === 3 || colorMode === 4) && bitDepth !== 8 && bitDepth !== 16) return null
  if (colorMode !== 0 && colorMode !== 1 && colorMode !== 2 && colorMode !== 3 && colorMode !== 4) return null

  // Section 2: Color Mode Data (palette for Indexed mode)
  let pos = 26
  if (pos + 4 > bytes.length) return null
  const colorLen = dv.getUint32(pos, false)
  pos += 4
  if (pos + colorLen > bytes.length) return null
  let palette: Uint8Array | null = null
  if (colorMode === 2 && colorLen >= 768) {
    palette = bytes.subarray(pos, pos + 768)
  }
  pos += colorLen

  // Section 3: Image Resources
  if (pos + 4 > bytes.length) return null
  const resLen = dv.getUint32(pos, false)
  pos += 4
  if (pos + resLen > bytes.length) return null
  pos += resLen

  // Section 4: Layer & Mask Information
  const lenSize = version === 2 ? 8 : 4
  if (pos + lenSize > bytes.length) return null
  const layerMaskLen = version === 2 ? Number(dv.getBigUint64(pos, false)) : dv.getUint32(pos, false)
  pos += lenSize
  if (!Number.isSafeInteger(layerMaskLen) || layerMaskLen < 0 || pos + layerMaskLen > bytes.length) return null
  const section4End = pos + layerMaskLen

  let layers: PsdLayerSummary[] = []
  let mergedAlpha = false
  if (layerMaskLen >= lenSize) {
    const layerInfoLen = version === 2 ? Number(dv.getBigUint64(pos, false)) : dv.getUint32(pos, false)
    if (Number.isSafeInteger(layerInfoLen) && layerInfoLen > 0) {
      const infoStart = pos + lenSize
      const infoEnd = Math.min(section4End, infoStart + layerInfoLen)
      const parsed = parseLayerRecords(bytes, dv, version, infoStart, infoEnd)
      layers = parsed.layers
      mergedAlpha = parsed.mergedAlpha
    }
  }
  pos = section4End

  // Section 5: Image Data (merged composite)
  if (pos + 2 > bytes.length) return null
  const compression = dv.getUint16(pos, false)
  pos += 2
  if (compression !== 0 && compression !== 1) return null

  const neededChannels =
    colorMode === 0 || colorMode === 2 ? 1 : colorMode === 1 ? Math.min(channels, 2) : colorMode === 3 ? Math.min(channels, 4) : Math.min(channels, 5)
  const bytesPerSample = bitDepth === 1 ? 1 : bitDepth >> 3
  const rowBytes = bitDepth === 1 ? Math.ceil(width / 8) : width * bytesPerSample
  const planeBytes = rowBytes * height

  const planes = new Array<Uint8Array>(neededChannels)
  if (compression === 0) {
    if (pos + planeBytes * neededChannels > bytes.length) return null
    for (let c = 0; c < neededChannels; c++) {
      planes[c] = bytes.subarray(pos + c * planeBytes, pos + (c + 1) * planeBytes)
    }
  } else {
    const countSize = version === 2 ? 4 : 2
    const totalRows = channels * height
    const tableBytes = totalRows * countSize
    if (pos + tableBytes > bytes.length) return null
    let dataPos = pos + tableBytes
    for (let c = 0; c < neededChannels; c++) {
      const plane = new Uint8Array(planeBytes)
      for (let y = 0; y < height; y++) {
        const idx = c * height + y
        const rowLen = version === 2 ? dv.getUint32(pos + idx * 4, false) : dv.getUint16(pos + idx * 2, false)
        if (!decodePackBitsRow(bytes, dataPos, rowLen, plane, y * rowBytes, rowBytes)) return null
        dataPos += rowLen
      }
      planes[c] = plane
    }
  }

  const out = new Uint8Array(width * height * 4)
  const sampleAt = (plane: Uint8Array, idx: number): number => (bitDepth === 16 ? plane[idx * 2]! : plane[idx]!)
  let hasAlpha = false
  const pxCount = width * height

  if (colorMode === 0) {
    const p0 = planes[0]!
    for (let y = 0; y < height; y++) {
      const rOff = y * rowBytes
      for (let x = 0; x < width; x++) {
        const bit = (p0[rOff + (x >> 3)]! >> (7 - (x & 7))) & 1
        const v = bit ? 0 : 255
        const o = (y * width + x) * 4
        out[o] = v
        out[o + 1] = v
        out[o + 2] = v
        out[o + 3] = 255
      }
    }
  } else if (colorMode === 1) {
    const p0 = planes[0]!
    const pA = neededChannels >= 2 ? planes[1]! : null
    for (let i = 0; i < pxCount; i++) {
      const v = sampleAt(p0, i)
      const a = pA ? sampleAt(pA, i) : 255
      if (a < 255) hasAlpha = true
      const o = i * 4
      out[o] = v
      out[o + 1] = v
      out[o + 2] = v
      out[o + 3] = a
    }
  } else if (colorMode === 2) {
    if (!palette) return null
    const p0 = planes[0]!
    for (let i = 0; i < pxCount; i++) {
      const idx = p0[i]!
      const o = i * 4
      out[o] = palette[idx]!
      out[o + 1] = palette[256 + idx]!
      out[o + 2] = palette[512 + idx]!
      out[o + 3] = 255
    }
  } else if (colorMode === 3) {
    const pR = planes[0]!
    const pG = planes[1] ?? pR
    const pB = planes[2] ?? pR
    const pA = neededChannels >= 4 && (mergedAlpha || channels >= 4) ? planes[3]! : null
    for (let i = 0; i < pxCount; i++) {
      const a = pA ? sampleAt(pA, i) : 255
      if (a < 255) hasAlpha = true
      const o = i * 4
      out[o] = sampleAt(pR, i)
      out[o + 1] = sampleAt(pG, i)
      out[o + 2] = sampleAt(pB, i)
      out[o + 3] = a
    }
  } else if (colorMode === 4) {
    const pC = planes[0]!
    const pM = planes[1] ?? pC
    const pY = planes[2] ?? pC
    const pK = planes[3] ?? pC
    const pA = neededChannels >= 5 ? planes[4]! : null
    for (let i = 0; i < pxCount; i++) {
      const k = sampleAt(pK, i)
      const a = pA ? sampleAt(pA, i) : 255
      if (a < 255) hasAlpha = true
      const o = i * 4
      out[o] = Math.round((sampleAt(pC, i) * k) / 255)
      out[o + 1] = Math.round((sampleAt(pM, i) * k) / 255)
      out[o + 2] = Math.round((sampleAt(pY, i) * k) / 255)
      out[o + 3] = a
    }
  }

  return { width, height, data: out, hasAlpha, layers }
}
