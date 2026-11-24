/**
 * FBX gate, fuzz part (docs/contracts/fbx-support.md §4): at least 200 seeded cases against the
 * pure scanner. Each case must return a result or throw `EngineParseError` within 2 s, and never
 * throw any other error type. Deterministic: case i uses a PRNG seeded with BASE_SEED + i; set
 * FUZZ_SEED to explore elsewhere. Includes a real zip bomb, with memory measured around it.
 */
import { describe, expect, it } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { scanFbx } from '@/engine/fbx'

import { buildFbx, buildFbxFixtures, declaredHugeArray, deepNesting, fbxFuzzSeeds, zipBomb } from '../helpers/fixturesFbx'

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 20261124)
const CASES = 300
const TIME_LIMIT_MS = 2000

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

const KINDS = ['truncate', 'flip', 'bad-offset', 'huge-declared-array', 'deep-nesting', 'wrong-magic', 'garbage-splice', 'zero-fill'] as const
type Kind = (typeof KINDS)[number]

const EDGES = [0, 1, 2, 0xff, 0xffff, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff]

function mutate(seed: Uint8Array, kind: Kind, r: Rng): Uint8Array {
  const b = new Uint8Array(seed)
  const dv = new DataView(b.buffer)
  switch (kind) {
    case 'truncate':
      return b.slice(0, int(r, b.length + 1))
    case 'flip': {
      for (let i = 0, n = 1 + int(r, 16); i < n; i++) b[int(r, b.length)] = int(r, 256)
      return b
    }
    case 'bad-offset': {
      // Rewrite a 32-bit word in the first part of the file (node headers: end offset, counts,
      // list length) to an edge value, or to something just outside the file.
      const n = 1 + int(r, 4)
      for (let i = 0; i < n; i++) {
        const off = 27 + int(r, Math.min(600, b.length - 31))
        dv.setUint32(off, pick(r, [...EDGES, b.length, b.length + 1, b.length - 1, int(r, b.length)]), true)
      }
      return b
    }
    case 'huge-declared-array':
      return declaredHugeArray(pick(r, [7400, 7500, 7700]), pick(r, [2 ** 20, 2 ** 28, 2 ** 31, 2 ** 32 - 1, 2 ** 32 - 8]))
    case 'deep-nesting':
      return deepNesting(pick(r, [7400, 7500]), pick(r, [60, 64, 65, 200, 1500]))
    case 'wrong-magic': {
      const v = int(r, 3)
      if (v === 0) return new TextEncoder().encode('; FBX 7.4.0 project file\n' + 'x'.repeat(int(r, 200)))
      if (v === 1) {
        b[int(r, 21)] = int(r, 256)
        return b
      }
      return new Uint8Array(int(r, 64)).map(() => int(r, 256))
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

const seeds = fbxFuzzSeeds()

describe('valid seeds scan (so the fuzz cases start from something real)', () => {
  it.each(seeds.map((s, i) => [i, s] as const))('seed %i', (_i, bytes) => {
    expect(() => scanFbx(bytes)).not.toThrow()
  })
  it('every good fixture scans', () => {
    for (const [key, f] of Object.entries(buildFbxFixtures())) {
      if (f.expected.error) continue
      expect(() => scanFbx(f.bytes), key).not.toThrow()
    }
  })
})

describe(`fuzz: ${CASES} seeded cases`, () => {
  it('only returns a result or throws EngineParseError, fast', () => {
    const failures: string[] = []
    let rejected = 0
    for (let i = 0; i < CASES; i++) {
      const seed = BASE_SEED + i
      const r = mulberry32(seed)
      const kind = KINDS[i % KINDS.length]!
      const input = mutate(pick(r, seeds), kind, r)
      const t0 = performance.now()
      try {
        scanFbx(input)
      } catch (e) {
        if (e instanceof EngineParseError) rejected++
        else failures.push(`case ${i} (seed ${seed}, ${kind}): threw ${(e as Error)?.name}: ${(e as Error)?.message?.slice(0, 100)}`)
      }
      const ms = performance.now() - t0
      if (ms > TIME_LIMIT_MS) failures.push(`case ${i} (seed ${seed}, ${kind}): took ${Math.round(ms)} ms`)
    }
    expect(failures.slice(0, 10)).toEqual([])
    expect(rejected).toBeGreaterThan(0) // the mutators really produce malformed input
  }, 120_000)
})

const MIB = 1024 * 1024
/** Peak resident set so far, in bytes (process.resourceUsage reports KiB). */
const peakRss = () => process.resourceUsage().maxRSS * 1024

describe('targeted hostile files', () => {
  it('a small compressed array declaring a huge length is refused before anything is allocated', () => {
    const before = peakRss()
    for (const n of [2 ** 28, 2 ** 31, 2 ** 32 - 1]) {
      const t0 = performance.now()
      expect(() => scanFbx(declaredHugeArray(7500, n)), `declared ${n}`).toThrow(EngineParseError)
      expect(performance.now() - t0).toBeLessThan(TIME_LIMIT_MS)
    }
    expect(peakRss() - before).toBeLessThan(150 * MIB)
  })

  it('a real zip bomb (about 300 MiB inflated, a few hundred KiB stored) is refused fast, with bounded memory', async () => {
    const bomb = await zipBomb(7500, 300)
    expect(bomb.length, 'the bomb really is small').toBeLessThan(2 * MIB)
    const before = peakRss()
    const heapBefore = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers
    const t0 = performance.now()
    expect(() => scanFbx(bomb)).toThrow(EngineParseError)
    expect(performance.now() - t0).toBeLessThan(TIME_LIMIT_MS)
    const heapAfter = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers
    // The default per-array cap is 256 MiB and 300 MiB declares more: nothing near that may be inflated.
    expect(peakRss() - before, 'peak RSS growth').toBeLessThan(150 * MIB)
    expect(heapAfter - heapBefore, 'heap + array buffers growth').toBeLessThan(150 * MIB)
  }, 60_000)

  it('nesting past the depth cap is rejected, not recursed into', () => {
    for (const depth of [65, 200, 3000]) {
      expect(() => scanFbx(deepNesting(7400, depth)), `depth ${depth}`).toThrow(EngineParseError)
    }
  })

  it('node end offsets and counts that point outside the file are rejected', () => {
    const good = buildFbx([{ name: 'Objects', children: [{ name: 'X', props: [{ t: 'I', v: 1 }] }] }], { version: 7400 })
    for (const word of [0xffffffff, 0x7fffffff, good.length + 1]) {
      const bad = new Uint8Array(good)
      new DataView(bad.buffer).setUint32(27, word, true) // first node's end offset
      expect(() => scanFbx(bad), `end offset ${word}`).toThrow(EngineParseError)
    }
    const many = new Uint8Array(good)
    new DataView(many.buffer).setUint32(31, 0x7fffffff, true) // first node's property count
    expect(() => scanFbx(many)).toThrow(EngineParseError)
  })

  it('wrong magic, ASCII and empty input throw EngineParseError', () => {
    expect(() => scanFbx(new Uint8Array(0))).toThrow(EngineParseError)
    expect(() => scanFbx(new TextEncoder().encode('; FBX 7.4.0 project file\n'))).toThrow(EngineParseError)
    expect(() => scanFbx(new TextEncoder().encode('Kaydara FBX Binary  '))).toThrow(EngineParseError) // magic cut short
    expect(() => scanFbx(new TextEncoder().encode('PK\u0003\u0004 zip file'))).toThrow(EngineParseError)
  })
})
