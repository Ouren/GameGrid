/**
 * Naming gate, fuzz part (docs/contracts/naming-and-audits.md, Gate): seeded random patterns and names against our own
 * compiler and matcher. Every case must finish within 50 ms; compiling may throw only NamingError (with a column), and
 * matching, evaluating and schema parsing must not throw at all. The matcher must be linear in the name's length, shown by
 * doubling it and counting the matcher's steps (timing ratios only under GG_PERF=1: a shared runner cannot prove them).
 * Deterministic: case i uses a PRNG seeded with BASE_SEED + i; set FUZZ_SEED to explore elsewhere.
 */
import { describe, expect, it } from 'vitest'

import { compilePattern, MAX_PATTERN_LENGTH, MAX_TOKENS, NamingError, type CompiledPattern, type Relax } from '@/naming/compile'
import { evaluateName } from '@/naming/evaluate'
import { parseNamingSchema, type NamingSchema } from '@/naming/schema'
import { rebuildName } from '@/naming/suggest'

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 20261125)
const CASES = 1500
const TIME_LIMIT_MS = 50
/** Shared CI runners are slower than developer machines. */
const SLACK = process.env.CI ? 2.5 : 1
const LIMIT = TIME_LIMIT_MS * SLACK

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rng = () => number
const int = (r: Rng, n: number) => Math.floor(r() * n)
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[int(r, xs.length)]!
const many = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make)

const STYLES = ['snake', 'kebab', 'pascal', 'camel', 'lower', 'upper', 'any']
const SEPS = ['_', '-', '.', ' ', '__', '_v', '']
const WORDS = ['T', 'SM', 'LOD', 'tex', 'a', 'aa', 'Rock', 'v', '1', 'é', 'é', '😀']
const NOISE = ['{', '}', '\\', '\\{', '\\}', '\\\\', ':', '|', '?', '#', '/', '*', '(', ')', '[', ']', '+', '.', '^', '$', '\u0000', '\n', '\ud800', ' ', 'é', '😀', 'a', 'A', '0']

function token(r: Rng, i: number): string {
  const name = r() < 0.05 ? pick(r, ['', '1x', 'a b', 'ext', 'x'.repeat(40), '__proto__', 'constructor']) : r() < 0.1 ? 'ext' : `t${i}`
  const optional = r() < 0.25 ? '?' : ''
  const roll = r()
  const spec =
    roll < 0.5
      ? pick(r, STYLES)
      : roll < 0.7
        ? `${pick(r, ['', 'LOD', 'v', 'x_'])}${'#'.repeat(1 + int(r, r() < 0.05 ? 25 : 4))}${pick(r, ['', '', 'k', 'px'])}`
        : roll < 0.92
          ? many(2 + int(r, r() < 0.05 ? 45 : 4), () => pick(r, ['D', 'N', 'R', 'M', 'AO', 'png', 'tga', 'a', 'aa', 'aaa', 'é', ''])).join('|')
          : pick(r, ['', 'bogus', 'PASCAL', '##a##', 'a||b', 'a{b}', '#1'])
  return `{${name}${optional}:${spec}}`
}

/** Mostly well-formed patterns (so matching is exercised), some with random damage, some pure noise. */
function randomPattern(r: Rng): string {
  if (r() < 0.12) return many(int(r, 60), () => pick(r, NOISE)).join('')
  let out = r() < 0.5 ? pick(r, WORDS) + pick(r, SEPS) : ''
  const n = 1 + int(r, r() < 0.06 ? MAX_TOKENS + 5 : 5)
  for (let i = 0; i < n; i++) {
    out += token(r, i)
    if (i < n - 1) out += r() < 0.85 ? pick(r, SEPS) : pick(r, WORDS)
  }
  if (r() < 0.5) out += pick(r, ['.png', '.{ext:png|tga}', '.{ext:png}', '.FBX'])
  if (r() < 0.2) {
    const at = int(r, out.length + 1)
    out = out.slice(0, at) + pick(r, NOISE) + out.slice(at + int(r, 3))
  }
  if (r() < 0.02) out += 'a'.repeat(MAX_PATTERN_LENGTH)
  return out
}

const NAME_BITS = ['T', 'Rock', 'rock', 'ROCK', 'a', 'aa', 'AO', 'D', 'LOD', '0', '01', '001', '_', '__', '-', '.', ' ', '.png', '.PNG', '.tga', 'v', 'é', 'é', '😀', '/', '\u0000', '\ud800', '{', '#']
const randomName = (r: Rng): string => {
  if (r() < 0.03) return pick(r, NAME_BITS).repeat(int(r, 1200)) // long and repetitive, past the 1024 cap too
  return many(int(r, 14), () => pick(r, NAME_BITS)).join('')
}

const SAMPLE: Record<string, string[]> = {
  snake: ['rock', 'old_rock', 'a1'],
  kebab: ['rock', 'old-rock', 'a1'],
  pascal: ['Rock', 'OldRock', 'A1'],
  camel: ['rock', 'oldRock', 'a1'],
  lower: ['rock', 'a1'],
  upper: ['ROCK', 'A1'],
  any: ['Rock', 'x y', 'é'],
}

/** A name built from the pattern's own parts: it usually matches, so matching and suggestions get real exercise. */
function conforming(r: Rng, compiled: CompiledPattern): string {
  return compiled.parts
    .map((p) => {
      if (p.type === 'literal') return p.text
      if (p.optional && r() < 0.5) return ''
      if (p.kind === 'word') return p.sep + pick(r, SAMPLE[p.style]!)
      if (p.kind === 'choice') return p.sep + pick(r, p.choices)
      return p.sep + p.prefix + String(1 + int(r, 99)).padStart(p.pad, '0') + p.suffix
    })
    .join('')
}

/** One of the mechanical mistakes the suggester is meant to repair (or sometimes cannot). */
function spoil(r: Rng, name: string): string {
  const k = int(r, 6)
  if (k === 0) return name.toLowerCase()
  if (k === 1) return name.toUpperCase()
  if (k === 2) return name.replaceAll('_', pick(r, [' ', '-', '__']))
  if (k === 3) return name.replace(/0+(?=\d)/, '')
  if (k === 4) return name.replace(/\.[^.]*$/, (e) => e.toUpperCase())
  const at = int(r, name.length + 1)
  return name.slice(0, at) + pick(r, NAME_BITS) + name.slice(at)
}

const RELAXES: Relax[] = [{}, { case: true }, { separators: true }, { padding: true }, { choice: true }, { case: true, separators: true, padding: true, choice: true }]

/** Time of one run of `fn`. A slow reading is measured once more, so a stray garbage-collection pause is not a failure. */
function timed(fn: () => void): number {
  const once = () => {
    const t0 = performance.now()
    fn()
    return performance.now() - t0
  }
  const first = once()
  return first <= LIMIT ? first : once()
}

const schemaFor = (pattern: string) =>
  parseNamingSchema({ schema: 1, rules: [{ id: 'r', scope: { folders: ['**'], classes: [], extensions: [] }, pattern, chars: 'ascii-safe', maxLength: 64, severity: 'warning' }] })

/** Everything one case does: compile, match under every loosening, rebuild, then parse a schema and evaluate. */
function runCase(pattern: string, names: string[], where: string) {
  const failures: string[] = []
  const stats = { compiled: 0, refused: 0, matched: 0, evaluated: 0, suggested: 0 }
  const threw = (what: string, e: unknown) => failures.push(`${where}: ${what} threw ${(e as Error)?.name}: ${(e as Error)?.message?.slice(0, 100)}`)
  let compiled: CompiledPattern | null = null
  try {
    compiled = compilePattern(pattern)
    stats.compiled++
  } catch (e) {
    stats.refused++
    if (!(e instanceof NamingError)) threw('compile', e)
    else if (!Number.isInteger(e.column) || e.column < 1 || !e.message) failures.push(`${where}: NamingError without a usable column or message`)
  }
  if (!compiled) return { failures, stats }
  for (const name of names) {
    try {
      for (const relax of RELAXES) {
        const got = compiled.matchRelaxed(name, relax)
        if (!got) continue
        stats.matched++
        // Whatever a token captured is a piece of the name.
        for (const v of Object.values(got)) if (!name.normalize('NFC').includes(v)) failures.push(`${where}: captured ${JSON.stringify(v)} is not in ${JSON.stringify(name)}`)
      }
      if (JSON.stringify(compiled.match(name)) !== JSON.stringify(compiled.match(name))) failures.push(`${where}: two runs differ on ${JSON.stringify(name)}`)
      const rebuilt = rebuildName(compiled, name)
      if (rebuilt !== null && typeof rebuilt !== 'string') failures.push(`${where}: rebuildName returned ${typeof rebuilt}`)
    } catch (e) {
      threw(`matching ${JSON.stringify(name).slice(0, 80)}`, e)
    }
  }
  try {
    const parsed = schemaFor(pattern)
    if (!parsed.ok) return { failures, stats }
    for (const raw of names) {
      const result = evaluateName(`Art/${raw.replaceAll('/', '_')}`, 'texture', parsed.schema)
      stats.evaluated++
      if (result.suggestion === undefined) continue
      stats.suggested++
      // A suggestion is a file name that really passes, never a path.
      if (/[/\\]/.test(result.suggestion)) failures.push(`${where}: the suggestion ${JSON.stringify(result.suggestion)} is a path`)
      else if (evaluateName(`Art/${result.suggestion}`, 'texture', parsed.schema).status !== 'pass') failures.push(`${where}: suggestion ${JSON.stringify(result.suggestion)} does not pass`)
    }
  } catch (e) {
    threw('schema/evaluate', e)
  }
  return { failures, stats }
}

describe(`naming fuzz: ${CASES} seeded patterns, three names each`, () => {
  it('compiling throws only NamingError; matching and evaluating never throw; every case is within 50 ms', () => {
    const failures: string[] = []
    const totals = { compiled: 0, refused: 0, matched: 0, evaluated: 0, suggested: 0 }
    let slowest = 0
    for (let i = 0; i < CASES; i++) {
      const seed = BASE_SEED + i
      const r = mulberry32(seed)
      const pattern = randomPattern(r)
      // One random name, plus two made from the pattern (one as it should be, one with a mistake) when it compiles.
      const names = [randomName(r)]
      try {
        const compiled = compilePattern(pattern)
        const good = conforming(r, compiled)
        names.push(good, spoil(r, conforming(r, compiled)))
      } catch {
        names.push(randomName(r), randomName(r))
      }
      const where = `case ${i} (seed ${seed}) ${JSON.stringify(pattern).slice(0, 120)}`
      let outcome: ReturnType<typeof runCase> | undefined
      const ms = timed(() => void (outcome = runCase(pattern, names, where)))
      slowest = Math.max(slowest, ms)
      failures.push(...outcome!.failures)
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += outcome!.stats[key]
      if (ms > LIMIT) failures.push(`${where}: took ${Math.round(ms)} ms`)
    }
    console.log(`[naming-fuzz] ${JSON.stringify({ ...totals, slowestMs: Number(slowest.toFixed(1)) })}`)
    expect(failures.slice(0, 10)).toEqual([])
    // The generator really reaches both sides: many patterns compile, many are refused, and names do match.
    expect(totals.compiled).toBeGreaterThan(400)
    expect(totals.refused).toBeGreaterThan(200)
    expect(totals.matched, "names made from the patterns really match").toBeGreaterThan(800)
    expect(totals.suggested, "suggestions are produced and each one is checked to pass").toBeGreaterThan(50)
    expect(totals.evaluated).toBeGreaterThan(500)
  }, 120_000)

  it('parseNamingSchema returns, never throws, on 500 damaged schemas', () => {
    const junk = (r: Rng, depth: number): unknown => {
      const k = int(r, depth > 3 ? 5 : 7)
      if (k === 0) return null
      if (k === 1) return pick(r, [0, -1, 1, 1e9, NaN, Infinity, true, false, undefined])
      if (k === 2) return randomPattern(r)
      if (k === 3) return pick(r, ['', 'warning', 'error', 'ascii', 'any', 'texture', '**', '[', '../x'])
      if (k === 4) return 'x'.repeat(int(r, 2000))
      if (k === 5) return many(int(r, 5), () => junk(r, depth + 1))
      const keys = ['schema', 'rules', 'id', 'description', 'scope', 'folders', 'classes', 'extensions', 'pattern', 'chars', 'maxLength', 'severity', '__proto__', 'constructor', 'extra']
      return Object.fromEntries(many(int(r, 7), () => [pick(r, keys), junk(r, depth + 1)]))
    }
    const failures: string[] = []
    for (let i = 0; i < 500; i++) {
      const r = mulberry32(BASE_SEED + 100_000 + i)
      const rule: Record<string, unknown> = { id: 'a', scope: { folders: ['Art/**'], classes: [], extensions: [] }, pattern: '{n:pascal}.png', chars: 'any', severity: 'warning' }
      const keys = [...Object.keys(rule), 'maxLength', 'description']
      for (let k = 0, n = 1 + int(r, 3); k < n; k++) rule[pick(r, keys)] = junk(r, 0)
      const input = r() < 0.7 ? { schema: 1, rules: [rule] } : junk(r, 0)
      const ms = timed(() => {
        try {
          const out = parseNamingSchema(input)
          if (!out.ok && !out.issues.length) failures.push(`case ${i}: refused without saying why`)
        } catch (e) {
          failures.push(`case ${i}: threw ${(e as Error)?.name}: ${(e as Error)?.message?.slice(0, 100)}`)
        }
      })
      if (ms > LIMIT) failures.push(`case ${i}: took ${Math.round(ms)} ms`)
    }
    expect(failures.slice(0, 10)).toEqual([])
  }, 60_000)

  it('oversized patterns are refused quickly with NamingError', () => {
    for (const pattern of ['a'.repeat(100_000), '{'.repeat(100_000), '{a:any}'.repeat(5000), `{n:${'a|'.repeat(50_000)}b}`, `{n:${'#'.repeat(100_000)}}`]) {
      expect(timed(() => expect(() => compilePattern(pattern)).toThrow(NamingError))).toBeLessThan(LIMIT)
    }
  })
})

// ------------------------------------------------------------------ linear time

/** Time for `reps` matches of one name. */
function cost(compiled: CompiledPattern, name: string, relax: Relax, reps: number): number {
  const t0 = performance.now()
  for (let i = 0; i < reps; i++) compiled.matchRelaxed(name, relax)
  return performance.now() - t0
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!

/**
 * How many times longer the long name takes than the short one: the median over rounds that time the two back to back,
 * so a slow spell (a busy CI runner, a garbage collection) hits both sides of a round, or spoils only a few rounds.
 */
function growth(compiled: CompiledPattern, short: string, long: string, relax: Relax, reps: number, rounds = 15) {
  const pairs = Array.from({ length: rounds }, () => [cost(compiled, short, relax, reps), cost(compiled, long, relax, reps)] as const)
  return { ratio: median(pairs.map(([a, b]) => b / a)), shortMs: median(pairs.map(([a]) => a)), longMs: median(pairs.map(([, b]) => b)) }
}

/** A pattern whose longest possible match is short: the matcher stops there however long the name is. */
const BOUNDED = new Set(['overlapping choices'])

/** Patterns and names built to make a backtracking matcher blow up: many ways to be partway through, and a late mismatch. */
const HOSTILE: [string, string, (n: number) => string][] = [
  ['free words with repeated separators', '{a:pascal}_{b:pascal}_{c:pascal}_{d:pascal}_{e:pascal}', (n) => 'Aa'.repeat(n / 2 - 1) + 'A!'],
  ['any, then a literal tail', '{a:any}ZZZZZZZZZZZZZZZZ', (n) => 'Z'.repeat(n - 1) + '!'],
  ['snake with many joiners', 'T_{a:snake}.{ext:png}', (n) => 'T_' + 'a_'.repeat((n - 3) >> 1) + '!'],
  ['twelve optional tokens', Array.from({ length: 12 }, (_, i) => `_{t${i}?:upper}`).join('').slice(1), (n) => `${Array.from({ length: 11 }, () => 'A'.repeat(Math.floor(n / 12) - 1)).join('_')}_`.padEnd(n - 1, 'A') + '!'],
  ['overlapping choices', Array.from({ length: 8 }, (_, i) => `{c${i}:a|aa|aaa}`).join('_'), (n) => 'a'.repeat(n - 1) + '!'],
  ['long number padding', '{a:pascal}_{n:v####################}', (n) => 'A_v' + '1'.repeat(n - 4) + '!'],
]

describe('the matcher is linear in the name length', () => {
  it('at least four of the hostile patterns compile, so the doubling test measures something', () => {
    const usable = HOSTILE.filter(([, pattern]) => {
      try {
        compilePattern(pattern)
        return true
      } catch {
        return false
      }
    })
    expect(usable.length, usable.map(([label]) => label).join(', ')).toBeGreaterThanOrEqual(4)
  })

  for (const [label, pattern, make] of HOSTILE) {
    it(`${label}: doubling the name at most doubles the matcher's steps`, () => {
      let compiled: CompiledPattern
      try {
        compiled = compilePattern(pattern)
      } catch (e) {
        expect(e, 'an ambiguous pattern is refused, which is also safe').toBeInstanceOf(NamingError)
        return
      }
      for (const relax of RELAXES) {
        const short = make(500)
        const long = make(1000) // the matcher ignores names over 1024 characters
        expect(long.length).toBeLessThanOrEqual(1024)
        const a = compiled.matchWithStats(short, relax)
        const b = compiled.matchWithStats(long, relax)
        // The counted run is the real matcher: it gives the same answer.
        expect(b.result).toEqual(compiled.matchRelaxed(long, relax))
        if (BOUNDED.has(label) && !relax.choice) {
          // Nothing past the longest possible match is looked at: the work does not depend on the length at all.
          expect(a.steps, `${JSON.stringify(relax)}: the counter is wired up`).toBeGreaterThan(0)
          expect(b.steps, `${JSON.stringify(relax)}: steps do not grow`).toBe(a.steps)
        } else if (!BOUNDED.has(label)) {
          // Every other hostile name goes wrong only at its end, so the whole of it is read: a counter that is not
          // wired up, or a matcher that gave up early, cannot pass by counting almost nothing.
          expect(a.steps, `${JSON.stringify(relax)}: steps for ${short.length} characters`).toBeGreaterThanOrEqual(short.length)
          expect(b.steps, `${JSON.stringify(relax)}: steps for ${long.length} characters`).toBeGreaterThanOrEqual(long.length)
        }
        // Linear is a factor of 2; quadratic would be 4. Counted, so the same on every machine.
        expect(b.steps / a.steps, `${JSON.stringify(relax)}: ${a.steps} steps -> ${b.steps}`).toBeLessThanOrEqual(2.2)
        expect(timed(() => void compiled.matchRelaxed(long, relax))).toBeLessThan(LIMIT)
      }
    }, 60_000)

    // The clock as a second opinion, on a quiet machine only: it also sees work outside the counted steps.
    it.runIf(process.env.GG_PERF === '1')(`${label}: doubling the name roughly doubles the time (GG_PERF)`, () => {
      let compiled: CompiledPattern
      try {
        compiled = compilePattern(pattern)
      } catch {
        return
      }
      for (const relax of [{}, { case: true, separators: true, padding: true, choice: true }]) {
        const short = make(500)
        const long = make(1000)
        compiled.matchRelaxed(long, relax) // build the program outside the measurement
        let reps = 4
        // Enough repetitions that a round is well above the clock's noise, judged on the least disturbed of three runs.
        while (Math.min(...[1, 2, 3].map(() => cost(compiled, short, relax, reps))) < 8 && reps < 4096) reps *= 2
        const g = growth(compiled, short, long, relax, reps)
        expect(g.ratio, `${JSON.stringify(relax)}: median ratio ${g.ratio.toFixed(2)} (${g.shortMs.toFixed(1)} ms -> ${g.longMs.toFixed(1)} ms for ${reps} runs)`).toBeLessThan(3.2)
      }
    }, 60_000)
  }

  it('names over 1024 characters are not matched at all, however large', () => {
    const compiled = compilePattern('{a:any}')
    expect(compiled.match('a'.repeat(1024))).not.toBeNull()
    const huge = 'a'.repeat(5_000_000)
    expect(timed(() => expect(compiled.match(huge)).toBeNull())).toBeLessThan(LIMIT)
  })

  it('a failing evaluateName on a long name is within the limit, loosenings and suggestion included', () => {
    for (const [, pattern, make] of HOSTILE) {
      const parsed = schemaFor(pattern)
      if (!parsed.ok) continue
      const schema: NamingSchema = parsed.schema
      const name = make(1000)
      evaluateName(`Art/${name}`, 'texture', schema) // first use builds the loosened programs
      expect(timed(() => void evaluateName(`Art/${name}`, 'texture', schema)), pattern).toBeLessThan(LIMIT)
    }
  })
})
