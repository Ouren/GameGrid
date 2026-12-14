import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { imageAnalyzer } from '@/analysis/image'
import type { FileDoc } from '@/analysis/types'
import { tonemapHdrToRgba } from '@/components/preview/hdrTonemap'
import { HDR_HEADER_MAX_BYTES, readExrInfo, readHdrExrInfo, readHdrInfo } from '@/engine/image/hdrExr'
import { extractFileSpecs } from '@/model/fileSpecs'
import { getPreviewSource, HDR_PREVIEW_MAX_BYTES } from '@/preview'
import type { FileAccess } from '@/storage/fileAccess'

function buildHdrHeader(lines: string[], resLine: string, payloadBytes = 16): Uint8Array {
  const head = Buffer.from([...lines, '', resLine, ''].join('\n'), 'latin1')
  const tail = Buffer.alloc(payloadBytes, 0x80)
  return new Uint8Array(Buffer.concat([head, tail]))
}

interface ExrChannelSpec {
  name: string
  pixelType: 0 | 1 | 2 // 0=UINT, 1=HALF, 2=FLOAT
}

function buildExrHeader(opts: {
  width: number
  height: number
  channels?: ExrChannelSpec[]
  compression?: number
  flags?: number
  extraTrailingBytes?: number
}): Uint8Array {
  const parts: number[] = []
  const pushU32 = (v: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(v >>> 0, 0)
    parts.push(...b)
  }
  const pushI32 = (v: number) => {
    const b = Buffer.alloc(4)
    b.writeInt32LE(v, 0)
    parts.push(...b)
  }
  const pushStr = (s: string) => {
    parts.push(...Buffer.from(s, 'latin1'), 0)
  }

  pushU32(0x01312f76) // magic
  pushU32((opts.flags ?? 0) | 2) // version 2 + flags

  // dataWindow box2i
  pushStr('dataWindow')
  pushStr('box2i')
  pushU32(16)
  pushI32(0)
  pushI32(0)
  pushI32(opts.width - 1)
  pushI32(opts.height - 1)

  if (opts.channels) {
    const chParts: number[] = []
    const chI32 = (v: number) => {
      const b = Buffer.alloc(4)
      b.writeInt32LE(v, 0)
      chParts.push(...b)
    }
    for (const ch of opts.channels) {
      chParts.push(...Buffer.from(ch.name, 'latin1'), 0)
      chI32(ch.pixelType)
      chParts.push(0, 0, 0, 0) // pLinear + 3 reserved
      chI32(1)
      chI32(1)
    }
    chParts.push(0)
    pushStr('channels')
    pushStr('chlist')
    pushU32(chParts.length)
    parts.push(...chParts)
  }

  if (opts.compression !== undefined) {
    pushStr('compression')
    pushStr('compression')
    pushU32(1)
    parts.push(opts.compression & 0xff)
  }

  parts.push(0) // end of header
  for (let i = 0; i < (opts.extraTrailingBytes ?? 16); i++) parts.push(0)
  return new Uint8Array(parts)
}

describe('readHdrInfo & readExrInfo', () => {
  it('parses Radiance RGBE and XYZE headers cleanly', () => {
    const hdr = buildHdrHeader(
      ['#?RADIANCE', 'EXPOSURE=0.5', 'EXPOSURE=2.5', 'FORMAT=32-bit_rle_rgbe'],
      '-Y 1024 +X 2048',
    )
    expect(readHdrInfo(hdr)).toEqual({
      format: 'hdr',
      width: 2048,
      height: 1024,
      channels: 3,
      hasAlpha: false,
      bitsPerPixel: 32,
      compression: 'rgbe',
      pixelFormat: 'RGBA16F',
      exposure: 1.25,
    })

    const rgbe = buildHdrHeader(['#?RGBE', 'FORMAT=32-bit_rle_xyze'], '+X 512 -Y 256')
    expect(readHdrExrInfo(rgbe, 'hdr')).toMatchObject({
      format: 'hdr',
      width: 512,
      height: 256,
      compression: 'xyze',
    })
  })

  it('rejects malformed or oversized HDR headers', () => {
    expect(() => readHdrInfo(new Uint8Array([1, 2, 3, 4]))).toThrow()
    expect(() => readHdrInfo(buildHdrHeader(['#?RADIANCE'], '-Y 40000 +X 64'))).toThrow()
    expect(() => readHdrInfo(buildHdrHeader(['#?RADIANCE'], '-Y 64 +Y 64'))).toThrow()
  })

  it('parses OpenEXR scanline, float monochrome, tiled, and multipart headers', () => {
    const rgbaHalf = buildExrHeader({
      width: 1024,
      height: 512,
      channels: [
        { name: 'A', pixelType: 1 },
        { name: 'B', pixelType: 1 },
        { name: 'G', pixelType: 1 },
        { name: 'R', pixelType: 1 },
      ],
      compression: 4, // piz
    })
    expect(readExrInfo(rgbaHalf)).toEqual({
      format: 'exr',
      width: 1024,
      height: 512,
      channels: 4,
      hasAlpha: true,
      bitsPerPixel: 64,
      compression: 'piz',
      pixelFormat: 'RGBA16F',
      channelNames: ['A', 'B', 'G', 'R'],
    })

    const floatMono = buildExrHeader({
      width: 256,
      height: 256,
      channels: [{ name: 'Z', pixelType: 2 }],
      compression: 8, // dwaa
      flags: 0x200 | 0x1000, // tiled + multipart
    })
    expect(readExrInfo(floatMono)).toEqual({
      format: 'exr',
      width: 256,
      height: 256,
      channels: 1,
      hasAlpha: false,
      bitsPerPixel: 32,
      compression: 'dwaa',
      pixelFormat: 'R32F',
      channelNames: ['Z'],
      tiled: true,
      multipart: true,
    })
  })

  it('rejects truncated or invalid OpenEXR headers', () => {
    expect(() => readExrInfo(new Uint8Array([0, 0, 0, 0, 2, 0, 0, 0, 0, 0]))).toThrow()
    const valid = buildExrHeader({ width: 64, height: 64, channels: [{ name: 'R', pixelType: 1 }] })
    expect(() => readExrInfo(valid.subarray(0, 24))).toThrow()
    expect(() => readExrInfo(buildExrHeader({ width: 40_000, height: 64 }))).toThrow()
  })
})

describe('imageAnalyzer + fileSpecs + getPreviewSource for HDR/EXR', () => {
  it('analyzes .exr via bounded openRead without decoding pixels or writing a thumbnail', async () => {
    const exr = buildExrHeader({
      width: 1024,
      height: 1024,
      channels: [
        { name: 'R', pixelType: 2 },
        { name: 'G', pixelType: 2 },
        { name: 'B', pixelType: 2 },
        { name: 'A', pixelType: 2 },
      ],
      compression: 3, // zip
      extraTrailingBytes: 256 * 1024,
    })
    const readRanges: { start: number; end: number }[] = []
    const access = {
      openRead: async (_id: unknown, range: { start: number; end: number }) => {
        readRanges.push(range)
        const slice = exr.subarray(range.start, range.end + 1)
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(slice)
            c.close()
          },
        })
      },
    } as unknown as FileAccess

    const res = await imageAnalyzer.analyze({
      file: { id: 1, name: 'sky_01.exr', ext: 'exr', size: exr.byteLength } as unknown as FileDoc,
      access,
    })
    expect(readRanges).toEqual([{ start: 0, end: HDR_HEADER_MAX_BYTES - 1 }])
    expect(res.thumbnail).toBeUndefined()
    expect(res.tags.sort()).toEqual(['alpha', 'hdr', 'image', 'power-of-two'])
    expect(res.metadata).toMatchObject({
      width: 1024,
      height: 1024,
      format: 'exr',
      channels: 4,
      hasAlpha: true,
      bitsPerPixel: 128,
      compression: 'zip',
      pixelFormat: 'RGBA32F',
      hdr: true,
    })

    const specs = extractFileSpecs({ ext: 'exr', size: exr.byteLength }, [{ analyzer: 'image', data: res.metadata }])
    expect(specs.category).toBe('texture')
    expect(specs.pixelFormat).toBe('RGBA32F')
    // 1024 * 1024 * 16 bytes * 4/3 mip chain
    expect(specs.estimatedVramBytes).toBe(Math.round(1024 * 1024 * 16 * (4 / 3)))
  })

  it('returns hdr-image PreviewSource under cap and none above 128 MB', async () => {
    const payloadFor = (row: Record<string, unknown>) =>
      ({
        find: async () => ({ docs: [row] }),
      }) as unknown as Payload

    const okHdr = await getPreviewSource(
      payloadFor({ id: 7, name: 'studio.hdr', ext: 'hdr', class: 'asset', status: 'present', size: 2_000_000 }),
      7,
    )
    expect(okHdr).toEqual({ kind: 'hdr-image', url: '/files/7/raw', format: 'hdr' })

    const bigExr = await getPreviewSource(
      payloadFor({ id: 8, name: 'huge.exr', ext: 'exr', class: 'asset', status: 'present', size: HDR_PREVIEW_MAX_BYTES + 1 }),
      8,
    )
    expect(bigExr).toEqual({ kind: 'none', reason: 'too large to preview (over 128 MB)' })
  })
})

describe('tonemapHdrToRgba', () => {
  it('tone-maps float32 values with EV stops, sanitizes NaN/Inf, and switches curves', () => {
    // 2x1 RGBA: bright linear HDR gray + NaN pixel
    const src = new Float32Array([
      2.0, 2.0, 2.0, 0.5,
      Number.NaN, -5.0, Number.POSITIVE_INFINITY, 1.0,
    ])

    const aces0 = tonemapHdrToRgba(src, 2, 1, 4, { exposureEv: 0, mode: 'aces', flipY: false })
    const acesMinus = tonemapHdrToRgba(src, 2, 1, 4, { exposureEv: -3, mode: 'aces', flipY: false })
    expect(aces0[0]).toBeGreaterThan(acesMinus[0]!)
    expect(aces0[3]).toBe(128) // preserved alpha
    expect(aces0[4]).toBe(0) // NaN -> 0
    expect(aces0[5]).toBe(0) // negative -> 0
    expect(aces0[6]).toBe(0) // Infinity -> 0

    const alphaView = tonemapHdrToRgba(src, 2, 1, 4, { exposureEv: 0, mode: 'alpha', flipY: false })
    expect(alphaView[0]).toBe(128)
    expect(alphaView[3]).toBe(255)
    expect(alphaView[4]).toBe(255)
  })

  it('decodes half-float Uint16Array, monochrome channels, and vertical flip', () => {
    // 1x2 monochrome HALF: top=0.0 (0x0000), bottom=1.0 (0x3c00)
    const halfBuf = new Uint16Array([0x0000, 0x3c00])
    const linear = tonemapHdrToRgba(halfBuf, 1, 2, 1, { exposureEv: 0, mode: 'linear', flipY: true })
    // flipY puts row 1 (1.0 -> 255) at top and row 0 (0.0 -> 0) at bottom
    expect(linear[0]).toBe(255)
    expect(linear[3]).toBe(255)
    expect(linear[4]).toBe(0)
    expect(linear[7]).toBe(255)
  })
})
