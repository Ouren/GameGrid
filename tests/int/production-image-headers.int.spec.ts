import { describe, expect, it } from 'vitest'

import { imageAnalyzer } from '@/analysis/image'
import type { FileDoc } from '@/analysis/types'
import { PRODUCTION_HEADER_MAX_BYTES, readAsepriteInfo, readKtx2Info, readProductionImageInfo, readPsdInfo } from '@/engine/image/productionHeaders'
import { extractFileSpecs } from '@/model/fileSpecs'
import { classesOf } from '@/naming/classes'
import { classify } from '@/storage/classify'
import type { FileAccess } from '@/storage/fileAccess'

const KTX2_MAGIC = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]

function buildKtx2Header(opts: {
  vkFormat: number
  width: number
  height: number
  depth?: number
  layers?: number
  faces?: number
  levels?: number
  supercompression?: number
  extraTrailing?: number
}): Uint8Array {
  const buf = Buffer.alloc(80 + (opts.extraTrailing ?? 0))
  for (let i = 0; i < KTX2_MAGIC.length; i++) buf[i] = KTX2_MAGIC[i]!
  buf.writeUInt32LE(opts.vkFormat, 12)
  buf.writeUInt32LE(opts.width, 20)
  buf.writeUInt32LE(opts.height, 24)
  buf.writeUInt32LE(opts.depth ?? 0, 28)
  buf.writeUInt32LE(opts.layers ?? 0, 32)
  buf.writeUInt32LE(opts.faces ?? 1, 36)
  buf.writeUInt32LE(opts.levels ?? 1, 40)
  buf.writeUInt32LE(opts.supercompression ?? 0, 44)
  return new Uint8Array(buf)
}

function buildPsdHeader(opts: {
  version?: 1 | 2
  channels: number
  width: number
  height: number
  bitDepth: 1 | 8 | 16 | 32
  colorMode: number
  layerCount?: number
}): Uint8Array {
  const ver = opts.version ?? 1
  const lenBytes = ver === 2 ? 8 : 4
  const hasLayers = opts.layerCount !== undefined
  const buf = Buffer.alloc(26 + 4 + 4 + (hasLayers ? lenBytes * 2 + 2 : 0))
  buf.write('8BPS', 0, 'latin1')
  buf.writeUInt16BE(ver, 4)
  buf.writeUInt16BE(opts.channels, 12)
  buf.writeUInt32BE(opts.height, 14)
  buf.writeUInt32BE(opts.width, 18)
  buf.writeUInt16BE(opts.bitDepth, 22)
  buf.writeUInt16BE(opts.colorMode, 24)
  // ColorMode length = 0 (at 26), ImageResources length = 0 (at 30)
  if (hasLayers) {
    let pos = 34
    if (ver === 2) {
      buf.writeBigUInt64BE(BigInt(16), pos)
      buf.writeBigUInt64BE(BigInt(8), pos + 8)
      pos += 16
    } else {
      buf.writeUInt32BE(12, pos)
      buf.writeUInt32BE(8, pos + 4)
      pos += 8
    }
    buf.writeInt16BE(opts.layerCount!, pos)
  }
  return new Uint8Array(buf)
}

function buildAsepriteHeader(opts: {
  frames: number
  width: number
  height: number
  colorDepth: 8 | 16 | 32
  flags?: number
  colorCount?: number
  gridWidth?: number
  gridHeight?: number
}): Uint8Array {
  const buf = Buffer.alloc(128)
  buf.writeUInt32LE(256, 0) // file size
  buf.writeUInt16LE(0xa5e0, 4) // magic
  buf.writeUInt16LE(opts.frames, 6)
  buf.writeUInt16LE(opts.width, 8)
  buf.writeUInt16LE(opts.height, 10)
  buf.writeUInt16LE(opts.colorDepth, 12)
  buf.writeUInt32LE(opts.flags ?? 0, 14)
  buf.writeUInt16LE(opts.colorCount ?? 0, 32)
  buf.writeUInt16LE(opts.gridWidth ?? 0, 52)
  buf.writeUInt16LE(opts.gridHeight ?? 0, 54)
  return new Uint8Array(buf)
}

describe('readKtx2Info, readPsdInfo, readAsepriteInfo', () => {
  it('parses KTX2 BC7 cubemaps, ASTC, and BasisLZ supercompression', () => {
    const bc7Cube = buildKtx2Header({ vkFormat: 145, width: 512, height: 512, faces: 6, levels: 10 })
    expect(readKtx2Info(bc7Cube)).toEqual({
      format: 'ktx2',
      tag: 'ktx2',
      width: 512,
      height: 512,
      channels: 4,
      hasAlpha: true,
      frames: 1,
      bitsPerPixel: 8,
      compression: 'BC7',
      pixelFormat: 'BC7',
      mipmaps: 10,
      cubemap: true,
    })

    const basis = buildKtx2Header({ vkFormat: 0, width: 256, height: 128, supercompression: 1 })
    expect(readKtx2Info(basis)).toMatchObject({
      pixelFormat: 'ETC1S',
      compression: 'BasisLZ',
      hasAlpha: true,
    })

    const astc = buildKtx2Header({ vkFormat: 165, width: 1024, height: 1024, layers: 4 })
    expect(readProductionImageInfo(astc, 'ktx2')).toMatchObject({
      pixelFormat: 'ASTC_6x6',
      arraySize: 4,
    })
  })

  it('parses PSD and PSB headers with channels, bit depth, and layer counts', () => {
    const psd = buildPsdHeader({ version: 1, channels: 3, width: 2048, height: 1024, bitDepth: 8, colorMode: 3, layerCount: -7 })
    expect(readPsdInfo(psd)).toEqual({
      format: 'psd',
      tag: 'psd',
      width: 2048,
      height: 1024,
      channels: 3,
      hasAlpha: true,
      frames: 1,
      bitsPerPixel: 24,
      bitDepth: 8,
      colorMode: 'RGB',
      layerCount: 7,
    })

    const psb = buildPsdHeader({ version: 2, channels: 4, width: 4096, height: 4096, bitDepth: 16, colorMode: 4, layerCount: 12 })
    expect(readPsdInfo(psb)).toMatchObject({
      format: 'psb',
      bitDepth: 16,
      bitsPerPixel: 64,
      colorMode: 'CMYK',
      hasAlpha: false,
      layerCount: 12,
    })
  })

  it('parses Aseprite multi-frame RGBA and indexed headers', () => {
    const ase = buildAsepriteHeader({ frames: 8, width: 64, height: 64, colorDepth: 32, gridWidth: 16, gridHeight: 16 })
    expect(readAsepriteInfo(ase)).toEqual({
      format: 'aseprite',
      tag: 'aseprite',
      width: 64,
      height: 64,
      channels: 4,
      hasAlpha: true,
      frames: 8,
      bitsPerPixel: 32,
      bitDepth: 8,
      colorMode: 'RGBA',
      gridWidth: 16,
      gridHeight: 16,
    })

    const indexed = buildAsepriteHeader({ frames: 1, width: 32, height: 32, colorDepth: 8, flags: 1, colorCount: 48 })
    expect(readProductionImageInfo(indexed, 'ase')).toMatchObject({
      format: 'aseprite',
      channels: 1,
      hasAlpha: true,
      colorMode: 'Indexed',
      colorCount: 48,
    })
  })

  it('rejects malformed or truncated production headers', () => {
    expect(() => readKtx2Info(new Uint8Array(80))).toThrow()
    expect(() => readKtx2Info(buildKtx2Header({ vkFormat: 145, width: 64, height: 64, faces: 3 }))).toThrow()
    expect(() => readPsdInfo(new Uint8Array(20))).toThrow()
    expect(() => readAsepriteInfo(new Uint8Array(128))).toThrow()
  })
})

describe('imageAnalyzer + fileSpecs + classification for production formats', () => {
  it('analyzes KTX2 via bounded openRead and feeds GPU VRAM estimation', async () => {
    const ktx2 = buildKtx2Header({ vkFormat: 145, width: 256, height: 256, faces: 6, levels: 9, extraTrailing: 128 * 1024 })
    const reads: { start: number; end: number }[] = []
    const access = {
      openRead: async (_id: unknown, range: { start: number; end: number }) => {
        reads.push(range)
        const slice = ktx2.subarray(range.start, range.end + 1)
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(slice)
            c.close()
          },
        })
      },
    } as unknown as FileAccess

    const res = await imageAnalyzer.analyze({
      file: { id: 1, name: 'env_bc7.ktx2', ext: 'ktx2', size: ktx2.byteLength } as unknown as FileDoc,
      access,
    })
    expect(reads).toEqual([{ start: 0, end: PRODUCTION_HEADER_MAX_BYTES - 1 }])
    expect(res.thumbnail).toBeUndefined()
    expect(res.tags.sort()).toEqual(['alpha', 'cubemap', 'image', 'ktx2', 'mipmaps', 'power-of-two'])
    expect(res.metadata).toMatchObject({
      width: 256,
      height: 256,
      format: 'ktx2',
      pixelFormat: 'BC7',
      cubemap: true,
      mipmaps: 9,
    })

    const specs = extractFileSpecs({ ext: 'ktx2', size: ktx2.byteLength }, [{ analyzer: 'image', data: res.metadata }])
    expect(specs.pixelFormat).toBe('BC7')
    // 256x256 BC7 = 65536 B base; 9 levels = 65536 + 16384 + 4096 + 1024 + 256 + 64 + 16 + 16 + 16 = 87408 B per face; x6 faces
    expect(specs.estimatedVramBytes).toBe(87408 * 6)
  })

  it('tags animated Aseprite files and classifies ktx2 / psb / ase cleanly', async () => {
    const ase = buildAsepriteHeader({ frames: 4, width: 48, height: 48, colorDepth: 32 })
    const access = { readBytes: async () => ase } as unknown as FileAccess
    const res = await imageAnalyzer.analyze({
      file: { id: 2, name: 'hero_walk.aseprite', ext: 'aseprite' } as unknown as FileDoc,
      access,
    })
    expect(res.tags.sort()).toEqual(['alpha', 'animated', 'aseprite', 'image'])
    expect(res.metadata).toMatchObject({ width: 48, height: 48, frames: 4, format: 'aseprite', colorMode: 'RGBA' })

    expect(classify('tex/brick.ktx2')).toEqual({ class: 'asset', assetType: 'ktx2' })
    expect(classify('art/big_comp.psb')).toEqual({ class: 'asset', assetType: 'psd' })
    expect(classify('sprites/walk.ase')).toEqual({ class: 'asset', assetType: 'aseprite' })
    expect(classesOf('tex/brick.ktx2', 'asset').has('texture')).toBe(true)
    expect(classesOf('sprites/walk.ase', 'asset').has('image')).toBe(true)
  })
})
