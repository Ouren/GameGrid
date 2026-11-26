/**
 * Quake geometry gate, fuzz part (docs/engines/quake.md §2.2, §6): seeded random and hostile brushes
 * through parseMap and then buildGeometry. Nothing throws, every output is finite and in range, caps
 * hold, and each case ends within 2 s. Deterministic: case i uses a PRNG seeded with BASE_SEED + i;
 * set FUZZ_SEED to explore elsewhere.
 */
import path from 'node:path'
import { Worker } from 'node:worker_threads'

import { build as bundle } from 'esbuild'
import { describe, expect, it } from 'vitest'

import { buildGeometry, mapStructure, parseMap } from '@/engine/quake'
import { FALLBACK_TEXTURE, GEOMETRY_LIMITS, RANGE_STRIDE, type GeometryOptions, type QuakeGeometry } from '@/engine/quake/geometryTypes'
import type { QuakeMap } from '@/engine/quake/types'

import {
  boxBrush,
  boxPoints,
  brushOf,
  entity,
  mapText,
  prismPoints,
  standardTail,
  utf8,
  valveTail,
  worldspawn,
  type FacePoints,
  type Vec3,
} from '../helpers/fixturesQuake'

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 20261125)
const CASES = 360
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
const range = (r: Rng, lo: number, hi: number) => lo + r() * (hi - lo)

const HOSTILE = [NaN, Infinity, -Infinity, 1e308, -1e308, 1e200, 1e39, 1e-320, -1e-320, 0, -0, 1, -1, 1_048_576, -1_048_576, 1_048_577, 2_097_152, 1e-9, 0.005, 0.01, 0.02]
const TEXTURES = ['wall', 'floor', '*water', '!lava', 'sky1', '{fence', 'clip', 'special/trigger', '__TB_empty', '__proto__', 'constructor', 'a/b/c', 'x']
const CLASSES = ['worldspawn', 'func_door', 'func_wall', 'trigger_once', 'func_group', '__proto__', 'constructor', '']

function hostileTail(r: Rng): string {
  const n = (): string => String(r() < 0.5 ? pick(r, HOSTILE) : Math.round(range(r, -8, 8)))
  return r() < 0.5 ? valveTail([n(), n(), n()], n(), [n(), n(), n()], n(), n(), n(), n()) : standardTail(n(), n(), n(), n(), n())
}

const cross = (a: readonly number[], b: readonly number[]): [number, number, number] => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!]

/** Planes tangent to a sphere with random normals: usually a closed convex solid, sometimes open. */
function randomConvex(r: Rng): FacePoints[] {
  const centre = [range(r, -2000, 2000), range(r, -2000, 2000), range(r, -2000, 2000)]
  const radius = pick(r, [0.02, 1, 16, 256, 4000])
  const faces: FacePoints[] = []
  const count = 4 + int(r, r() < 0.1 ? 120 : 24)
  const snap = r() < 0.3 && radius >= 16
  for (let f = 0; f < count; f++) {
    const raw = [range(r, -1, 1), range(r, -1, 1), range(r, -1, 1)]
    const len = Math.hypot(...raw) || 1
    const n = raw.map((c) => c / len)
    // (p3 - p1) x (p2 - p1) = b x a = n when b = a x n.
    const a = cross(Math.abs(n[0]!) < 0.9 ? [1, 0, 0] : [0, 1, 0], n)
    const b = cross(a, n)
    const o = [0, 1, 2].map((i) => centre[i]! + n[i]! * radius)
    const scale = Math.max(radius, 16)
    const p = (v: readonly number[]): Vec3 => {
      const q = [0, 1, 2].map((i) => o[i]! + v[i]! * scale)
      return (snap ? q.map(Math.round) : q) as unknown as Vec3
    }
    faces.push([p([0, 0, 0]), p(a), p(b)])
  }
  return faces
}

/** Random points on a small grid: mostly broken brushes, with many coincidences. */
function randomPlanes(r: Rng): FacePoints[] {
  const v = (): Vec3 => [int(r, 9) * 8 - 32, int(r, 9) * 8 - 32, int(r, 9) * 8 - 32]
  return Array.from({ length: 1 + int(r, 30) }, () => [v(), v(), v()] as FacePoints)
}

function randomBox(r: Rng): FacePoints[] {
  const size = pick(r, [0.005, 0.015, 1, 64, 100000])
  const base = pick(r, [0, 12.5, 65536, 1_048_000, -1_048_576])
  const min: Vec3 = [base + int(r, 8), int(r, 8) * size, -int(r, 8)]
  return boxPoints(min, [min[0] + size, min[1] + size, min[2] + size])
}

/** A good solid, then damaged: nudged, repeated, reversed, removed or poisoned faces. */
function mutated(r: Rng): FacePoints[] {
  const start = r() < 0.5 ? randomBox(r) : prismPoints(3 + int(r, 20), range(r, 1, 500), range(r, 0.005, 200))
  let faces: number[][][] = start.map((f) => f.map((p) => [...p]))
  for (let i = 0, n = 1 + int(r, 6); i < n && faces.length > 0; i++) {
    const f = int(r, faces.length)
    const kind = int(r, 7)
    if (kind === 0) faces[f]![int(r, 3)]![int(r, 3)]! += pick(r, [-1, 1]) * pick(r, [1e-9, 0.005, 0.0099, 0.0101, 0.05, 10])
    else if (kind === 1) {
      // A near-coplanar copy.
      const copy = faces[f]!.map((p) => [...p])
      copy[int(r, 3)]![int(r, 3)]! += pick(r, [0, 1e-12, 0.001, 0.011])
      faces.splice(int(r, faces.length + 1), 0, copy)
    } else if (kind === 2) faces[f] = [faces[f]![0]!, faces[f]![2]!, faces[f]![1]!]
    else if (kind === 3) faces.splice(f, 1)
    else if (kind === 4) faces[f]![int(r, 3)]![int(r, 3)] = pick(r, HOSTILE)
    else if (kind === 5) faces[f]![1] = [...faces[f]![0]!]
    else faces = [...faces, ...faces.map((x) => x.map((p) => [...p]))].slice(0, 256)
  }
  if (faces.length === 0) faces = [[[0, 0, 0], [0, 0, 0], [0, 0, 0]]]
  return faces as unknown as FacePoints[]
}

function allHostile(r: Rng): FacePoints[] {
  const v = (): Vec3 => [pick(r, HOSTILE), pick(r, HOSTILE), pick(r, HOSTILE)]
  return Array.from({ length: 1 + int(r, 12) }, () => [v(), v(), v()] as FacePoints)
}

const GENERATORS = [randomConvex, randomPlanes, randomBox, mutated, mutated, allHostile]

function randomBrush(r: Rng): string {
  const faces = pick(r, GENERATORS)(r)
  const textures = Array.from({ length: 1 + int(r, 4) }, () => (r() < 0.8 ? pick(r, TEXTURES) : `t${int(r, 60)}`))
  const tails = Array.from({ length: 1 + int(r, 3) }, () => hostileTail(r))
  return brushOf(faces, textures, r() < 0.5 ? tails : valveTail([1, 0, 0], 0, [0, -1, 0], 0, 0, 1, 1))
}

function randomMap(r: Rng): string {
  const entities = [worldspawn(Array.from({ length: int(r, 6) }, () => randomBrush(r)))]
  for (let i = 0, n = int(r, 4); i < n; i++) {
    entities.push(entity([['classname', pick(r, CLASSES)]], Array.from({ length: int(r, 4) }, () => randomBrush(r))))
  }
  return mapText(entities)
}

function randomOptions(r: Rng): GeometryOptions {
  const o: GeometryOptions = {}
  if (r() < 0.4) return o
  if (r() < 0.4) o.workBudget = int(r, pick(r, [2, 100, 2000, 100000]))
  if (r() < 0.4) o.maxVertices = int(r, pick(r, [2, 30, 300]))
  // At least one batch for each surface.
  if (r() < 0.4) o.maxBatches = 8 + int(r, 12)
  if (r() < 0.5) o.textureSizes = Array.from({ length: int(r, 40) }, () => pick(r, [0, 1, 16, 64, 4096]))
  return o
}

function allFinite(a: Float32Array): boolean {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i]!)) return false
  return true
}

/** The invariants of every result, collected as text so large results stay fast. */
function problems(map: QuakeMap, g: QuakeGeometry, options: GeometryOptions = {}): string[] {
  const out: string[] = []
  const check = (ok: boolean, what: string) => {
    if (!ok && out.length < 10 && !out.includes(what)) out.push(what)
  }
  const vertices = g.positions.length / 3
  const maxVertices = Math.min(options.maxVertices ?? Infinity, GEOMETRY_LIMITS.vertices)
  const budget = Math.min(options.workBudget ?? Infinity, GEOMETRY_LIMITS.workBudget)
  check(Number.isInteger(vertices) && vertices <= maxVertices, 'vertex count')
  check(g.normals.length === vertices * 3 && g.uvs.length === vertices * 2 && g.indices.length % 3 === 0, 'array lengths')
  for (const a of [g.positions, g.normals, g.uvs, g.indices, g.ranges, g.brushBounds, g.brushBuilt]) {
    check(a.byteOffset === 0 && a.byteLength === a.buffer.byteLength, 'array is not exact-length')
  }
  check(allFinite(g.positions), 'non-finite position')
  check(allFinite(g.normals), 'non-finite normal')
  check(allFinite(g.uvs), 'non-finite uv')
  check(allFinite(g.brushBounds), 'non-finite brush bounds')
  check(g.origin.every(Number.isFinite), 'non-finite origin')
  for (let i = 0; i < vertices; i++) {
    check(Math.abs(Math.hypot(g.normals[i * 3]!, g.normals[i * 3 + 1]!, g.normals[i * 3 + 2]!) - 1) < 1e-4, 'normal not unit')
  }
  for (let i = 0; i < g.indices.length; i++) check(g.indices[i]! < vertices, 'index out of range')
  check(g.workUsed >= 0 && g.workUsed <= budget, `work ${g.workUsed} over ${budget}`)
  check(g.partial === null || g.partial === 'work' || g.partial === 'vertices', 'partial value')

  let next = 0
  const keys = new Set<string>()
  let surface = -1
  let texture = -2
  for (const b of g.batches) {
    check(b.indexStart === next && b.indexCount > 0 && b.indexCount % 3 === 0, 'batch tiling')
    next += b.indexCount
    check(b.texture === FALLBACK_TEXTURE || (b.texture >= 0 && b.texture < map.textureNames.length), 'batch texture')
    check(!keys.has(`${b.surface}/${b.texture}`), 'repeated batch')
    keys.add(`${b.surface}/${b.texture}`)
    check(b.surface >= surface, 'batches not sorted by surface')
    if (b.surface !== surface) texture = -2
    surface = b.surface
    if (b.texture !== FALLBACK_TEXTURE) {
      check(b.texture > texture, 'batches not sorted by texture')
      texture = b.texture
    }
  }
  check(next === g.indices.length, 'batches do not cover the indices')
  check(g.batches.length <= Math.min(options.maxBatches ?? Infinity, GEOMETRY_LIMITS.batches), 'batch cap')

  check(g.brushBuilt.length === map.brushCount && g.brushBounds.length === map.brushCount * 6, 'per-brush lengths')
  check(g.ranges.length % RANGE_STRIDE === 0, 'range stride')
  next = 0
  const triangles = new Int32Array(map.brushCount)
  for (let at = 0; at < g.ranges.length; at += RANGE_STRIDE) {
    const [start, count, brush, owner] = [g.ranges[at]!, g.ranges[at + 1]!, g.ranges[at + 2]!, g.ranges[at + 3]!]
    check(start === next && count > 0 && count % 3 === 0, 'range tiling')
    next = start + count
    check(brush < map.brushCount && g.brushBuilt[brush] === 1, 'range brush')
    check(owner === map.brushEntity[brush], 'range entity')
    triangles[brush]! += count / 3
    for (let i = start; i < start + count && i < g.indices.length; i++) {
      const v = g.indices[i]!
      for (let a = 0; a < 3; a++) {
        const p = g.positions[v * 3 + a]! + g.origin[a]!
        // Float32 positions can be 2^21 from the origin, where the spacing is 0.25.
        check(p >= g.brushBounds[brush * 6 + a]! - 0.3 && p <= g.brushBounds[brush * 6 + 3 + a]! + 0.3, 'vertex outside its brush box')
        check(Math.abs(p) <= GEOMETRY_LIMITS.coordinate + 0.3, 'vertex beyond the cap')
      }
    }
  }
  check(next === g.indices.length, 'ranges do not cover the indices')

  let built = 0
  for (let b = 0; b < map.brushCount; b++) {
    const box = g.brushBounds.subarray(b * 6, b * 6 + 6)
    if (g.brushBuilt[b] === 1) {
      built++
      // A closed solid of at least 4 faces has at least 4 triangles.
      check(triangles[b]! >= 4, 'built brush with too few triangles')
      for (let a = 0; a < 3; a++) {
        check(box[a]! <= box[a + 3]!, 'inverted brush box')
        check(g.bounds !== null && box[a]! >= g.bounds.min[a]! - 0.3 && box[a + 3]! <= g.bounds.max[a]! + 0.3, 'brush box outside bounds')
      }
    } else {
      check(g.brushBuilt[b] === 0 && triangles[b] === 0 && box.every((v) => v === 0), 'unbuilt brush has data')
    }
  }
  check(g.polygons >= built * 4, 'polygon count')
  const dropped = Object.values(g.droppedBrushes).reduce((a, b) => a + b, 0)
  check(g.partial === null ? built + dropped === map.brushCount : built + dropped < map.brushCount, `built ${built} + dropped ${dropped} of ${map.brushCount}, partial ${g.partial}`)
  check((g.bounds === null) === (built === 0) && (g.framingBounds === null) === (built === 0), 'bounds nullness')
  if (g.bounds && g.framingBounds) {
    for (let a = 0; a < 3; a++) {
      check(Number.isFinite(g.bounds.min[a]!) && Number.isFinite(g.bounds.max[a]!), 'non-finite bounds')
      check(g.framingBounds.min[a]! >= g.bounds.min[a]! - 0.3 && g.framingBounds.max[a]! <= g.bounds.max[a]! + 0.3, 'framing outside bounds')
    }
  }
  check(g.badTexturingFaces >= 0 && g.badTexturingFaces <= map.faceCount && g.approximateUvFaces <= map.faceCount, 'face counters')
  return out
}

function run(map: QuakeMap, options?: GeometryOptions): { g: QuakeGeometry; ms: number } {
  const structure = mapStructure(map)
  const started = performance.now()
  const g = buildGeometry(map, structure, options)
  return { g, ms: performance.now() - started }
}

/**
 * For solids of modest size: each vertex is inside every plane of its brush, and no triangle faces
 * inward by more than the on-plane tolerance allows.
 */
function convexProblems(map: QuakeMap, g: QuakeGeometry): string[] {
  const out: string[] = []
  const position = (v: number) => [0, 1, 2].map((a) => g.positions[v * 3 + a]! + g.origin[a]!)
  for (let r = 0; r < g.ranges.length && out.length < 5; r += RANGE_STRIDE) {
    const [start, count, brush] = [g.ranges[r]!, g.ranges[r + 1]!, g.ranges[r + 2]!]
    let worst = 0
    for (let f = map.brushFaceStart[brush]!; f < map.brushFaceStart[brush + 1]!; f++) {
      const p = map.facePoints.subarray(f * 9, f * 9 + 9)
      const u = [p[3]! - p[0]!, p[4]! - p[1]!, p[5]! - p[2]!]
      const v = [p[6]! - p[0]!, p[7]! - p[1]!, p[8]! - p[2]!]
      const n = cross(v, u)
      const length = Math.hypot(...n)
      for (let i = start; i < start + count; i++) {
        const q = position(g.indices[i]!)
        worst = Math.max(worst, (n[0] * (q[0]! - p[0]!) + n[1] * (q[1]! - p[1]!) + n[2] * (q[2]! - p[2]!)) / length)
      }
    }
    if (worst > 0.05) out.push(`brush ${brush}: a vertex is ${worst} outside the solid`)
    for (let i = start; i < start + count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => position(g.indices[i + k]!)) as [number[], number[], number[]]
      const u = [0, 1, 2].map((k) => b[k]! - a[k]!)
      const v = [0, 1, 2].map((k) => c[k]! - a[k]!)
      const face = cross(u, v)
      const n = g.normals.subarray(g.indices[i]! * 3, g.indices[i]! * 3 + 3)
      const facing = face[0] * n[0]! + face[1] * n[1]! + face[2] * n[2]!
      const slack = 0.03 * Math.max(Math.hypot(...u), Math.hypot(...v)) + 1e-3
      if (facing < -slack) {
        out.push(`brush ${brush}: inward triangle ${facing}`)
        break
      }
    }
  }
  return out
}

describe('quake geometry fuzz', () => {
  it(`${CASES} seeded random and hostile maps`, () => {
    const failures: string[] = []
    let built = 0
    let dropped = 0
    for (let i = 0; i < CASES && failures.length < 8; i++) {
      const seed = BASE_SEED + i
      const r = mulberry32(seed)
      // A parse failure here is a fault of the generator, so it is not caught.
      const map = parseMap(utf8(randomMap(r)))
      const options = randomOptions(r)
      try {
        const { g, ms } = run(map, options)
        const found = problems(map, g, options)
        if (ms > TIME_LIMIT_MS) found.push(`took ${ms.toFixed(0)} ms`)
        expect(run(map, options).g).toEqual(g)
        if (found.length > 0) failures.push(`seed ${seed}: ${found.join('; ')}`)
        built += [...g.brushBuilt].filter(Boolean).length
        dropped += Object.values(g.droppedBrushes).reduce((a, b) => a + b, 0)
      } catch (error) {
        failures.push(`seed ${seed}: ${error instanceof Error ? error.stack : String(error)}`)
      }
    }
    expect(failures).toEqual([])
    // The generators exercise both outcomes.
    expect(built).toBeGreaterThan(100)
    expect(dropped).toBeGreaterThan(100)
  })

  it('200 random convex solids stay inside their own planes', () => {
    const failures: string[] = []
    let built = 0
    for (let i = 0; i < 200 && failures.length < 8; i++) {
      const seed = BASE_SEED + 100_000 + i
      const map = parseMap(utf8(mapText([worldspawn([brushOf(randomConvex(mulberry32(seed)))])])))
      const { g, ms } = run(map)
      const found = [...problems(map, g), ...convexProblems(map, g)]
      if (ms > TIME_LIMIT_MS) found.push(`took ${ms.toFixed(0)} ms`)
      if (found.length > 0) failures.push(`seed ${seed}: ${found.join('; ')}`)
      built += g.brushBuilt[0]!
    }
    expect(failures).toEqual([])
    expect(built).toBeGreaterThan(50)
  })

  it('many valid 256-face brushes end as a flagged partial result', () => {
    const brushes = Array.from({ length: 400 }, (_, i) => brushOf(prismPoints(254, 1024, 64, [(i % 20) * 3000, Math.floor(i / 20) * 3000, 0])))
    const map = parseMap(utf8(mapText([worldspawn(brushes)])))
    expect(map.faceCount).toBe(400 * 256)
    const { g, ms } = run(map, { workBudget: Number.MAX_SAFE_INTEGER })
    expect(ms).toBeLessThan(TIME_LIMIT_MS)
    expect(g.partial).toBe('work')
    expect(g.workUsed).toBeLessThanOrEqual(GEOMETRY_LIMITS.workBudget)
    expect(g.workUsed).toBeGreaterThan(GEOMETRY_LIMITS.workBudget * 0.9)
    const built = [...g.brushBuilt].filter(Boolean).length
    expect(built).toBeGreaterThan(0)
    expect(built).toBeLessThan(400)
    // Only whole brushes.
    expect(g.polygons).toBe(built * 256)
    expect(g.indices.length).toBe(built * (254 * 6 + 2 * 252 * 3))
    expect(problems(map, g)).toEqual([])
    expect(run(map).g).toEqual(g)
  })

  it('256 near-identical planes in each of 200 brushes stay within the time limit', () => {
    const box = boxPoints([0, 0, 0], [64, 64, 64])
    const brushes = Array.from({ length: 200 }, (_, b) =>
      brushOf(
        Array.from({ length: 256 }, (_, f) => {
          // Copies of the top face are lifted by up to 0.02.
          const lift = f % 6 === 4 ? ((f + b) % 40) * 0.0005 : 0
          return box[f % 6]!.map((p) => [p[0], p[1], p[2] + lift]) as unknown as FacePoints
        }),
      ),
    )
    const map = parseMap(utf8(mapText([worldspawn(brushes)])))
    const { g, ms } = run(map)
    expect(ms).toBeLessThan(TIME_LIMIT_MS)
    expect(problems(map, g)).toEqual([])
  })

  it('a large map stays within memory and returns exact-length arrays', () => {
    const count = 20_000
    const brushes = Array.from({ length: count }, (_, i) => {
      const x = (i % 200) * 128
      const y = Math.floor(i / 200) * 128
      return boxBrush({ min: [x, y, 0], max: [x + 64, y + 64, 64] })
    })
    const map = parseMap(utf8(mapText([worldspawn(brushes)])))
    const { g, ms } = run(map)
    expect(ms).toBeLessThan(10_000)
    expect(g.partial).toBeNull()
    expect(g.positions.length).toBe(count * 24 * 3)
    expect(g.indices.length).toBe(count * 36)
    expect(g.ranges.length).toBe(count * RANGE_STRIDE)
    expect(problems(map, g)).toEqual([])
  })

  it('builds 960,000 vertices inside a small JavaScript heap', async () => {
    const count = 40_000
    const brushes = Array.from({ length: count }, (_, i) => {
      const x = (i % 200) * 128
      const y = Math.floor(i / 200) * 128
      return boxBrush({ min: [x, y, 0], max: [x + 64, y + 64, 64] })
    })
    const map = parseMap(utf8(mapText([worldspawn(brushes)])))
    const bundled = await bundle({
      entryPoints: [path.resolve('src/engine/quake/index.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    })
    const code = `${bundled.outputFiles[0]!.text}
      const { parentPort, workerData } = require('node:worker_threads')
      const g = module.exports.buildGeometry(workerData.map, workerData.structure)
      parentPort.postMessage({ vertices: g.positions.length / 3, partial: g.partial })`
    // The map is parsed here, so the worker's heap holds only the code, the map's small objects and
    // what the build allocates. Typed array contents live outside this limit. One object for each
    // vertex would not fit.
    const worker = new Worker(code, {
      eval: true,
      workerData: { map, structure: mapStructure(map) },
      resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8 },
    })
    try {
      const result = await new Promise((resolve, reject) => {
        worker.once('message', resolve)
        worker.once('error', reject)
        worker.once('exit', (status) => reject(new Error(`worker exited with ${status} and no result`)))
      })
      expect(result).toEqual({ vertices: count * 24, partial: null })
    } finally {
      await worker.terminate()
    }
  })
})
