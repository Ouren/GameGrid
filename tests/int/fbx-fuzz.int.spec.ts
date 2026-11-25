/**
 * FBX gate, fuzz part (docs/contracts/fbx-support.md §4): at least 200 seeded cases against the
 * pure scanner. Each case must return a result or throw `EngineParseError` within 2 s, and never
 * throw any other error type. Deterministic: case i uses a PRNG seeded with BASE_SEED + i; set
 * FUZZ_SEED to explore elsewhere. Includes a real zip bomb, with memory measured around it.
 */
import { describe, expect, it } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { scanFbx } from '@/engine/fbx'

import { buildFbx, buildFbxFixtures, buildScene, declaredHugeArray, deepNesting, deepNestingFast, fbxFuzzSeeds, lieAboutFirstNode, QUAD, TRIANGLE, withVersion, zipBomb, type FbxNode, type Prop } from '../helpers/fixturesFbx'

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

// ------------------------------------------------------------------ gaps found in review (docs/engines/fbx.md §9)

/** The reason of the EngineParseError `fn` throws: it names the guard that fired. */
function reasonOf(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(EngineParseError)
    return (e as EngineParseError).reason
  }
  throw new Error('expected the scan to be refused')
}

describe('which guard refuses which compressed array', () => {
  it('an honest bomb over the per-array cap is refused BEFORE inflating, by the per-array limit', async () => {
    expect(reasonOf(() => scanFbx(declaredHugeArray(7500, 2 ** 28)))).toBe('array is larger than the per-array limit')
    const honest = await zipBomb(7500, 300)
    expect(reasonOf(() => scanFbx(honest))).toBe('array is larger than the per-array limit')
  }, 60_000)

  it('a declared size no zlib stream this small could produce is refused by the ratio check', () => {
    // About 80 stored bytes declaring 8 MiB: under the per-array cap, far beyond zlib's 1032:1.
    expect(reasonOf(() => scanFbx(declaredHugeArray(7500, 2 ** 20)))).toBe('declared array length is implausible for its compressed size')
  })

  it('a bomb that declares 8 MiB but inflates to 300 MiB reaches inflate and is stopped by maxOutputLength, with bounded memory', async () => {
    const bomb = await zipBomb(7500, 300, 2 ** 20)
    // It really passes the declared-length checks: under the per-array cap and within zlib's plausible ratio.
    expect(2 ** 20 * 8).toBeLessThan(256 * MIB)
    expect(bomb.length * 1100).toBeGreaterThan(2 ** 20 * 8)
    const before = peakRss()
    const t0 = performance.now()
    expect(reasonOf(() => scanFbx(bomb))).toBe('array could not be inflated')
    expect(performance.now() - t0).toBeLessThan(TIME_LIMIT_MS)
    expect(peakRss() - before, 'only the declared size may be allocated, not 300 MiB').toBeLessThan(150 * MIB)
  }, 60_000)

  it('an array that inflates to LESS than it declares is refused as the wrong size', async () => {
    const short = await zipBomb(7500, 1, 2 ** 17 + 100) // 1 MiB of stored data, a little more declared
    expect(reasonOf(() => scanFbx(short))).toBe('inflated array has the wrong size')
  }, 60_000)

  it('the total-inflated limit fires across arrays, each of which is within its own limit', () => {
    const scene = buildScene({ version: 7500, meshes: [QUAD, QUAD, QUAD], compress: true })
    expect(() => scanFbx(scene)).not.toThrow()
    expect(reasonOf(() => scanFbx(scene, { maxTotalInflatedBytes: 150 }))).toBe('total inflated size limit reached')
  })
})

describe('64-bit headers', () => {
  const good = () => buildScene({ version: 7500, meshes: [TRIANGLE] })
  const BIG = BigInt(2) ** BigInt(53)

  it.each(['endOffset', 'numProperties', 'propertyListLen'] as const)('%s above 2^53 is refused, never rounded to a smaller number', (field) => {
    expect(() => scanFbx(good())).not.toThrow()
    for (const v of [BIG, BIG + BigInt(1), BigInt(2) ** BigInt(63), BigInt(2) ** BigInt(64) - BigInt(1)]) {
      expect(reasonOf(() => scanFbx(lieAboutFirstNode(good(), field, v))), `${field}=${v}`).toBe('offset is out of range')
    }
    // Just under the limit gets past the u64 check and is refused by a later bounds check instead.
    expect(reasonOf(() => scanFbx(lieAboutFirstNode(good(), field, BIG - BigInt(1))))).not.toBe('offset is out of range')
  })

  it('a 64-bit body under a 7400 header, and a 32-bit body under a 7500 header, are refused', () => {
    expect(() => scanFbx(withVersion(buildScene({ version: 7500, meshes: [TRIANGLE] }), 7400))).toThrow(EngineParseError)
    expect(() => scanFbx(withVersion(buildScene({ version: 7400, meshes: [TRIANGLE] }), 7500))).toThrow(EngineParseError)
  })
})

describe('object ids at and beyond 2^53', () => {
  const two = BigInt(2)
  it.each([two ** BigInt(53) - two, two ** BigInt(53), two ** BigInt(62)])('ids starting at %s stay distinct: the same bones, clusters and animations as small ids', (idBase) => {
    const opts = { version: 7500, meshes: [QUAD], skinClusters: 3, animationStacks: ['Take 001'] }
    const pickCounts = (s: ReturnType<typeof scanFbx>) => ({
      bones: s.bones, boneMethod: s.boneMethod, clusters: s.clusters, clusterBones: s.clusterBones, skins: s.skins, models: s.models, animations: s.animations,
    })
    const big = scanFbx(buildScene({ ...opts, idBase }))
    expect(big.clusterBones).toBe(3)
    expect(pickCounts(big)).toEqual(pickCounts(scanFbx(buildScene(opts))))
  })
})

describe('node nesting boundary: 64 levels pass, 65 are refused', () => {
  // deepNestingFast(v, w) writes w wrapper nodes around one leaf, so there are w + 1 levels of nodes.
  it.each([7400, 7500])('version %i', (version) => {
    expect(() => scanFbx(deepNestingFast(version, 63))).not.toThrow()
    expect(reasonOf(() => scanFbx(deepNestingFast(version, 64)))).toBe('nodes are nested too deeply')
    const t0 = performance.now()
    expect(reasonOf(() => scanFbx(deepNestingFast(version, 10_000)))).toBe('nodes are nested too deeply')
    expect(performance.now() - t0).toBeLessThan(TIME_LIMIT_MS)
  })
})

describe('connection cycles', () => {
  const S = (v: string): Prop => ({ t: 'S', v })
  const L = (v: number): Prop => ({ t: 'L', v })
  const object = (name: string, id: number, cls: string, sub: string): FbxNode => ({ name, props: [L(id), S(`${cls}${id}\u0000\u0001${cls}`), S(sub)] })
  const oo = (child: number, parent: number): FbxNode => ({ name: 'C', props: [S('OO'), L(child), L(parent)] })

  it('a->b->a, self-loops, a cluster linked back to its own bone and repeated links finish, with bones and skins counted once', () => {
    const bytes = buildFbx(
      [
        {
          name: 'Objects',
          children: [
            object('Model', 1, 'Model', 'LimbNode'),
            object('Model', 2, 'Model', 'LimbNode'),
            object('Deformer', 10, 'Deformer', 'Skin'),
            object('Deformer', 11, 'SubDeformer', 'Cluster'),
            object('AnimationStack', 20, 'AnimStack', ''),
            object('AnimationLayer', 21, 'AnimLayer', ''),
            object('AnimationCurveNode', 22, 'AnimCurveNode', ''),
          ],
        },
        {
          name: 'Connections',
          children: [
            oo(1, 2), oo(2, 1), // a -> b -> a
            oo(1, 1), // self-loop
            oo(11, 10), oo(1, 11), oo(11, 1), // the cluster also points back at its bone
            ...Array.from({ length: 500 }, () => oo(1, 11)), // the same link, repeated
            oo(21, 20), oo(20, 21), oo(22, 21), oo(21, 22), // animation graph cycles, no keyed curve
          ],
        },
      ],
      { version: 7500 },
    )
    const t0 = performance.now()
    const scan = scanFbx(bytes)
    expect(performance.now() - t0).toBeLessThan(TIME_LIMIT_MS)
    expect({ skins: scan.skins, clusters: scan.clusters, clusterBones: scan.clusterBones, bones: scan.bones, boneMethod: scan.boneMethod }).toEqual({
      skins: 1, clusters: 1, clusterBones: 1, bones: 1, boneMethod: 'skin-clusters',
    })
    expect(scan.animationStacks).toBe(1)
    expect(scan.animations, 'a cycle without a keyed curve is not an animation').toBe(0)
  })
})
