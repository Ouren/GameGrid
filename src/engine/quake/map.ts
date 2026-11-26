/**
 * The `.map` parser (docs/engines/quake.md §1.1, §6). A hand-written scanner over the raw bytes:
 * linear time, no recursion, and every bad input throws `EngineParseError`. Each string is decoded on
 * its own, so one non-UTF-8 string does not change how the others read. Error offsets are byte
 * offsets, and error reasons never quote the file.
 */
import { EngineParseError } from '../errors'
import { QUAKE_LIMITS, TEXTURE_OVERFLOW_NAME } from './limits'
import { decodeRawText, hasBom } from './text'
import {
  FACE_STANDARD,
  FACE_VALVE,
  TEXTURING,
  TEXTURING_STRIDE,
  type MapDialect,
  type QuakeEntity,
  type QuakeMap,
  type QuakeWarning,
  type WarningKind,
} from './types'

const QUOTE = 0x22
const OPEN_PAREN = 0x28
const CLOSE_PAREN = 0x29
const PLUS = 0x2b
const MINUS = 0x2d
const DOT = 0x2e
const SLASH = 0x2f
const OPEN_BRACKET = 0x5b
const BACKSLASH = 0x5c
const CLOSE_BRACKET = 0x5d
const OPEN_BRACE = 0x7b
const CLOSE_BRACE = 0x7d
const NEWLINE = 0x0a

const POINT_NUMBERS = 9

const HEADER_KEYS = [
  ['Game:', 'game'],
  ['Format:', 'format'],
] as const

/** Powers of ten that a double holds exactly. */
const POW10 = [
  1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20,
  1e21, 1e22,
]
/** A whole number of this many digits is exact in a double. */
const EXACT_DIGITS = 15

function fail(reason: string, offset?: number): never {
  throw new EngineParseError('quake', reason, offset)
}

function isDigit(byte: number): boolean {
  return byte >= 0x30 && byte <= 0x39
}

/** True if the ASCII `word` is at `at`. With `anyCase`, `word` must be lower-case letters. */
function matches(b: Uint8Array, at: number, word: string, anyCase = false): boolean {
  for (let i = 0; i < word.length; i++) {
    const byte = b[at + i]
    if (byte === undefined || (anyCase ? byte | 0x20 : byte) !== word.charCodeAt(i)) return false
  }
  return true
}

/** The first position from `from` that is neither whitespace nor part of a `//` comment. No effects. */
function afterBlank(b: Uint8Array, from: number): number {
  let i = from
  for (;;) {
    while (i < b.length && b[i]! <= 0x20) i++
    if (b[i] !== SLASH || b[i + 1] !== SLASH) return i
    while (i < b.length && b[i] !== NEWLINE) i++
  }
}

/** Whether a byte (undefined at the end) may come after a string used in one place. */
type Follows = (next: number | undefined) => boolean

const afterKey: Follows = (next) => next === QUOTE
const afterValue: Follows = (next) => next === QUOTE || next === OPEN_BRACE || next === CLOSE_BRACE
const afterTextureName: Follows = (next) =>
  next !== undefined && (isDigit(next) || next === MINUS || next === PLUS || next === DOT || next === OPEN_BRACKET)

/** Bytes that end a number or the first word of a block. Past the end counts too. */
function isDelimiter(byte: number | undefined): boolean {
  return (
    byte === undefined ||
    byte <= 0x20 ||
    byte === OPEN_PAREN ||
    byte === CLOSE_PAREN ||
    byte === OPEN_BRACKET ||
    byte === CLOSE_BRACKET ||
    byte === OPEN_BRACE ||
    byte === CLOSE_BRACE ||
    byte === QUOTE
  )
}

class Warnings {
  private readonly byKind = new Map<WarningKind, QuakeWarning>()

  constructor(private readonly bytes: Uint8Array) {}

  add(kind: WarningKind, offset: number): void {
    let warning = this.byKind.get(kind)
    if (!warning) {
      warning = { kind, count: 0, lines: [] }
      this.byKind.set(kind, warning)
    }
    warning.count++
    if (warning.lines.length < QUAKE_LIMITS.warningExamples) warning.lines.push(this.lineAt(offset))
  }

  list(): QuakeWarning[] {
    return [...this.byKind.values()]
  }

  /** The last position asked about and its line, so that each ask counts only the bytes between. */
  private markOffset = 0
  private markLine = 1

  /** Only the few kept examples ever ask, nearly always moving forward through the file. */
  private lineAt(offset: number): number {
    const from = Math.min(this.markOffset, offset)
    const to = Math.max(this.markOffset, offset)
    let newlines = 0
    for (let at = this.bytes.indexOf(NEWLINE, from); at !== -1 && at < to; at = this.bytes.indexOf(NEWLINE, at + 1)) newlines++
    this.markLine += offset >= this.markOffset ? newlines : -newlines
    this.markOffset = offset
    return this.markLine
  }
}

class Scanner {
  pos: number
  readonly header: QuakeMap['header'] = {}
  /** Header comments only count before the first entity. */
  inHeader = true

  constructor(
    readonly bytes: Uint8Array,
    readonly warnings: Warnings,
  ) {
    this.pos = hasBom(bytes) ? 3 : 0
  }

  /** The next byte after whitespace and comments, or -1 at the end. */
  peek(): number {
    const b = this.bytes
    for (;;) {
      while (this.pos < b.length && b[this.pos]! <= 0x20) this.pos++
      if (this.pos >= b.length) return -1
      if (b[this.pos] !== SLASH || b[this.pos + 1] !== SLASH) return b[this.pos]!
      this.comment()
    }
  }

  /** Consumes the comment at `pos`, up to its line break. */
  comment(): void {
    const start = this.pos
    const newline = this.bytes.indexOf(NEWLINE, start)
    const end = newline === -1 ? this.bytes.length : newline
    this.pos = end
    const b = this.bytes
    if (b[start + 2] === 0x54 && b[start + 3] === 0x58 && (b[start + 4] === 0x31 || b[start + 4] === 0x32)) {
      this.warnings.add('quark-texture-positioning', start)
    }
    if (this.inHeader) this.headerComment(start + 2, end)
  }

  /**
   * A file can hold millions of comments, so one is decoded only if it starts with a header key that
   * is still unset, and only near the start of the file.
   */
  private headerComment(start: number, end: number): void {
    if (start > QUAKE_LIMITS.sniffBytes) return
    const b = this.bytes
    const limit = Math.min(end, start + QUAKE_LIMITS.tokenChars)
    let at = start
    while (at < limit && (b[at] === 0x20 || (b[at]! >= 0x09 && b[at]! <= 0x0d))) at++
    for (const [prefix, key] of HEADER_KEYS) {
      if (this.header[key] !== undefined || !matches(b, at, prefix)) continue
      const value = decodeRawText(b.subarray(at + prefix.length, limit)).trim()
      if (value !== '') this.header[key] = value
    }
  }

  expect(byte: number, reason: string): void {
    const next = this.peek()
    if (next !== byte) fail(next === -1 ? 'unexpected end of file' : reason, this.pos)
    this.pos++
  }

  private decode(start: number, end: number, maxChars: number, reason: string): string {
    // No string has fewer than one character for every three bytes.
    if (end - start > maxChars * 3) fail(reason, start)
    const text = decodeRawText(this.bytes.subarray(start, end))
    if (text.length > maxChars) fail(reason, start)
    return text
  }

  /**
   * The quoted string whose opening quote is at `pos`, with its characters kept raw. A quote after an
   * odd run of backslashes does not end it. A value ending in a lone backslash would then run past its
   * quote, so the first such quote at the end of a line (or before `//`) is remembered. It closes the
   * string only if the strict rule fails: no closing quote, one that `follows` rejects, or too long.
   *
   * Linear: the strict scan stops at the first quote without a backslash before it, and no later
   * string opens at a quote that has one.
   */
  quoted(maxChars: number, tooLong: string, follows: Follows): string {
    const b = this.bytes
    const open = this.pos
    // No string has fewer than one character for every three bytes.
    const last = Math.min(b.length - 1, open + 1 + maxChars * 3)
    let recovery = -1
    let backslashes = 0
    for (let i = open + 1; i <= last; i++) {
      const byte = b[i]!
      if (byte === QUOTE) {
        if (backslashes % 2 === 0) {
          if (recovery !== -1 && !follows(b[afterBlank(b, i + 1)])) break
          const text = decodeRawText(b.subarray(open + 1, i))
          if (text.length <= maxChars) {
            this.pos = i + 1
            return text
          }
          if (recovery === -1) fail(tooLong, open + 1)
          break
        }
        if (recovery === -1) {
          let j = i + 1
          while (j < b.length && b[j] !== NEWLINE && b[j]! <= 0x20) j++
          if (j >= b.length || b[j] === NEWLINE || (b[j] === SLASH && b[j + 1] === SLASH)) recovery = i
        }
      }
      backslashes = byte === BACKSLASH ? backslashes + 1 : 0
    }
    if (recovery === -1) return fail(last < b.length - 1 ? tooLong : 'unterminated string', open)
    this.warnings.add('unterminated-quote-recovered', recovery)
    this.pos = recovery + 1
    return this.decode(open + 1, recovery, maxChars, tooLong)
  }

  /** A texture name: the next whitespace-delimited word, or a quoted string. */
  textureName(): string {
    const first = this.peek()
    if (first === -1) fail('unexpected end of file', this.pos)
    const start = this.pos
    if (first === QUOTE) {
      const name = this.quoted(QUAKE_LIMITS.tokenChars, 'texture name is too long', afterTextureName)
      if (name === '') fail('empty texture name', start)
      return name
    }
    const b = this.bytes
    while (this.pos < b.length && b[this.pos]! > 0x20) this.pos++
    return this.decode(start, this.pos, QUAKE_LIMITS.tokenChars, 'texture name is too long')
  }

  /** The first word inside a brush block. */
  word(): string {
    const start = this.pos
    while (!isDelimiter(this.bytes[this.pos])) this.pos++
    return this.decode(start, this.pos, QUAKE_LIMITS.tokenChars, 'word is too long')
  }

  number(): number {
    if (this.peek() === -1) fail('unexpected end of file', this.pos)
    const b = this.bytes
    const start = this.pos
    let i = start
    const negative = b[i] === MINUS
    if (negative || b[i] === PLUS) i++

    let mantissa = 0
    let digits = 0
    let fraction = 0
    let sawDot = false
    for (; i < b.length; i++) {
      const byte = b[i]!
      if (isDigit(byte)) {
        mantissa = mantissa * 10 + (byte - 0x30)
        digits++
        if (sawDot) fraction++
      } else if (byte === DOT && !sawDot) {
        sawDot = true
      } else {
        break
      }
    }
    if (digits === 0) {
      const special = sawDot ? undefined : this.nonFinite(i, negative)
      if (special === undefined) fail('expected a number', start)
      return special
    }

    let exponent = 0
    if (b[i] === 0x65 || b[i] === 0x45) {
      i++
      const down = b[i] === MINUS
      if (down || b[i] === PLUS) i++
      const first = i
      for (; i < b.length && isDigit(b[i]!); i++) exponent = Math.min(exponent * 10 + (b[i]! - 0x30), 100_000)
      if (i === first) fail('expected a number', start)
      if (down) exponent = -exponent
    }
    if (!isDelimiter(b[i]) && !(b[i] === SLASH && b[i + 1] === SLASH)) fail('expected a number', start)
    if (i - start > QUAKE_LIMITS.tokenChars) fail('word is too long', start)
    this.pos = i

    // With an exact mantissa and an exact power of ten, one operation rounds correctly.
    const scale = exponent - fraction
    if (digits <= EXACT_DIGITS && scale >= -22 && scale <= 22) {
      const magnitude = scale < 0 ? mantissa / POW10[-scale]! : mantissa * POW10[scale]!
      return negative ? -magnitude : magnitude
    }
    return Number(decodeRawText(b.subarray(start, i)))
  }

  /**
   * `nan`, `nan(ind)`, `inf` or `infinity` in any case, with the sign already read. They are kept as
   * numbers so that geometry can skip one brush or face (§6) instead of the whole file being refused.
   */
  private nonFinite(at: number, negative: boolean): number | undefined {
    const b = this.bytes
    let value: number
    let end: number
    if (matches(b, at, 'nan', true)) {
      value = NaN
      end = at + 3
      if (b[end] === OPEN_PAREN && matches(b, end + 1, 'ind', true) && b[end + 4] === CLOSE_PAREN) end += 5
    } else if (matches(b, at, 'inf', true)) {
      value = negative ? -Infinity : Infinity
      end = at + (matches(b, at + 3, 'inity', true) ? 8 : 3)
    } else {
      return undefined
    }
    if (!isDelimiter(b[end]) && !(b[end] === SLASH && b[end + 1] === SLASH)) return undefined
    this.pos = end
    return value
  }

  /**
   * Skips a `brushDef` or patch block. The brush's own `{` is already consumed, and `pos` is just
   * after the block word. Only braces that stand alone are counted, because shader names may contain
   * braces. The block word and a counted brace separate tokens as whitespace does, and so does a
   * following `//`.
   */
  skipBlock(): void {
    const b = this.bytes
    let depth = 1
    /** Where the block word or the last counted brace ended. */
    let boundary = this.pos
    while (this.pos < b.length) {
      const at = this.pos
      const byte = b[at]!
      const spaceBefore = at === boundary || b[at - 1]! <= 0x20
      if (byte === SLASH && b[at + 1] === SLASH && spaceBefore) {
        this.comment()
        continue
      }
      this.pos++
      if ((byte !== OPEN_BRACE && byte !== CLOSE_BRACE) || !spaceBefore) continue
      if (at + 1 < b.length && b[at + 1]! > 0x20 && !(b[at + 1] === SLASH && b[at + 2] === SLASH)) continue
      boundary = this.pos
      depth += byte === OPEN_BRACE ? 1 : -1
      if (depth === 0) return
    }
    fail('unterminated brush block', b.length)
  }
}

type Growable = Float64Array | Uint32Array | Uint8Array

/** `array`, or a copy at least twice as long that can hold `needed` values. */
function grow<T extends Growable>(array: T, needed: number): T {
  if (needed <= array.length) return array
  let length = array.length * 2
  while (length < needed) length *= 2
  const bigger = new (array.constructor as new (length: number) => T)(length)
  bigger.set(array)
  return bigger
}

/** The faces of the brush being read. They are kept only if the whole brush is. */
interface PendingBrush {
  count: number
  names: string[]
  offsets: number[]
  points: Float64Array
  texturing: Float64Array
  kinds: Uint8Array
  trailing: Uint8Array
}

function newPendingBrush(): PendingBrush {
  const size = QUAKE_LIMITS.facesPerBrush
  return {
    count: 0,
    names: new Array<string>(size),
    offsets: new Array<number>(size),
    points: new Float64Array(size * POINT_NUMBERS),
    texturing: new Float64Array(size * TEXTURING_STRIDE),
    kinds: new Uint8Array(size),
    trailing: new Uint8Array(size),
  }
}

class MapBuilder {
  readonly entities: QuakeEntity[] = []
  readonly textureNames: string[] = []
  private readonly textureIndex = new Map<string, number>()
  pairCount = 0
  brushCount = 0
  faceCount = 0
  patchCount = 0
  primitiveCount = 0
  private standardFaces = false
  private valveFaces = false
  private brushFaceStart = new Uint32Array(64)
  private brushEntity = new Uint32Array(64)
  private facePoints = new Float64Array(64 * POINT_NUMBERS)
  private faceTexture = new Uint32Array(64)
  private faceKind = new Uint8Array(64)
  private faceTexturing = new Float64Array(64 * TEXTURING_STRIDE)
  private faceTrailing = new Uint8Array(64)

  constructor(private readonly warnings: Warnings) {}

  private texture(name: string, offset: number): number {
    const known = this.textureIndex.get(name)
    if (known !== undefined) return known
    let added = name
    if (this.textureNames.length >= QUAKE_LIMITS.textureNames) {
      this.warnings.add('texture-names-truncated', offset)
      const overflow = this.textureIndex.get(TEXTURE_OVERFLOW_NAME)
      if (overflow !== undefined) return overflow
      added = TEXTURE_OVERFLOW_NAME
    }
    const index = this.textureNames.push(added) - 1
    this.textureIndex.set(added, index)
    return index
  }

  addBrush(brush: PendingBrush, entity: number, offset: number): void {
    if (this.brushCount >= QUAKE_LIMITS.brushes) fail('too many brushes', offset)
    if (this.faceCount + brush.count > QUAKE_LIMITS.faces) fail('too many faces', offset)
    const first = this.faceCount
    const end = first + brush.count

    this.brushFaceStart = grow(this.brushFaceStart, this.brushCount + 2)
    this.brushEntity = grow(this.brushEntity, this.brushCount + 1)
    this.brushEntity[this.brushCount] = entity
    this.brushCount++
    this.brushFaceStart[this.brushCount] = end

    this.facePoints = grow(this.facePoints, end * POINT_NUMBERS)
    this.faceTexture = grow(this.faceTexture, end)
    this.faceKind = grow(this.faceKind, end)
    this.faceTexturing = grow(this.faceTexturing, end * TEXTURING_STRIDE)
    this.faceTrailing = grow(this.faceTrailing, end)

    this.facePoints.set(brush.points.subarray(0, brush.count * POINT_NUMBERS), first * POINT_NUMBERS)
    this.faceTexturing.set(brush.texturing.subarray(0, brush.count * TEXTURING_STRIDE), first * TEXTURING_STRIDE)
    this.faceKind.set(brush.kinds.subarray(0, brush.count), first)
    this.faceTrailing.set(brush.trailing.subarray(0, brush.count), first)
    for (let i = 0; i < brush.count; i++) {
      this.faceTexture[first + i] = this.texture(brush.names[i]!, brush.offsets[i]!)
      if (brush.kinds[i] === FACE_VALVE) this.valveFaces = true
      else this.standardFaces = true
    }
    this.faceCount = end
  }

  private dialect(): MapDialect {
    if (this.valveFaces) return this.standardFaces ? 'mixed' : 'valve220'
    return this.standardFaces ? 'standard' : 'none'
  }

  finish(header: QuakeMap['header']): QuakeMap {
    // `slice` copies, so no result keeps a larger buffer alive.
    return {
      header,
      dialect: this.dialect(),
      entities: this.entities,
      brushCount: this.brushCount,
      faceCount: this.faceCount,
      brushFaceStart: this.brushFaceStart.slice(0, this.brushCount + 1),
      brushEntity: this.brushEntity.slice(0, this.brushCount),
      facePoints: this.facePoints.slice(0, this.faceCount * POINT_NUMBERS),
      faceTexture: this.faceTexture.slice(0, this.faceCount),
      faceKind: this.faceKind.slice(0, this.faceCount),
      faceTexturing: this.faceTexturing.slice(0, this.faceCount * TEXTURING_STRIDE),
      faceTrailing: this.faceTrailing.slice(0, this.faceCount),
      textureNames: this.textureNames,
      patchCount: this.patchCount,
      primitiveCount: this.primitiveCount,
      warnings: this.warnings.list(),
    }
  }
}

/** Reads one face line, starting at its first `(`, into slot `slot` of the pending brush. */
function readFace(scanner: Scanner, brush: PendingBrush, slot: number): void {
  scanner.peek()
  brush.offsets[slot] = scanner.pos
  let at = slot * POINT_NUMBERS
  for (let point = 0; point < 3; point++) {
    scanner.expect(OPEN_PAREN, 'expected (')
    for (let axis = 0; axis < 3; axis++) brush.points[at++] = scanner.number()
    scanner.expect(CLOSE_PAREN, 'expected )')
  }
  brush.names[slot] = scanner.textureName()

  const base = slot * TEXTURING_STRIDE
  const out = brush.texturing
  out.fill(0, base, base + TEXTURING_STRIDE)
  if (scanner.peek() === OPEN_BRACKET) {
    brush.kinds[slot] = FACE_VALVE
    for (const [axis, shift] of [
      [TEXTURING.uAxis, TEXTURING.uOffset],
      [TEXTURING.vAxis, TEXTURING.vOffset],
    ] as const) {
      scanner.expect(OPEN_BRACKET, 'expected [')
      for (let i = 0; i < 3; i++) out[base + axis + i] = scanner.number()
      out[base + shift] = scanner.number()
      scanner.expect(CLOSE_BRACKET, 'expected ]')
    }
  } else {
    brush.kinds[slot] = FACE_STANDARD
    out[base + TEXTURING.uOffset] = scanner.number()
    out[base + TEXTURING.vOffset] = scanner.number()
  }
  out[base + TEXTURING.rotation] = scanner.number()
  out[base + TEXTURING.xScale] = scanner.number()
  out[base + TEXTURING.yScale] = scanner.number()

  let trailing = 0
  for (;;) {
    const next = scanner.peek()
    if (next === OPEN_PAREN || next === CLOSE_BRACE) break
    scanner.number()
    if (++trailing > QUAKE_LIMITS.trailingNumbers) fail('too many numbers after a face', scanner.pos)
  }
  brush.trailing[slot] = trailing
}

/** Reads one `{ ... }` inside an entity. The scanner is at its `{`. */
function readBrush(scanner: Scanner, builder: MapBuilder, pending: PendingBrush, entityIndex: number): void {
  const entity = builder.entities[entityIndex]!
  const start = scanner.pos
  scanner.pos++
  const first = scanner.peek()
  if (first === CLOSE_BRACE) {
    scanner.pos++
    scanner.warnings.add('brush-empty', start)
    entity.droppedBrushCount++
    return
  }
  if (first === -1) fail('unterminated brush', start)
  if (first !== OPEN_PAREN) {
    const word = scanner.word()
    if (word === 'patchDef2' || word === 'patchDef3') {
      entity.patchCount++
      builder.patchCount++
    } else if (word === 'brushDef' || word === 'brushDef3') {
      entity.primitiveCount++
      builder.primitiveCount++
    } else {
      fail('unknown content in a brush', start)
    }
    scanner.skipBlock()
    return
  }

  pending.count = 0
  let tooMany = false
  for (;;) {
    const next = scanner.peek()
    if (next === CLOSE_BRACE) break
    if (next !== OPEN_PAREN) fail(next === -1 ? 'unterminated brush' : 'expected a face or }', scanner.pos)
    if (pending.count >= QUAKE_LIMITS.facesPerBrush) {
      // The rest of the brush is still checked, in a slot that is reused.
      tooMany = true
      readFace(scanner, pending, 0)
    } else {
      readFace(scanner, pending, pending.count)
      pending.count++
    }
  }
  scanner.pos++

  if (tooMany) {
    scanner.warnings.add('brush-too-many-faces', start)
    entity.droppedBrushCount++
    return
  }
  builder.addBrush(pending, entityIndex, start)
  entity.brushCount++
}

/** Reads one entity. The scanner is at its `{`. */
function readEntity(scanner: Scanner, builder: MapBuilder, pending: PendingBrush): void {
  const start = scanner.pos
  if (builder.entities.length >= QUAKE_LIMITS.entities) fail('too many entities', start)
  scanner.pos++
  const entity: QuakeEntity = {
    properties: new Map(),
    brushStart: builder.brushCount,
    brushCount: 0,
    droppedBrushCount: 0,
    patchCount: 0,
    primitiveCount: 0,
  }
  const index = builder.entities.push(entity) - 1
  let pairs = 0
  for (;;) {
    const next = scanner.peek()
    if (next === CLOSE_BRACE) {
      scanner.pos++
      return
    }
    if (next === OPEN_BRACE) {
      readBrush(scanner, builder, pending, index)
    } else if (next === QUOTE) {
      const keyStart = scanner.pos
      if (++pairs > QUAKE_LIMITS.keysPerEntity) fail('too many keys in an entity', keyStart)
      if (++builder.pairCount > QUAKE_LIMITS.totalPairs) fail('too many keys in the map', keyStart)
      const key = scanner.quoted(QUAKE_LIMITS.tokenChars, 'key is too long', afterKey)
      if (scanner.peek() !== QUOTE) fail('expected a quoted value', scanner.pos)
      const value = scanner.quoted(QUAKE_LIMITS.valueChars, 'value is too long', afterValue)
      if (entity.properties.has(key)) scanner.warnings.add('duplicate-key', keyStart)
      entity.properties.set(key, value)
    } else {
      fail(next === -1 ? 'unterminated entity' : 'unexpected content in an entity', scanner.pos)
    }
  }
}

export function parseMap(bytes: Uint8Array): QuakeMap {
  if (bytes.length > QUAKE_LIMITS.mapBytes) fail('map is too large')
  const warnings = new Warnings(bytes)
  const scanner = new Scanner(bytes, warnings)
  const builder = new MapBuilder(warnings)
  const pending = newPendingBrush()
  for (;;) {
    const next = scanner.peek()
    if (next === -1) break
    if (next !== OPEN_BRACE) fail('expected an entity', scanner.pos)
    scanner.inHeader = false
    readEntity(scanner, builder, pending)
  }
  return builder.finish(scanner.header)
}
