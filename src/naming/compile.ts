/**
 * The naming pattern language (docs/contracts/naming-and-audits.md §2). Our own parser and matcher:
 * no user regex, no eval, nothing built from user text is ever run. Browser-safe.
 *
 * The matcher is a small state machine run over the name once, keeping every state it could be in
 * (a "Pike VM"). It never backtracks, so its cost is at most (name length) x (pattern size). When
 * several readings fit, the earlier token takes as much as it can.
 *
 * Patterns whose tokens could split a name in more than one sensible way are refused, so that what
 * a token captured is never a surprise.
 */

export const MAX_PATTERN_LENGTH = 256
export const MAX_TOKENS = 40
export const MAX_CHOICES = 40
export const MAX_CHOICE_LENGTH = 40
export const MAX_PADDING = 20

export const WORD_STYLES = ['snake', 'kebab', 'pascal', 'camel', 'lower', 'upper', 'any'] as const
export type WordStyle = (typeof WORD_STYLES)[number]

/** The only error this module throws for a bad pattern. `column` counts from 1. */
export class NamingError extends Error {
  readonly column: number
  constructor(message: string, column = 1) {
    super(message)
    this.name = 'NamingError'
    this.column = column
  }
}

interface TokenBase {
  type: 'token'
  name: string
  optional: boolean
  /** The separator that disappears together with an optional token. */
  sep: string
  column: number
  /** Inside the extension, which matches without regard to case. */
  ext: boolean
}
export type Token = TokenBase &
  ({ kind: 'word'; style: WordStyle } | { kind: 'number'; prefix: string; pad: number; suffix: string } | { kind: 'choice'; choices: string[] })
export interface Literal {
  type: 'literal'
  text: string
  column: number
  /** How many of its last characters belong to the extension. */
  extFrom: number
}
export type Part = Literal | Token

export const SEPARATORS = ['_', '-', '.', ' ']
const isSeparator = (c: string) => SEPARATORS.includes(c)

const isDigit = (c: string) => c >= '0' && c <= '9'
const isLower = (c: string) => c >= 'a' && c <= 'z'
const isUpper = (c: string) => c >= 'A' && c <= 'Z'
const isLetter = (c: string) => isLower(c) || isUpper(c)
const isLowerOrDigit = (c: string) => isLower(c) || isDigit(c)
const isAlnum = (c: string) => isLetter(c) || isDigit(c)

// ------------------------------------------------------------------ parsing

const TOKEN_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/

function parseSpec(spec: string, base: Omit<TokenBase, 'type'>, column: number): Token {
  const token = { type: 'token' as const, ...base }
  if (spec === '') throw new NamingError(`the token "${base.name}" needs a style after the colon`, column)
  if (spec.includes('|')) {
    const choices = spec.split('|')
    if (choices.some((c) => c === '')) throw new NamingError('a choice cannot be empty', column)
    if (choices.length > MAX_CHOICES) throw new NamingError(`a token can offer at most ${MAX_CHOICES} choices`, column)
    if (choices.some((c) => c.length > MAX_CHOICE_LENGTH || /[#{}\\/?]/.test(c))) {
      throw new NamingError(`choices are plain text of at most ${MAX_CHOICE_LENGTH} characters, without # ? / \\ { }`, column)
    }
    return { ...token, kind: 'choice', choices: [...new Set(choices.map((c) => c.normalize('NFC')))] }
  }
  if (spec.includes('#')) {
    const m = /^([^#{}\\/?|]*)(#+)([^#{}\\/?|]*)$/.exec(spec)
    if (!m) throw new NamingError('a number looks like #, ### or text around them, such as LOD#', column)
    const [, prefix, hashes, suffix] = m
    if (hashes.length > MAX_PADDING) throw new NamingError(`a number can be padded to at most ${MAX_PADDING} digits`, column)
    if ([...prefix].some(isDigit) || [...suffix].some(isDigit)) throw new NamingError('the text around # cannot contain digits', column)
    return { ...token, kind: 'number', prefix, pad: hashes.length, suffix }
  }
  if ((WORD_STYLES as readonly string[]).includes(spec)) return { ...token, kind: 'word', style: spec as WordStyle }
  // `{ext:png}` is a choice of one. Anywhere else a lone word is more likely a misspelled style.
  if (base.name === 'ext' && /^[A-Za-z0-9_-]{1,40}$/.test(spec)) return { ...token, kind: 'choice', choices: [spec] }
  throw new NamingError(`unknown style "${spec.slice(0, 20)}": use ${WORD_STYLES.join(', ')}, a number such as ###, or choices such as a|b`, column)
}

export function parsePattern(input: string): Part[] {
  if (typeof input !== 'string' || input === '') throw new NamingError('the pattern is empty')
  if (input.length > MAX_PATTERN_LENGTH) throw new NamingError(`a pattern can have at most ${MAX_PATTERN_LENGTH} characters`, MAX_PATTERN_LENGTH + 1)
  const pattern = input.normalize('NFC')
  const parts: Part[] = []
  const names = new Set<string>()
  let text = ''
  let textColumn = 1
  let tokens = 0
  const flush = () => {
    if (text) parts.push({ type: 'literal', text, column: textColumn, extFrom: 0 })
    text = ''
  }
  const literal = (c: string, column: number) => {
    if (c === '/') throw new NamingError('a pattern describes a file name, so it cannot contain /', column)
    if (!text) textColumn = column
    text += c
  }
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\') {
      const next = pattern[i + 1]
      if (next !== '{' && next !== '}' && next !== '\\') throw new NamingError('only \\{ \\} and \\\\ are escapes', i + 1)
      literal(next, i + 1)
      i++
      continue
    }
    if (c === '}') throw new NamingError('this } has no {; write \\} for a plain brace', i + 1)
    if (c !== '{') {
      literal(c, i + 1)
      continue
    }
    const end = pattern.indexOf('}', i + 1)
    if (end < 0) throw new NamingError('this { is never closed; write \\{ for a plain brace', i + 1)
    const body = pattern.slice(i + 1, end)
    if (body.includes('{')) throw new NamingError('tokens cannot be nested', i + 1)
    const colon = body.indexOf(':')
    if (colon < 0) throw new NamingError('a token looks like {name:style}', i + 1)
    let name = body.slice(0, colon)
    const optional = name.endsWith('?')
    if (optional) name = name.slice(0, -1)
    if (!TOKEN_NAME.test(name)) throw new NamingError('a token name is a letter followed by letters, digits or _', i + 2)
    if (names.has(name)) throw new NamingError(`the token name "${name}" is used twice`, i + 2)
    names.add(name)
    if (++tokens > MAX_TOKENS) throw new NamingError(`a pattern can have at most ${MAX_TOKENS} tokens`, i + 1)
    let sep = ''
    if (optional && text && isSeparator(text[text.length - 1])) {
      sep = text[text.length - 1]
      text = text.slice(0, -1)
    }
    flush()
    parts.push(parseSpec(body.slice(colon + 1), { name, optional, sep, column: i + 1, ext: false }, i + colon + 3))
    i = end
  }
  flush()
  markExtension(parts)
  checkAmbiguity(parts)
  return parts
}

/** Everything from the last '.' written in the pattern onwards is the extension. */
function markExtension(parts: Part[]): void {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.type === 'literal') {
      const dot = p.text.lastIndexOf('.')
      if (dot < 0) continue
      p.extFrom = p.text.length - dot
    } else {
      if (p.sep !== '.') continue
      p.ext = true
    }
    for (const q of parts.slice(i + 1)) {
      if (q.type === 'token') q.ext = true
      else q.extFrom = q.text.length
    }
    return
  }
}

// ------------------------------------------------------------------ ambiguity

/** Characters used to compare what two tokens could take; 'é' stands for every non-ASCII one. */
const PROBES = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).filter((c) => c !== '/'), 'é']
const anyChar = (c: string) => c !== '/'
const wordTest: Record<WordStyle, (c: string) => boolean> = {
  snake: (c) => isLowerOrDigit(c) || c === '_',
  kebab: (c) => isLowerOrDigit(c) || c === '-',
  pascal: isAlnum,
  camel: isAlnum,
  lower: isLowerOrDigit,
  upper: (c) => isUpper(c) || isDigit(c),
  any: anyChar,
}
const wordFirst: Record<WordStyle, (c: string) => boolean> = {
  snake: isLowerOrDigit,
  kebab: isLowerOrDigit,
  pascal: isUpper,
  camel: isLower,
  lower: isLowerOrDigit,
  upper: (c) => isUpper(c) || isDigit(c),
  any: anyChar,
}

const startsWith = (t: Token, c: string): boolean =>
  t.kind === 'word' ? wordFirst[t.style](c) : t.kind === 'number' ? (t.prefix ? t.prefix[0] === c : isDigit(c)) : t.choices.some((x) => x[0] === c)

/** Could `t`, having matched something complete, also go on with `c`? */
function mayContinue(t: Token, c: string): boolean {
  if (t.kind === 'word') return wordTest[t.style](c)
  if (t.kind === 'number') return !t.suffix && isDigit(c)
  return t.choices.some((short) => t.choices.some((long) => long !== short && long.startsWith(short) && long[short.length] === c))
}

function clash(a: Token, between: string, b: Token): boolean {
  if (!between) return PROBES.some((c) => mayContinue(a, c) && startsWith(b, c))
  // With text between them, it takes two free-form words that can both swallow that text.
  if (a.kind !== 'word' || b.kind !== 'word') return false
  const swallows = (t: WordStyle) => [...between].every((c) => wordTest[t](c))
  return swallows(a.style) && swallows(b.style) && PROBES.some((c) => isAlnum(c) && wordTest[a.style](c) && wordFirst[b.style](c))
}

function checkAmbiguity(parts: Part[]): void {
  parts.forEach((a, i) => {
    if (a.type !== 'token') return
    let between = ''
    for (let j = i + 1; j < parts.length; j++) {
      const b = parts[j]
      if (b.type === 'literal') {
        between += b.text
        continue
      }
      const gap = between + b.sep
      if (clash(a, gap, b)) {
        throw new NamingError(
          gap
            ? `{${a.name}} and {${b.name}} can both contain "${gap}", so where one ends is unclear: use a style without it`
            : `{${a.name}} and {${b.name}} can take the same characters, so where one ends is unclear: put a separator between them`,
          b.column,
        )
      }
      if (!b.optional) return // anything further is separated by a token that is always there
    }
  })
}

// ------------------------------------------------------------------ program

/** Loosenings used to explain a failure and to build a suggestion. All off = the real pattern. */
export interface Relax {
  /** Ignore letter case everywhere. */
  case?: boolean
  /** Any separator, or a run of them, where the pattern has one; words may contain them. */
  separators?: boolean
  /** Numbers need only one digit. */
  padding?: boolean
  /** A choice may be any word. */
  choice?: boolean
}

type Test = (c: string) => boolean
type Inst = { op: 'char'; test: Test } | { op: 'split'; a: number; b: number } | { op: 'jump'; to: number } | { op: 'save'; slot: number } | { op: 'match' }

function build(parts: Part[], relax: Relax): Inst[] {
  const prog: Inst[] = []
  const emit = (i: Inst) => prog.push(i) - 1
  const char = (test: Test, ci: boolean) =>
    void emit({ op: 'char', test: ci ? (c) => test(c) || test(c.toLowerCase()) || test(c.toUpperCase()) : test })
  const exact = (ch: string, ci: boolean) =>
    char(ci ? (c) => c === ch || c === ch.toLowerCase() || c === ch.toUpperCase() : (c) => c === ch, ci)
  /** `body` one or more times, preferring more. */
  const plus = (body: () => void) => {
    const start = prog.length
    body()
    const split = { op: 'split' as const, a: start, b: 0 }
    emit(split)
    split.b = prog.length
  }
  /** `body` if it fits, preferring to take it. */
  const maybe = (body: () => void) => {
    const split = { op: 'split' as const, a: prog.length + 1, b: 0 }
    emit(split)
    body()
    split.b = prog.length
  }
  /** `body` any number of times, preferring more. */
  const star = (body: () => void) => {
    const split = { op: 'split' as const, a: prog.length + 1, b: 0 }
    const start = emit(split)
    body()
    emit({ op: 'jump', to: start })
    split.b = prog.length
  }

  const text = (value: string, extFrom: number, ci: boolean) => {
    const chars = [...value]
    chars.forEach((ch, i) => {
      const inExt = i >= chars.length - extFrom
      // The dot that starts the extension stays a dot.
      if (relax.separators && isSeparator(ch) && !(inExt && ch === '.')) plus(() => char(isSeparator, false))
      else exact(ch, ci || inExt)
    })
  }

  const word = (style: WordStyle, ci: boolean) => {
    if (relax.separators && style !== 'any') {
      char(isAlnum, false)
      star(() => char((c) => isAlnum(c) || (isSeparator(c) && c !== '.'), false))
      return
    }
    if (style === 'snake' || style === 'kebab') {
      const joiner = style === 'snake' ? '_' : '-'
      const runOf = () => plus(() => char(isLowerOrDigit, ci))
      runOf()
      star(() => {
        exact(joiner, false)
        runOf()
      })
      return
    }
    char(wordFirst[style], ci)
    star(() => char(wordTest[style], ci))
  }

  const token = (t: Token) => {
    const ci = !!relax.case || t.ext
    if (t.kind === 'word') return word(t.style, ci)
    if (t.kind === 'number') {
      text(t.prefix, 0, ci)
      for (let i = 0; i < (relax.padding ? 1 : t.pad); i++) char(isDigit, false)
      star(() => char(isDigit, false))
      text(t.suffix, 0, ci)
      return
    }
    if (relax.choice && !t.ext) return plus(() => char((c) => c !== '/' && !isSeparator(c), false))
    // Longest first, so that "AO" is preferred over "A".
    const choices = [...t.choices].sort((a, b) => b.length - a.length)
    const jumps: { op: 'jump'; to: number }[] = []
    choices.forEach((choice, i) => {
      const split = i < choices.length - 1 ? { op: 'split' as const, a: prog.length + 1, b: 0 } : null
      if (split) emit(split)
      for (const ch of choice) exact(ch, ci)
      if (split) {
        const jump = { op: 'jump' as const, to: 0 }
        emit(jump)
        jumps.push(jump)
        split.b = prog.length
      }
    })
    for (const j of jumps) j.to = prog.length
  }

  parts.forEach((part, index) => {
    if (part.type === 'literal') return text(part.text, part.extFrom, !!relax.case)
    const body = () => {
      if (part.sep) text(part.sep, part.ext && part.sep === '.' ? 1 : 0, false)
      emit({ op: 'save', slot: index * 2 })
      token(part)
      emit({ op: 'save', slot: index * 2 + 1 })
    }
    if (part.optional) maybe(body)
    else body()
  })
  emit({ op: 'match' })
  return prog
}

interface Thread {
  pc: number
  saved: number[]
}

/** Runs the program over the whole name. Returns the saved positions of the preferred match. */
function run(prog: Inst[], chars: string[], slots: number): number[] | null {
  const seen = new Int32Array(prog.length).fill(-1)
  // Follows every free step from `pc`, in order of preference; each state is entered once per position.
  const add = (list: Thread[], pc: number, saved: number[], at: number) => {
    const stack: Thread[] = [{ pc, saved }]
    while (stack.length) {
      const t = stack.pop()!
      if (seen[t.pc] === at) continue
      seen[t.pc] = at
      const inst = prog[t.pc]
      if (inst.op === 'jump') stack.push({ pc: inst.to, saved: t.saved })
      else if (inst.op === 'split') stack.push({ pc: inst.b, saved: t.saved }, { pc: inst.a, saved: t.saved })
      else if (inst.op === 'save') {
        const copy = t.saved.slice()
        copy[inst.slot] = at
        stack.push({ pc: t.pc + 1, saved: copy })
      } else list.push(t)
    }
  }
  let current: Thread[] = []
  add(current, 0, new Array<number>(slots).fill(-1), 0)
  for (let at = 0; at < chars.length && current.length; at++) {
    const next: Thread[] = []
    for (const t of current) {
      const inst = prog[t.pc]
      if (inst.op === 'char' && inst.test(chars[at])) add(next, t.pc + 1, t.saved, at + 1)
    }
    current = next
  }
  return current.find((t) => prog[t.pc].op === 'match')?.saved ?? null
}

/** Longer names than any file system allows are not matched. */
const MAX_NAME_CHARS = 1024

export interface CompiledPattern {
  pattern: string
  parts: Part[]
  /** What each token captured, by token name (absent optional tokens are left out), or null. */
  match(name: string): Record<string, string> | null
  /** The same under loosened rules. */
  matchRelaxed(name: string, relax: Relax): Record<string, string> | null
  /**
   * For tests only: matchRelaxed (match, with no `relax`), also counting the matcher's steps, one for
   * each instruction it reads. The count is the same on every machine, so tests can show that the
   * work grows linearly with the name without timing it. Much slower than match.
   */
  matchWithStats(name: string, relax?: Relax): { result: Record<string, string> | null; steps: number }
}

/** The program, counting each instruction read from it, so that the matcher needs no counter of its own. */
function countingReads(prog: Inst[], onRead: () => void): Inst[] {
  return new Proxy(prog, {
    get(target, prop) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) onRead()
      return Reflect.get(target, prop) as unknown
    },
  })
}

/** Throws NamingError (and nothing else) for a pattern that cannot be used. */
export function compilePattern(pattern: string): CompiledPattern {
  const parts = parsePattern(pattern)
  const programs = new Map<string, Inst[]>()
  const programFor = (relax: Relax) => {
    const key = `${+!!relax.case}${+!!relax.separators}${+!!relax.padding}${+!!relax.choice}`
    let prog = programs.get(key)
    if (!prog) programs.set(key, (prog = build(parts, relax)))
    return prog
  }
  const matchOn = (prog: Inst[], name: string) => {
    const chars = [...name.normalize('NFC')]
    const saved = run(prog, chars, parts.length * 2)
    if (!saved) return null
    // No prototype: a token may be called "constructor" or "toString", and an absent one must
    // read as undefined, not as what every object inherits.
    const out = Object.create(null) as Record<string, string>
    parts.forEach((p, i) => {
      if (p.type === 'token' && saved[i * 2] >= 0 && saved[i * 2 + 1] >= 0) out[p.name] = chars.slice(saved[i * 2], saved[i * 2 + 1]).join('')
    })
    return out
  }
  const matchRelaxed = (name: string, relax: Relax) => (name.length > MAX_NAME_CHARS ? null : matchOn(programFor(relax), name))
  const matchWithStats = (name: string, relax: Relax = {}) => {
    let steps = 0
    const result = name.length > MAX_NAME_CHARS ? null : matchOn(countingReads(programFor(relax), () => steps++), name)
    return { result, steps }
  }
  return { pattern, parts, match: (name) => matchRelaxed(name, {}), matchRelaxed, matchWithStats }
}
