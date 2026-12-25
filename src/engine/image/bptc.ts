/**
 * Clean-room pure-TypeScript BPTC block decoders (BC7 and BC6H UF16/SF16).
 * Implemented directly from the Khronos Data Format Specification (section 20, BPTC).
 * Zero external dependencies; browser-safe and Node-safe.
 */

// 2-subset partition table (64 entries x 16 pixels, packed as 16-bit bitmasks; BC6H uses entries 0..31).
const PART2_MASKS = new Uint16Array([
  0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80,
  0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000,
  0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce,
  0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0, 0x718e, 0x399c,
  0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a,
  0x73ce, 0x13c8, 0x324c, 0x3bdc, 0x6996, 0xc33c, 0x9966, 0x0660,
  0x0272, 0x04e4, 0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c,
  0x9336, 0x9cc6, 0x817e, 0xe718, 0xccf0, 0x0fcc, 0x7744, 0xee22,
])

// 3-subset partition table (64 entries x 16 pixels, packed as 32-bit integers: 2 bits per pixel).
const PART3_MASKS = new Uint32Array([
  0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0, 0x5a5a5050,
  0xaa550000, 0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4, 0xa9a59450, 0x2a0a4250,
  0xa5945040, 0x0a425054, 0xa5a5a500, 0x55a0a0a0, 0xa8a85454, 0x6a6a4040, 0xa4a45000, 0x1a1a0500,
  0x0050a4a4, 0xaaa59090, 0x14696914, 0x69691400, 0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200,
  0xa9a58000, 0x5090a0a8, 0xa8a09050, 0x24242424, 0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50,
  0x500aa550, 0xaaaa4444, 0x66660000, 0xa5a0a5a0, 0x50a050a0, 0x69286928, 0x44aaaa44, 0x66666600,
  0xaa444444, 0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580, 0xaa141414, 0x96960000,
  0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44, 0x2a4a5254,
])

// Second-subset anchor index for 2-subset partitions (64 entries; BC6H uses entries 0..31).
const ANCHOR2 = new Uint8Array([
  15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15,
  15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
  15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6,
  6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15,
])

// Second-subset anchor index for 3-subset partitions (64 entries).
const ANCHOR3_2 = new Uint8Array([
  3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3,
  3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5, 15, 15,
  8, 15, 3, 5, 6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15,
  3, 15, 5, 5, 5, 8, 5, 10, 5, 10, 8, 13, 15, 12, 3, 3,
])

// Third-subset anchor index for 3-subset partitions (64 entries).
const ANCHOR3_3 = new Uint8Array([
  15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8,
  15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6, 10, 15, 15, 10, 8,
  15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8,
  15, 3, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8,
])

// Standard BPTC interpolation weight tables.
const WEIGHT2 = new Uint8Array([0, 21, 43, 64])
const WEIGHT3 = new Uint8Array([0, 9, 18, 27, 37, 46, 55, 64])
const WEIGHT4 = new Uint8Array([0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64])

interface Bc7Mode {
  ns: number // number of subsets (1..3)
  pb: number // partition bits
  rb: number // rotation bits
  isb: number // index selection bit
  cb: number // color component bits
  ab: number // alpha component bits
  epb: number // per-endpoint p-bit count (0 or 1)
  spb: number // shared p-bit count (0 or 1)
  ib: number // primary index bits
  ib2: number // secondary index bits
}

const BC7_MODES: readonly Bc7Mode[] = [
  { ns: 3, pb: 4, rb: 0, isb: 0, cb: 4, ab: 0, epb: 1, spb: 0, ib: 3, ib2: 0 }, // Mode 0
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 6, ab: 0, epb: 0, spb: 1, ib: 3, ib2: 0 }, // Mode 1
  { ns: 3, pb: 6, rb: 0, isb: 0, cb: 5, ab: 0, epb: 0, spb: 0, ib: 2, ib2: 0 }, // Mode 2
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 7, ab: 0, epb: 1, spb: 0, ib: 2, ib2: 0 }, // Mode 3
  { ns: 1, pb: 0, rb: 2, isb: 1, cb: 5, ab: 6, epb: 0, spb: 0, ib: 2, ib2: 3 }, // Mode 4
  { ns: 1, pb: 0, rb: 2, isb: 0, cb: 7, ab: 8, epb: 0, spb: 0, ib: 2, ib2: 2 }, // Mode 5
  { ns: 1, pb: 0, rb: 0, isb: 0, cb: 7, ab: 7, epb: 1, spb: 0, ib: 4, ib2: 0 }, // Mode 6
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 5, ab: 5, epb: 1, spb: 0, ib: 2, ib2: 0 }, // Mode 7
]

function readBits(src: Uint8Array, baseOffset: number, bitPos: number, count: number): number {
  let val = 0
  for (let i = 0; i < count; i++) {
    const p = bitPos + i
    val |= ((src[baseOffset + (p >> 3)]! >> (p & 7)) & 1) << i
  }
  return val
}

function fillOpaqueBlack(out: Uint8Array): void {
  for (let i = 0; i < 64; i += 4) {
    out[i] = 0
    out[i + 1] = 0
    out[i + 2] = 0
    out[i + 3] = 255
  }
}

function unquantizeBc7(val: number, bits: number): number {
  // Expand `bits`-wide value (already including P-bit if any) to 8 bits by MSB replication.
  if (bits >= 8) return val & 0xff
  const shifted = val << (8 - bits)
  return (shifted | (shifted >>> bits)) & 0xff
}

function interpByte(e0: number, e1: number, weight: number): number {
  return ((64 - weight) * e0 + weight * e1 + 32) >> 6
}

function weightTable(bits: number): Uint8Array {
  if (bits === 2) return WEIGHT2
  if (bits === 3) return WEIGHT3
  return WEIGHT4
}

function subsetOf(ns: number, part: number, texel: number): number {
  if (ns === 1) return 0
  if (ns === 2) return (PART2_MASKS[part]! >> texel) & 1
  return (PART3_MASKS[part]! >>> (texel * 2)) & 3
}

function isAnchor(ns: number, part: number, texel: number): boolean {
  if (texel === 0) return true
  if (ns === 2) return texel === ANCHOR2[part]
  if (ns === 3) return texel === ANCHOR3_2[part] || texel === ANCHOR3_3[part]
  return false
}

/**
 * Decodes one 16-byte BC7 block starting at `offset` in `src` into 64 RGBA8 bytes in `out`.
 * Supports all 8 BC7 modes (0..7); reserved mode bytes decode to opaque black per spec.
 */
export function decodeBc7Block(src: Uint8Array, offset: number, out: Uint8Array): void {
  const b0 = src[offset]!
  let modeIdx = 0
  while (modeIdx < 8 && ((b0 >> modeIdx) & 1) === 0) modeIdx++
  if (modeIdx >= 8) {
    fillOpaqueBlack(out)
    return
  }

  const m = BC7_MODES[modeIdx]!
  let bit = modeIdx + 1
  const read = (n: number): number => {
    const v = readBits(src, offset, bit, n)
    bit += n
    return v
  }

  const part = m.pb ? read(m.pb) : 0
  const rot = m.rb ? read(m.rb) : 0
  const isb = m.isb ? read(m.isb) : 0

  const numEp = m.ns * 2
  const r = new Uint8Array(numEp)
  const g = new Uint8Array(numEp)
  const b = new Uint8Array(numEp)
  const a = new Uint8Array(numEp)

  for (let i = 0; i < numEp; i++) r[i] = read(m.cb)
  for (let i = 0; i < numEp; i++) g[i] = read(m.cb)
  for (let i = 0; i < numEp; i++) b[i] = read(m.cb)
  if (m.ab > 0) {
    for (let i = 0; i < numEp; i++) a[i] = read(m.ab)
  } else {
    a.fill(255)
  }

  let cb = m.cb
  let ab = m.ab
  if (m.epb) {
    for (let i = 0; i < numEp; i++) {
      const p = read(1)
      r[i] = (r[i]! << 1) | p
      g[i] = (g[i]! << 1) | p
      b[i] = (b[i]! << 1) | p
      if (m.ab > 0) a[i] = (a[i]! << 1) | p
    }
    cb += 1
    if (m.ab > 0) ab += 1
  } else if (m.spb) {
    for (let s = 0; s < m.ns; s++) {
      const p = read(1)
      for (let k = 0; k < 2; k++) {
        const idx = s * 2 + k
        r[idx] = (r[idx]! << 1) | p
        g[idx] = (g[idx]! << 1) | p
        b[idx] = (b[idx]! << 1) | p
      }
    }
    cb += 1
  }

  for (let i = 0; i < numEp; i++) {
    r[i] = unquantizeBc7(r[i]!, cb)
    g[i] = unquantizeBc7(g[i]!, cb)
    b[i] = unquantizeBc7(b[i]!, cb)
    if (m.ab > 0) a[i] = unquantizeBc7(a[i]!, ab)
  }

  const idx1 = new Uint8Array(16)
  for (let t = 0; t < 16; t++) {
    const bits = isAnchor(m.ns, part, t) ? m.ib - 1 : m.ib
    idx1[t] = read(bits)
  }
  const idx2 = new Uint8Array(16)
  if (m.ib2 > 0) {
    for (let t = 0; t < 16; t++) {
      const bits = t === 0 ? m.ib2 - 1 : m.ib2
      idx2[t] = read(bits)
    }
  }

  const w1 = weightTable(m.ib)
  const w2 = m.ib2 > 0 ? weightTable(m.ib2) : w1

  for (let t = 0; t < 16; t++) {
    const s = subsetOf(m.ns, part, t)
    const e0 = s * 2
    const e1 = e0 + 1
    const cWeight = isb ? w2[idx2[t]!]! : w1[idx1[t]!]!
    const aWeight = m.ib2 > 0 ? (isb ? w1[idx1[t]!]! : w2[idx2[t]!]!) : cWeight

    let rv = interpByte(r[e0]!, r[e1]!, cWeight)
    let gv = interpByte(g[e0]!, g[e1]!, cWeight)
    let bv = interpByte(b[e0]!, b[e1]!, cWeight)
    let av = m.ab > 0 ? interpByte(a[e0]!, a[e1]!, aWeight) : 255

    if (rot === 1) {
      const tmp = av
      av = rv
      rv = tmp
    } else if (rot === 2) {
      const tmp = av
      av = gv
      gv = tmp
    } else if (rot === 3) {
      const tmp = av
      av = bv
      bv = tmp
    }

    const o = t * 4
    out[o] = rv
    out[o + 1] = gv
    out[o + 2] = bv
    out[o + 3] = av
  }
}

// ------------------------------------------------------------------ BC6H

function signExtend(val: number, bits: number): number {
  const shift = 32 - bits
  return (val << shift) >> shift
}

function unquantizeBc6h(val: number, bits: number, signed: boolean): number {
  if (!signed) {
    if (bits >= 15) return val
    if (val === 0) return 0
    if (val === (1 << bits) - 1) return 0xffff
    return ((val << 16) + 0x8000) >> bits
  }
  if (bits >= 16) return val
  let s = false
  if (val < 0) {
    s = true
    val = -val
  }
  let res: number
  if (val === 0) res = 0
  else if (val >= (1 << (bits - 1)) - 1) res = 0x7fff
  else res = ((val << 15) + 0x4000) >> (bits - 1)
  return s ? -res : res
}

function finishUnquantizeBc6h(val: number, signed: boolean): number {
  if (!signed) return (val * 31) >> 6
  const s = val < 0 ? 0x8000 : 0
  const mag = val < 0 ? -val : val
  return s | ((mag * 31) >> 5)
}

function fp16ToFloat(h: number): number {
  const s = (h & 0x8000) >> 15
  const e = (h & 0x7c00) >> 10
  const f = h & 0x03ff
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024)
  if (e === 0x1f) return f ? 0 : s ? -Infinity : Infinity
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024)
}

function toneMapBc6hByte(fp16Bits: number): number {
  const x = Math.max(0, fp16ToFloat(fp16Bits & 0xffff))
  if (!Number.isFinite(x)) return 255
  const mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)
  const clamped = Math.max(0, Math.min(1, mapped))
  const srgb = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055
  return Math.round(Math.max(0, Math.min(1, srgb)) * 255)
}

function maskBits(bits: number): number {
  return (1 << bits) - 1
}

/**
 * Decodes one 16-byte BC6H block (UF16 or SF16) starting at `offset` in `src` into 64 RGBA8 bytes
 * in `out`, applying ACES filmic tone mapping + sRGB OETF with opaque alpha `255`.
 * Supports all 14 valid BC6H modes; reserved modes decode to opaque black per spec.
 */
export function decodeBc6hBlock(src: Uint8Array, offset: number, signed: boolean, out: Uint8Array): void {
  const m2 = readBits(src, offset, 0, 2)
  const m5 = readBits(src, offset, 0, 5)
  const ep = new Int32Array(12) // [s0_e0_rgb, s0_e1_rgb, s1_e0_rgb, s1_e1_rgb]

  const rb = (pos: number, count: number) => readBits(src, offset, pos, count)
  const rBit = (pos: number) => rb(pos, 1)

  let twoSubset = true
  let transformed = true
  let epBits = 0
  let dBitsR = 0
  let dBitsG = 0
  let dBitsB = 0
  let part = 0
  let idxBit = 82

  // Unpack per Khronos Data Format Spec Table 20.13 (BC6H modes 1..14).
  if (m2 === 0x00) {
    // Mode 1: 10.555, 2-subset
    epBits = 10
    dBitsR = 5
    dBitsG = 5
    dBitsB = 5
    ep[0] = rb(5, 10)
    ep[1] = rb(15, 10)
    ep[2] = rb(25, 10)
    ep[3] = rb(35, 5)
    ep[4] = rb(45, 5)
    ep[5] = rb(55, 5)
    ep[6] = rb(65, 5)
    ep[7] = rb(41, 4) | (rBit(2) << 4)
    ep[8] = rb(61, 4) | (rBit(3) << 4)
    ep[9] = rb(71, 5)
    ep[10] = rb(51, 4) | (rBit(40) << 4)
    ep[11] = rBit(50) | (rBit(60) << 1) | (rBit(70) << 2) | (rBit(76) << 3) | (rBit(4) << 4)
    part = rb(77, 5)
  } else if (m2 === 0x01) {
    // Mode 2: 7.666, 2-subset
    epBits = 7
    dBitsR = 6
    dBitsG = 6
    dBitsB = 6
    ep[0] = rb(5, 7)
    ep[1] = rb(15, 7)
    ep[2] = rb(25, 7)
    ep[3] = rb(35, 6)
    ep[4] = rb(45, 6)
    ep[5] = rb(55, 6)
    ep[6] = rb(65, 6)
    ep[7] = rb(41, 4) | (rBit(24) << 4) | (rBit(2) << 5)
    ep[8] = rb(61, 4) | (rBit(14) << 4) | (rBit(22) << 5)
    ep[9] = rb(71, 6)
    ep[10] = rb(51, 4) | (rBit(3) << 4) | (rBit(4) << 5)
    ep[11] = rBit(12) | (rBit(13) << 1) | (rBit(23) << 2) | (rBit(32) << 3) | (rBit(34) << 4) | (rBit(33) << 5)
    part = rb(77, 5)
  } else if (m5 === 0x02) {
    // Mode 3: 11.544, 2-subset
    epBits = 11
    dBitsR = 5
    dBitsG = 4
    dBitsB = 4
    ep[0] = rb(5, 10) | (rBit(40) << 10)
    ep[1] = rb(15, 10) | (rBit(49) << 10)
    ep[2] = rb(25, 10) | (rBit(59) << 10)
    ep[3] = rb(35, 5)
    ep[4] = rb(45, 4)
    ep[5] = rb(55, 4)
    ep[6] = rb(65, 5)
    ep[7] = rb(41, 4)
    ep[8] = rb(61, 4)
    ep[9] = rb(71, 5)
    ep[10] = rb(51, 4)
    ep[11] = rBit(50) | (rBit(60) << 1) | (rBit(70) << 2) | (rBit(76) << 3)
    part = rb(77, 5)
  } else if (m5 === 0x06) {
    // Mode 4: 11.454, 2-subset
    epBits = 11
    dBitsR = 4
    dBitsG = 5
    dBitsB = 4
    ep[0] = rb(5, 10) | (rBit(39) << 10)
    ep[1] = rb(15, 10) | (rBit(50) << 10)
    ep[2] = rb(25, 10) | (rBit(59) << 10)
    ep[3] = rb(35, 4)
    ep[4] = rb(45, 5)
    ep[5] = rb(55, 4)
    ep[6] = rb(65, 4)
    ep[7] = rb(41, 4) | (rBit(75) << 4)
    ep[8] = rb(61, 4)
    ep[9] = rb(71, 4)
    ep[10] = rb(51, 4) | (rBit(40) << 4)
    ep[11] = rBit(69) | (rBit(60) << 1) | (rBit(70) << 2) | (rBit(76) << 3)
    part = rb(77, 5)
  } else if (m5 === 0x0a) {
    // Mode 5: 11.445, 2-subset
    epBits = 11
    dBitsR = 4
    dBitsG = 4
    dBitsB = 5
    ep[0] = rb(5, 10) | (rBit(39) << 10)
    ep[1] = rb(15, 10) | (rBit(49) << 10)
    ep[2] = rb(25, 10) | (rBit(60) << 10)
    ep[3] = rb(35, 4)
    ep[4] = rb(45, 4)
    ep[5] = rb(55, 5)
    ep[6] = rb(65, 4)
    ep[7] = rb(41, 4)
    ep[8] = rb(61, 4) | (rBit(40) << 4)
    ep[9] = rb(71, 4)
    ep[10] = rb(51, 4)
    ep[11] = rBit(50) | (rBit(69) << 1) | (rBit(70) << 2) | (rBit(76) << 3) | (rBit(75) << 4)
    part = rb(77, 5)
  } else if (m5 === 0x0e) {
    // Mode 6: 9.555, 2-subset
    epBits = 9
    dBitsR = 5
    dBitsG = 5
    dBitsB = 5
    ep[0] = rb(5, 9)
    ep[1] = rb(15, 9)
    ep[2] = rb(25, 9)
    ep[3] = rb(35, 5)
    ep[4] = rb(45, 5)
    ep[5] = rb(55, 5)
    ep[6] = rb(65, 5)
    ep[7] = rb(41, 4) | (rBit(24) << 4)
    ep[8] = rb(61, 4) | (rBit(14) << 4)
    ep[9] = rb(71, 5)
    ep[10] = rb(51, 4) | (rBit(40) << 4)
    ep[11] = rBit(50) | (rBit(60) << 1) | (rBit(70) << 2) | (rBit(76) << 3) | (rBit(34) << 4)
    part = rb(77, 5)
  } else if (m5 === 0x12) {
    // Mode 7: 8.655, 2-subset
    epBits = 8
    dBitsR = 6
    dBitsG = 5
    dBitsB = 5
    ep[0] = rb(5, 8)
    ep[1] = rb(15, 8)
    ep[2] = rb(25, 8)
    ep[3] = rb(35, 6)
    ep[4] = rb(45, 5)
    ep[5] = rb(55, 5)
    ep[6] = rb(65, 6)
    ep[7] = rb(41, 4) | (rBit(24) << 4)
    ep[8] = rb(61, 4) | (rBit(14) << 4)
    ep[9] = rb(71, 6)
    ep[10] = rb(51, 4) | (rBit(13) << 4)
    ep[11] = rBit(50) | (rBit(60) << 1) | (rBit(23) << 2) | (rBit(33) << 3) | (rBit(34) << 4)
    part = rb(77, 5)
  } else if (m5 === 0x16) {
    // Mode 8: 8.565, 2-subset
    epBits = 8
    dBitsR = 5
    dBitsG = 6
    dBitsB = 5
    ep[0] = rb(5, 8)
    ep[1] = rb(15, 8)
    ep[2] = rb(25, 8)
    ep[3] = rb(35, 5)
    ep[4] = rb(45, 6)
    ep[5] = rb(55, 5)
    ep[6] = rb(65, 5)
    ep[7] = rb(41, 4) | (rBit(24) << 4) | (rBit(23) << 5)
    ep[8] = rb(61, 4) | (rBit(14) << 4)
    ep[9] = rb(71, 5)
    ep[10] = rb(51, 4) | (rBit(40) << 4) | (rBit(33) << 5)
    ep[11] = rBit(13) | (rBit(60) << 1) | (rBit(70) << 2) | (rBit(76) << 3) | (rBit(34) << 4)
    part = rb(77, 5)
  } else if (m5 === 0x1a) {
    // Mode 9: 8.556, 2-subset
    epBits = 8
    dBitsR = 5
    dBitsG = 5
    dBitsB = 6
    ep[0] = rb(5, 8)
    ep[1] = rb(15, 8)
    ep[2] = rb(25, 8)
    ep[3] = rb(35, 5)
    ep[4] = rb(45, 5)
    ep[5] = rb(55, 6)
    ep[6] = rb(65, 5)
    ep[7] = rb(41, 4) | (rBit(24) << 4)
    ep[8] = rb(61, 4) | (rBit(14) << 4) | (rBit(23) << 5)
    ep[9] = rb(71, 5)
    ep[10] = rb(51, 4) | (rBit(40) << 4)
    ep[11] = rBit(50) | (rBit(13) << 1) | (rBit(70) << 2) | (rBit(76) << 3) | (rBit(34) << 4) | (rBit(33) << 5)
    part = rb(77, 5)
  } else if (m5 === 0x1e) {
    // Mode 10: 6.666, 2-subset, untransformed
    transformed = false
    epBits = 6
    ep[0] = rb(5, 6)
    ep[1] = rb(15, 6)
    ep[2] = rb(25, 6)
    ep[3] = rb(35, 6)
    ep[4] = rb(45, 6)
    ep[5] = rb(55, 6)
    ep[6] = rb(65, 6)
    ep[7] = rb(41, 4) | (rBit(24) << 4) | (rBit(21) << 5)
    ep[8] = rb(61, 4) | (rBit(14) << 4) | (rBit(23) << 5)
    ep[9] = rb(71, 6)
    ep[10] = rb(51, 4) | (rBit(11) << 4) | (rBit(31) << 5)
    ep[11] = rBit(12) | (rBit(13) << 1) | (rBit(22) << 2) | (rBit(32) << 3) | (rBit(34) << 4) | (rBit(33) << 5)
    part = rb(77, 5)
  } else if (m5 === 0x03) {
    // Mode 11: 10.10, 1-subset, untransformed
    twoSubset = false
    transformed = false
    epBits = 10
    ep[0] = rb(5, 10)
    ep[1] = rb(15, 10)
    ep[2] = rb(25, 10)
    ep[3] = rb(35, 10)
    ep[4] = rb(45, 10)
    ep[5] = rb(55, 10)
    idxBit = 65
  } else if (m5 === 0x07) {
    // Mode 12: 11.9, 1-subset
    twoSubset = false
    epBits = 11
    dBitsR = 9
    dBitsG = 9
    dBitsB = 9
    ep[0] = rb(5, 10) | (rBit(44) << 10)
    ep[1] = rb(15, 10) | (rBit(54) << 10)
    ep[2] = rb(25, 10) | (rBit(64) << 10)
    ep[3] = rb(35, 9)
    ep[4] = rb(45, 9)
    ep[5] = rb(55, 9)
    idxBit = 65
  } else if (m5 === 0x0b) {
    // Mode 13: 12.8, 1-subset
    twoSubset = false
    epBits = 12
    dBitsR = 8
    dBitsG = 8
    dBitsB = 8
    ep[0] = rb(5, 10) | (rBit(44) << 10) | (rBit(43) << 11)
    ep[1] = rb(15, 10) | (rBit(54) << 10) | (rBit(53) << 11)
    ep[2] = rb(25, 10) | (rBit(64) << 10) | (rBit(63) << 11)
    ep[3] = rb(35, 8)
    ep[4] = rb(45, 8)
    ep[5] = rb(55, 8)
    idxBit = 65
  } else if (m5 === 0x0f) {
    // Mode 14: 16.4, 1-subset
    twoSubset = false
    epBits = 16
    dBitsR = 4
    dBitsG = 4
    dBitsB = 4
    const rev6 = (s: number) =>
      rBit(s + 5) | (rBit(s + 4) << 1) | (rBit(s + 3) << 2) | (rBit(s + 2) << 3) | (rBit(s + 1) << 4) | (rBit(s) << 5)
    ep[0] = rb(5, 10) | (rev6(39) << 10)
    ep[1] = rb(15, 10) | (rev6(49) << 10)
    ep[2] = rb(25, 10) | (rev6(59) << 10)
    ep[3] = rb(35, 4)
    ep[4] = rb(45, 4)
    ep[5] = rb(55, 4)
    idxBit = 65
  } else {
    fillOpaqueBlack(out)
    return
  }

  const numEp = twoSubset ? 4 : 2
  const dBits = [dBitsR, dBitsG, dBitsB]
  if (signed) {
    for (let c = 0; c < 3; c++) {
      ep[c] = signExtend(ep[c]!, epBits)
      if (transformed) {
        for (let i = 1; i < numEp; i++) ep[i * 3 + c] = signExtend(ep[i * 3 + c]!, dBits[c]!)
      } else {
        for (let i = 1; i < numEp; i++) ep[i * 3 + c] = signExtend(ep[i * 3 + c]!, epBits)
      }
    }
  } else if (transformed) {
    for (let c = 0; c < 3; c++) {
      for (let i = 1; i < numEp; i++) ep[i * 3 + c] = signExtend(ep[i * 3 + c]!, dBits[c]!)
    }
  }

  if (transformed) {
    const mask = maskBits(epBits)
    for (let i = 1; i < numEp; i++) {
      for (let c = 0; c < 3; c++) {
        let v = (ep[c]! + ep[i * 3 + c]!) & mask
        if (signed) v = signExtend(v, epBits)
        ep[i * 3 + c] = v
      }
    }
  }

  for (let i = 0; i < numEp * 3; i++) {
    ep[i] = unquantizeBc6h(ep[i]!, epBits, signed)
  }

  const bitPos = { p: idxBit }
  const nextIdx = (bits: number): number => {
    const v = readBits(src, offset, bitPos.p, bits)
    bitPos.p += bits
    return v
  }
  const idxBits = twoSubset ? 3 : 4
  const weights = twoSubset ? WEIGHT3 : WEIGHT4
  const anchor2 = twoSubset ? ANCHOR2[part]! : -1

  for (let t = 0; t < 16; t++) {
    const s = twoSubset ? ((PART2_MASKS[part]! >> t) & 1) : 0
    const isAnc = t === 0 || t === anchor2
    const w = weights[nextIdx(isAnc ? idxBits - 1 : idxBits)]!
    const base = s * 6
    const o = t * 4
    for (let c = 0; c < 3; c++) {
      const interp = ((64 - w) * ep[base + c]! + w * ep[base + 3 + c]! + 32) >> 6
      const fp16 = finishUnquantizeBc6h(interp, signed)
      out[o + c] = toneMapBc6hByte(fp16)
    }
    out[o + 3] = 255
  }
}
