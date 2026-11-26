/**
 * Is a file named `.map` really a Quake-family map? (docs/engines/quake.md §1.0). The extension is
 * shared with source maps and linker maps, so only a bounded head is read. Linear time, never throws.
 */
import { QUAKE_LIMITS } from './limits'
import { hasBom } from './text'

const QUOTE = 0x22
const OPEN_PAREN = 0x28
const CLOSE_PAREN = 0x29
const SLASH = 0x2f
const COLON = 0x3a
const BACKSLASH = 0x5c
const OPEN_BRACE = 0x7b
const CLOSE_BRACE = 0x7d
const NEWLINE = 0x0a

export type MapSniff = 'quake-map' | 'doom3-map' | 'not-map'

/** Space, tab, line breaks and the other bytes up to 0x20. False past the end. */
function isSpace(byte: number | undefined): boolean {
  return byte !== undefined && byte <= 0x20
}

/** The next position that is neither whitespace nor part of a `//` comment. */
function skipBlank(b: Uint8Array, from: number): number {
  let i = from
  for (;;) {
    while (isSpace(b[i])) i++
    if (b[i] !== SLASH || b[i + 1] !== SLASH) return i
    while (i < b.length && b[i] !== NEWLINE) i++
  }
}

/**
 * The position after the string that opens at `from`, or -1 if the head ends first. Same quoting
 * rule as the parser: a quote after an odd run of backslashes closes only if the strict rule fails,
 * and then only at the end of its line or before `//`. `follows` judges the next byte after a strict
 * close (undefined: the end of the head). A head that ends before a strict close is left to the
 * caller, because the rest of the file is unknown.
 */
function skipString(b: Uint8Array, from: number, follows: (next: number | undefined) => boolean): number {
  let recovery = -1
  let backslashes = 0
  for (let i = from + 1; i < b.length; i++) {
    const byte = b[i]!
    if (byte === QUOTE) {
      if (backslashes % 2 === 0) {
        return recovery === -1 || follows(b[skipBlank(b, i + 1)]) ? i + 1 : recovery + 1
      }
      if (recovery === -1) {
        let j = i + 1
        while (j < b.length && b[j] !== NEWLINE && isSpace(b[j])) j++
        if (j >= b.length || b[j] === NEWLINE || (b[j] === SLASH && b[j + 1] === SLASH)) recovery = i
      }
    }
    backslashes = byte === BACKSLASH ? backslashes + 1 : 0
  }
  return -1
}

/** A colon is let through so that the caller can reject the file as JSON. */
const afterKey = (next: number | undefined): boolean => next === undefined || next === QUOTE || next === COLON
const afterValue = (next: number | undefined): boolean =>
  next === undefined || next === QUOTE || next === OPEN_BRACE || next === CLOSE_BRACE || next === COLON

/** True if `word` is at `at` and is followed by whitespace or the end. */
function isWordAt(b: Uint8Array, at: number, word: string): boolean {
  for (let i = 0; i < word.length; i++) {
    if (b[at + i] !== word.charCodeAt(i)) return false
  }
  const after = b[at + word.length]
  return after === undefined || isSpace(after)
}

function contains(b: Uint8Array, text: string): boolean {
  // The needle starts with a quote that occurs nowhere else in it except at its end, so restarting
  // at each quote stays linear.
  for (let at = b.indexOf(QUOTE); at !== -1; at = b.indexOf(QUOTE, at + 1)) {
    let i = 1
    while (i < text.length && b[at + i] === text.charCodeAt(i)) i++
    if (i === text.length) return true
  }
  return false
}

function isNumberByte(byte: number): boolean {
  // Digits, `+`, `-`, `.`, `e`, `E`.
  return (byte >= 0x30 && byte <= 0x39) || byte === 0x2b || byte === 0x2d || byte === 0x2e || byte === 0x65 || byte === 0x45
}

/** Three `( x y z )` groups and then something more, starting at `from`. */
function isFaceAt(b: Uint8Array, from: number): boolean {
  let i = from
  const spaces = (): void => {
    while (isSpace(b[i])) i++
  }
  for (let point = 0; point < 3; point++) {
    spaces()
    if (b[i] !== OPEN_PAREN) return false
    i++
    for (let axis = 0; axis < 3; axis++) {
      spaces()
      let digit = false
      while (i < b.length && isNumberByte(b[i]!)) {
        if (b[i]! >= 0x30 && b[i]! <= 0x39) digit = true
        i++
      }
      if (!digit) return false
    }
    spaces()
    if (b[i] !== CLOSE_PAREN) return false
    i++
  }
  spaces()
  return i < b.length
}

function hasFace(b: Uint8Array): boolean {
  // One attempt crosses at most two later `(`, so each byte is visited a bounded number of times.
  for (let at = b.indexOf(OPEN_PAREN); at !== -1; at = b.indexOf(OPEN_PAREN, at + 1)) {
    if (isFaceAt(b, at)) return true
  }
  return false
}

/** Looks only at the first `QUAKE_LIMITS.sniffBytes` bytes. */
export function sniffMap(head: Uint8Array): MapSniff {
  const b = head.subarray(0, QUAKE_LIMITS.sniffBytes)
  let i = skipBlank(b, hasBom(b) ? 3 : 0)
  if (isWordAt(b, i, 'Version')) {
    return isWordAt(b, skipBlank(b, i + 'Version'.length), '2') ? 'doom3-map' : 'not-map'
  }
  if (b[i] !== OPEN_BRACE) return 'not-map'
  i = skipBlank(b, i + 1)
  if (b[i] !== OPEN_BRACE) {
    if (b[i] !== QUOTE) return 'not-map'
    // Quoted pairs up to the first brace, or to where the head cuts them off.
    while (b[i] === QUOTE) {
      const keyEnd = skipString(b, i, afterKey)
      if (keyEnd === -1) {
        i = b.length
        break
      }
      i = skipBlank(b, keyEnd)
      // A JSON source map.
      if (b[i] === COLON) return 'not-map'
      if (i >= b.length) break
      if (b[i] !== QUOTE) return 'not-map'
      const valueEnd = skipString(b, i, afterValue)
      if (valueEnd === -1) {
        i = b.length
        break
      }
      i = skipBlank(b, valueEnd)
      if (b[i] === COLON) return 'not-map'
    }
    // `{` opens a brush, `}` closes the entity.
    if (i < b.length && b[i] !== OPEN_BRACE && b[i] !== CLOSE_BRACE) return 'not-map'
  }
  return contains(b, '"classname"') || hasFace(b) ? 'quake-map' : 'not-map'
}
