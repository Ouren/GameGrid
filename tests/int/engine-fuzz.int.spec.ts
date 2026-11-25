/**
 * Step-6 gate, fuzz part (docs/contracts/step-6-engine.md §5): at least 200 seeded cases per
 * format against the pure parsers. Every case must return a result or throw `EngineParseError`,
 * within 2 s, and must never throw any other error type (RangeError from deep recursion,
 * TypeError from a missing field, and so on, all count as failures).
 *
 * Cases are deterministic: case i uses a PRNG seeded with BASE_SEED + i, so a failure prints a
 * seed that reproduces it. Set FUZZ_SEED to explore other regions; CI uses the default.
 *
 * Import paths follow the contract's file layout (`src/engine/<format>/*.ts` re-exported from an
 * index, errors and limits in `src/engine/errors.ts` / `limits.ts`).
 */
import { describe, expect, it } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { parseYy } from '@/engine/gamemaker/yy'
import { parseGodotText } from '@/engine/godot/parse'
import { LIMITS } from '@/engine/limits'
import { readUassetSummary } from '@/engine/unreal/summary'

import { buildUasset, fuzzSeeds, GODOT } from '../helpers/fixturesEngine'

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 20261123)
const CASES = 300
const TIME_LIMIT_MS = 2000

/** Small, fast, good-enough seeded PRNG. */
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

// ------------------------------------------------------------------ mutators

const TEXT_KINDS = ['truncate', 'flip', 'huge-number', 'deep-nesting', 'long-string', 'repeat-sections', 'garbage-splice'] as const
const BYTE_KINDS = ['truncate', 'flip', 'huge-count', 'huge-fstring', 'garbage-splice', 'zero-fill'] as const

function mutateText(seed: string, kind: (typeof TEXT_KINDS)[number], r: Rng): string {
  const at = int(r, seed.length + 1)
  switch (kind) {
    case 'truncate':
      return seed.slice(0, at)
    case 'flip': {
      const chars = seed.split('')
      const n = 1 + int(r, Math.max(2, Math.floor(seed.length / 20)))
      const junk = ['"', '[', ']', '{', '}', ',', '=', '\\', '\n', '\u0000', '￿', '\ud800', ' ', '&', '(', ')', 'x']
      for (let i = 0; i < n; i++) chars[int(r, chars.length)] = pick(r, junk)
      return chars.join('')
    }
    case 'huge-number': {
      const big = pick(r, ['99999999999999999999999999999999', '2147483647', '-2147483648', '4294967296', '1e999', '-1', '0x7fffffff', 'NaN'])
      return seed.replace(/\d+/g, (m) => (r() < 0.5 ? big : m))
    }
    case 'deep-nesting': {
      const depth = pick(r, [LIMITS.depth - 1, LIMITS.depth, LIMITS.depth + 1, 1000, 100_000, 200_000])
      const opener = pick(r, ['[', '{"a":', '(', 'Array(', '[{'])
      return seed.slice(0, at) + opener.repeat(depth) + seed.slice(at)
    }
    case 'long-string':
      return seed.slice(0, at) + pick(r, ['"', 'x', ' ', '[']).repeat(pick(r, [100_000, LIMITS.lineChars + 1, 1_500_000])) + seed.slice(at)
    case 'repeat-sections':
      return seed.repeat(1 + int(r, 3000))
    case 'garbage-splice': {
      const len = 1 + int(r, 200)
      let g = ''
      for (let i = 0; i < len; i++) g += String.fromCharCode(int(r, 0x250))
      return seed.slice(0, at) + g + seed.slice(at + int(r, 30))
    }
  }
}

const INT_EDGES = [0x7fffffff, 0xffffffff, 0x80000000, 0x10000000, 0xfffffffe, 0x00ffffff, 1, 0]

function mutateBytes(seed: Uint8Array, kind: (typeof BYTE_KINDS)[number], r: Rng): Uint8Array {
  const b = new Uint8Array(seed)
  const dv = new DataView(b.buffer)
  switch (kind) {
    case 'truncate':
      return b.slice(0, int(r, b.length + 1))
    case 'flip': {
      const n = 1 + int(r, 12)
      for (let i = 0; i < n; i++) b[int(r, b.length)] = int(r, 256)
      return b
    }
    case 'huge-count': {
      // Most counts and offsets live in the first ~160 bytes of the header.
      const n = 1 + int(r, 4)
      for (let i = 0; i < n; i++) {
        const off = int(r, Math.min(160, b.length - 4)) & ~3
        dv.setUint32(off, pick(r, INT_EDGES), true)
      }
      return b
    }
    case 'huge-fstring': {
      // Rewrite a likely FString length (package name, name map entries) to an extreme value.
      const off = pick(r, [24, 25, 26, 27, 28, 32, 36, 40])
      if (off + 4 <= b.length) dv.setInt32(off, pick(r, [0x7fffffff, -0x7fffffff, 0x10000000, -1, 100_000]), true)
      return b
    }
    case 'garbage-splice': {
      const at = int(r, b.length)
      const g = new Uint8Array(1 + int(r, 64)).map(() => int(r, 256))
      const out = new Uint8Array(b.length + g.length)
      out.set(b.subarray(0, at), 0)
      out.set(g, at)
      out.set(b.subarray(at), at + g.length)
      return out
    }
    case 'zero-fill': {
      const from = int(r, b.length)
      b.fill(0, from, from + int(r, b.length))
      return b
    }
  }
}

// ------------------------------------------------------------------ the checker

interface Failure {
  format: string
  caseIndex: number
  seed: number
  kind: string
  problem: string
}

function runCase(format: string, caseIndex: number, kind: string, fn: () => unknown, failures: Failure[]): 'ok' | 'rejected' {
  const seed = BASE_SEED + caseIndex
  const t0 = performance.now()
  let outcome: 'ok' | 'rejected' = 'ok'
  try {
    fn()
  } catch (e) {
    if (e instanceof EngineParseError) outcome = 'rejected'
    else {
      failures.push({ format, caseIndex, seed, kind, problem: `threw ${(e as Error)?.name ?? typeof e}: ${(e as Error)?.message?.slice(0, 120)}` })
    }
  }
  const ms = performance.now() - t0
  if (ms > TIME_LIMIT_MS) failures.push({ format, caseIndex, seed, kind, problem: `took ${Math.round(ms)} ms (limit ${TIME_LIMIT_MS})` })
  return outcome
}

function report(failures: Failure[]): string[] {
  return failures.slice(0, 10).map((f) => `${f.format} case ${f.caseIndex} (seed ${f.seed}, ${f.kind}): ${f.problem}`)
}

// ------------------------------------------------------------------ tests

const seeds = fuzzSeeds()

describe('valid seeds parse (so the fuzz cases start from something real)', () => {
  it.each(seeds.godot.map((s, i) => [i, s] as const))('godot seed %i', (_i, text) => {
    expect(() => parseGodotText(text)).not.toThrow()
  })
  it.each(seeds.yy.map((s, i) => [i, s] as const))('yy seed %i', (_i, text) => {
    expect(() => parseYy(text)).not.toThrow()
  })
  it.each(seeds.uasset.map((s, i) => [i, s] as const))('uasset seed %i', (_i, bytes) => {
    expect(() => readUassetSummary(bytes)).not.toThrow()
  })
})

describe(`fuzz: ${CASES} seeded cases per format`, () => {
  it('Godot text (.tscn/.tres) only returns a result or throws EngineParseError, fast', () => {
    const failures: Failure[] = []
    let rejected = 0
    for (let i = 0; i < CASES; i++) {
      const r = mulberry32(BASE_SEED + i)
      const kind = TEXT_KINDS[i % TEXT_KINDS.length]!
      const input = mutateText(pick(r, seeds.godot), kind, r)
      if (runCase('godot', i, kind, () => parseGodotText(input), failures) === 'rejected') rejected++
    }
    expect(report(failures)).toEqual([])
    expect(rejected).toBeGreaterThan(0) // the mutators really do produce malformed input
  }, 120_000)

  it('GameMaker .yy/.yyp only returns a result or throws EngineParseError, fast', () => {
    const failures: Failure[] = []
    let rejected = 0
    for (let i = 0; i < CASES; i++) {
      const r = mulberry32(BASE_SEED + i)
      const kind = TEXT_KINDS[i % TEXT_KINDS.length]!
      const input = mutateText(pick(r, seeds.yy), kind, r)
      if (runCase('yy', i, kind, () => parseYy(input), failures) === 'rejected') rejected++
    }
    expect(report(failures)).toEqual([])
    expect(rejected).toBeGreaterThan(0)
  }, 120_000)

  it('Unreal .uasset headers only return a result or throw EngineParseError, fast', () => {
    const failures: Failure[] = []
    let rejected = 0
    for (let i = 0; i < CASES; i++) {
      const r = mulberry32(BASE_SEED + i)
      const kind = BYTE_KINDS[i % BYTE_KINDS.length]!
      const input = mutateBytes(pick(r, seeds.uasset), kind, r)
      if (runCase('unreal', i, kind, () => readUassetSummary(input), failures) === 'rejected') rejected++
    }
    expect(report(failures)).toEqual([])
    expect(rejected).toBeGreaterThan(0)
  }, 120_000)
})

describe('targeted limits', () => {
  it('JSON nested far past LIMITS.depth is rejected, not recursed into', () => {
    const n = 200_000
    expect(() => parseYy('['.repeat(n) + ']'.repeat(n))).toThrow(EngineParseError)
    expect(() => parseYy('{"a":'.repeat(n) + '1' + '}'.repeat(n))).toThrow(EngineParseError)
  })

  it('JSON just under LIMITS.depth still parses', () => {
    const n = LIMITS.depth - 2
    expect(() => parseYy('['.repeat(n) + ']'.repeat(n))).not.toThrow()
  })

  it('Godot values nested far past LIMITS.depth are rejected', () => {
    const n = 200_000
    const text = `[gd_resource type="Resource" format=3]\n\n[resource]\nx = ${'['.repeat(n)}${']'.repeat(n)}\n`
    expect(() => parseGodotText(text)).toThrow(EngineParseError)
  })

  it('a single very long Godot line (a big packed array) is accepted and parsed quickly: the reader is linear', () => {
    const text = `[gd_resource type="Resource" format=3]\n\n[resource]\nx = "${'a'.repeat(LIMITS.lineChars + 10)}"\n`
    const t0 = performance.now()
    expect(() => parseGodotText(text)).not.toThrow()
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('more than LIMITS.sections Godot sections are rejected, quickly', () => {
    const header = '[gd_resource type="Resource" format=3]\n\n'
    const text = header + '[sub_resource type="Resource" id="a"]\n'.repeat(LIMITS.sections + 5)
    const t0 = performance.now()
    expect(() => parseGodotText(text)).toThrow(EngineParseError)
    expect(performance.now() - t0).toBeLessThan(TIME_LIMIT_MS)
  })

  it('Unreal: bad magic, empty input and absurd counts throw EngineParseError', () => {
    expect(() => readUassetSummary(new Uint8Array(0))).toThrow(EngineParseError)
    expect(() => readUassetSummary(new Uint8Array(64))).toThrow(EngineParseError)
    const b = buildUasset({ assetClass: 'StaticMesh' })
    const dv = new DataView(b.buffer)
    // Find the real name count (7) in the summary and replace it with an enormous value.
    for (let off = 0; off < 160; off += 4) {
      if (dv.getInt32(off, true) === 7) {
        const evil = new Uint8Array(b)
        new DataView(evil.buffer).setInt32(off, 0x7fffffff, true)
        expect(() => readUassetSummary(evil)).toThrow(EngineParseError)
        return
      }
    }
    throw new Error('fixture layout changed: name count not found')
  })

  it('Unreal: an unknown version is reported, not guessed', () => {
    const s = readUassetSummary(buildUasset({ assetClass: 'StaticMesh', fileVersionUE5: 9999 })) as { supported: boolean }
    expect(s.supported).toBe(false)
  })

  it('every GODOT text constant that is meant to be broken is rejected cleanly', () => {
    expect(() => parseGodotText(GODOT.broken)).toThrow(EngineParseError)
  })
})
