import { describe, expect, it, vi } from 'vitest'

import { gamemakerAnalyzer } from '@/analysis/gamemaker'
import { readRange as quakeReadRange } from '@/analysis/quakeRead'
import { readRange } from '@/analysis/readRange'
import type { FileDoc } from '@/analysis/types'
import type { FileAccess } from '@/storage/fileAccess'

function makeAccess(chunks: Uint8Array[]) {
  let cancelled = 0
  const openRead = vi.fn(async (_id: string | number, _range?: { start: number; end?: number }) => {
    return new ReadableStream<Uint8Array>({
      start(c) {
        for (const chunk of chunks) c.enqueue(chunk)
        c.close()
      },
      cancel() {
        cancelled++
      },
    })
  })
  return {
    access: { openRead, readBytes: vi.fn() } as unknown as FileAccess,
    openRead,
    get cancelled() {
      return cancelled
    },
  }
}

describe('readRange and quakeRead.readRange safety guards', () => {
  it('returns empty Uint8Array without calling openRead when length <= 0 or non-finite', async () => {
    for (const badLen of [0, -1, -64, Number.NaN, Number.POSITIVE_INFINITY]) {
      const a = makeAccess([new Uint8Array([1, 2, 3])])
      expect(await readRange(a.access, 1, 0, badLen)).toEqual(new Uint8Array(0))
      expect(a.openRead).not.toHaveBeenCalled()

      const b = makeAccess([new Uint8Array([1, 2, 3])])
      expect(await quakeReadRange(b.access, 1, 0, badLen)).toEqual(new Uint8Array(0))
      expect(b.openRead).not.toHaveBeenCalled()
    }
  })

  it('drains bounded streams cleanly without ever calling reader.cancel()', async () => {
    const a = makeAccess([new Uint8Array([10, 20]), new Uint8Array([30, 40, 50])])
    const out = await readRange(a.access, 1, 0, 3)
    expect(out).toEqual(new Uint8Array([10, 20, 30]))
    expect(a.openRead).toHaveBeenCalledWith(1, { start: 0, end: 2 })
    expect(a.cancelled).toBe(0)
  })

  it('gamemakerAnalyzer head sniff drains cleanly without calling reader.cancel()', async () => {
    const a = makeAccess([new Uint8Array(Buffer.from('not json at all'))])
    const file = { id: 1, name: 'grammar.yy', ext: 'yy', relPath: 'grammar.yy' } as unknown as FileDoc
    const res = await gamemakerAnalyzer.analyze({ file, access: a.access })
    expect(res.notApplicable).toBe(true)
    expect(a.openRead).toHaveBeenCalledWith(1, { start: 0, end: 63 })
    expect(a.cancelled).toBe(0)
  })
})
