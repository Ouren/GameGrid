/**
 * Brush planes to convex polygons, batched for drawing (docs/engines/quake.md §2.2, §2.3, §6). Pure
 * and deterministic: no recursion, bounded by a work budget and a vertex cap. A bad brush is dropped
 * and counted, never fatal. The result holds whole brushes only.
 *
 * Everything is computed in float64 in map coordinates. Float32 values are written re-centred.
 */
import {
  FALLBACK_TEXTURE,
  GEOMETRY_LIMITS,
  RANGE_STRIDE,
  type BrushDropReason,
  type GeometryBatch,
  type GeometryOptions,
  type QuakeGeometry,
  type Surface,
} from './geometryTypes'
import { entitySurface, textureSurface } from './surface'
import { FACE_STANDARD, type MapStructure, type QuakeMap } from './types'
import { writeFaceUvs } from './uv'

const EPSILON = GEOMETRY_LIMITS.epsilon
const CAP = GEOMETRY_LIMITS.coordinate
/** Half the side of the starting square. */
const SQUARE = 2 * CAP
const COLLINEAR = 1e-9
/** Two planes are the same when each normal component and the distance are this close. */
const SAME_NORMAL = 1e-6
const SAME_DISTANCE = EPSILON
/** A polygon with no more area than this is dropped. */
const MIN_AREA = EPSILON * EPSILON
const DEFAULT_TEXTURE_SIDE = 64
/** More than the number of surface classes, for packing a (texture, surface) pair into one number. */
const SURFACE_SLOTS = 16

/** nx ny nz d. */
const PLANE_STRIDE = 4
/** Per kept polygon: map face, first vertex, vertex count, brush, batch key. */
const POLYGON_STRIDE = 5

/** Why a brush produced nothing. 'work' is not a drop: the whole build stops. */
type BrushResult = BrushDropReason | 'work' | 'built'

type Growable = Float64Array | Float32Array | Uint32Array | Int32Array

/** `array`, or a longer copy that can hold `needed` values. */
function grow<T extends Growable>(array: T, needed: number): T {
  if (needed <= array.length) return array
  let length = Math.max(array.length * 2, 64)
  while (length < needed) length *= 2
  const bigger = new (array.constructor as new (length: number) => T)(length)
  bigger.set(array)
  return bigger
}

const single = new Float32Array(1)
const singleBits = new Uint32Array(single.buffer)

/**
 * The float32 for `value` that is never on the inner side of it: at most `value` when `direction` is
 * -1, at least `value` when it is 1. For boxes that must contain what they bound.
 */
function roundOutward(value: number, direction: -1 | 1): number {
  single[0] = value
  const nearest = single[0]!
  if (direction < 0 ? nearest <= value : nearest >= value) return nearest
  // One step along the float32 line. The bits count away from zero, and zero has no step down.
  if (nearest === 0) singleBits[0] = direction < 0 ? 0x80000001 : 1
  else singleBits[0] = singleBits[0]! + (nearest > 0 === direction > 0 ? 1 : -1)
  return single[0]!
}

/** An override, never above `limit`. */
function limitOf(value: number | undefined, limit: number): number {
  if (value === undefined || Number.isNaN(value)) return limit
  return Math.max(0, Math.min(Math.floor(value), limit))
}

/**
 * Turns one brush at a time into polygons. After `build` returns 'built', the brush is in `planes`,
 * `faces`, `starts`, `counts` and `points` until the next call.
 */
class BrushBuilder {
  work = 0

  /** The brush's distinct planes, and the map face each came from. */
  planes = new Float64Array(64 * PLANE_STRIDE)
  faces = new Int32Array(64)
  private planeCount = 0

  /** Surviving polygons: plane index, first vertex and vertex count in `points`. */
  polygonPlane = new Int32Array(64)
  starts = new Int32Array(64)
  counts = new Int32Array(64)
  polygonCount = 0
  points = new Float64Array(64 * 3)
  vertexCount = 0
  /** Per polygon: 1 when it lies on another one. */
  private dropped = new Int32Array(64)

  private polygon = new Float64Array(64 * 3)
  private clipped = new Float64Array(64 * 3)
  private distances = new Float64Array(64)

  constructor(
    private readonly map: QuakeMap,
    private readonly budget: number,
  ) {}

  /** Takes one work unit. False when the budget is spent. */
  private spend(): boolean {
    if (this.work >= this.budget) return false
    this.work++
    return true
  }

  build(brush: number): BrushResult {
    this.planeCount = 0
    this.polygonCount = 0
    this.vertexCount = 0
    const end = this.map.brushFaceStart[brush + 1]!
    for (let face = this.map.brushFaceStart[brush]!; face < end; face++) {
      const problem = this.addPlane(face)
      if (problem !== undefined) return problem
    }
    for (let plane = 0; plane < this.planeCount; plane++) {
      const result = this.addPolygon(plane)
      if (result !== undefined) return result
    }
    if (!this.dropCovered()) return 'work'
    return this.polygonCount < 4 ? 'too-few-faces' : 'built'
  }

  /** Adds the face's plane unless it repeats an earlier one. Returns why the brush must be dropped. */
  private addPlane(face: number): 'non-finite' | 'out-of-bounds' | 'collinear' | 'work' | undefined {
    const p = this.map.facePoints
    const at = face * 9
    let outside = false
    for (let i = at; i < at + 9; i++) {
      const value = p[i]!
      if (!Number.isFinite(value)) return 'non-finite'
      if (Math.abs(value) > CAP) outside = true
    }
    if (outside) return 'out-of-bounds'

    const x = p[at]!
    const y = p[at + 1]!
    const z = p[at + 2]!
    // u = p3 - p1 and v = p2 - p1, so that u x v points out of the brush.
    const ux = p[at + 6]! - x
    const uy = p[at + 7]! - y
    const uz = p[at + 8]! - z
    const vx = p[at + 3]! - x
    const vy = p[at + 4]! - y
    const vz = p[at + 5]! - z
    const cx = uy * vz - uz * vy
    const cy = uz * vx - ux * vz
    const cz = ux * vy - uy * vx
    // Squares of tiny components underflow, which would give a normal that is not a unit vector. So
    // use hypot for the edges, and scale the cross product by its largest component before squaring.
    const uLength = Math.hypot(ux, uy, uz)
    const vLength = Math.hypot(vx, vy, vz)
    const largest = Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz))
    if (uLength === 0 || vLength === 0 || largest === 0) return 'collinear'
    const sx = cx / largest
    const sy = cy / largest
    const sz = cz / largest
    const scaled = Math.sqrt(sx * sx + sy * sy + sz * sz)
    if (largest * scaled <= COLLINEAR * uLength * vLength) return 'collinear'

    const nx = sx / scaled
    const ny = sy / scaled
    const nz = sz / scaled
    const d = nx * x + ny * y + nz * z

    const planes = this.planes
    for (let i = 0; i < this.planeCount * PLANE_STRIDE; i += PLANE_STRIDE) {
      if (!this.spend()) return 'work'
      if (
        Math.abs(planes[i]! - nx) <= SAME_NORMAL &&
        Math.abs(planes[i + 1]! - ny) <= SAME_NORMAL &&
        Math.abs(planes[i + 2]! - nz) <= SAME_NORMAL &&
        Math.abs(planes[i + 3]! - d) <= SAME_DISTANCE
      ) {
        return undefined
      }
    }

    const index = this.planeCount++
    this.planes = grow(this.planes, this.planeCount * PLANE_STRIDE)
    this.faces = grow(this.faces, this.planeCount)
    this.planes[index * PLANE_STRIDE] = nx
    this.planes[index * PLANE_STRIDE + 1] = ny
    this.planes[index * PLANE_STRIDE + 2] = nz
    this.planes[index * PLANE_STRIDE + 3] = d
    this.faces[index] = face
    return undefined
  }

  /** Writes the starting square of a plane into `polygon`, counterclockwise seen from outside. */
  private startSquare(nx: number, ny: number, nz: number, d: number): void {
    const ax = Math.abs(nx)
    const ay = Math.abs(ny)
    const az = Math.abs(nz)
    // a = normalize(h x n), where h is the world axis least aligned with n.
    let x: number
    let y: number
    let z: number
    if (ax <= ay && ax <= az) {
      x = 0
      y = -nz
      z = ny
    } else if (ay <= az) {
      x = nz
      y = 0
      z = -nx
    } else {
      x = -ny
      y = nx
      z = 0
    }
    const length = Math.sqrt(x * x + y * y + z * z)
    x /= length
    y /= length
    z /= length
    // b = n x a
    const bx = ny * z - nz * y
    const by = nz * x - nx * z
    const bz = nx * y - ny * x

    const out = this.polygon
    for (let corner = 0; corner < 4; corner++) {
      const alongA = corner === 1 || corner === 2 ? SQUARE : -SQUARE
      const alongB = corner >= 2 ? SQUARE : -SQUARE
      out[corner * 3] = nx * d + alongA * x + alongB * bx
      out[corner * 3 + 1] = ny * d + alongA * y + alongB * by
      out[corner * 3 + 2] = nz * d + alongA * z + alongB * bz
    }
  }

  /**
   * Keeps the part of the `count`-vertex `polygon` behind a plane (Sutherland-Hodgman with a
   * three-way test). Returns the new vertex count, or -1 when the budget is spent.
   */
  private clip(count: number, nx: number, ny: number, nz: number, d: number): number {
    this.distances = grow(this.distances, count)
    this.clipped = grow(this.clipped, count * 2 * 3)
    const input = this.polygon
    const out = this.clipped
    const distances = this.distances

    for (let i = 0; i < count; i++) {
      if (!this.spend()) return -1
      distances[i] = nx * input[i * 3]! + ny * input[i * 3 + 1]! + nz * input[i * 3 + 2]! - d
    }

    let kept = 0
    for (let i = 0; i < count; i++) {
      const next = i + 1 === count ? 0 : i + 1
      const sa = distances[i]!
      const sb = distances[next]!
      const a = i * 3
      if (sa <= EPSILON) {
        out[kept * 3] = input[a]!
        out[kept * 3 + 1] = input[a + 1]!
        out[kept * 3 + 2] = input[a + 2]!
        kept++
      }
      // Only an edge from strictly inside to strictly outside (or back) gets a new vertex, on the
      // true plane.
      if ((sa < -EPSILON && sb > EPSILON) || (sa > EPSILON && sb < -EPSILON)) {
        const t = sa / (sa - sb)
        const b = next * 3
        out[kept * 3] = input[a]! + t * (input[b]! - input[a]!)
        out[kept * 3 + 1] = input[a + 1]! + t * (input[b + 1]! - input[a + 1]!)
        out[kept * 3 + 2] = input[a + 2]! + t * (input[b + 2]! - input[a + 2]!)
        kept++
      }
    }

    this.clipped = input
    this.polygon = out
    return kept
  }

  /** Whether vertices `i` and `j` of `polygon` are close enough to be one. */
  private close(i: number, j: number): boolean {
    const p = this.polygon
    const x = p[i * 3]! - p[j * 3]!
    const y = p[i * 3 + 1]! - p[j * 3 + 1]!
    const z = p[i * 3 + 2]! - p[j * 3 + 2]!
    return x * x + y * y + z * z < EPSILON * EPSILON
  }

  /** Merges neighbouring vertices in place. Returns the new count, or -1 when the budget is spent. */
  private merge(count: number): number {
    const p = this.polygon
    let kept = Math.min(count, 1)
    for (let i = 1; i < count; i++) {
      if (!this.spend()) return -1
      if (this.close(i, kept - 1)) continue
      p.copyWithin(kept * 3, i * 3, i * 3 + 3)
      kept++
    }
    // The polygon is a loop: its end may meet its start.
    while (kept > 1) {
      if (!this.spend()) return -1
      if (!this.close(kept - 1, 0)) break
      kept--
    }
    return kept
  }

  /** The polygon's area, positive when it runs counterclockwise around the normal. */
  private area(count: number, nx: number, ny: number, nz: number): number {
    const p = this.polygon
    let twice = 0
    for (let i = 1; i + 1 < count; i++) {
      const ax = p[i * 3]! - p[0]!
      const ay = p[i * 3 + 1]! - p[1]!
      const az = p[i * 3 + 2]! - p[2]!
      const bx = p[i * 3 + 3]! - p[0]!
      const by = p[i * 3 + 4]! - p[1]!
      const bz = p[i * 3 + 5]! - p[2]!
      twice += nx * (ay * bz - az * by) + ny * (az * bx - ax * bz) + nz * (ax * by - ay * bx)
    }
    return twice / 2
  }

  /**
   * Whether polygon `inner` lies on polygon `outer`: every vertex within epsilon of its plane and
   * inside its outline. Undefined when the budget is spent.
   */
  private covers(outer: number, inner: number): boolean | undefined {
    const points = this.points
    const base = this.polygonPlane[outer]! * PLANE_STRIDE
    const nx = this.planes[base]!
    const ny = this.planes[base + 1]!
    const nz = this.planes[base + 2]!
    const d = this.planes[base + 3]!
    const first = this.starts[inner]!
    const end = first + this.counts[inner]!
    for (let v = first; v < end; v++) {
      if (!this.spend()) return undefined
      const s = nx * points[v * 3]! + ny * points[v * 3 + 1]! + nz * points[v * 3 + 2]! - d
      if (Math.abs(s) > EPSILON) return false
    }
    const start = this.starts[outer]!
    const count = this.counts[outer]!
    for (let i = 0; i < count; i++) {
      const a = (start + i) * 3
      const b = (start + (i + 1 === count ? 0 : i + 1)) * 3
      const ex = points[b]! - points[a]!
      const ey = points[b + 1]! - points[a + 1]!
      const ez = points[b + 2]! - points[a + 2]!
      // n x e points into the polygon, which runs counterclockwise around n.
      const ix = ny * ez - nz * ey
      const iy = nz * ex - nx * ez
      const iz = nx * ey - ny * ex
      const least = -EPSILON * Math.hypot(ix, iy, iz)
      for (let v = first; v < end; v++) {
        if (!this.spend()) return undefined
        const inside =
          ix * (points[v * 3]! - points[a]!) +
          iy * (points[v * 3 + 1]! - points[a + 1]!) +
          iz * (points[v * 3 + 2]! - points[a + 2]!)
        if (inside < least) return false
      }
    }
    return true
  }

  /**
   * Two planes that stay within epsilon of each other across a face, yet are not duplicates, cannot
   * clip each other, so both can give a polygon over the same area. Drops each polygon that lies on
   * another one facing the same way; of two that cover each other, the first stays. Halves that
   * split a face between them do not cover each other. False when the budget is spent.
   */
  private dropCovered(): boolean {
    const total = this.polygonCount
    this.dropped = grow(this.dropped, total)
    const dropped = this.dropped.fill(0, 0, total)
    const planes = this.planes
    let any = false
    for (let later = 1; later < total; later++) {
      const a = this.polygonPlane[later]! * PLANE_STRIDE
      for (let earlier = 0; earlier < later && dropped[later] === 0; earlier++) {
        if (dropped[earlier] !== 0) continue
        const b = this.polygonPlane[earlier]! * PLANE_STRIDE
        // At most one pair for every two plane-loop iterations, which are already charged.
        if (!(planes[a]! * planes[b]! + planes[a + 1]! * planes[b + 1]! + planes[a + 2]! * planes[b + 2]! > 0)) continue
        const repeats = this.covers(earlier, later)
        if (repeats === undefined) return false
        if (repeats) {
          dropped[later] = 1
          any = true
          continue
        }
        const hides = this.covers(later, earlier)
        if (hides === undefined) return false
        if (hides) {
          dropped[earlier] = 1
          any = true
        }
      }
    }
    if (any) this.compact()
    return true
  }

  /** Removes the polygons marked in `dropped`, and their vertices. */
  private compact(): void {
    let polygons = 0
    let vertices = 0
    for (let i = 0; i < this.polygonCount; i++) {
      if (this.dropped[i] !== 0) continue
      const start = this.starts[i]!
      const count = this.counts[i]!
      this.points.copyWithin(vertices * 3, start * 3, (start + count) * 3)
      this.polygonPlane[polygons] = this.polygonPlane[i]!
      this.starts[polygons] = vertices
      this.counts[polygons] = count
      polygons++
      vertices += count
    }
    this.polygonCount = polygons
    this.vertexCount = vertices
  }

  /** Builds the polygon of one plane. Returns a result only when the brush must be abandoned. */
  private addPolygon(plane: number): 'open' | 'work' | undefined {
    const planes = this.planes
    const base = plane * PLANE_STRIDE
    const nx = planes[base]!
    const ny = planes[base + 1]!
    const nz = planes[base + 2]!
    this.startSquare(nx, ny, nz, planes[base + 3]!)

    let count = 4
    for (let other = 0; other < this.planeCount && count >= 3; other++) {
      if (!this.spend()) return 'work'
      if (other === plane) continue
      const at = other * PLANE_STRIDE
      count = this.clip(count, planes[at]!, planes[at + 1]!, planes[at + 2]!, planes[at + 3]!)
      if (count < 0) return 'work'
    }
    if (count < 3) return undefined
    count = this.merge(count)
    if (count < 0) return 'work'
    if (count < 3 || !(this.area(count, nx, ny, nz) > MIN_AREA)) return undefined

    const polygon = this.polygon
    for (let i = 0; i < count * 3; i++) {
      if (Math.abs(polygon[i]!) > CAP) return 'open'
    }

    const index = this.polygonCount++
    this.polygonPlane = grow(this.polygonPlane, this.polygonCount)
    this.starts = grow(this.starts, this.polygonCount)
    this.counts = grow(this.counts, this.polygonCount)
    this.polygonPlane[index] = plane
    this.starts[index] = this.vertexCount
    this.counts[index] = count
    this.points = grow(this.points, (this.vertexCount + count) * 3)
    this.points.set(polygon.subarray(0, count * 3), this.vertexCount * 3)
    this.vertexCount += count
    return undefined
  }
}

/** Everything built so far, in growable arrays. */
interface Output {
  /** Map coordinates; re-centred once the origin is known. */
  positions: Float64Array
  normals: Float32Array
  uvs: Float32Array
  vertexCount: number
  /** POLYGON_STRIDE numbers each, in brush order. */
  polygons: Int32Array
  polygonCount: number
  indexCount: number
}

/** Groups the polygons into batches and writes the index and range arrays. */
function assemble(output: Output, brushEntity: Uint32Array, maxBatches: number) {
  const { polygons, polygonCount } = output

  // Distinct (texture, surface) keys in first-use order.
  const slotOfKey = new Map<number, number>()
  const keys: number[] = []
  for (let i = 0; i < polygonCount; i++) {
    const key = polygons[i * POLYGON_STRIDE + 4]!
    if (!slotOfKey.has(key)) slotOfKey.set(key, keys.push(key) - 1)
  }

  // The first `own` keys keep their own batch; the rest share one fallback batch per surface. Both
  // count toward the cap, so `own` is the largest number that leaves room. With a cap below the
  // number of surfaces, there is still one fallback per surface, so hidden surfaces stay hidden.
  let own = keys.length
  if (keys.length > maxBatches) {
    own = 0
    const later = new Set<number>()
    for (let k = keys.length - 1; k >= 0; k--) {
      later.add(keys[k]! % SURFACE_SLOTS)
      if (k + later.size <= maxBatches) {
        own = k
        break
      }
    }
  }

  // The batch key of each slot after the fallback rule: (texture - FALLBACK_TEXTURE, surface).
  const finalKeys = keys.map((key, slot) => (slot < own ? key : key % SURFACE_SLOTS))
  const sorted = [...new Set(finalKeys)].sort(
    (a, b) => (a % SURFACE_SLOTS) - (b % SURFACE_SLOTS) || a - b,
  )
  const batchOfKey = new Map<number, number>()
  sorted.forEach((key, batch) => batchOfKey.set(key, batch))
  const batchOfSlot = finalKeys.map((key) => batchOfKey.get(key)!)

  // Counting sort of the polygons by batch, keeping brush order inside each.
  const batchOfPolygon = new Int32Array(polygonCount)
  const next = new Int32Array(sorted.length + 1)
  for (let i = 0; i < polygonCount; i++) {
    const batch = batchOfSlot[slotOfKey.get(polygons[i * POLYGON_STRIDE + 4]!)!]!
    batchOfPolygon[i] = batch
    next[batch + 1]!++
  }
  for (let b = 1; b <= sorted.length; b++) next[b]! += next[b - 1]!
  const order = new Int32Array(polygonCount)
  for (let i = 0; i < polygonCount; i++) order[next[batchOfPolygon[i]!]!++] = i

  const indices = new Uint32Array(output.indexCount)
  const batches: GeometryBatch[] = []
  let ranges = new Uint32Array(64)
  let rangeLength = 0
  let written = 0
  let lastBatch = -1
  let lastBrush = -1
  for (let o = 0; o < polygonCount; o++) {
    const polygon = order[o]!
    const base = polygon * POLYGON_STRIDE
    const first = polygons[base + 1]!
    const count = polygons[base + 2]!
    const brush = polygons[base + 3]!
    const batch = batchOfPolygon[polygon]!
    if (batch !== lastBatch) {
      const key = sorted[batch]!
      batches.push({
        texture: Math.floor(key / SURFACE_SLOTS) + FALLBACK_TEXTURE,
        surface: (key % SURFACE_SLOTS) as Surface,
        indexStart: written,
        indexCount: 0,
      })
    }
    if (batch !== lastBatch || brush !== lastBrush) {
      ranges = grow(ranges, rangeLength + RANGE_STRIDE)
      ranges[rangeLength] = written
      ranges[rangeLength + 1] = 0
      ranges[rangeLength + 2] = brush
      ranges[rangeLength + 3] = brushEntity[brush]!
      rangeLength += RANGE_STRIDE
      lastBatch = batch
      lastBrush = brush
    }
    for (let i = 1; i + 1 < count; i++) {
      indices[written++] = first
      indices[written++] = first + i
      indices[written++] = first + i + 1
    }
    const added = (count - 2) * 3
    batches[batches.length - 1]!.indexCount += added
    ranges[rangeLength - RANGE_STRIDE + 1]! += added
  }

  return { indices, batches, ranges: ranges.slice(0, rangeLength) }
}

/** The nearest-rank percentile of ascending values. */
function percentile(sorted: Float64Array, percent: number): number {
  const rank = Math.ceil((percent * sorted.length) / 100)
  return sorted[Math.max(rank, 1) - 1]!
}

/** The origin, full bounds and framing bounds from the boxes of the built brushes. */
function frame(boxes: Float64Array, built: Uint8Array, builtCount: number) {
  const origin: [number, number, number] = [0, 0, 0]
  if (builtCount === 0) return { origin, bounds: null, framingBounds: null }
  const bounds = { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] }
  const framingBounds = { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] }
  const mins = new Float64Array(builtCount)
  const maxs = new Float64Array(builtCount)
  const centres = new Float64Array(builtCount)
  for (let axis = 0; axis < 3; axis++) {
    let n = 0
    for (let brush = 0; brush < built.length; brush++) {
      if (built[brush] !== 1) continue
      const min = boxes[brush * 6 + axis]!
      const max = boxes[brush * 6 + 3 + axis]!
      mins[n] = min
      maxs[n] = max
      centres[n] = (min + max) / 2
      n++
    }
    mins.sort()
    maxs.sort()
    centres.sort()
    const middle = builtCount >> 1
    origin[axis] = builtCount % 2 === 1 ? centres[middle]! : (centres[middle - 1]! + centres[middle]!) / 2
    bounds.min[axis] = mins[0]!
    bounds.max[axis] = maxs[builtCount - 1]!
    framingBounds.min[axis] = percentile(mins, 2)
    framingBounds.max[axis] = percentile(maxs, 98)
  }
  return { origin, bounds, framingBounds }
}

/**
 * Builds drawable geometry from a parsed map. Every brush is built, whatever its layer: `structure`
 * is not needed to build, because hidden layers are toggled later through `ranges` and each range's
 * entity.
 */
export function buildGeometry(map: QuakeMap, structure: MapStructure, options: GeometryOptions = {}): QuakeGeometry {
  const maxVertices = limitOf(options.maxVertices, GEOMETRY_LIMITS.vertices)
  const maxBatches = limitOf(options.maxBatches, GEOMETRY_LIMITS.batches)
  const builder = new BrushBuilder(map, limitOf(options.workBudget, GEOMETRY_LIMITS.workBudget))
  const sizes = options.textureSizes
  const side = (index: number): number => {
    const value = sizes?.[index]
    return value !== undefined && value > 0 && Number.isFinite(value) ? value : DEFAULT_TEXTURE_SIDE
  }

  const output: Output = {
    positions: new Float64Array(0),
    normals: new Float32Array(0),
    uvs: new Float32Array(0),
    vertexCount: 0,
    polygons: new Int32Array(0),
    polygonCount: 0,
    indexCount: 0,
  }
  const droppedBrushes: Record<BrushDropReason, number> = {
    'non-finite': 0,
    collinear: 0,
    'out-of-bounds': 0,
    open: 0,
    'too-few-faces': 0,
  }
  const boxes = new Float64Array(map.brushCount * 6)
  const brushBuilt = new Uint8Array(map.brushCount)
  let builtCount = 0
  let badTexturingFaces = 0
  let approximateUvFaces = 0
  let partial: QuakeGeometry['partial'] = null

  // Each name is classified once: names and classnames can be long, and faces are many.
  const byTexture: (Surface | undefined)[] = new Array(map.textureNames.length)
  const textureSeen = new Uint8Array(map.textureNames.length)
  const byEntity: (Surface | undefined)[] = new Array(map.entities.length)

  for (let brush = 0; brush < map.brushCount; brush++) {
    if (options.stop?.()) {
      partial = 'time'
      break
    }
    const result = builder.build(brush)
    if (result === 'work') {
      partial = 'work'
      break
    }
    if (result !== 'built') {
      droppedBrushes[result]++
      continue
    }
    const first = output.vertexCount
    const total = first + builder.vertexCount
    if (total > maxVertices) {
      partial = 'vertices'
      break
    }

    output.positions = grow(output.positions, total * 3)
    output.normals = grow(output.normals, total * 3)
    output.uvs = grow(output.uvs, total * 2)
    output.positions.set(builder.points.subarray(0, builder.vertexCount * 3), first * 3)
    output.polygons = grow(output.polygons, (output.polygonCount + builder.polygonCount) * POLYGON_STRIDE)

    const entity = map.brushEntity[brush]!
    const ownerSurface = (byEntity[entity] ??= entitySurface(map.entities[entity]?.properties.get('classname')))

    for (let polygon = 0; polygon < builder.polygonCount; polygon++) {
      const plane = builder.polygonPlane[polygon]!
      const face = builder.faces[plane]!
      const start = builder.starts[polygon]!
      const count = builder.counts[polygon]!
      const nx = builder.planes[plane * PLANE_STRIDE]!
      const ny = builder.planes[plane * PLANE_STRIDE + 1]!
      const nz = builder.planes[plane * PLANE_STRIDE + 2]!
      for (let v = first + start; v < first + start + count; v++) {
        output.normals[v * 3] = nx
        output.normals[v * 3 + 1] = ny
        output.normals[v * 3 + 2] = nz
      }

      const texture = map.faceTexture[face]!
      const usable = writeFaceUvs(
        map,
        face,
        nx,
        ny,
        nz,
        builder.points,
        start,
        count,
        side(texture * 2),
        side(texture * 2 + 1),
        output.uvs,
        (first + start) * 2,
      )
      if (!usable) badTexturingFaces++
      if (map.faceKind[face] === FACE_STANDARD) approximateUvFaces++

      if (textureSeen[texture] !== 1) {
        textureSeen[texture] = 1
        byTexture[texture] = textureSurface(map.textureNames[texture] ?? '')
      }
      const surface = byTexture[texture] ?? ownerSurface

      const base = output.polygonCount * POLYGON_STRIDE
      output.polygons[base] = face
      output.polygons[base + 1] = first + start
      output.polygons[base + 2] = count
      output.polygons[base + 3] = brush
      output.polygons[base + 4] = (texture - FALLBACK_TEXTURE) * SURFACE_SLOTS + surface
      output.polygonCount++
      output.indexCount += (count - 2) * 3
    }
    output.vertexCount = total

    const box = brush * 6
    for (let axis = 0; axis < 3; axis++) {
      let min = Infinity
      let max = -Infinity
      for (let v = 0; v < builder.vertexCount; v++) {
        const value = builder.points[v * 3 + axis]!
        if (value < min) min = value
        if (value > max) max = value
      }
      boxes[box + axis] = min
      boxes[box + 3 + axis] = max
    }
    brushBuilt[brush] = 1
    builtCount++
  }

  const { origin, bounds, framingBounds } = frame(boxes, brushBuilt, builtCount)
  // Outward, so each box still contains its brush: float32 steps are wide far from the origin.
  const brushBounds = new Float32Array(boxes.length)
  for (let i = 0; i < boxes.length; i++) brushBounds[i] = roundOutward(boxes[i]!, i % 6 < 3 ? -1 : 1)
  const positions = new Float32Array(output.vertexCount * 3)
  for (let i = 0; i < positions.length; i++) positions[i] = output.positions[i]! - origin[i % 3]!
  const { indices, batches, ranges } = assemble(output, map.brushEntity, maxBatches)

  return {
    positions,
    normals: output.normals.slice(0, output.vertexCount * 3),
    uvs: output.uvs.slice(0, output.vertexCount * 2),
    indices,
    batches,
    ranges,
    brushBounds,
    brushBuilt,
    origin,
    bounds,
    framingBounds,
    polygons: output.polygonCount,
    droppedBrushes,
    badTexturingFaces,
    approximateUvFaces,
    workUsed: builder.work,
    partial,
  }
}
