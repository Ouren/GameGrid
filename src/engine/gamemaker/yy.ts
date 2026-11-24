/**
 * Tolerant JSON reader for GameMaker .yy/.yyp. Accepts trailing commas in arrays and objects;
 * rejects comments, NaN/Infinity, single quotes and anything after the value. Recursion is bounded
 * by LIMITS.depth and the item count by LIMITS.sections. Contract: docs/contracts/step-6-engine.md §3.
 */
import { EngineParseError } from '../errors'
import { assertTextWithinLimits, LIMITS } from '../limits'

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const SIMPLE_ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }

class Reader {
  i = 0
  items = 0
  readonly s: string
  constructor(s: string) {
    this.s = s
  }

  fail(msg: string): never {
    throw new EngineParseError('gamemaker', msg, this.i)
  }

  ws(): void {
    const s = this.s
    for (;;) {
      const c = s.charCodeAt(this.i)
      if (c === 32 || c === 9 || c === 10 || c === 13) this.i++
      else return
    }
  }

  string(): string {
    const s = this.s
    this.i++
    let out = ''
    for (;;) {
      if (this.i >= s.length) this.fail('unterminated string')
      const c = s[this.i]
      if (c === '"') {
        this.i++
        return out
      }
      if (s.charCodeAt(this.i) < 0x20) this.fail('control character in string')
      if (c === '\\') {
        const n = s[this.i + 1]
        if (n === undefined) this.fail('unterminated string')
        if (Object.hasOwn(SIMPLE_ESCAPES, n)) out += SIMPLE_ESCAPES[n]
        else if (n === 'u') {
          const hex = s.slice(this.i + 2, this.i + 6)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('bad \\u escape')
          out += String.fromCharCode(parseInt(hex, 16))
          this.i += 4
        } else this.fail('bad escape')
        this.i += 2
      } else {
        out += c
        this.i++
      }
    }
  }

  value(depth: number): unknown {
    if (depth > LIMITS.depth) this.fail('nesting is too deep')
    if (++this.items > LIMITS.sections) this.fail('too many items')
    this.ws()
    const s = this.s
    const c = s[this.i]
    if (c === undefined) this.fail('unexpected end of file')
    if (c === '{') {
      this.i++
      const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>
      for (;;) {
        this.ws()
        if (s[this.i] === '}') {
          this.i++
          return obj
        }
        if (s[this.i] !== '"') this.fail('expected a string key')
        const k = this.string()
        this.ws()
        if (s[this.i] !== ':') this.fail('expected ":"')
        this.i++
        obj[k] = this.value(depth + 1)
        this.ws()
        if (s[this.i] === ',') this.i++
        else if (s[this.i] !== '}') this.fail('expected "," or "}"')
      }
    }
    if (c === '[') {
      this.i++
      const arr: unknown[] = []
      for (;;) {
        this.ws()
        if (s[this.i] === ']') {
          this.i++
          return arr
        }
        arr.push(this.value(depth + 1))
        this.ws()
        if (s[this.i] === ',') this.i++
        else if (s[this.i] !== ']') this.fail('expected "," or "]"')
      }
    }
    if (c === '"') return this.string()
    if (s.startsWith('true', this.i)) {
      this.i += 4
      return true
    }
    if (s.startsWith('false', this.i)) {
      this.i += 5
      return false
    }
    if (s.startsWith('null', this.i)) {
      this.i += 4
      return null
    }
    NUMBER.lastIndex = this.i
    const m = NUMBER.exec(s)
    if (!m) this.fail(`unexpected character ${JSON.stringify(c)}`)
    this.i += m[0].length
    const n = Number(m[0])
    if (!Number.isFinite(n)) this.fail('number is out of range')
    return n
  }
}

/** Parses tolerant JSON. Throws EngineParseError and nothing else. */
export function parseYy(input: string): unknown {
  try {
    const src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
    assertTextWithinLimits('gamemaker', src, false) // the JSON reader is linear, so long lines are harmless
    const r = new Reader(src)
    const v = r.value(0)
    r.ws()
    if (r.i < src.length) r.fail('unexpected content after the value')
    return v
  } catch (e) {
    if (e instanceof EngineParseError) throw e
    throw new EngineParseError('gamemaker', 'could not be parsed')
  }
}
