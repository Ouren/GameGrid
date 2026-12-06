// The MP4 / MOV / M4A box reader (ISO base media file format), shared by the video and audio analyzers.
// Untrusted input: every read is bounds-checked and the element count is capped. Each caller passes its
// own error type, so a broken file fails with VideoParseError or AudioParseError and nothing else.
import type { ReadRange } from './readRange'

export type Fail = (why: string) => Error
export type Budget = { left: number }

export interface Box {
  type: string
  body: Uint8Array
}

export const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

const MAX_TOP_BOXES = 64

/** The byte and box helpers, throwing the caller's error. */
export function isoBmff(fail: Fail) {
  function spend(b: Budget): void {
    if (--b.left < 0) throw fail('too many elements')
  }
  function need(b: Uint8Array, offset: number, length: number): void {
    if (offset < 0 || offset + length > b.length) throw fail('truncated')
  }
  const u16 = (b: Uint8Array, o: number) => (need(b, o, 2), view(b).getUint16(o))
  const u32 = (b: Uint8Array, o: number) => (need(b, o, 4), view(b).getUint32(o))
  const u64 = (b: Uint8Array, o: number) => u32(b, o) * 2 ** 32 + u32(b, o + 4)

  function ascii(b: Uint8Array, o: number, n: number): string {
    need(b, o, n)
    let s = ''
    for (let i = o; i < o + n; i++) s += b[i]! >= 0x20 && b[i]! < 0x7f ? String.fromCharCode(b[i]!) : '?'
    return s
  }

  function boxHeader(b: Uint8Array, o: number, available: number): { type: string; header: number; size: number } {
    let size = u32(b, o)
    const type = ascii(b, o + 4, 4)
    let header = 8
    if (size === 1) {
      size = u64(b, o + 8)
      header = 16
    } else if (size === 0) size = available // runs to the end of its parent
    if (!Number.isSafeInteger(size) || size < header) throw fail(`bad size for box ${type}`)
    return { type, header, size }
  }

  /** One level of the tree. The parsers name each level, so depth is fixed by the code. */
  function children(b: Uint8Array, budget: Budget): Box[] {
    const out: Box[] = []
    let o = 0
    while (o + 8 <= b.length) {
      spend(budget)
      const h = boxHeader(b, o, b.length - o)
      if (o + h.size > b.length) throw fail(`box ${h.type} overruns its parent`)
      out.push({ type: h.type, body: b.subarray(o + h.header, o + h.size) })
      o += h.size
    }
    return out
  }

  const find = (boxes: Box[], type: string): Uint8Array | undefined => boxes.find((x) => x.type === type)?.body

  /** mvhd and mdhd share the layout up to the duration. Timescale 0 becomes undefined so callers never divide by zero. */
  function timing(b: Uint8Array): { timescale: number | undefined; duration: number | undefined } {
    need(b, 0, 4)
    const v1 = b[0] === 1
    const rawScale = u32(b, v1 ? 20 : 12)
    const timescale = rawScale > 0 ? rawScale : undefined
    const raw = v1 ? u64(b, 24) : u32(b, 16)
    const unknown = v1 ? raw >= 2 ** 63 : raw === 0xffffffff
    return { timescale, duration: unknown ? undefined : raw }
  }

  /**
   * Walks the top-level boxes (headers only) to `moov`, wherever it is in the file, and returns its body
   * and the `ftyp` major brand. A `moov` past the head is read only up to `moovMax` bytes.
   */
  async function findMoov(head: Uint8Array, fileSize: number, read: ReadRange, moovMax: number): Promise<{ moov: Uint8Array; brand: string }> {
    let offset = 0
    let brand = ''
    for (let i = 0; i < MAX_TOP_BOXES && offset + 8 <= fileSize; i++) {
      const want = Math.min(16, fileSize - offset)
      const hb = offset + want <= head.length ? head.subarray(offset, offset + want) : await read(offset, want)
      const h = boxHeader(hb, 0, fileSize - offset)
      if (h.type === 'ftyp' && offset + 12 <= head.length) brand = ascii(head, offset + 8, 4)
      if (h.type === 'moov') {
        if (offset + h.size > fileSize) throw fail('moov is truncated')
        const length = h.size - h.header
        let body: Uint8Array
        if (offset + h.size <= head.length) body = head.subarray(offset + h.header, offset + h.size)
        else {
          if (length > moovMax) throw fail('moov is too large')
          body = await read(offset + h.header, length)
          if (body.length < length) throw fail('moov is truncated')
        }
        return { moov: body, brand }
      }
      offset += h.size
    }
    throw fail('no moov box')
  }

  return { spend, need, u16, u32, u64, ascii, boxHeader, children, find, timing, findMoov }
}
