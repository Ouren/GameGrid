import { describe, expect, it } from 'vitest'

import { decodeBc6hBlock, decodeBc7Block } from '@/engine/image/bptc'
import { decodeDds, readDdsInfo } from '@/engine/image/dds'

class BitWriter {
  bytes = new Uint8Array(16)
  bit = 0
  write(val: number, bits: number): void {
    for (let i = 0; i < bits; i++) {
      if ((val >> i) & 1) {
        this.bytes[this.bit >> 3]! |= 1 << (this.bit & 7)
      }
      this.bit++
    }
  }
}

function makeDx10Dds(width: number, height: number, dxgiFormat: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(128 + 20 + payload.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x20534444, true) // 'DDS '
  dv.setUint32(4, 124, true) // dwSize
  dv.setUint32(12, height, true)
  dv.setUint32(16, width, true)
  dv.setUint32(28, 1, true) // mipMapCount
  dv.setUint32(76, 32, true) // pf.dwSize
  dv.setUint32(80, 0x4, true) // DDPF_FOURCC
  out[84] = 'D'.charCodeAt(0)
  out[85] = 'X'.charCodeAt(0)
  out[86] = '1'.charCodeAt(0)
  out[87] = '0'.charCodeAt(0)
  dv.setUint32(128, dxgiFormat, true)
  dv.setUint32(132, 3, true) // D3D10_RESOURCE_DIMENSION_TEXTURE2D
  dv.setUint32(140, 1, true) // arraySize
  out.set(payload, 148)
  return out
}

function encodeBc7Mode6Solid(r7: number, g7: number, b7: number, a7: number, p: 0 | 1): Uint8Array {
  const bw = new BitWriter()
  bw.write(1 << 6, 7) // mode 6 = 0b1000000 (7 bits)
  bw.write(r7, 7)
  bw.write(r7, 7)
  bw.write(g7, 7)
  bw.write(g7, 7)
  bw.write(b7, 7)
  bw.write(b7, 7)
  bw.write(a7, 7)
  bw.write(a7, 7)
  bw.write(p, 1)
  bw.write(p, 1)
  // 16 texels: anchor (3 bits) + 15 * 4 bits = 63 bits of zeros
  expect(bw.bit + 63).toBe(128)
  return bw.bytes
}

function encodeBc6hMode11Solid(r10: number, g10: number, b10: number): Uint8Array {
  const bw = new BitWriter()
  bw.write(0x03, 5) // Mode 11: 00011 (1-subset untransformed 10.10)
  bw.write(r10, 10)
  bw.write(g10, 10)
  bw.write(b10, 10)
  bw.write(r10, 10)
  bw.write(g10, 10)
  bw.write(b10, 10)
  // 63 index bits = 0
  expect(bw.bit + 63).toBe(128)
  return bw.bytes
}

describe('Clean-room BPTC (BC7 & BC6H) DDS decoding', () => {
  it('decodes BC7 mode 6 solid color and alpha accurately', () => {
    // (127 << 1) | 1 = 255, (0 << 1) | 0 = 0, (64 << 1) | 0 = 128
    const block = encodeBc7Mode6Solid(127, 0, 64, 64, 1) // e0=(255,1,129,129)
    const out = new Uint8Array(64)
    decodeBc7Block(block, 0, out)
    for (let i = 0; i < 16; i++) {
      expect(out[i * 4]).toBe(255)
      expect(out[i * 4 + 1]).toBe(1)
      expect(out[i * 4 + 2]).toBe(129)
      expect(out[i * 4 + 3]).toBe(129)
    }
  })

  it('decodes BC7 mode 5 with channel rotation (alpha <-> red)', () => {
    const bw = new BitWriter()
    bw.write(1 << 5, 6) // mode 5
    bw.write(1, 2) // rot = 1 (swap R and A)
    // R=0,0; G=127,127; B=0,0 (7-bit each -> 0, 254, 0)
    bw.write(0, 7)
    bw.write(0, 7)
    bw.write(127, 7)
    bw.write(127, 7)
    bw.write(0, 7)
    bw.write(0, 7)
    // A=200,200 (8-bit each)
    bw.write(200, 8)
    bw.write(200, 8)
    // 31 bits color indices + 31 bits alpha indices = 62 bits -> total 128
    expect(bw.bit + 62).toBe(128)
    const out = new Uint8Array(64)
    decodeBc7Block(bw.bytes, 0, out)
    expect(out[0]).toBe(200) // swapped from A
    expect(out[1]).toBe(255) // 127 replicated to 8-bit = 255
    expect(out[2]).toBe(0)
    expect(out[3]).toBe(0) // swapped from R
  })

  it('decodes BC7 reserved mode byte (0x00) safely as opaque black', () => {
    const out = new Uint8Array(64).fill(99)
    decodeBc7Block(new Uint8Array(16), 0, out)
    expect(out[0]).toBe(0)
    expect(out[1]).toBe(0)
    expect(out[2]).toBe(0)
    expect(out[3]).toBe(255)
  })

  it('decodes BC6H mode 11 UF16 block and tone-maps bright HDR to opaque RGBA8', () => {
    // 0x03c00 in fp16 is 1.0; in 10-bit unquantized BC6H, max (1023) is bright HDR.
    const block = encodeBc6hMode11Solid(1023, 0, 0)
    const out = new Uint8Array(64)
    decodeBc6hBlock(block, 0, false, out)
    expect(out[0]!).toBeGreaterThan(200) // tone-mapped HDR red
    expect(out[1]).toBe(0)
    expect(out[2]).toBe(0)
    expect(out[3]).toBe(255)
  })

  it('decodes BC6H SF16 negative values clamped to 0 and reserved mode to opaque black', () => {
    // Negative 10-bit signed value (-100) should clamp to 0 after tone mapping.
    const negVal = (-100) & 0x3ff
    const block = encodeBc6hMode11Solid(negVal, negVal, negVal)
    const out = new Uint8Array(64).fill(123)
    decodeBc6hBlock(block, 0, true, out)
    expect(out[0]).toBe(0)
    expect(out[1]).toBe(0)
    expect(out[2]).toBe(0)
    expect(out[3]).toBe(255)

    const reserved = new Uint8Array(16)
    reserved[0] = 0x1f // 11111 reserved
    decodeBc6hBlock(reserved, 0, false, out)
    expect(Array.from(out.slice(0, 4))).toEqual([0, 0, 0, 255])
  })

  it('marks DXGI 94-99 as decodable in readDdsInfo and decodes full DDS images', () => {
    const bc7Payload = encodeBc7Mode6Solid(100, 50, 25, 100, 0)
    for (const fmt of [97, 98, 99]) {
      const dds = makeDx10Dds(4, 4, fmt, bc7Payload)
      const info = readDdsInfo(dds)
      expect(info.decodable).toBe(true)
      expect(info.compression).toBe('BC7')
      const decoded = decodeDds(dds)
      expect(decoded.width).toBe(4)
      expect(decoded.height).toBe(4)
      expect(decoded.hasAlpha).toBe(true)
      expect(decoded.data[0]).toBe(200) // (100 << 1) | 0 = 200 (exact 8-bit with p-bit)
      expect(decoded.data[3]).toBe(200)
    }

    const bc6hPayload = encodeBc6hMode11Solid(1023, 1023, 1023)
    for (const fmt of [94, 95, 96]) {
      const dds = makeDx10Dds(4, 4, fmt, bc6hPayload)
      const info = readDdsInfo(dds)
      expect(info.decodable).toBe(true)
      expect(info.compression).toMatch(/^BC6H/)
      const decoded = decodeDds(dds)
      expect(decoded.width).toBe(4)
      expect(decoded.height).toBe(4)
      expect(decoded.hasAlpha).toBe(false)
    }
  })

  it('decodes BC7 mode 1 (2-subset + shared P-bit)', () => {
    // Partition 0 = 0xcccc: cols 0,1 = subset 0; cols 2,3 = subset 1. Anchor2[0] = 15.
    const bw = new BitWriter()
    bw.write(1 << 1, 2) // mode 1 = 0b10
    bw.write(0, 6) // partition 0
    // 4 endpoints (s0e0, s0e1, s1e0, s1e1), 6-bit R, G, B each.
    bw.write(63, 6) // R s0e0
    bw.write(63, 6) // R s0e1
    bw.write(0, 6) // R s1e0
    bw.write(0, 6) // R s1e1
    bw.write(0, 6) // G s0e0
    bw.write(0, 6) // G s0e1
    bw.write(63, 6) // G s1e0
    bw.write(63, 6) // G s1e1
    bw.write(0, 6) // B s0e0
    bw.write(0, 6) // B s0e1
    bw.write(0, 6) // B s1e0
    bw.write(0, 6) // B s1e1
    bw.write(1, 1) // shared P-bit subset 0 -> (63<<1)|1=127 -> unquantized 255; (0<<1)|1=1 -> unquantized 2
    bw.write(0, 1) // shared P-bit subset 1 -> (63<<1)|0=126 -> unquantized 253; (0<<1)|0=0 -> unquantized 0
    // 16 texels * 3 bits - 2 anchors = 46 bits of zeros
    expect(bw.bit + 46).toBe(128)
    const out = new Uint8Array(64)
    decodeBc7Block(bw.bytes, 0, out)
    // Texel 0 is in subset 0 (red)
    expect(out[0]).toBe(255)
    expect(out[1]).toBe(2)
    expect(out[2]).toBe(2)
    expect(out[3]).toBe(255)
    // Texel 2 is in subset 1 (green)
    expect(out[2 * 4]).toBe(0)
    expect(out[2 * 4 + 1]).toBe(253)
    expect(out[2 * 4 + 2]).toBe(0)
    expect(out[2 * 4 + 3]).toBe(255)
  })

  it('decodes BC7 mode 4 (isb=1: 3-bit color index, 2-bit alpha index)', () => {
    const bw = new BitWriter()
    bw.write(1 << 4, 5) // mode 4 = 0b10000
    bw.write(0, 2) // rot = 0
    bw.write(1, 1) // isb = 1 -> idx2 (3-bit) drives color, idx1 (2-bit) drives alpha
    // 5-bit R, G, B (e0, e1)
    bw.write(0, 5)
    bw.write(31, 5)
    bw.write(0, 5)
    bw.write(0, 5)
    bw.write(0, 5)
    bw.write(0, 5)
    // 6-bit A (e0, e1)
    bw.write(0, 6)
    bw.write(63, 6)
    // idx1 (2-bit, anchor at 0 -> 1 bit = 0, texel 1 = 3 -> full weight 64)
    bw.write(0, 1) // texel 0 alpha idx = 0
    bw.write(3, 2) // texel 1 alpha idx = 3 (alpha = 255)
    for (let t = 2; t < 16; t++) bw.write(0, 2)
    // idx2 (3-bit, anchor at 0 -> 2 bits = 0, texel 1 = 7 -> full weight 64)
    bw.write(0, 2) // texel 0 color idx = 0
    bw.write(7, 3) // texel 1 color idx = 7 (red = 255)
    for (let t = 2; t < 16; t++) bw.write(0, 3)
    expect(bw.bit).toBe(128)
    const out = new Uint8Array(64)
    decodeBc7Block(bw.bytes, 0, out)
    expect(Array.from(out.slice(0, 4))).toEqual([0, 0, 0, 0])
    expect(Array.from(out.slice(4, 8))).toEqual([255, 0, 0, 255])
  })

  it('decodes BC6H mode 12 (1-subset transformed 11.9 delta)', () => {
    // Mode 12 = 0b00111 (5 bits). Base ep0 = (500, 500, 500) in 11-bit: low 10 bits at 5/15/25, bit 10 at 44/54/64.
    // Delta = (0, 0, 0) in 9-bit at 35/45/55.
    const bw = new BitWriter()
    bw.write(0x07, 5) // 0..4 mode
    bw.write(500, 10) // 5..14 rw[9:0]
    bw.write(500, 10) // 15..24 gw[9:0]
    bw.write(500, 10) // 25..34 bw[9:0]
    bw.write(0, 9) // 35..43 dr
    bw.write(0, 1) // 44 rw[10]
    bw.write(0, 9) // 45..53 dg
    bw.write(0, 1) // 54 gw[10]
    bw.write(0, 9) // 55..63 db
    bw.write(0, 1) // 64 bw[10]
    expect(bw.bit + 63).toBe(128)
    const out = new Uint8Array(64)
    decodeBc6hBlock(bw.bytes, 0, false, out)
    // Solid neutral gray (R == G == B > 0, A == 255)
    expect(out[0]).toBe(out[1])
    expect(out[1]).toBe(out[2])
    expect(out[0]!).toBeGreaterThan(0)
    expect(out[3]).toBe(255)
  })

  it('rejects truncated BC7 DDS payloads cleanly', () => {
    const dds = makeDx10Dds(8, 8, 98, new Uint8Array(16)) // needs 4 blocks = 64 bytes
    expect(() => decodeDds(dds)).toThrow(/cut short/i)
  })

  it('decodes BC6H mode 14 with reversed upper endpoint bits', () => {
    // Mode 14 = 0b01111 (5 bits). Bit 40 = 1 => rev6(39) = 0x10 => ep0 = 0x4000 -> UF16 0x1F00 -> ACES+sRGB = 7.
    // Ascending rb(39, 6) would instead yield 0x0800 (tiny subnormal -> 0 after tonemap).
    const bw = new BitWriter()
    bw.write(0x0f, 5) // 0..4 mode
    bw.write(0, 10) // 5..14 rw[9:0]
    bw.write(0, 10) // 15..24 gw[9:0]
    bw.write(0, 10) // 25..34 bw[9:0]
    bw.write(0, 4) // 35..38 dr
    bw.write(0b000010, 6) // 39..44 reversed rw[15:10] -> bit 40 = 1 (bit 14 = 1)
    bw.write(0, 4) // 45..48 dg
    bw.write(0b000010, 6) // 49..54 reversed gw[15:10]
    bw.write(0, 4) // 55..58 db
    bw.write(0b000010, 6) // 59..64 reversed bw[15:10]
    const out = new Uint8Array(64)
    decodeBc6hBlock(bw.bytes, 0, false, out)
    expect(Array.from(out.slice(0, 4))).toEqual([7, 7, 7, 255])
  })
})
