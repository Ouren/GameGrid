import { describe, expect, it } from 'vitest'

import { MAX_USDZ_ENTRIES, MAX_USDZ_UNCOMPRESSED_BYTES, validateUsdForPreview } from '@/engine/usd/guard'

function makeFakeUsdz(
  entries: { name: string; uncompSize: number; compSize?: number; method?: number; flags?: number }[],
): Uint8Array {
  const enc = new TextEncoder()
  const localParts: Uint8Array[] = []
  const cdParts: Uint8Array[] = []
  let localOffset = 0

  for (const e of entries) {
    const nameBytes = enc.encode(e.name)
    const compSize = e.compSize ?? e.uncompSize
    const method = e.method ?? 0
    const flags = e.flags ?? 0
    const localBodyLen = compSize <= 1024 ? compSize : 0
    const local = new Uint8Array(30 + nameBytes.length + localBodyLen)
    const ldv = new DataView(local.buffer)
    ldv.setUint32(0, 0x04034b50, true)
    ldv.setUint16(6, flags, true)
    ldv.setUint16(8, method, true)
    ldv.setUint32(18, compSize, true)
    ldv.setUint32(22, e.uncompSize, true)
    ldv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    localParts.push(local)

    const cd = new Uint8Array(46 + nameBytes.length)
    const cdv = new DataView(cd.buffer)
    cdv.setUint32(0, 0x02014b50, true)
    cdv.setUint16(8, flags, true)
    cdv.setUint16(10, method, true)
    cdv.setUint32(20, compSize, true)
    cdv.setUint32(24, e.uncompSize, true)
    cdv.setUint16(28, nameBytes.length, true)
    cdv.setUint32(42, localOffset, true)
    cd.set(nameBytes, 46)
    cdParts.push(cd)

    localOffset += local.length
  }

  const cdSize = cdParts.reduce((n, p) => n + p.length, 0)
  const eocd = new Uint8Array(22)
  const edv = new DataView(eocd.buffer)
  edv.setUint32(0, 0x06054b50, true)
  edv.setUint16(8, entries.length, true)
  edv.setUint16(10, entries.length, true)
  edv.setUint32(12, cdSize, true)
  edv.setUint32(16, localOffset, true)

  const total = localOffset + cdSize + eocd.length
  const out = new Uint8Array(total)
  let off = 0
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, off)
    off += p.length
  }
  return out
}

describe('OpenUSD preview guard', () => {
  it('accepts valid USDA, USDC, and USDZ headers', () => {
    expect(validateUsdForPreview(new TextEncoder().encode('#usda 1.0\n()\n'))).toEqual({ format: 'usda' })
    expect(validateUsdForPreview(new TextEncoder().encode('PXR-USDC\x00\x00\x00\x00'))).toEqual({ format: 'usdc' })
    const usdz = makeFakeUsdz([{ name: 'scene.usda', uncompSize: 1024 }])
    expect(validateUsdForPreview(usdz)).toEqual({ format: 'usdz', entryCount: 1, uncompressedBytes: 1024 })
  })

  it('rejects USDZ ZIP bombs exceeding uncompressed cap', () => {
    const bomb = makeFakeUsdz([{ name: 'scene.usda', uncompSize: MAX_USDZ_UNCOMPRESSED_BYTES + 1 }])
    expect(() => validateUsdForPreview(bomb)).toThrow(/128 MiB/i)
  })

  it('rejects USDZ archives with too many entries', () => {
    const entries = Array.from({ length: MAX_USDZ_ENTRIES + 1 }, (_, i) => ({ name: `f${i}.png`, uncompSize: 1 }))
    expect(() => validateUsdForPreview(makeFakeUsdz(entries))).toThrow(/entry cap/i)
  })

  it('rejects USDZ entries containing path traversal or absolute paths', () => {
    expect(() => validateUsdForPreview(makeFakeUsdz([{ name: '../evil.usda', uncompSize: 10 }]))).toThrow(/traversal/i)
    expect(() => validateUsdForPreview(makeFakeUsdz([{ name: '/abs.usda', uncompSize: 10 }]))).toThrow(/absolute/i)
  })

  it('rejects non-USD garbage input', () => {
    expect(() => validateUsdForPreview(new TextEncoder().encode('not a usd file'))).toThrow(/header/i)
  })

  it('rejects DEFLATE entries, data descriptors (flag 0x08), and mismatched STORE sizes', () => {
    expect(() => validateUsdForPreview(makeFakeUsdz([{ name: 'scene.usdc', uncompSize: 16, compSize: 16, method: 8 }]))).toThrow(/STORE/i)
    expect(() => validateUsdForPreview(makeFakeUsdz([{ name: 'scene.usdc', uncompSize: 0, compSize: 0, flags: 0x08 }]))).toThrow(/data descriptors/i)
    expect(() => validateUsdForPreview(makeFakeUsdz([{ name: 'scene.usdc', uncompSize: 100, compSize: 10 }]))).toThrow(/do not match/i)
  })
})
