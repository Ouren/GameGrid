/**
 * Quake gate, analyzer path (docs/engines/quake.md §6): seeded cases through the pure functions behind
 * the quake-map and quake-wad analyzers. Each returns or throws `EngineParseError` within 2 s, the
 * stored result stays inside its caps, and memory does not keep growing. Case i uses a PRNG seeded
 * with BASE_SEED + i; set FUZZ_SEED to explore elsewhere.
 */
import v8 from 'node:v8'
import vm from 'node:vm'

import { describe, expect, it } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { LIMITS } from '@/engine/limits'
import { analyzeQuakeMap, describeQuakeWad, drawThumbnail, parseMiptexHeader, parseWadDirectory, parseWadHeader, QUAKE_STORE_LIMITS, QUAKE_THUMBNAIL, SURFACE } from '@/engine/quake'
import type { QuakeGeometry, ThumbnailResult } from '@/engine/quake'

import { boxBrush, concatBytes, entity, manyFaceBrush, mapText, prismPoints, brushOf, sampleWad, simpleMap, trenchBroomMap, utf8, worldspawn } from '../helpers/fixturesQuake'

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 20261126)
const CASES = 240
const TIME_LIMIT_MS = 2000
const PICTURE_BYTES = QUAKE_THUMBNAIL.size * QUAKE_THUMBNAIL.size * 4
const MARKER = 'ZZSECRETZZ'
/** The most a stored map result may be: both lists full of capped names. */
const RESULT_CHARS = (QUAKE_STORE_LIMITS.textures + LIMITS.storedKeys) * (LIMITS.storedString + 40) + 100_000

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

const SEEDS = [
  simpleMap('valve'),
  simpleMap('standard'),
  trenchBroomMap(),
  mapText([
    worldspawn(
      [boxBrush({ texture: `C:/Users/${MARKER}/t`, trailing: '0 0 0' }), brushOf(prismPoints(24, 64, 32))],
      [
        ['wad', `C:/Users/${MARKER}/a.wad`],
        ['message', `/home/${MARKER}/m`],
        ['_tb_def', `external:C:/${MARKER}/d`],
      ],
    ),
    entity([['classname', 'info_player_start'], ['origin', '0 0 24'], ['angle', '1e999']]),
  ]),
]

const BAD = ['NaN', '1e999', '-1e999', '9'.repeat(300), '1e-999', '1048577', '-1048577', '0', '-0', 'inf']

function mutate(r: Rng): Uint8Array {
  const text = pick(r, SEEDS)
  const bytes = utf8(text)
  switch (int(r, 7)) {
    case 0:
      return bytes.slice(0, int(r, bytes.length + 1))
    case 1: {
      const out = bytes.slice()
      for (let i = 0, n = 1 + int(r, 16); i < n; i++) out[int(r, out.length)] = int(r, 256)
      return out
    }
    case 2: {
      const at = int(r, bytes.length + 1)
      return concatBytes(bytes.subarray(0, at), new Uint8Array(1 + int(r, 100)).map(() => int(r, 256)), bytes.subarray(at))
    }
    case 3: {
      const every = 1 + int(r, 12)
      let seen = 0
      return utf8(text.replace(/(?<= )-?\d+(?= )/g, (m) => (++seen % every === 0 ? pick(r, BAD) : m)))
    }
    case 4:
      // Many classnames and textures, some very long.
      return utf8(
        mapText([
          worldspawn(Array.from({ length: 1 + int(r, 500) }, (_, i) => boxBrush({ texture: `${'x'.repeat(int(r, 1500))}${i}` }))),
          ...Array.from({ length: int(r, 1200) }, (_, i) => entity([['classname', `${'c'.repeat(int(r, 2000))}${i}`]])),
        ]),
      )
    case 5:
      return utf8(mapText([worldspawn([manyFaceBrush(pick(r, [1, 3, 255, 256, 257, 1000]))], [['message', 'm'.repeat(int(r, 60_000))]])]))
    default:
      return utf8(pick(r, ['{'.repeat(100_000), '{\n'.repeat(50_000), '{ "version": 3 }', '{\n{\nbrushDef3\n', '']))
  }
}

function check(bytes: Uint8Array, workBudget: number | undefined): string | null {
  const { metadata, tags, image } = analyzeQuakeMap(bytes, { workBudget })
  if (metadata.thumbnail === 'error') return 'the thumbnail failed to draw'
  if (metadata.thumbnail === 'drawn' ? image?.length !== PICTURE_BYTES : image !== null) return 'the picture and its status disagree'
  const json = JSON.stringify(metadata)
  if (json.length > RESULT_CHARS) return 'the stored result is too large'
  if (metadata.classnames.length > LIMITS.storedKeys || metadata.textures.length > QUAKE_STORE_LIMITS.textures) return 'a list is over its cap'
  if (metadata.warnings.some((w) => w.lines.length > 3)) return 'too many warning lines'
  if (metadata.bounds && ![...metadata.bounds.min, ...metadata.bounds.max].every(Number.isFinite)) return 'non-finite bounds'
  if (metadata.spawn && ![...metadata.spawn.origin, metadata.spawn.yaw].every(Number.isFinite)) return 'non-finite spawn'
  if (/\/home\/ZZSECRET|C:.{1,12}ZZSECRET/.test(json) || tags.some((t) => t.includes(MARKER))) return 'a path from the file is stored'
  return null
}

describe(`fuzz: the quake-map analyzer path, ${CASES} cases`, () => {
  it('each returns or throws EngineParseError within the time limit, inside the caps', () => {
    const failures: string[] = []
    for (let i = 0; i < CASES; i++) {
      const r = mulberry32(BASE_SEED + i)
      const bytes = mutate(r)
      const budget = r() < 0.2 ? int(r, 20_000) : undefined
      const started = performance.now()
      try {
        const broken = check(bytes, budget)
        if (broken) failures.push(`seed ${BASE_SEED + i}: ${broken}`)
      } catch (e) {
        if (!(e instanceof EngineParseError)) failures.push(`seed ${BASE_SEED + i}: ${e instanceof Error ? e.name + ' ' + e.message.slice(0, 120) : e}`)
        else if (e.message.includes(MARKER)) failures.push(`seed ${BASE_SEED + i}: file text in an error`)
      }
      const ms = performance.now() - started
      if (ms > TIME_LIMIT_MS) failures.push(`seed ${BASE_SEED + i}: took ${Math.round(ms)} ms`)
    }
    expect(failures).toEqual([])
  }, 240_000)

  it('many valid 256-face brushes end in time as a flagged partial result', () => {
    const solid = brushOf(prismPoints(254, 512, 64))
    const bytes = utf8(mapText([worldspawn(Array.from({ length: 400 }, () => solid))]))
    const started = performance.now()
    const { metadata } = analyzeQuakeMap(bytes)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(metadata.boundsPartial).toBe(true)
    expect(metadata.brushes).toBe(400)
  }, 60_000)

  it('repeated analysis does not keep memory', () => {
    v8.setFlagsFromString('--expose-gc')
    const gc = vm.runInNewContext('gc') as () => void
    const bytes = utf8(mapText([worldspawn(Array.from({ length: 1500 }, (_, i) => boxBrush({ min: [i * 100, 0, 0], max: [i * 100 + 64, 64, 64], texture: `t${i}` })))]))
    const used = () => {
      gc()
      gc()
      const m = process.memoryUsage()
      return m.heapUsed + m.arrayBuffers
    }
    for (let i = 0; i < 5; i++) analyzeQuakeMap(bytes)
    const before = used()
    for (let i = 0; i < 40; i++) analyzeQuakeMap(bytes)
    expect(used() - before).toBeLessThan(40 * 1024 * 1024)
  }, 120_000)
})

describe('fuzz: hostile geometry through the thumbnail rasterizer', () => {
  /** A geometry of one drawable batch, made by hand so that no map limits shape it. */
  function rawGeometry(positions: Float32Array, indices: Uint32Array, frame: number): QuakeGeometry {
    const normals = new Float32Array(positions.length)
    for (let i = 2; i < normals.length; i += 3) normals[i] = 1
    return {
      positions,
      normals,
      uvs: new Float32Array(0),
      indices,
      batches: [{ texture: 0, surface: SURFACE.normal, indexStart: 0, indexCount: indices.length }],
      ranges: Uint32Array.of(0, indices.length, 0, 0),
      // The one brush: what the picture is framed on.
      brushBounds: Float32Array.of(-frame, -frame, -frame, frame, frame, frame),
      brushBuilt: Uint8Array.of(1),
      origin: [0, 0, 0],
      bounds: null,
      framingBounds: { min: [-frame, -frame, -frame], max: [frame, frame, frame] },
      polygons: indices.length / 3,
      droppedBrushes: { 'non-finite': 0, collinear: 0, 'out-of-bounds': 0, open: 0, 'too-few-faces': 0 },
      badTexturingFaces: 0,
      approximateUvFaces: 0,
      workUsed: 0,
      partial: null,
    }
  }

  const timed = (draw: () => ThumbnailResult, limitMs: number): ThumbnailResult => {
    const started = performance.now()
    const result = draw()
    expect(performance.now() - started).toBeLessThan(limitMs)
    expect(result.status).not.toBe('error')
    expect(result.pixelTests).toBeLessThanOrEqual(QUAKE_THUMBNAIL.pixelTests)
    expect(result.pixels?.length ?? PICTURE_BYTES).toBe(PICTURE_BYTES)
    return result
  }

  it('240 random geometries: any numbers, and indices past the end', () => {
    const values = [0, -0, 1, -1, 0.001, 64, 1048576, -1048576, 3e38, -3e38, Infinity, -Infinity, Number.NaN, 1e-45]
    for (let i = 0; i < 240; i++) {
      const r = mulberry32(BASE_SEED + 20_000 + i)
      const vertices = 3 + int(r, 300)
      const number = () => (r() < 0.5 ? pick(r, values) : (r() - 0.5) * pick(r, [1, 1000, 1e7]))
      const positions = new Float32Array(vertices * 3).map(number)
      const indices = new Uint32Array(3 * (1 + int(r, 200))).map(() => int(r, vertices + (r() < 0.1 ? 50 : 0)))
      const geometry = rawGeometry(positions, indices, pick(r, [1e-9, 1, 4096, 1048576, 3e38, Number.NaN]))
      geometry.normals.set(geometry.normals.map(() => (r() < 0.3 ? number() : r() * 2 - 1)))
      timed(() => drawThumbnail(geometry), TIME_LIMIT_MS)
    }
  }, 240_000)

  it.each<[string, number[]]>([
    ['zero-area', [0, 0, 0, 10, 0, 0, 20, 0, 0]],
    ['off-screen', [90_000, 90_000, 0, 90_100, 90_000, 0, 90_100, 90_100, 0]],
    ['smaller than a pixel', [0, 0, 0, 1e-4, 0, 0, 1e-4, 1e-4, 0]],
  ])('two million %s triangles cost setup only, in linear time', (_what, triangle) => {
    const indices = new Uint32Array(6_000_000).map((_, i) => i % 3)
    const result = timed(() => drawThumbnail(rawGeometry(Float32Array.from(triangle), indices, 100)), 5000)
    expect(result).toMatchObject({ status: 'nothing-to-draw', pixelTests: 0 })
  }, 30_000)

  it('two million screen-filling triangles stop at the pixel budget', () => {
    const indices = new Uint32Array(6_000_000).map((_, i) => i % 3)
    const huge = Float32Array.of(-1e6, -1e6, 0, 1e6, -1e6, 0, 0, 1e6, 0)
    expect(timed(() => drawThumbnail(rawGeometry(huge, indices, 100)), 10_000)).toMatchObject({ status: 'budget', pixels: null })
  }, 30_000)

  const analyzed = (brushes: string[]) => analyzeQuakeMap(utf8(mapText([worldspawn(brushes)])))
  const cube = (x: number, y: number, z: number, side: number) => boxBrush({ min: [x, y, z], max: [x + side, y + side, z + side] })

  it.each<[string, string[], string]>([
    ['thousands of screen-filling faces', Array.from({ length: 4000 }, (_, i) => cube(i % 3, 0, 0, 512)), 'budget'],
    ['one brush as large as the coordinate cap allows', [boxBrush({ min: [-1048576, -1048576, -1048576], max: [1048576, 1048576, 1048576] })], 'drawn'],
    ['a level of tiny brushes', Array.from({ length: 300 }, (_, i) => cube(i * 0.1, 0, 0, 0.05)), 'drawn'],
    ['stray brushes at the ends of the world', [...Array.from({ length: 200 }, (_, i) => cube(i * 80, 0, 0, 64)), cube(1_000_000, 1_000_000, 1_000_000, 64), cube(-1_000_000, -1_000_000, -1_000_000, 64)], 'drawn'],
    // The frame closes in on the cluster, so each of its 200 brushes fills the picture.
    ['a tiny cluster and a huge brush far away', [...Array.from({ length: 200 }, () => cube(0, 0, 0, 0.05)), cube(-1_000_000, -1_000_000, -1_000_000, 500_000)], 'budget'],
  ])('a map with %s ends in time', (_what, brushes, status) => {
    const started = performance.now()
    const { metadata } = analyzed(brushes)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(metadata.thumbnail).toBe(status)
  }, 30_000)

  it('repeated drawing does not keep memory', () => {
    v8.setFlagsFromString('--expose-gc')
    const gc = vm.runInNewContext('gc') as () => void
    const indices = new Uint32Array(3000).map((_, i) => i % 3)
    const geometry = rawGeometry(Float32Array.of(-50, -50, 0, 50, -50, 0, 0, 50, 0), indices, 100)
    const used = () => {
      gc()
      gc()
      const m = process.memoryUsage()
      return m.heapUsed + m.arrayBuffers
    }
    for (let i = 0; i < 5; i++) drawThumbnail(geometry)
    const before = used()
    for (let i = 0; i < 100; i++) drawThumbnail(geometry)
    expect(used() - before).toBeLessThan(20 * 1024 * 1024)
  }, 120_000)
})

describe('fuzz: the quake-wad path', () => {
  it('240 damaged WADs return or throw EngineParseError', () => {
    const failures: string[] = []
    for (let i = 0; i < 240; i++) {
      const r = mulberry32(BASE_SEED + 10_000 + i)
      let bytes = sampleWad(r() < 0.5 ? 'WAD2' : 'WAD3').slice()
      for (let k = 0, n = 1 + int(r, 12); k < n; k++) bytes[4 + int(r, bytes.length - 4)] = int(r, 256)
      if (r() < 0.3) bytes = bytes.slice(0, int(r, bytes.length + 1))
      try {
        const header = parseWadHeader(bytes.subarray(0, 12), bytes.length)
        const entries = parseWadDirectory(bytes.subarray(header.directoryOffset, header.directoryOffset + header.directoryBytes), header, bytes.length)
        const miptex = entries.map((e) => (e.kind === 'miptex' ? parseMiptexHeader(bytes.subarray(e.offset, e.offset + 40), e, bytes.length, header.kind) : undefined))
        const { metadata } = describeQuakeWad(header, entries, miptex, false)
        if (metadata.textures.length > QUAKE_STORE_LIMITS.wadTextures) failures.push(`case ${i}: over the cap`)
      } catch (e) {
        if (!(e instanceof EngineParseError)) failures.push(`case ${i}: ${e instanceof Error ? e.name : e}`)
      }
    }
    expect(failures).toEqual([])
  }, 60_000)
})
