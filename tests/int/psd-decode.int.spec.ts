import { describe, expect, it } from 'vitest'

import { imageAnalyzer } from '@/analysis/image'
import type { FileDoc } from '@/analysis/types'
import { decodePsdComposite, readPsdLayers } from '@/engine/image/psd'
import { formatFactsBlock } from '@/model/facts'
import type { FileAccess } from '@/storage/fileAccess'

function buildPsd(opts: {
  version?: 1 | 2
  width: number
  height: number
  channels: number
  depth?: number
  colorMode: number
  compression: 0 | 1 | 2
  planes?: Uint8Array[]
  palette?: Uint8Array
  layers?: { name: string; visible: boolean; opacity: number }[]
  mergedAlpha?: boolean
}): Uint8Array {
  const version = opts.version ?? 1
  const depth = opts.depth ?? 8
  const lenSize = version === 2 ? 8 : 4

  const header = new Uint8Array(26)
  const hdv = new DataView(header.buffer)
  header.set([0x38, 0x42, 0x50, 0x53]) // '8BPS'
  hdv.setUint16(4, version, false)
  hdv.setUint16(12, opts.channels, false)
  hdv.setUint32(14, opts.height, false)
  hdv.setUint32(18, opts.width, false)
  hdv.setUint16(22, depth, false)
  hdv.setUint16(24, opts.colorMode, false)

  const colorModeData = opts.palette ?? new Uint8Array(0)
  const cmdBlock = new Uint8Array(4 + colorModeData.length)
  new DataView(cmdBlock.buffer).setUint32(0, colorModeData.length, false)
  cmdBlock.set(colorModeData, 4)

  const imgResBlock = new Uint8Array(4)

  let layerSectionBody = new Uint8Array(0)
  if (opts.layers && opts.layers.length > 0) {
    const records: Uint8Array[] = []
    for (const l of opts.layers) {
      const nameBytes = new TextEncoder().encode(l.name)
      const paddedNameLen = 1 + nameBytes.length
      const extraMask = 4 // maskLen = 0
      const extraRange = 4 // rangeLen = 0
      const extraLen = extraMask + extraRange + paddedNameLen
      const rec = new Uint8Array(18 + 16 + extraLen)
      const rdv = new DataView(rec.buffer)
      rdv.setInt32(0, 0, false)
      rdv.setInt32(4, 0, false)
      rdv.setInt32(8, opts.height, false)
      rdv.setInt32(12, opts.width, false)
      rdv.setUint16(16, 0, false) // 0 channels
      rec.set([0x38, 0x42, 0x49, 0x4d], 18) // '8BIM'
      rec.set([0x6e, 0x6f, 0x72, 0x6d], 22) // 'norm'
      rec[26] = l.opacity
      rec[28] = l.visible ? 0 : 0x02 // bit 1 = hidden
      rdv.setUint32(30, extraLen, false)
      rdv.setUint32(34, 0, false) // maskLen
      rdv.setUint32(38, 0, false) // rangeLen
      rec[42] = nameBytes.length
      rec.set(nameBytes, 43)
      records.push(rec)
    }
    const recsSize = records.reduce((s, r) => s + r.length, 0)
    const layerInfoLen = 2 + recsSize
    layerSectionBody = new Uint8Array(lenSize + layerInfoLen)
    const ldv = new DataView(layerSectionBody.buffer)
    if (version === 2) ldv.setBigUint64(0, BigInt(layerInfoLen), false)
    else ldv.setUint32(0, layerInfoLen, false)
    const rawCount = opts.mergedAlpha ? -opts.layers.length : opts.layers.length
    ldv.setInt16(lenSize, rawCount, false)
    let p = lenSize + 2
    for (const r of records) {
      layerSectionBody.set(r, p)
      p += r.length
    }
  }
  const layerBlock = new Uint8Array(lenSize + layerSectionBody.length)
  const lbDv = new DataView(layerBlock.buffer)
  if (version === 2) lbDv.setBigUint64(0, BigInt(layerSectionBody.length), false)
  else lbDv.setUint32(0, layerSectionBody.length, false)
  layerBlock.set(layerSectionBody, lenSize)

  let imgData = new Uint8Array(0)
  if (opts.planes) {
    if (opts.compression === 0) {
      const total = 2 + opts.planes.reduce((s, pl) => s + pl.length, 0)
      imgData = new Uint8Array(total)
      new DataView(imgData.buffer).setUint16(0, 0, false)
      let p = 2
      for (const pl of opts.planes) {
        imgData.set(pl, p)
        p += pl.length
      }
    } else if (opts.compression === 1) {
      // PackBits literal run per row
      const rowCounts: number[] = []
      const encodedRows: Uint8Array[] = []
      const rowLen = Math.ceil(opts.planes[0]!.length / opts.height)
      for (const pl of opts.planes) {
        for (let r = 0; r < opts.height; r++) {
          const row = pl.subarray(r * rowLen, (r + 1) * rowLen)
          const enc = new Uint8Array(1 + row.length)
          enc[0] = row.length - 1
          enc.set(row, 1)
          rowCounts.push(enc.length)
          encodedRows.push(enc)
        }
      }
      const countBytes = version === 2 ? 4 : 2
      const headerLen = 2 + rowCounts.length * countBytes
      const bodyLen = encodedRows.reduce((s, r) => s + r.length, 0)
      imgData = new Uint8Array(headerLen + bodyLen)
      const dv = new DataView(imgData.buffer)
      dv.setUint16(0, 1, false)
      rowCounts.forEach((c, i) => {
        if (version === 2) dv.setUint32(2 + i * 4, c, false)
        else dv.setUint16(2 + i * 2, c, false)
      })
      let p = headerLen
      for (const r of encodedRows) {
        imgData.set(r, p)
        p += r.length
      }
    } else {
      imgData = new Uint8Array(2)
      new DataView(imgData.buffer).setUint16(0, opts.compression, false)
    }
  }

  const parts = [header, cmdBlock, imgResBlock, layerBlock, imgData]
  const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0))
  let p = 0
  for (const x of parts) {
    out.set(x, p)
    p += x.length
  }
  return out
}

describe('PSD / PSB composite decoder', () => {
  it('decodes raw RGB PSD v1 with layers and visibility', () => {
    const psd = buildPsd({
      version: 1,
      width: 2,
      height: 1,
      channels: 3,
      colorMode: 3,
      compression: 0,
      planes: [
        new Uint8Array([255, 0]),
        new Uint8Array([128, 255]),
        new Uint8Array([0, 64]),
      ],
      layers: [
        { name: 'Background', visible: true, opacity: 255 },
        { name: 'Notes', visible: false, opacity: 128 },
      ],
    })
    const res = decodePsdComposite(psd)
    expect(res).not.toBeNull()
    expect(res!.width).toBe(2)
    expect(res!.height).toBe(1)
    expect(Array.from(res!.data)).toEqual([255, 128, 0, 255, 0, 255, 64, 255])
    expect(res!.layers.map((l) => [l.name, l.visible])).toEqual([
      ['Background', true],
      ['Notes', false],
    ])
    expect(readPsdLayers(psd)).toHaveLength(2)
  })

  it('decodes PackBits RLE PSB v2 RGBA with alpha', () => {
    const psb = buildPsd({
      version: 2,
      width: 2,
      height: 2,
      channels: 4,
      colorMode: 3,
      compression: 1,
      mergedAlpha: true,
      planes: [
        new Uint8Array([10, 20, 30, 40]),
        new Uint8Array([50, 60, 70, 80]),
        new Uint8Array([90, 100, 110, 120]),
        new Uint8Array([255, 128, 255, 0]),
      ],
    })
    const res = decodePsdComposite(psb)
    expect(res).not.toBeNull()
    expect(res!.hasAlpha).toBe(true)
    expect(Array.from(res!.data.subarray(0, 8))).toEqual([10, 50, 90, 255, 20, 60, 100, 128])
  })

  it('decodes Bitmap, Grayscale, Indexed, and CMYK modes', () => {
    const bmp = buildPsd({ width: 2, height: 1, channels: 1, depth: 1, colorMode: 0, compression: 0, planes: [new Uint8Array([0b10000000])] })
    expect(Array.from(decodePsdComposite(bmp)!.data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255])

    const gray = buildPsd({ width: 2, height: 1, channels: 1, colorMode: 1, compression: 0, planes: [new Uint8Array([80, 200])] })
    expect(Array.from(decodePsdComposite(gray)!.data)).toEqual([80, 80, 80, 255, 200, 200, 200, 255])

    const palette = new Uint8Array(768)
    palette[1] = 250
    palette[256 + 1] = 100
    palette[512 + 1] = 50
    const indexed = buildPsd({ width: 1, height: 1, channels: 1, colorMode: 2, compression: 0, palette, planes: [new Uint8Array([1])] })
    expect(Array.from(decodePsdComposite(indexed)!.data)).toEqual([250, 100, 50, 255])

    const cmyk = buildPsd({
      width: 1,
      height: 1,
      channels: 4,
      colorMode: 4,
      compression: 0,
      planes: [new Uint8Array([255]), new Uint8Array([128]), new Uint8Array([0]), new Uint8Array([255])],
    })
    expect(Array.from(decodePsdComposite(cmyk)!.data)).toEqual([255, 128, 0, 255])
  })

  it('returns null for unsupported ZIP compression, invalid depth/mode pairs, or truncated Section 5', () => {
    const zipPsd = buildPsd({ width: 2, height: 2, channels: 3, colorMode: 3, compression: 2, planes: [] })
    expect(decodePsdComposite(zipPsd)).toBeNull()
    const badRgb1Bit = buildPsd({ width: 2, height: 2, channels: 3, depth: 1, colorMode: 3, compression: 0, planes: [new Uint8Array(1)] })
    expect(decodePsdComposite(badRgb1Bit)).toBeNull()
    const badBitmap8Bit = buildPsd({ width: 2, height: 2, channels: 1, depth: 8, colorMode: 0, compression: 0, planes: [new Uint8Array(4)] })
    expect(decodePsdComposite(badBitmap8Bit)).toBeNull()
    const headerOnly = buildPsd({ width: 2, height: 2, channels: 3, colorMode: 3, compression: 0 })
    expect(decodePsdComposite(headerOnly)).toBeNull()
  })

  it('emits thumbnail and psd-facts via imageAnalyzer', async () => {
    const psd = buildPsd({
      width: 2,
      height: 2,
      channels: 3,
      colorMode: 3,
      compression: 0,
      planes: [
        new Uint8Array([255, 0, 255, 0]),
        new Uint8Array([0, 255, 0, 255]),
        new Uint8Array([0, 0, 255, 255]),
      ],
      layers: [{ name: 'Diffuse', visible: true, opacity: 255 }],
    })
    const result = await imageAnalyzer.analyze({
      file: { id: 1, ext: 'psd', size: psd.length, relPath: 'ui/icon.psd', name: 'icon.psd' } as unknown as FileDoc,
      access: { readBytes: async () => psd } as unknown as FileAccess,
    })
    expect(result.thumbnail).toBeInstanceOf(Uint8Array)
    expect(result.thumbnail!.byteLength).toBeGreaterThan(0)
    expect(result.metadata.compositeDecoded).toBe(true)
    const facts = formatFactsBlock('image', result.metadata)
    expect(facts?.testId).toBe('psd-facts')
    expect(facts?.list?.items).toEqual(['Diffuse'])
  })
})
