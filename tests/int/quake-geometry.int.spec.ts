/**
 * Quake brush geometry, hand-computed expectations (docs/engines/quake.md §2.2 to §2.4, §2.7, §6).
 * An independent check written from the design and the interface, through the public API only.
 */
import { describe, expect, it } from 'vitest'

import { buildGeometry, mapStructure, parseMap, surfaceFor } from '@/engine/quake'
import { FALLBACK_TEXTURE, GEOMETRY_LIMITS, RANGE_STRIDE, SURFACE, type GeometryOptions, type QuakeGeometry } from '@/engine/quake/geometryTypes'
import type { QuakeMap } from '@/engine/quake/types'

import {
  boxBrush,
  boxPoints,
  brushOf,
  entity,
  mapText,
  prismPoints,
  standardTail,
  trenchBroomMap,
  utf8,
  VALVE_TAIL,
  valveTail,
  wedgePoints,
  worldspawn,
  type FacePoints,
  type Vec3,
} from '../helpers/fixturesQuake'

type V3 = [number, number, number]

function build(text: string, options?: GeometryOptions): { map: QuakeMap; g: QuakeGeometry } {
  const map = parseMap(utf8(text))
  return { map, g: buildGeometry(map, mapStructure(map), options) }
}
const world = (...brushes: string[]) => mapText([worldspawn(brushes)])
const one = (brush: string, options?: GeometryOptions) => build(world(brush), options).g

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const read3 = (a: Float32Array, i: number): V3 => [a[i * 3]!, a[i * 3 + 1]!, a[i * 3 + 2]!]
/** Vertex position back in map coordinates. */
const at = (g: QuakeGeometry, i: number): V3 => {
  const p = read3(g.positions, i)
  return [p[0] + g.origin[0], p[1] + g.origin[1], p[2] + g.origin[2]]
}
const vertexCount = (g: QuakeGeometry) => g.positions.length / 3
const triangleCount = (g: QuakeGeometry) => g.indices.length / 3
const totalDropped = (g: QuakeGeometry) => Object.values(g.droppedBrushes).reduce((a, b) => a + b, 0)

function expectNear(actual: ArrayLike<number>, expected: readonly number[], tolerance = 1e-4) {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < expected.length; i++) {
    expect(Math.abs(actual[i]! - expected[i]!), `[${i}] ${actual[i]} vs ${expected[i]}`).toBeLessThanOrEqual(tolerance)
  }
}

/** Every triangle is counterclockwise seen from outside, with one unit normal on all three corners. */
function expectOutwardWinding(g: QuakeGeometry) {
  for (let t = 0; t < g.indices.length; t += 3) {
    const [i, j, k] = [g.indices[t]!, g.indices[t + 1]!, g.indices[t + 2]!]
    const n = read3(g.normals, i)
    expect(Math.hypot(...n)).toBeCloseTo(1, 5)
    expectNear(read3(g.normals, j), n, 1e-6)
    expectNear(read3(g.normals, k), n, 1e-6)
    const c = cross(sub(at(g, j), at(g, i)), sub(at(g, k), at(g, i)))
    // The geometric normal and the stored one agree.
    expect(dot(c, n) / Math.hypot(...c)).toBeCloseTo(1, 4)
  }
}

/** Vertex indices of the face whose normal is `normal`. */
function faceVertices(g: QuakeGeometry, normal: V3): number[] {
  const len = Math.hypot(...normal)
  const out: number[] = []
  for (let i = 0; i < vertexCount(g); i++) if (dot(read3(g.normals, i), normal) / len > 0.99999) out.push(i)
  return out
}

/** Checks every vertex of a face against a UV formula in map coordinates, up to the per-face whole shift. */
function expectFaceUvs(g: QuakeGeometry, normal: V3, raw: (p: V3) => [number, number]) {
  const verts = faceVertices(g, normal)
  expect(verts.length).toBeGreaterThanOrEqual(3)
  // The fixtures use whole-number corners: remove the rebuild noise before taking the floor.
  const values = verts.map((i) => raw(at(g, i).map((c) => Math.round(c * 1000) / 1000) as V3))
  const shift = [0, 1].map((a) => Math.floor(Math.min(...values.map((v) => v[a]!)) + 1e-9))
  verts.forEach((i, k) => {
    expectNear([g.uvs[i * 2]!, g.uvs[i * 2 + 1]!], [values[k]![0] - shift[0]!, values[k]![1] - shift[1]!])
  })
}

const AXES: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const NO_DROPS = { 'non-finite': 0, collinear: 0, 'out-of-bounds': 0, open: 0, 'too-few-faces': 0 }

function expectEmpty(g: QuakeGeometry) {
  expect(g.positions.length).toBe(0)
  expect(g.normals.length).toBe(0)
  expect(g.uvs.length).toBe(0)
  expect(g.indices.length).toBe(0)
  expect(g.ranges.length).toBe(0)
  expect(g.batches).toEqual([])
  expect(g.polygons).toBe(0)
  expect(g.bounds).toBeNull()
  expect(g.framingBounds).toBeNull()
  expect(g.origin.map((c) => c + 0)).toEqual([0, 0, 0])
}

describe('quake geometry: solids', () => {
  it('builds a unit cube: 6 polygons, 12 outward triangles, exact bounds', () => {
    const g = one(boxBrush({ min: [0, 0, 0], max: [1, 1, 1] }))
    expect(g.polygons).toBe(6)
    expect(triangleCount(g)).toBe(12)
    expect(vertexCount(g)).toBe(24)
    expect(g.normals.length).toBe(72)
    expect(g.uvs.length).toBe(48)
    expect(g.partial).toBeNull()
    expect(g.droppedBrushes).toEqual(NO_DROPS)
    expect([...g.brushBuilt]).toEqual([1])
    expectNear(g.bounds!.min, [0, 0, 0], 1e-6)
    expectNear(g.bounds!.max, [1, 1, 1], 1e-6)
    expectNear(g.framingBounds!.min, [0, 0, 0], 1e-6)
    expectNear(g.framingBounds!.max, [1, 1, 1], 1e-6)
    expectNear([...g.brushBounds], [0, 0, 0, 1, 1, 1], 1e-6)
    expectNear(g.origin, [0.5, 0.5, 0.5], 1e-6)
    for (const c of g.positions) expect(Math.abs(Math.abs(c) - 0.5)).toBeLessThan(1e-6)
    expectOutwardWinding(g)
    for (const n of AXES) {
      const verts = faceVertices(g, n)
      expect(verts.length).toBe(4)
      // On the right side of the cube.
      for (const i of verts) expect(dot(sub(at(g, i), [0.5, 0.5, 0.5]), n)).toBeCloseTo(0.5, 6)
      expect(new Set(verts.map((i) => at(g, i).map((c) => Math.round(c)).join())).size).toBe(4)
    }
  })

  it('does not grow a large box by the epsilon', () => {
    const g = one(boxBrush({ min: [-4096, -2048, -1024], max: [4096, 2048, 1024] }))
    expectNear(g.bounds!.min, [-4096, -2048, -1024], 1e-5)
    expectNear(g.bounds!.max, [4096, 2048, 1024], 1e-5)
    expectOutwardWinding(g)
  })

  it('puts new vertices on the true cutting plane', () => {
    // The cube with the edge x + z <= 100 cut off.
    const cut: FacePoints = [[64, 0, 36], [36, 0, 64], [64, 1, 36]]
    const g = one(brushOf([...boxPoints([0, 0, 0], [64, 64, 64]), cut]))
    expect(g.polygons).toBe(7)
    expectNear(g.bounds!.max, [64, 64, 64], 1e-5)
    const verts = faceVertices(g, [1, 0, 1])
    expect(verts.length).toBe(4)
    for (const i of verts) {
      const p = at(g, i)
      expect(Math.abs(p[0] + p[2] - 100)).toBeLessThan(1e-4)
    }
    expectOutwardWinding(g)
  })

  it('builds a wedge: 5 polygons, 8 triangles', () => {
    const g = one(brushOf(wedgePoints(64)))
    expect(g.polygons).toBe(5)
    expect(triangleCount(g)).toBe(8)
    expect(vertexCount(g)).toBe(18)
    expectNear(g.bounds!.min, [0, 0, 0], 1e-5)
    expectNear(g.bounds!.max, [64, 64, 64], 1e-5)
    expect(faceVertices(g, [1, 0, 1]).length).toBe(4)
    expect(faceVertices(g, [0, 1, 0]).length).toBe(3)
    for (let i = 0; i < vertexCount(g); i++) expect(at(g, i)[0] + at(g, i)[2]).toBeLessThanOrEqual(64 + 1e-4)
    expectOutwardWinding(g)
  })

  it('builds a 32-sided prism as fans', () => {
    const g = one(brushOf(prismPoints(32, 256, 128)))
    expect(g.polygons).toBe(34)
    expect(triangleCount(g)).toBe(32 * 2 + 2 * 30)
    expect(vertexCount(g)).toBe(32 * 4 + 2 * 32)
    expectNear(g.bounds!.min, [-256, -256, 0], 1e-3)
    expectNear(g.bounds!.max, [256, 256, 128], 1e-3)
    expectOutwardWinding(g)
    const cap = new Set(faceVertices(g, [0, 0, 1]))
    const triangles: number[][] = []
    for (let t = 0; t < g.indices.length; t += 3) {
      if (cap.has(g.indices[t]!)) triangles.push([...g.indices.subarray(t, t + 3)])
    }
    expect(triangles.length).toBe(30)
    // A fan: one vertex is in every triangle.
    expect(triangles[0]!.some((v) => triangles.every((tri) => tri.includes(v)))).toBe(true)
  })

  it('is deterministic and does not change its input', () => {
    const map = parseMap(utf8(world(brushOf(prismPoints(17, 100, 40)), brushOf(wedgePoints()), boxBrush())))
    const structure = mapStructure(map)
    const points = map.facePoints.slice()
    const texturing = map.faceTexturing.slice()
    const a = buildGeometry(map, structure)
    const b = buildGeometry(map, structure)
    expect(a).toEqual(b)
    expect(map.facePoints).toEqual(points)
    expect(map.faceTexturing).toEqual(texturing)
    expect(a.workUsed).toBeGreaterThan(0)
  })

  it('returns an empty result for a map with no brushes', () => {
    for (const text of ['', mapText([worldspawn()]), mapText([entity([['classname', 'light'], ['origin', '1 2 3']])])]) {
      const { g } = build(text)
      expectEmpty(g)
      expect(g.brushBuilt.length).toBe(0)
      expect(g.brushBounds.length).toBe(0)
      expect(g.partial).toBeNull()
    }
  })
})

describe('quake geometry: duplicate and near-coplanar planes', () => {
  const box = boxPoints([0, 0, 0], [64, 64, 64])

  it('keeps the first of two identical planes', () => {
    const { map, g } = build(world(brushOf([...box, box[4]!], ['a', 'a', 'a', 'a', 'first', 'a', 'second'])))
    expect(g.polygons).toBe(6)
    expect(triangleCount(g)).toBe(12)
    const used = g.batches.map((b) => map.textureNames[b.texture]!)
    expect(used.sort()).toEqual(['a', 'first'])
    expectOutwardWinding(g)
  })

  it('drops the same plane written with other points', () => {
    const again: FacePoints = [[7, 9, 64], [7, 41, 64], [23, 9, 64]]
    const g = one(brushOf([again, ...box]))
    expect(g.polygons).toBe(6)
    expect(triangleCount(g)).toBe(12)
  })

  it('many copies of every plane still give a cube', () => {
    const g = one(brushOf(Array.from({ length: 60 }, (_, i) => box[i % 6]!)))
    expect(g.polygons).toBe(6)
    expect(vertexCount(g)).toBe(24)
  })

  it.each([0.000001, 0.005, 0.0099, 0.0101, 0.05])('survives a second top tilted by %d without growing the solid', (lift) => {
    const tilted: FacePoints = [[0, 0, 64], [0, 64, 64], [64, 0, 64 + lift]]
    const g = one(brushOf([...box, tilted]))
    expect(g.brushBuilt[0]).toBe(1)
    expect(g.bounds!.max[2]).toBeLessThanOrEqual(64 + 0.0101)
    expect(g.bounds!.max[2]).toBeGreaterThanOrEqual(64 - 1e-5)
    expectNear(g.bounds!.max.slice(0, 2), [64, 64], 0.0101)
    for (const c of g.positions) expect(Number.isFinite(c)).toBe(true)
  })

  it('handles a nearly coplanar plane that leaves an empty polygon far from the origin', () => {
    const far = boxPoints([900000, 900000, 900000], [900064, 900064, 900064])
    const above: FacePoints = [[900000, 900000, 900064.02], [900000, 900064, 900064.02], [900064, 900000, 900064.02]]
    const g = one(brushOf([above, ...far]))
    expect(g.polygons).toBe(6)
    expectNear(g.bounds!.max, [900064, 900064, 900064], 0.001)
  })

  it('has no vertices closer than the merge distance inside a face', () => {
    // A cut that shaves 0.004 off one edge makes pairs of near-equal vertices.
    const sliver: FacePoints = [[64, 0, 63.996], [63.996, 0, 64], [64, 1, 63.996]]
    const g = one(brushOf([...box, sliver]))
    expect(g.brushBuilt[0]).toBe(1)
    for (const n of AXES) {
      const verts = faceVertices(g, n)
      for (const i of verts) {
        for (const j of verts) if (i < j) expect(Math.hypot(...sub(at(g, i), at(g, j)))).toBeGreaterThan(0.0099)
      }
    }
  })
})

describe('quake geometry: planes within the tolerance of each other that are not duplicates', () => {
  const box = boxPoints([-512, -512, -64], [512, 512, 0])
  const [sides, top] = [[box[0]!, box[1]!, box[2]!, box[3]!, box[5]!], box[4]!]
  const TOP_AREA = 1024 * 1024
  /** z <= k x: through the origin, so it differs from the top by k x. */
  const tilted = (k: number): FacePoints => [[0, 0, 0], [0, 1_000_000, 0], [1_000_000, 0, k * 1_000_000]]

  /** The area of each polygon that faces up, told apart by normal. */
  function topAreas(g: QuakeGeometry): number[] {
    const areas = new Map<string, number>()
    for (let t = 0; t < g.indices.length; t += 3) {
      const [i, j, k] = [g.indices[t]!, g.indices[t + 1]!, g.indices[t + 2]!]
      const n = read3(g.normals, i)
      if (n[2] < 0.99) continue
      const area = Math.hypot(...cross(sub(at(g, j), at(g, i)), sub(at(g, k), at(g, i)))) / 2
      areas.set(n.join(), (areas.get(n.join()) ?? 0) + area)
    }
    return [...areas.values()]
  }

  function expectOneTop(g: QuakeGeometry) {
    expect(g.polygons).toBe(6)
    expect(vertexCount(g)).toBe(24)
    const areas = topAreas(g)
    expect(areas.length).toBe(1)
    expect(Math.abs(areas[0]! - TOP_AREA)).toBeLessThan(1)
  }

  function expectTwoHalves(g: QuakeGeometry) {
    expect(g.polygons).toBe(7)
    const areas = topAreas(g)
    expect(areas.length).toBe(2)
    for (const area of areas) expect(Math.abs(area - TOP_AREA / 2)).toBeLessThan(1)
  }

  it.each([2e-6, 1e-5, 1.9e-5])('draws the surface once for a tilt of %d, keeping the first face', (k) => {
    const { map, g } = build(world(brushOf([...sides, top, tilted(k)], ['s', 's', 's', 's', 's', 'first', 'second'])))
    expectOneTop(g)
    expect(g.batches.map((b) => map.textureNames[b.texture]!).sort()).toEqual(['first', 's'])
    expectOutwardWinding(g)
    expectConsistentRanges(map, g)
  })

  it('splits a face between planes that differ by more than the tolerance', () => {
    expectTwoHalves(one(brushOf([...sides, top, tilted(4e-5)])))
  })

  // Each half is within the tolerance of the other's plane, but neither lies over the other.
  it.each<[string, FacePoints[]]>([
    ['the tilted top first', [tilted(1.9e-5), top, ...sides]],
    ['the level top first', [top, tilted(1.9e-5), ...sides]],
  ])('keeps both halves when two such planes split each other: %s', (_label, faces) => {
    expectTwoHalves(one(brushOf(faces)))
  })

  // One polygon is whole and the other is a half of it.
  it.each<[string, FacePoints[]]>([
    ['the tilted top first', [tilted(1.9e-5), ...sides, top]],
    ['the level top first', [top, ...sides, tilted(1.9e-5)]],
  ])('drops a half that lies on a whole face: %s', (_label, faces) => {
    expectOneTop(one(brushOf(faces)))
  })

  it('drops an earlier triangle that a later whole face covers', () => {
    // 0.009 below the top at one corner, 0.009 above at two and 0.027 above at the fourth: the
    // second plane keeps only a triangle, and the top stays whole.
    const skew: FacePoints = [[0, 0, 0.009], [0, 512, 0.018], [512, 0, 0.018]]
    const g = one(brushOf([...sides, skew, top]))
    expectOneTop(g)
    for (const i of faceVertices(g, [0, 0, 1])) expect(Math.abs(at(g, i)[2])).toBeLessThan(1e-6)
  })

  it('works far from the origin, where the plane distances differ widely', () => {
    const far = boxPoints([900_000, 900_000, 900_000], [900_400, 900_400, 900_050])
    const again: FacePoints = [[900_000, 900_000, 900_050], [900_000, 900_400, 900_050], [900_400, 900_000, 900_050.002]]
    const g = one(brushOf([...far, again]))
    expect(g.polygons).toBe(6)
    expect(vertexCount(g)).toBe(24)
  })

  it('charges the covering tests to the work budget', () => {
    const brush = brushOf([...sides, top, tilted(2e-6)])
    const full = one(brush)
    // 21 duplicate comparisons, 49 plane iterations, 7 x 6 x 4 vertex visits and 7 x 4 merge
    // comparisons without the covering tests. They add 20 for the tilted top on the level one (4
    // vertices against its plane, then 4 against each of its 4 edges). The tilted top and the -x
    // face also point the same way, by a hair: 1 vertex visit one way and 2 the other show that
    // neither lies on the other.
    const without = 21 + 49 + 168 + 28
    expect(full.workUsed).toBe(without + 20 + 1 + 2)
    for (let budget = without; budget < full.workUsed; budget++) {
      const g = one(brush, { workBudget: budget })
      expect(g.partial).toBe('work')
      expect(g.workUsed).toBe(budget)
      expectEmpty(g)
    }
    expect(one(brush, { workBudget: full.workUsed }).partial).toBeNull()
  })
})

describe('quake geometry: brush boxes in float32', () => {
  it.each<[string, Vec3, Vec3]>([
    ['near +1e6', [1_000_000.01, 1_000_000.04, 1_000_000.07], [1_000_001.02, 1_000_001.05, 1_000_001.09]],
    ['near -1e6', [-1_000_001.02, -1_000_001.05, -1_000_001.09], [-1_000_000.01, -1_000_000.04, -1_000_000.07]],
    ['near 1e5', [100_000.003, -100_001.004, 100_000.005], [100_001.006, -100_000.007, 100_001.008]],
    ['around zero', [-0.3, -0.1, -64.1], [0.7, 64.1, 0.2]],
  ])('contain the brush they belong to: %s', (_label, min, max) => {
    const g = one(boxBrush({ min, max }))
    expect(g.brushBuilt[0]).toBe(1)
    // With one brush, the float64 bounds are that brush's own extents.
    for (let a = 0; a < 3; a++) {
      expect(g.brushBounds[a]!).toBeLessThanOrEqual(g.bounds!.min[a]!)
      expect(g.brushBounds[a + 3]!).toBeGreaterThanOrEqual(g.bounds!.max[a]!)
      // And by less than one float32 step, which is at most 0.0625 here.
      expect(g.bounds!.min[a]! - g.brushBounds[a]!).toBeLessThan(0.0625)
      expect(g.brushBounds[a + 3]! - g.bounds!.max[a]!).toBeLessThan(0.0625)
    }
  })
})

describe('quake geometry: dropped brushes', () => {
  const box = boxPoints([0, 0, 0], [64, 64, 64])
  const withExtra = (face: FacePoints) => brushOf([...box, face])

  function expectDropped(brush: string, reason: keyof QuakeGeometry['droppedBrushes']) {
    const g = one(brush)
    expect(g.droppedBrushes, brush).toEqual({ ...NO_DROPS, [reason]: 1 })
    expect([...g.brushBuilt]).toEqual([0])
    expect([...g.brushBounds]).toEqual([0, 0, 0, 0, 0, 0])
    expect(g.partial).toBeNull()
    expectEmpty(g)
  }

  it.each([NaN, Infinity, -Infinity])('a point of %s drops the whole brush as non-finite', (bad) => {
    for (let slot = 0; slot < 9; slot++) {
      const p = [64, 0, 0, 64, 0, 1, 64, 1, 0]
      p[slot] = bad
      expectDropped(withExtra([p.slice(0, 3), p.slice(3, 6), p.slice(6)] as unknown as FacePoints), 'non-finite')
    }
  })

  it('collinear points and zero-length edges drop the whole brush', () => {
    expectDropped(withExtra([[0, 0, 0], [1, 0, 0], [2, 0, 0]]), 'collinear')
    expectDropped(withExtra([[0, 0, 0], [0, 0, 0], [0, 1, 0]]), 'collinear')
    expectDropped(withExtra([[0, 0, 0], [0, 1, 0], [0, 0, 0]]), 'collinear')
    expectDropped(withExtra([[0, 0, 0], [0, 1, 0], [0, 1, 0]]), 'collinear')
    expectDropped(withExtra([[5, 5, 5], [5, 5, 5], [5, 5, 5]]), 'collinear')
  })

  it('the collinearity test is relative to the edge lengths', () => {
    // |u x v| / (|u||v|) = 5e-11, although |u x v| itself is 1e-4.
    expectDropped(withExtra([[0, 0, 0], [1000, 0, 0], [2000, 0.0000001, 0]]), 'collinear')
    // Tiny edges at right angles are a good plane: |u x v| is only 1e-12.
    const tinyTop: FacePoints = [[0, 0, 64], [0, 0.000001, 64], [0.000001, 0, 64]]
    const g = one(brushOf([box[0]!, box[1]!, box[2]!, box[3]!, tinyTop, box[5]!]))
    expect(g.droppedBrushes).toEqual(NO_DROPS)
    expect(g.polygons).toBe(6)
    expectNear(g.bounds!.max, [64, 64, 64], 1e-3)
  })

  // The squared length of the cross product underflows for these.
  it.each(['1e-81', '1.9e-81', '2.3e-81', '3e-81', '1e-100'])('right-angled edges of %s keep a unit normal', (edge) => {
    const h = Number(edge)
    const tinyTop: FacePoints = [[0, 0, 64], [0, h, 64], [h, 0, 64]]
    const g = one(brushOf([box[0]!, box[1]!, box[2]!, box[3]!, tinyTop, box[5]!]))
    expect(g.droppedBrushes).toEqual(NO_DROPS)
    expect(g.polygons).toBe(6)
    for (let i = 0; i < vertexCount(g); i++) expect(Math.hypot(...read3(g.normals, i))).toBeCloseTo(1, 5)
    expectNear(g.bounds!.max, [64, 64, 64], 1e-3)
  })

  it('a plane beyond the coordinate cap drops the brush as out-of-bounds', () => {
    expectDropped(boxBrush({ min: [2_000_000, 0, 0], max: [2_000_064, 64, 64] }), 'out-of-bounds')
    expectDropped(boxBrush({ min: [0, 0, -3_000_064], max: [64, 64, -3_000_000] }), 'out-of-bounds')
    expectDropped(withExtra([[5_000_000, 0, 0], [5_000_000, 0, 1], [5_000_000, 1, 0]]), 'out-of-bounds')
  })

  it.each([1e30, 1e200, 1e308, -1e308])('a face at %d drops the brush and never reaches the output', (big) => {
    const g = one(withExtra([[big, 0, 0], [big, 0, big], [big, big, 0]]))
    expect(totalDropped(g)).toBe(1)
    expectEmpty(g)
  })

  it('finite points whose edges overflow drop the brush', () => {
    const g = one(withExtra([[-1e308, -1e308, 0], [1e308, 1e308, 0], [1e308, -1e308, 0]]))
    expect(totalDropped(g)).toBe(1)
    expectEmpty(g)
  })

  it('a brush with a missing face is open', () => {
    for (let missing = 0; missing < 6; missing++) expectDropped(brushOf(box.filter((_, i) => i !== missing)), 'open')
  })

  it('a prism with no caps is open', () => {
    expectDropped(brushOf(prismPoints(16, 64, 64).slice(0, 16)), 'open')
  })

  it('an empty or flat solid has too few faces', () => {
    expectDropped(boxBrush({ min: [64, 0, 0], max: [0, 64, 64] }), 'too-few-faces')
    expectDropped(boxBrush({ min: [0, 0, 0], max: [0, 64, 64] }), 'too-few-faces')
  })

  it.each([1, 2, 3])('a brush of %i faces is dropped', (n) => {
    const g = one(brushOf(box.slice(0, n)))
    expect(g.droppedBrushes.open + g.droppedBrushes['too-few-faces']).toBe(1)
    expect(totalDropped(g)).toBe(1)
    expectEmpty(g)
  })

  it('an inside-out cube is dropped', () => {
    const flipped = box.map(([a, b, c]) => [a, c, b] as FacePoints)
    const g = one(brushOf(flipped))
    expect(totalDropped(g)).toBe(1)
    expectEmpty(g)
  })

  it('counts each brush once and keeps the good ones', () => {
    const { g } = build(
      world(
        brushOf(box.slice(1)),
        boxBrush({ min: [100, 0, 0], max: [164, 64, 64] }),
        withExtra([[0, 0, 0], [1, 0, 0], [2, 0, 0]]),
        withExtra([[NaN, 0, 0], [1, 0, 0], [0, 1, 0]]),
        withExtra([[NaN, 0, 0], [NaN, 0, 0], [NaN, 0, 0]]),
        boxBrush({ min: [2_000_000, 0, 0], max: [2_000_064, 64, 64] }),
        boxBrush({ min: [64, 0, 0], max: [0, 64, 64] }),
      ),
    )
    expect(g.droppedBrushes).toEqual({ 'non-finite': 2, collinear: 1, 'out-of-bounds': 1, open: 1, 'too-few-faces': 1 })
    expect([...g.brushBuilt]).toEqual([0, 1, 0, 0, 0, 0, 0])
    expect(g.polygons).toBe(6)
    expectNear([...g.brushBounds.subarray(6, 12)], [100, 0, 0, 164, 64, 64])
    expect([...g.brushBounds.subarray(0, 6), ...g.brushBounds.subarray(12)].every((v) => v === 0)).toBe(true)
    expectNear(g.bounds!.min, [100, 0, 0])
    expectNear(g.origin, [132, 32, 32])
  })

  it('builds a brush just inside the coordinate cap with full precision', () => {
    const g = one(boxBrush({ min: [1_048_000, -1_048_064, 1_048_000], max: [1_048_064, -1_048_000, 1_048_064] }))
    expect(g.droppedBrushes).toEqual(NO_DROPS)
    expectNear(g.origin, [1_048_032, -1_048_032, 1_048_032], 1e-3)
    for (const c of g.positions) expect(Math.abs(Math.abs(c) - 32)).toBeLessThan(1e-3)
    expectOutwardWinding(g)
  })
})

describe('quake geometry: origin and framing bounds', () => {
  const cube = (c: V3) => boxBrush({ min: [c[0] - 4, c[1] - 4, c[2] - 4], max: [c[0] + 4, c[1] + 4, c[2] + 4] })

  it('subtracts the per-axis median of box centres', () => {
    const { g } = build(world(cube([0, 100, 5]), cube([10, 0, 50]), cube([500, 50, 0])))
    expectNear(g.origin, [10, 50, 5])
    expectNear(g.bounds!.min, [-4, -4, -4])
    expectNear(g.bounds!.max, [504, 104, 54])
    // With few brushes the framing bounds are the full bounds.
    expectNear(g.framingBounds!.min, [-4, -4, -4])
    expectNear(g.framingBounds!.max, [504, 104, 54])
    for (let i = 0; i < vertexCount(g); i++) {
      const p = at(g, i)
      for (let a = 0; a < 3; a++) {
        expect(p[a]!).toBeGreaterThanOrEqual(g.bounds!.min[a]! - 1e-4)
        expect(p[a]!).toBeLessThanOrEqual(g.bounds!.max[a]! + 1e-4)
      }
    }
  })

  it('frames on percentiles so one stray brush does not matter', () => {
    const row = Array.from({ length: 100 }, (_, i) => boxBrush({ min: [i * 16, 0, 0], max: [i * 16 + 8, 8, 8] }))
    const stray = boxBrush({ min: [500_000, -500_000, 500_000], max: [500_008, -499_992, 500_008] })
    const { g } = build(world(stray, ...row))
    // 101 brushes, nearest rank: the 3rd smallest minimum and the 99th smallest maximum.
    expectNear(g.framingBounds!.min, [32, 0, 0], 1e-2)
    expectNear(g.framingBounds!.max, [98 * 16 + 8, 8, 8], 1e-2)
    expectNear(g.bounds!.min, [0, -500_000, 0], 1e-2)
    expectNear(g.bounds!.max, [500_008, 8, 500_008], 1e-2)
    expectNear(g.origin, [804, 4, 4], 1e-3)
  })
})

describe('quake geometry: budgets', () => {
  const cubes = (n: number) => world(...Array.from({ length: n }, (_, i) => boxBrush({ min: [i * 100, 0, 0], max: [i * 100 + 64, 64, 64] })))

  /** The result holds the first N cubes, whole, and nothing else. Returns N. */
  function expectWholeCubes(g: QuakeGeometry, total: number): number {
    const built = [...g.brushBuilt].filter(Boolean).length
    expect(g.brushBuilt.length).toBe(total)
    expect([...g.brushBuilt]).toEqual(Array.from({ length: total }, (_, i) => (i < built ? 1 : 0)))
    expect(g.polygons).toBe(built * 6)
    expect(vertexCount(g)).toBe(built * 24)
    expect(g.normals.length).toBe(built * 72)
    expect(g.uvs.length).toBe(built * 48)
    expect(g.indices.length).toBe(built * 36)
    expect(g.ranges.length).toBe(built * RANGE_STRIDE)
    expect(totalDropped(g)).toBe(0)
    for (const i of g.indices) expect(i).toBeLessThan(vertexCount(g))
    expect([...g.brushBounds.subarray(built * 6)].every((v) => v === 0)).toBe(true)
    if (built === 0) expectEmpty(g)
    else expectNear(g.bounds!.max, [(built - 1) * 100 + 64, 64, 64])
    return built
  }

  it('a spent work budget never leaves half a brush', () => {
    const map = parseMap(utf8(cubes(8)))
    const structure = mapStructure(map)
    const full = buildGeometry(map, structure)
    expect(full.partial).toBeNull()
    const work = full.workUsed
    // At least the 15 duplicate comparisons and the 30 plane iterations of each cube.
    expect(work).toBeGreaterThanOrEqual(8 * (15 + 30))
    let previous = 0
    for (let budget = 0; budget < work; budget += 7) {
      const g = buildGeometry(map, structure, { workBudget: budget })
      const built = expectWholeCubes(g, 8)
      expect(built).toBeGreaterThanOrEqual(previous)
      previous = built
      expect(g.workUsed).toBeLessThanOrEqual(budget)
      if (built < 8) expect(g.partial).toBe('work')
      expect(buildGeometry(map, structure, { workBudget: budget })).toEqual(g)
    }
    expect(previous).toBeGreaterThanOrEqual(6)
    const enough = buildGeometry(map, structure, { workBudget: work + 1 })
    expect(enough.partial).toBeNull()
    expect(expectWholeCubes(enough, 8)).toBe(8)
  })

  it('counts work inside the loops: a many-faced brush stops early', () => {
    const g = one(brushOf(prismPoints(254, 2048, 64)), { workBudget: 500 })
    expect(g.partial).toBe('work')
    expect(g.workUsed).toBeLessThanOrEqual(500)
    expectEmpty(g)
  })

  it('charges exactly the work of a cube, and not one unit more than the budget', () => {
    // 15 duplicate comparisons (0 + 1 + ... + 5); 36 plane-loop iterations (6 polygons x 6 planes);
    // 120 vertex visits (6 polygons x 5 clips x 4 corners: each cut of a square leaves 4); and 24
    // merge comparisons (6 polygons x (3 neighbours + 1 across the wrap)).
    const exact = 15 + 36 + 120 + 24
    expect(one(boxBrush()).workUsed).toBe(exact)
    const enough = one(boxBrush(), { workBudget: exact })
    expect(enough.partial).toBeNull()
    expect(enough.workUsed).toBe(exact)
    expect(enough.polygons).toBe(6)
    const short = one(boxBrush(), { workBudget: exact - 1 })
    expect(short.partial).toBe('work')
    expect(short.workUsed).toBe(exact - 1)
    expect([...short.brushBuilt]).toEqual([0])
    expectEmpty(short)
  })

  it.each([
    [0, 0],
    [23, 0],
    [24, 1],
    [47, 1],
    [50, 2],
    [100, 4],
  ])('maxVertices %i keeps %i whole cubes', (maxVertices, expected) => {
    const { g } = build(cubes(6), { maxVertices })
    expect(g.partial).toBe('vertices')
    expect(expectWholeCubes(g, 6)).toBe(expected)
  })

  it('options never raise the limits', () => {
    const { g } = build(cubes(2), { workBudget: Number.MAX_SAFE_INTEGER, maxVertices: Number.MAX_SAFE_INTEGER })
    expect(g.partial).toBeNull()
    expect(g.workUsed).toBeLessThanOrEqual(GEOMETRY_LIMITS.workBudget)
  })
})

describe('quake geometry: surfaceFor', () => {
  it.each<[string, string | undefined, number]>([
    ['wall', undefined, SURFACE.normal],
    ['wall', 'worldspawn', SURFACE.normal],
    ['wall', 'func_detail', SURFACE.normal],
    ['wall', 'func_group', SURFACE.normal],
    ['wall', 'func_wall', SURFACE.normal],
    ['wall', 'func_illusionary', SURFACE.normal],
    ['wall', 'func_doors', SURFACE.normal],
    ['wall', 'trigger', SURFACE.normal],
    ['wall', 'my_trigger_thing', SURFACE.normal],
    ['wall', '__proto__', SURFACE.normal],
    ['wall', 'constructor', SURFACE.normal],
    ['__proto__', 'toString', SURFACE.normal],
    ['constructor', undefined, SURFACE.normal],
    ['', undefined, SURFACE.normal],
    ['wall', 'func_door', SURFACE.moving],
    ['wall', 'func_door_secret', SURFACE.moving],
    ['wall', 'func_plat', SURFACE.moving],
    ['wall', 'func_button', SURFACE.moving],
    ['wall', 'func_train', SURFACE.moving],
    ['wall', 'func_rotating', SURFACE.moving],
    ['wall', 'trigger_once', SURFACE.trigger],
    ['wall', 'trigger_multiple', SURFACE.trigger],
    ['wall', 'trigger_changelevel', SURFACE.trigger],
    ['clip', undefined, SURFACE.tool],
    ['CLIP', undefined, SURFACE.tool],
    ['Skip', undefined, SURFACE.tool],
    ['trigger', undefined, SURFACE.tool],
    ['hint', undefined, SURFACE.tool],
    ['HintSkip', undefined, SURFACE.tool],
    ['origin', 'func_rotating', SURFACE.tool],
    ['special/clip', undefined, SURFACE.tool],
    ['a/b/TRIGGER', undefined, SURFACE.tool],
    ['tools/hintskip', undefined, SURFACE.tool],
    ['clipboard', undefined, SURFACE.normal],
    ['skips', undefined, SURFACE.normal],
    ['floor_trigger', undefined, SURFACE.normal],
    ['clip/stone', undefined, SURFACE.normal],
    ['__TB_empty', undefined, SURFACE.untextured],
    ['__tb_EMPTY', 'worldspawn', SURFACE.untextured],
    ['*water', undefined, SURFACE.liquid],
    ['!lava', undefined, SURFACE.liquid],
    ['wa*ter!', undefined, SURFACE.normal],
    ['sky', undefined, SURFACE.sky],
    ['SKY4', undefined, SURFACE.sky],
    ['Sky_night', undefined, SURFACE.sky],
    ['bluesky', undefined, SURFACE.normal],
    ['{fence', undefined, SURFACE.cutout],
    ['gfx/{grate', undefined, SURFACE.cutout],
    ['fe{nce', undefined, SURFACE.normal],
    // The texture wins over the entity class.
    ['*water', 'func_door', SURFACE.liquid],
    ['sky1', 'trigger_once', SURFACE.sky],
    ['{bars', 'func_plat', SURFACE.cutout],
    ['clip', 'trigger_once', SURFACE.tool],
    ['__TB_empty', 'func_button', SURFACE.untextured],
    ['__TB_empty', 'trigger_once', SURFACE.untextured],
  ])('%j with classname %j', (texture, classname, expected) => {
    expect(surfaceFor(texture, classname)).toBe(expected)
  })

  it('is applied to built geometry from the owning entity', () => {
    const slab = (i: number, texture: string) => boxBrush({ min: [i * 100, 0, 0], max: [i * 100 + 64, 64, 64], texture })
    const { map, g } = build(
      mapText([
        worldspawn([slab(0, 'wall')]),
        entity([['classname', 'func_door']], [slab(1, 'wall')]),
        entity([['classname', 'trigger_once']], [slab(2, 'wall')]),
        entity([['classname', 'func_wall']], [slab(3, 'wall')]),
        entity([], [slab(4, '*slime')]),
      ]),
    )
    const surfaces = new Map<number, number>()
    for (let r = 0; r < g.ranges.length; r += RANGE_STRIDE) {
      const batch = g.batches.find((b) => g.ranges[r]! >= b.indexStart && g.ranges[r]! < b.indexStart + b.indexCount)!
      surfaces.set(g.ranges[r + 2]!, batch.surface)
    }
    expect([0, 1, 2, 3, 4].map((b) => surfaces.get(b))).toEqual([SURFACE.normal, SURFACE.moving, SURFACE.trigger, SURFACE.normal, SURFACE.liquid])
    // wall appears as normal, moving and trigger: one batch for each.
    expect(g.batches.map((b) => [b.surface, map.textureNames[b.texture]])).toEqual([
      [SURFACE.normal, 'wall'],
      [SURFACE.moving, 'wall'],
      [SURFACE.trigger, 'wall'],
      [SURFACE.liquid, '*slime'],
    ])
  })
})

/** Batches and ranges tile the index buffer, and each triangle belongs to the brush its range names. */
function expectConsistentRanges(map: QuakeMap, g: QuakeGeometry) {
  let next = 0
  for (const b of g.batches) {
    expect(b.indexStart).toBe(next)
    expect(b.indexCount).toBeGreaterThan(0)
    expect(b.indexCount % 3).toBe(0)
    next += b.indexCount
  }
  expect(next).toBe(g.indices.length)
  expect(g.ranges.length % RANGE_STRIDE).toBe(0)
  next = 0
  const seen = new Set<string>()
  for (let r = 0; r < g.ranges.length; r += RANGE_STRIDE) {
    const [start, count, brush, owner] = [g.ranges[r]!, g.ranges[r + 1]!, g.ranges[r + 2]!, g.ranges[r + 3]!]
    expect(start).toBe(next)
    expect(count).toBeGreaterThan(0)
    expect(count % 3).toBe(0)
    next += count
    const batch = g.batches.findIndex((b) => start >= b.indexStart && start + count <= b.indexStart + b.indexCount)
    expect(batch).toBeGreaterThanOrEqual(0)
    if (g.batches[batch]!.texture !== FALLBACK_TEXTURE) {
      expect(seen.has(`${batch}:${brush}`)).toBe(false)
      seen.add(`${batch}:${brush}`)
    }
    expect(g.brushBuilt[brush]).toBe(1)
    expect(owner).toBe(map.brushEntity[brush])
    for (let i = start; i < start + count; i++) {
      const p = at(g, g.indices[i]!)
      for (let a = 0; a < 3; a++) {
        expect(p[a]!).toBeGreaterThanOrEqual(g.brushBounds[brush * 6 + a]! - 1e-2)
        expect(p[a]!).toBeLessThanOrEqual(g.brushBounds[brush * 6 + 3 + a]! + 1e-2)
      }
    }
  }
  expect(next).toBe(g.indices.length)
}

describe('quake geometry: batches and ranges', () => {
  const cube = (i: number, texture: string | readonly string[]) => boxBrush({ min: [i * 100, 0, 0], max: [i * 100 + 64, 64, 64], texture })

  it('makes one batch per texture and surface, sorted by surface then texture', () => {
    const { map, g } = build(
      mapText([
        worldspawn([cube(0, ['*w', 'b', 'a', 'b', 'a', 'sky1']), cube(1, 'a')]),
        entity([['classname', 'func_door']], [cube(2, ['a', 'a', 'b', 'b', 'c', 'c'])]),
        entity([['classname', 'func_detail']], [cube(3, 'b')]),
      ]),
    )
    const keys = g.batches.map((b) => b.surface * 100000 + b.texture)
    expect(keys).toEqual([...keys].sort((x, y) => x - y))
    expect(new Set(keys).size).toBe(keys.length)
    // [surface, name, faces]
    const described = g.batches.map((b) => `${b.surface} ${map.textureNames[b.texture]} ${b.indexCount / 6}`).sort()
    expect(described).toEqual(['0 a 8', '0 b 8', '1 a 2', '1 b 2', '1 c 2', '4 *w 1', '5 sky1 1'].sort())
    expectConsistentRanges(map, g)
    expectOutwardWinding(g)
  })

  it('maps every triangle back to its brush and entity, hidden layers included', () => {
    const { map, g } = build(trenchBroomMap())
    expect(map.brushCount).toBe(4)
    expect([...g.brushBuilt]).toEqual([1, 1, 1, 1])
    expectConsistentRanges(map, g)
    const perBrush = [0, 0, 0, 0]
    const owners = new Map<number, number>()
    for (let r = 0; r < g.ranges.length; r += RANGE_STRIDE) {
      perBrush[g.ranges[r + 2]!]! += g.ranges[r + 1]!
      owners.set(g.ranges[r + 2]!, g.ranges[r + 3]!)
    }
    expect(perBrush).toEqual([36, 36, 36, 36])
    expect([0, 1, 2, 3].map((b) => owners.get(b))).toEqual([0, 1, 3, 6])
  })

  const many = (textures: number, prefix: string, from = 0) => Array.from({ length: textures }, (_, i) => cube(from + i, `${prefix}${i}`))

  it.each([1, 2, 4, 9])('with a cap of %i, extra textures share a fallback and lose no triangles', (maxBatches) => {
    const { map, g } = build(world(...many(10, 't')), { maxBatches })
    // The whole cap is used: the first textures keep their own batch, and the last slot is the fallback.
    expect(g.batches.map((b) => b.texture)).toEqual([FALLBACK_TEXTURE, ...Array.from({ length: maxBatches - 1 }, (_, i) => i)])
    expect(g.indices.length).toBe(360)
    expect(g.polygons).toBe(60)
    expect(g.partial).toBeNull()
    expectConsistentRanges(map, g)
    expectOutwardWinding(g)
  })

  it('needs no fallback when the textures fit the cap exactly', () => {
    const { g } = build(world(...many(10, 't')), { maxBatches: 10 })
    expect(g.batches.length).toBe(10)
    expect(g.batches.every((b) => b.texture !== FALLBACK_TEXTURE)).toBe(true)
  })

  it('keeps one fallback per surface, inside the cap', () => {
    const text = world(...many(5, 't'), ...many(5, '*l', 5), ...many(5, 'sky', 10))
    const { map, g } = build(text, { maxBatches: 7 })
    expect(g.batches.length).toBe(7)
    const perSurface = new Map<number, number>()
    for (const b of g.batches) {
      perSurface.set(b.surface, (perSurface.get(b.surface) ?? 0) + b.indexCount)
      if (b.texture !== FALLBACK_TEXTURE) expect(surfaceFor(map.textureNames[b.texture]!, 'worldspawn')).toBe(b.surface)
    }
    expect([...perSurface.entries()].sort((a, b) => a[0] - b[0])).toEqual([[SURFACE.normal, 180], [SURFACE.liquid, 180], [SURFACE.sky, 180]])
    const keys = g.batches.map((b) => `${b.surface}/${b.texture}`)
    expect(new Set(keys).size).toBe(keys.length)
    expectConsistentRanges(map, g)
  })

  it.each([0, 1, 2])('a cap of %i, below the number of surfaces, still gives one fallback per surface', (maxBatches) => {
    const { map, g } = build(world(cube(0, 'a'), cube(1, '*w'), cube(2, 'sky')), { maxBatches })
    expect(g.batches.map((b) => [b.surface, b.texture])).toEqual([
      [SURFACE.normal, FALLBACK_TEXTURE],
      [SURFACE.liquid, FALLBACK_TEXTURE],
      [SURFACE.sky, FALLBACK_TEXTURE],
    ])
    expect(g.indices.length).toBe(108)
    expectConsistentRanges(map, g)
  })

  it('never exceeds the built-in batch cap', () => {
    const lines = Array.from({ length: 400 }, (_, b) => cube(b, Array.from({ length: 6 }, (_, f) => `t${b * 6 + f}`)))
    const { map, g } = build(world(...lines), { maxBatches: 1_000_000 })
    expect(map.textureNames.length).toBe(2400)
    expect(g.batches.length).toBe(GEOMETRY_LIMITS.batches)
    expect(g.indices.length).toBe(400 * 36)
  })
})

describe('quake geometry: Valve 220 texture coordinates', () => {
  const cube = (tail: string, min: Vec3 = [0, 0, 0], max: Vec3 = [64, 64, 64]) => brushOf(boxPoints(min, max), 'wall', tail)
  const TOP: V3 = [0, 0, 1]
  const uvAt = (g: QuakeGeometry, normal: V3, p: V3): [number, number] => {
    const i = faceVertices(g, normal).find((v) => Math.hypot(...sub(at(g, v), p)) < 1e-2)
    expect(i).toBeDefined()
    return [g.uvs[i! * 2]!, g.uvs[i! * 2 + 1]!]
  }

  it('applies axes, scale and offset, divides by the size, and ignores rotation', () => {
    const g = one(cube(valveTail([1, 0, 0], 16, [0, -1, 0], 8, 45, 0.5, 2)), { textureSizes: [128, 32] })
    // u = (2x + 16) / 128; v = (-y / 2 + 8) / 32, shifted by +1.
    expectNear(uvAt(g, TOP, [0, 0, 64]), [0.125, 1.25])
    expectNear(uvAt(g, TOP, [64, 0, 64]), [1.125, 1.25])
    expectNear(uvAt(g, TOP, [0, 64, 64]), [0.125, 0.25])
    expectNear(uvAt(g, TOP, [64, 64, 64]), [1.125, 0.25])
    expect(g.badTexturingFaces).toBe(0)
    expect(g.approximateUvFaces).toBe(0)
  })

  it('shifts each face by its own whole number', () => {
    const g = one(cube(valveTail([1, 0, 0], 6416, [0, 1, 0], -6384, 0, 1, 1)))
    // u = (x + 6416) / 64 starts at 100.25; v = (y - 6384) / 64 starts at -99.75.
    expectNear(uvAt(g, TOP, [0, 0, 64]), [0.25, 0.25])
    expectNear(uvAt(g, TOP, [64, 64, 64]), [1.25, 1.25])
    // On the +x face u is constant at (64 + 6416) / 64 = 101.25.
    expectNear(uvAt(g, [1, 0, 0], [64, 0, 0]), [0.25, 0.25])
    for (const n of AXES) {
      for (const a of [0, 1]) {
        const min = Math.min(...faceVertices(g, n).map((i) => g.uvs[i * 2 + a]!))
        expect(min).toBeGreaterThanOrEqual(-1e-5)
        expect(min).toBeLessThan(1)
      }
    }
  })

  it('does not normalise the axes, on every face of a slanted brush', () => {
    // The offsets keep every face minimum away from a whole number.
    const tail = valveTail([2, 0, 1], 3, [0, 3, -0.5], 5, 0, 1, -4)
    const g = one(brushOf(wedgePoints(64), 'wall', tail), { textureSizes: [32, 16] })
    for (const n of [[-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1], [1, 0, 1]] as V3[]) {
      expectFaceUvs(g, n, ([x, y, z]) => [(2 * x + z + 3) / 32, ((3 * y - 0.5 * z) / -4 + 5) / 16])
    }
  })

  it('uses original coordinates, not re-centred ones', () => {
    const g = one(cube(VALVE_TAIL, [10, 20, 30], [74, 84, 94]))
    expectNear(uvAt(g, TOP, [10, 20, 94]), [0.15625, 1.6875])
    expectNear(uvAt(g, TOP, [74, 84, 94]), [1.15625, 0.6875])
  })

  it('keeps precision far from the origin', () => {
    const g = one(cube(VALVE_TAIL, [1_000_010, 0, 0], [1_000_074, 64, 64]))
    // 1000010 / 64 = 15625.15625.
    expectNear([uvAt(g, TOP, [1_000_010, 0, 64])[0]], [0.15625], 1e-5)
    expectNear([uvAt(g, TOP, [1_000_074, 0, 64])[0]], [1.15625], 1e-5)
  })

  it('treats a zero scale as 1', () => {
    const g = one(cube(valveTail([1, 0, 0], 7, [0, 1, 0], 9, 0, 0, 0)))
    expect(g.badTexturingFaces).toBe(0)
    expectFaceUvs(g, TOP, ([x, y]) => [(x + 7) / 64, (y + 9) / 64])
  })

  it('takes sizes by texture name index, with 64 for zero or missing entries', () => {
    const tail = valveTail([1, 0, 0], 7, [0, 1, 0], 9, 0, 1, 1)
    const text = world(brushOf(boxPoints([0, 0, 0], [64, 64, 64]), ['a', 'a', 'a', 'a', 'b', 'c'], tail))
    const { map, g } = build(text, { textureSizes: [8, 8, 0, 256] })
    expect(map.textureNames).toEqual(['a', 'b', 'c'])
    // b: width 0 gives 64, height 256. c: missing gives 64 x 64.
    expectFaceUvs(g, TOP, ([x, y]) => [(x + 7) / 64, (y + 9) / 256])
    expectFaceUvs(g, [0, 0, -1], ([x, y]) => [(x + 7) / 64, (y + 9) / 64])
    expectFaceUvs(g, [1, 0, 0], ([x, y]) => [(x + 7) / 8, (y + 9) / 8])
  })

  it.each([
    ['a zero U axis', valveTail([0, 0, 0], 1, [0, 1, 0], 1, 0, 1, 1)],
    ['a zero V axis', valveTail([1, 0, 0], 1, [0, 0, 0], 1, 0, 1, 1)],
    ['a nan axis', valveTail(['nan', 0, 0], 1, [0, 1, 0], 1, 0, 1, 1)],
    ['an infinite offset', valveTail([1, 0, 0], 'inf', [0, 1, 0], 1, 0, 1, 1)],
    ['a nan offset', valveTail([1, 0, 0], 1, [0, 1, 0], 'nan', 0, 1, 1)],
    ['a nan scale', valveTail([1, 0, 0], 1, [0, 1, 0], 1, 0, 'nan', 1)],
    ['an infinite scale', valveTail([1, 0, 0], 1, [0, 1, 0], 1, 0, 1, '-inf')],
  ])('gives %s zero UVs on that face only', (_label, bad) => {
    const tails = [VALVE_TAIL, VALVE_TAIL, VALVE_TAIL, VALVE_TAIL, bad, VALVE_TAIL]
    const g = one(brushOf(boxPoints([0, 0, 0], [64, 64, 64]), 'wall', tails))
    expect(g.brushBuilt[0]).toBe(1)
    expect(g.badTexturingFaces).toBe(1)
    for (const i of faceVertices(g, TOP)) expect([g.uvs[i * 2], g.uvs[i * 2 + 1]]).toEqual([0, 0])
    expect(faceVertices(g, [0, 0, -1]).some((i) => g.uvs[i * 2] !== 0)).toBe(true)
  })

  it.each([
    ['a denormal scale', valveTail([1, 0, 0], 0, [0, 1, 0], 0, 0, '1e-320', 1)],
    ['an enormous axis', valveTail(['1e308', 0, 0], 0, [0, 1, 0], 0, 0, 1, 1)],
    ['an axis beyond float32', valveTail(['1e45', 0, 0], 0, [0, 1, 0], 0, 0, 1, 1)],
    ['enormous offsets', valveTail([1, 0, 0], '1e300', [0, 1, 0], '-1e300', 0, 1, 1)],
  ])('never writes a non-finite UV for %s', (_label, tail) => {
    const g = one(cube(tail))
    expect(g.brushBuilt[0]).toBe(1)
    expect([...g.uvs].every(Number.isFinite)).toBe(true)
  })
})

describe('quake geometry: Standard placeholder texture coordinates', () => {
  const cube = (tail: string) => brushOf(boxPoints([10, 20, 30], [74, 84, 94]), 'wall', tail)

  it('projects on the dominant axis and counts approximate faces', () => {
    const g = one(cube(standardTail(16, 8, 30, 2, 0.5)))
    expect(g.approximateUvFaces).toBe(6)
    expect(g.badTexturingFaces).toBe(0)
    const raw = (a: number, b: number): [number, number] => [(a / 2 + 16) / 64, (b / 0.5 + 8) / 64]
    for (const n of [[0, 0, 1], [0, 0, -1]] as V3[]) expectFaceUvs(g, n, ([x, y]) => raw(x, -y))
    for (const n of [[1, 0, 0], [-1, 0, 0]] as V3[]) expectFaceUvs(g, n, ([, y, z]) => raw(y, -z))
    for (const n of [[0, 1, 0], [0, -1, 0]] as V3[]) expectFaceUvs(g, n, ([x, , z]) => raw(x, -z))
    // Top face by hand: u = (x / 2 + 16) / 64; v = (8 - 2y) / 64 + 3.
    const corner = faceVertices(g, [0, 0, 1]).find((i) => Math.hypot(...sub(at(g, i), [10, 20, 94])) < 1e-3)!
    expectNear([g.uvs[corner * 2]!, g.uvs[corner * 2 + 1]!], [0.328125, 2.5])
  })

  it.each([30, 90, -45])('ignores a rotation of %i', (rotation) => {
    const a = one(cube(standardTail(3, 5, 0, 1, 1)))
    expect(one(cube(standardTail(3, 5, rotation, 1, 1))).uvs).toEqual(a.uvs)
  })

  it('treats a zero scale as 1', () => {
    const zero = one(cube(standardTail(3, 5, 0, 0, 0)))
    expect(zero.badTexturingFaces).toBe(0)
    expect(zero.uvs).toEqual(one(cube(standardTail(3, 5, 0, 1, 1))).uvs)
  })

  it.each([
    standardTail('nan', 0, 0, 1, 1),
    standardTail(0, 'inf', 0, 1, 1),
    standardTail(0, 0, 0, 'nan', 1),
    standardTail(0, 0, 0, 1, 'inf'),
  ])('gives unusable numbers (%s) zero UVs', (tail) => {
    const g = one(cube(tail))
    expect(g.badTexturingFaces).toBe(6)
    expect([...g.uvs].every((v) => v === 0)).toBe(true)
  })

  const box = boxPoints([0, 0, 0], [64, 64, 64])
  const tail = standardTail(3, 5, 0, 1, 1)

  it('breaks a tie between X and Z for Z', () => {
    const g = one(brushOf(wedgePoints(64), 'wall', tail))
    expectFaceUvs(g, [1, 0, 1], ([x, y]) => [(x + 3) / 64, (-y + 5) / 64])
  })

  it('breaks a tie between X and Y for X', () => {
    // x + y <= 64.
    const g = one(brushOf([box[1]!, box[3]!, box[4]!, box[5]!, [[64, 0, 0], [0, 64, 0], [64, 0, -1]]], 'wall', tail))
    expect(g.polygons).toBe(5)
    expectOutwardWinding(g)
    expectFaceUvs(g, [1, 1, 0], ([, y, z]) => [(y + 3) / 64, (-z + 5) / 64])
  })

  it('breaks a tie between Y and Z for Z', () => {
    // y + z <= 64.
    const g = one(brushOf([box[0]!, box[1]!, box[3]!, box[5]!, [[0, 64, 0], [1, 64, 0], [0, 0, 64]]], 'wall', tail))
    expect(g.polygons).toBe(5)
    expectOutwardWinding(g)
    expectFaceUvs(g, [0, 1, 1], ([x, y]) => [(x + 3) / 64, (-y + 5) / 64])
  })

  it('counts only Standard faces in a mixed brush', () => {
    const s = standardTail(0, 0, 0, 1, 1)
    const g = one(brushOf(box, 'wall', [s, VALVE_TAIL, s, VALVE_TAIL, VALVE_TAIL, VALVE_TAIL]))
    expect(g.approximateUvFaces).toBe(2)
  })
})
