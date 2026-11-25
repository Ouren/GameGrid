/**
 * OBJ / STL / PLY gate, fuzz part (v1 completion wave): 240 seeded cases per format against the pure scanners in
 * `@/engine/mesh`. Each case must return a result or throw `MeshParseError` within 2 s and never any other error.
 * Deterministic: case i uses a PRNG seeded with BASE_SEED + i; set FUZZ_SEED to explore elsewhere. Memory is measured
 * around the whole run and around the targeted hostile files (declared counts of billions, a very long line).
 * The scanners are checked against the fixtures' own facts first, so the fuzz starts from files that really scan.
 */
import { describe, expect, it } from 'vitest'

import { MeshParseError, scanMtl, scanObj, scanPly, scanStl } from '@/engine/mesh'

import { buildMeshFixtures, meshFuzzSeeds, objBadIndices, objLongLine, objManyFaces } from '../helpers/fixturesMesh'

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 20261124)
const CASES = 240
const TIME_LIMIT_MS = 2000
const MIB = 1024 * 1024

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

const KINDS = ['truncate', 'flip', 'edge-number', 'garbage-splice', 'zero-fill', 'repeat-chunk', 'swap-endian-word', 'drop-header-line'] as const
type Kind = (typeof KINDS)[number]

const EDGE_TEXT = ['0', '-1', '1', '255', '65535', '2147483647', '2147483648', '4294967295', '4294967296', '99999999999999999999', 'NaN', 'Infinity', '-Infinity', '1e999', '-0', '0x10', '1.5e300']
const EDGE_WORDS = [0, 1, 2, 0xff, 0xffff, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff]
const enc = new TextEncoder()
const dec = new TextDecoder('latin1')

function splice(b: Uint8Array, at: number, removeWanted: number, insert: Uint8Array): Uint8Array {
  const remove = Math.min(removeWanted, b.length - at)
  const out = new Uint8Array(b.length - remove + insert.length)
  out.set(b.subarray(0, at), 0)
  out.set(insert, at)
  out.set(b.subarray(at + remove), at + insert.length)
  return out
}

function mutate(seed: Uint8Array, kind: Kind, r: Rng): Uint8Array {
  const b = new Uint8Array(seed)
  switch (kind) {
    case 'truncate':
      return b.slice(0, int(r, b.length + 1))
    case 'flip': {
      for (let i = 0, n = 1 + int(r, 16); i < n; i++) b[int(r, b.length)] = int(r, 256)
      return b
    }
    case 'edge-number': {
      // Replace one run of digits (anywhere in a text file or header) by an edge value; for binary data, a 32-bit word.
      const s = dec.decode(b)
      const spots = [...s.matchAll(/-?\d+(\.\d+)?/g)]
      if (spots.length > 0 && r() < 0.8) {
        const m = pick(r, spots)
        return splice(b, m.index!, m[0].length, enc.encode(pick(r, EDGE_TEXT)))
      }
      if (b.length >= 8) new DataView(b.buffer).setUint32(int(r, b.length - 4), pick(r, EDGE_WORDS), r() < 0.5)
      return b
    }
    case 'garbage-splice':
      return splice(b, int(r, b.length), int(r, 8), new Uint8Array(1 + int(r, 64)).map(() => int(r, 256)))
    case 'zero-fill': {
      const from = int(r, b.length)
      b.fill(0, from, from + 1 + int(r, Math.max(1, b.length)))
      return b
    }
    case 'repeat-chunk': {
      const from = int(r, b.length)
      const chunk = b.slice(from, from + 1 + int(r, 200))
      const out = new Uint8Array(chunk.length * (2 + int(r, 40)) + b.length)
      out.set(b, 0)
      for (let o = b.length; o < out.length; o += chunk.length) out.set(chunk.subarray(0, Math.min(chunk.length, out.length - o)), o)
      return out
    }
    case 'swap-endian-word': {
      if (b.length < 8) return b
      const at = int(r, b.length - 4)
      b.subarray(at, at + 4).reverse()
      return b
    }
    case 'drop-header-line': {
      const nl = b.indexOf(0x0a, int(r, Math.min(b.length, 200)))
      return nl < 0 ? b.slice(1) : b.slice(nl + 1)
    }
  }
}

const SCAN = {
  obj: (b: Uint8Array) => scanObj(b),
  stl: (b: Uint8Array) => scanStl(b),
  ply: (b: Uint8Array) => scanPly(b),
} as const

const seeds = meshFuzzSeeds()
const heap = () => process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers
/** Peak resident set so far, in bytes (process.resourceUsage reports KiB). */
const peakRss = () => process.resourceUsage().maxRSS * 1024

describe('the scanners agree with the fixtures they were built from', async () => {
  const set = await buildMeshFixtures()
  const good = Object.entries(set.files).filter(([, f]) => (f.kind === 'obj' || f.kind === 'stl' || f.kind === 'ply') && !f.facts.damaged)
  const bad = Object.entries(set.files).filter(([, f]) => f.facts.damaged)

  it.each(good)('%s: the triangle count is exact', (_key, f) => {
    const scan = SCAN[f.kind as 'obj' | 'stl' | 'ply'](f.bytes)
    expect(scan.triangles).toBe(f.facts.triangles)
    if (f.facts.vertices !== undefined) expect(scan.vertices).toBe(f.facts.vertices)
    if (f.facts.bounds && scan.bounds) expect(scan.bounds).toEqual(f.facts.bounds)
  })

  // A count that is too BIG can never be satisfied by the bytes: always an error. A PLY count that is too SMALL leaves
  // unread data after the last declared element; the scanner may accept that (the extra bytes are never read) as long as
  // it neither crashes nor hangs. Binary STL is stricter (84 + 50n must equal the file size).
  it.each(bad)('%s: a lying count is a MeshParseError, not a crash or a hang', (_key, f) => {
    const t0 = performance.now()
    const run = () => SCAN[f.kind as 'obj' | 'stl' | 'ply'](f.bytes)
    if (f.facts.lies === 'count-too-small' && f.kind === 'ply') {
      try {
        const scan = run()
        expect(Number.isFinite(scan.triangles)).toBe(true)
      } catch (e) {
        expect(e).toBeInstanceOf(MeshParseError)
      }
    } else expect(run).toThrow(MeshParseError)
    expect(performance.now() - t0).toBeLessThan(TIME_LIMIT_MS)
  })

  it('the MTL names the right materials and textures', () => {
    const mtl = scanMtl(set.files.objCubeMtl!.bytes)
    expect(mtl.materials).toBe(set.files.objCube!.facts.materials)
    expect(mtl.textures.length).toBe(set.files.objCube!.facts.textureRefs)
    expect(mtl.textures).toContain('tex.png')
    expect(mtl.textures).toContain('missing_bump.png')
  })

  it('PLY: colours are seen in ascii, little-endian and big-endian alike, and not in the plain file', () => {
    for (const k of ['plyAscii', 'plyLe', 'plyBe']) expect(scanPly(set.files[k]!.bytes).hasColors, k).toBe(true)
    expect(scanPly(set.files.plyAsciiPlain!.bytes).hasColors).toBe(false)
  })

  it('STL: a binary file whose header starts with "solid" is still binary; the ASCII file is ascii', () => {
    expect(scanStl(set.files.stlBinarySolid!.bytes).format).toBe('binary')
    expect(scanStl(set.files.stlBinary!.bytes).format).toBe('binary')
    expect(scanStl(set.files.stlAscii!.bytes).format).toBe('ascii')
  })
})

describe.each(['obj', 'stl', 'ply'] as const)('fuzz %s', (kind) => {
  const mine = seeds.filter((s) => s.kind === kind)

  it('valid seeds scan', () => {
    for (const s of mine) expect(() => SCAN[kind](s.bytes), s.name).not.toThrow()
  })

  it(`only returns a result or throws MeshParseError, fast, with bounded memory (${CASES} cases)`, () => {
    const failures: string[] = []
    let rejected = 0
    const heapBefore = heap()
    for (let i = 0; i < CASES; i++) {
      const seed = BASE_SEED + i
      const r = mulberry32(seed)
      const mutation = KINDS[i % KINDS.length]!
      const from = pick(r, mine)
      const input = mutate(from.bytes, mutation, r)
      const t0 = performance.now()
      try {
        SCAN[kind](input)
      } catch (e) {
        if (e instanceof MeshParseError) rejected++
        else failures.push(`case ${i} (seed ${seed}, ${from.name}, ${mutation}): threw ${(e as Error)?.name}: ${(e as Error)?.message?.slice(0, 100)}`)
      }
      const ms = performance.now() - t0
      if (ms > TIME_LIMIT_MS) failures.push(`case ${i} (seed ${seed}, ${from.name}, ${mutation}): took ${Math.round(ms)} ms`)
    }
    expect(failures.slice(0, 10)).toEqual([])
    expect(heap() - heapBefore, 'memory growth over the whole run').toBeLessThan(200 * MIB)
    // The OBJ scanner ignores what it does not understand, so it need not reject anything; the others must.
    if (kind !== 'obj') expect(rejected, 'the mutators really produce malformed input').toBeGreaterThan(0)
  }, 120_000)
})

describe('targeted hostile files', () => {
  const time = (fn: () => unknown) => {
    const t0 = performance.now()
    try {
      fn()
    } catch (e) {
      expect(e, 'only MeshParseError may escape').toBeInstanceOf(MeshParseError)
    }
    return performance.now() - t0
  }

  it('OBJ: faces naming vertices that do not exist, zero and non-numbers, NaN and Infinity coordinates never crash', () => {
    expect(time(() => scanObj(objBadIndices()))).toBeLessThan(TIME_LIMIT_MS)
    const scan = scanObj(objBadIndices())
    expect(Number.isFinite(scan.triangles)).toBe(true)
    if (scan.bounds) for (const c of [...scan.bounds.min, ...scan.bounds.max]) expect(Number.isFinite(c), 'bounds ignore NaN and Infinity').toBe(true)
  })

  it('OBJ: a line of 2 MB is refused or handled fast, with bounded memory', () => {
    const before = peakRss()
    expect(time(() => scanObj(objLongLine(2 * MIB)))).toBeLessThan(TIME_LIMIT_MS)
    expect(peakRss() - before).toBeLessThan(300 * MIB)
  })

  it('OBJ: 300,000 faces are counted exactly and quickly', () => {
    const t0 = performance.now()
    expect(scanObj(objManyFaces(300_000)).triangles).toBe(300_000)
    expect(performance.now() - t0).toBeLessThan(TIME_LIMIT_MS)
  })

  it('STL and PLY declaring billions of elements are refused before anything is allocated', async () => {
    const set = await buildMeshFixtures()
    const before = peakRss()
    for (const k of ['stlLieHuge', 'plyLieHuge', 'plyLieVertices', 'plyLieFaces']) {
      const f = set.files[k]!
      expect(time(() => SCAN[f.kind as 'obj' | 'stl' | 'ply'](f.bytes)), k).toBeLessThan(TIME_LIMIT_MS)
      expect(() => SCAN[f.kind as 'obj' | 'stl' | 'ply'](f.bytes), k).toThrow(MeshParseError)
    }
    expect(peakRss() - before).toBeLessThan(150 * MIB)
  })

  it('empty and one-byte files, and an image renamed to a mesh, give a normal error or an empty result', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
    for (const kind of ['obj', 'stl', 'ply'] as const)
      for (const bytes of [new Uint8Array(0), new Uint8Array([0x20]), png]) expect(time(() => SCAN[kind](bytes)), `${kind} ${bytes.length}`).toBeLessThan(TIME_LIMIT_MS)
  })
})
