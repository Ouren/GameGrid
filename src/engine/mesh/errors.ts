/** The only error the OBJ / MTL / STL / PLY / DAE parsers throw on bad input. */
export type MeshFormat = 'obj' | 'mtl' | 'stl' | 'ply' | 'dae'

export class MeshParseError extends Error {
  readonly format: MeshFormat
  readonly reason: string
  readonly offset?: number

  constructor(format: MeshFormat, reason: string, offset?: number) {
    super(`${format}: ${reason}${offset === undefined ? '' : ` (at offset ${offset})`}`)
    this.name = 'MeshParseError'
    this.format = format
    this.reason = reason
    this.offset = offset
  }
}

export const MESH_LIMITS = {
  /** Longest line any text mesh format may have. */
  lineBytes: 1_000_000,
  /** Most physical lines joined into one by trailing backslashes. */
  continuedLines: 4096,
  /** Most distinct names kept in stored metadata (materials, texture refs, mtllib refs). */
  names: 500,
  /** Most distinct material names tracked for counting; the count saturates there. */
  distinctNames: 100_000,
  /** Most elements and properties a PLY header may declare, and its largest size. */
  plyElements: 64,
  plyProperties: 256,
  plyHeaderBytes: 1024 * 1024,
} as const

export const isSpace = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0d || c === 0x0a || c === 0x0b || c === 0x0c

/** Fast, correctly rounded for the common case; falls back to Number() for exotic spellings. */
export function parseNumber(b: Uint8Array, s: number, e: number): number {
  let i = s
  let neg = false
  if (b[i] === 0x2d) {
    neg = true
    i++
  } else if (b[i] === 0x2b) i++
  let m = 0
  let digits = 0
  let frac = 0
  let seenDot = false
  for (; i < e; i++) {
    const c = b[i]
    if (c >= 0x30 && c <= 0x39) {
      m = m * 10 + (c - 0x30)
      if (++digits > 15) return slow(b, s, e)
      if (seenDot) frac++
    } else if (c === 0x2e && !seenDot) seenDot = true
    else break
  }
  if (digits === 0) return slow(b, s, e)
  let exp = 0
  if (i < e) {
    if (b[i] !== 0x65 && b[i] !== 0x45) return slow(b, s, e)
    i++
    let eneg = false
    if (b[i] === 0x2d) {
      eneg = true
      i++
    } else if (b[i] === 0x2b) i++
    if (i >= e) return slow(b, s, e)
    for (; i < e; i++) {
      const c = b[i]
      if (c < 0x30 || c > 0x39) return slow(b, s, e)
      exp = exp * 10 + (c - 0x30)
      if (exp > 400) return slow(b, s, e)
    }
    if (eneg) exp = -exp
  }
  const scale = exp - frac
  if (scale < -22 || scale > 22) return slow(b, s, e)
  const v = scale < 0 ? m / 10 ** -scale : m * 10 ** scale
  return neg ? -v : v
}

const decoder = new TextDecoder('utf-8')
function slow(b: Uint8Array, s: number, e: number): number {
  return Number(decoder.decode(b.subarray(s, e)))
}

export const decodeText = (b: Uint8Array): string => decoder.decode(b)

/** Calls `fn(start, end)` for each logical line (CR/LF trimmed, backslash continuations joined). */
export function eachLine(bytes: Uint8Array, format: MeshFormat, fn: (line: Uint8Array) => void): void {
  const len = bytes.byteLength
  let pos = 0
  while (pos < len) {
    let end = bytes.indexOf(0x0a, pos)
    if (end < 0) end = len
    let le = end
    if (le > pos && bytes[le - 1] === 0x0d) le--
    if (le - pos > MESH_LIMITS.lineBytes) throw new MeshParseError(format, 'a line is too long', pos)
    let line = bytes.subarray(pos, le)
    pos = end + 1
    // "\" at the end of a line continues it on the next one
    if (line.length && line[line.length - 1] === 0x5c && pos < len) {
      const parts: Uint8Array[] = []
      let total = 0
      while (line.length && line[line.length - 1] === 0x5c) {
        parts.push(line.subarray(0, line.length - 1))
        total += line.length // the piece plus the space that joins it, so empty pieces count too
        if (total > MESH_LIMITS.lineBytes || parts.length > MESH_LIMITS.continuedLines) throw new MeshParseError(format, 'a line is too long', pos)
        if (pos >= len) {
          line = new Uint8Array(0)
          break
        }
        let e2 = bytes.indexOf(0x0a, pos)
        if (e2 < 0) e2 = len
        let l2 = e2
        if (l2 > pos && bytes[l2 - 1] === 0x0d) l2--
        line = bytes.subarray(pos, l2)
        pos = e2 + 1
      }
      parts.push(line)
      total += line.length
      const joined = new Uint8Array(total + parts.length)
      let at = 0
      for (const p of parts) {
        joined.set(p, at)
        at += p.length
        joined[at++] = 0x20
      }
      line = joined.subarray(0, at)
    }
    fn(line)
  }
}
