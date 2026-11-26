/**
 * The map thumbnail (docs/engines/quake.md §2.10): built brush geometry to a raw RGBA picture. A
 * small software rasterizer of our own: an orthographic view from the south-west and above, a depth
 * buffer, flat shading by face direction, colour by height, no textures. Pure and deterministic, with
 * no clock: whether there is a picture depends only on the input.
 *
 * Cost: triangle setup is constant per triangle and each index is read once, so it is linear in the
 * geometry (which has its own vertex cap). Filling is bounded by a budget of pixel tests. A triangle's
 * pixel box is cut to the picture and paid for before its loop starts, so no number, however large or
 * not a number at all, makes a long loop.
 */
import { RANGE_STRIDE, SURFACE, type QuakeGeometry, type Surface } from './geometryTypes'
import { entitySurface } from './surface'
import type { MapStructure, QuakeMap } from './types'

export const QUAKE_THUMBNAIL = {
  /** The picture is size x size pixels; the caller scales it down. */
  size: 512,
  /**
   * One unit per pixel centre tested against a triangle. When the next triangle does not fit, there
   * is no picture. Tests may lower it; nothing raises it.
   */
  pixelTests: 50_000_000,
  /** Free space on each side, as a part of the size. */
  margin: 0.04,
  background: [22, 24, 29] as const,
} as const

export type ThumbnailStatus = 'drawn' | 'nothing-to-draw' | 'budget' | 'error'

export interface ThumbnailResult {
  status: ThumbnailStatus
  /** size * size * 4 bytes, top row first, every alpha 255. Null unless drawn. */
  pixels: Uint8Array | null
  pixelTests: number
}

export interface ThumbnailOptions {
  /** Per entity index: non-zero leaves the entity's brushes out. */
  hiddenEntities?: ArrayLike<number>
  /** Never above QUAKE_THUMBNAIL.pixelTests. */
  pixelBudget?: number
  /** For tests that compare pictures: frame on this box, not on what is drawn. */
  frameBounds?: Box
}

type Box = NonNullable<QuakeGeometry['framingBounds']>

/** From this many drawn brushes on, one that lies far from all the others is left out of the frame. */
const STRAY_MIN_BRUSHES = 8

/** Surface classes that are never in the picture (§2.7). */
const LEFT_OUT: ReadonlySet<Surface> = new Set<Surface>([SURFACE.tool, SURFACE.trigger, SURFACE.sky])

const ELEVATION = (29 * Math.PI) / 180
const COS = Math.cos(ELEVATION)
const SIN = Math.sin(ELEVATION)
const HALF = Math.SQRT1_2

// The camera is at -X -Y, looking toward +X +Y and down. Screen right is south-east.
/** View direction: a larger dot product is farther away. */
const FORWARD = [COS * HALF, COS * HALF, -SIN] as const
const RIGHT = [HALF, -HALF, 0] as const
const UP = [SIN * HALF, SIN * HALF, COS] as const

/** A face whose normal is closer to side-on than this is not drawn. */
const FACING = -1e-6

/** Brightness per facing direction. A slanted face blends by the squares of its normal. */
const SHADE = { east: 0.62, west: 0.78, north: 0.5, south: 0.56, up: 1, down: 0.4 } as const

/** Colour by height: the lowest, middle and highest of the framed level. */
const LOW = [74, 104, 150] as const
const MIDDLE = [140, 160, 138] as const
const HIGH = [238, 208, 146] as const

/**
 * Per entity: 1 when its brushes are left out of the thumbnail, because their layer or group is
 * hidden (inherited, §1.1) or they are a trigger, whatever their textures. Omit-from-export layers
 * are drawn (§2.7).
 */
export function thumbnailHidden(map: QuakeMap, structure: MapStructure): Uint8Array {
  const out = new Uint8Array(map.entities.length)
  map.entities.forEach((entity, i) => {
    if (structure.hidden[i] !== 0 || entitySurface(entity.properties.get('classname')) === SURFACE.trigger) out[i] = 1
  })
  return out
}

/** One edge of the triangle being filled: sign * (dx * (y - fromY) - dy * (x - fromX)). */
interface Edge {
  fromX: number
  fromY: number
  dx: number
  dy: number
  sign: number
}

const edges: [Edge, Edge, Edge] = [
  { fromX: 0, fromY: 0, dx: 0, dy: 0, sign: 1 },
  { fromX: 0, fromY: 0, dx: 0, dy: 0, sign: 1 },
  { fromX: 0, fromY: 0, dx: 0, dy: 0, sign: 1 },
]

/**
 * Sets an edge from a to b so that its value is positive inside a front-facing triangle. It is always
 * computed from the same end, whichever way round the edge is given: two triangles that share an edge
 * get exactly opposite values at every pixel, so no pixel between them is missed by rounding.
 */
function setEdge(edge: Edge, ax: number, ay: number, bx: number, by: number): void {
  const forward = ax < bx || (ax === bx && ay <= by)
  edge.fromX = forward ? ax : bx
  edge.fromY = forward ? ay : by
  edge.dx = forward ? bx - ax : ax - bx
  edge.dy = forward ? by - ay : ay - by
  // Screen rows grow downwards, so a front face (counterclockwise seen from outside) runs clockwise
  // in pixel coordinates.
  edge.sign = forward ? -1 : 1
}

const clamp01 = (value: number): number => (value > 0 ? (value < 1 ? value : 1) : 0)

/** The pixel budget in force. Anything that is not a smaller number gives the limit. */
function budgetOf(value: number | undefined): number {
  const limit = QUAKE_THUMBNAIL.pixelTests
  return value !== undefined && value < limit ? Math.max(0, Math.floor(value)) : limit
}

interface Frame {
  scale: number
  /** pixel x = right * scale + offsetX; pixel y = offsetY - up * scale. */
  offsetX: number
  offsetY: number
  /** Heights, in the re-centred coordinates of the geometry, that get the end colours. */
  low: number
  high: number
}

/** Per brush: 1 when some of it is in the picture. */
function drawnBrushes(geometry: QuakeGeometry, hidden: ArrayLike<number> | undefined): Uint8Array {
  const { batches, ranges } = geometry
  const out = new Uint8Array(geometry.brushBuilt.length)
  let batch = 0
  for (let range = 0; range + RANGE_STRIDE <= ranges.length; range += RANGE_STRIDE) {
    const first = ranges[range]!
    while (batch < batches.length && first >= batches[batch]!.indexStart + batches[batch]!.indexCount) batch++
    const owner = batches[batch]
    if (!owner) batch = 0 // ranges out of order: look from the start again next time
    else if (!LEFT_OUT.has(owner.surface) && !(hidden && hidden[ranges[range + 3]!])) out[ranges[range + 2]!] = 1
  }
  return out
}

/** The value `percent` of the way through a sorted list, by nearest rank. */
const ranked = (sorted: Float64Array, percent: number): number => sorted[Math.max(Math.ceil((percent * sorted.length) / 100), 1) - 1]!

/**
 * The box to frame, from the brushes that are drawn: per axis from the 2nd percentile of their
 * minimums to the 98th of their maximums. On a small level those percentiles are still the extremes,
 * so there an extreme is also left out when its gap to the next brush is wider than everything else
 * is across. Null when nothing is drawn.
 */
function drawnBox(geometry: QuakeGeometry, hidden: ArrayLike<number> | undefined): Box | null {
  const drawn = drawnBrushes(geometry, hidden)
  let count = 0
  for (let brush = 0; brush < drawn.length; brush++) count += drawn[brush]!
  if (count === 0) return null
  const sides = [0, 1, 2].map((axis) => {
    const mins = new Float64Array(count)
    const maxs = new Float64Array(count)
    let at = 0
    for (let brush = 0; brush < drawn.length; brush++) {
      if (drawn[brush] !== 1) continue
      mins[at] = geometry.brushBounds[brush * 6 + axis]!
      maxs[at] = geometry.brushBounds[brush * 6 + 3 + axis]!
      at++
    }
    return { mins: mins.sort(), maxs: maxs.sort() }
  })
  const trims = count >= STRAY_MIN_BRUSHES
  // How far all but the outermost brush on each side reach, along the widest axis.
  const rest = trims ? Math.max(...sides.map(({ mins, maxs }) => maxs[count - 2]! - mins[1]!)) : 0
  const box: Box = { min: [0, 0, 0], max: [0, 0, 0] }
  sides.forEach(({ mins, maxs }, axis) => {
    let low = ranked(mins, 2)
    let high = ranked(maxs, 98)
    if (trims && low === mins[0] && mins[1]! - mins[0]! > rest) low = mins[1]!
    if (trims && high === maxs[count - 1] && maxs[count - 1]! - maxs[count - 2]! > rest) high = maxs[count - 2]!
    box.min[axis] = low
    box.max[axis] = high
  })
  return box
}

/** Fits the projected framing box into the picture, keeping its aspect. */
function frameOf(geometry: QuakeGeometry, box: Box | null): Frame | null {
  if (!box) return null
  const { origin } = geometry
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let corner = 0; corner < 8; corner++) {
    const x = (corner & 1 ? box.max : box.min)[0] - origin[0]
    const y = (corner & 2 ? box.max : box.min)[1] - origin[1]
    const z = (corner & 4 ? box.max : box.min)[2] - origin[2]
    const across = RIGHT[0] * x + RIGHT[1] * y
    const rise = UP[0] * x + UP[1] * y + UP[2] * z
    minX = Math.min(minX, across)
    maxX = Math.max(maxX, across)
    minY = Math.min(minY, rise)
    maxY = Math.max(maxY, rise)
  }
  const { size, margin } = QUAKE_THUMBNAIL
  const scale = (size * (1 - 2 * margin)) / Math.max(maxX - minX, maxY - minY)
  const offsetX = size / 2 - ((minX + maxX) / 2) * scale
  const offsetY = size / 2 + ((minY + maxY) / 2) * scale
  if (!(scale > 0) || !Number.isFinite(scale) || !Number.isFinite(offsetX) || !Number.isFinite(offsetY)) return null
  return { scale, offsetX, offsetY, low: box.min[2] - origin[2], high: box.max[2] - origin[2] }
}

function rasterize(geometry: QuakeGeometry, options: ThumbnailOptions): ThumbnailResult {
  const none = (status: ThumbnailStatus, pixelTests: number): ThumbnailResult => ({ status, pixels: null, pixelTests })
  const frame = frameOf(geometry, options.frameBounds ?? drawnBox(geometry, options.hiddenEntities))
  if (!frame) return none('nothing-to-draw', 0)

  const { positions, normals, indices, batches, ranges } = geometry
  const { scale, offsetX, offsetY } = frame
  const hidden = options.hiddenEntities
  const budget = budgetOf(options.pixelBudget)
  const size = QUAKE_THUMBNAIL.size
  const heightSpan = frame.high - frame.low

  const pixels = new Uint8Array(size * size * 4)
  const [br, bg, bb] = QUAKE_THUMBNAIL.background
  for (let at = 0; at < pixels.length; at += 4) {
    pixels[at] = br
    pixels[at + 1] = bg
    pixels[at + 2] = bb
    pixels[at + 3] = 255
  }
  const depth = new Float64Array(size * size).fill(Infinity)

  let tests = 0
  let drawn = false
  let batch = 0
  // Ranges and batches are both in index order. `cursor` keeps every index to one visit.
  let cursor = 0
  const [e0, e1, e2] = edges
  for (let range = 0; range + RANGE_STRIDE <= ranges.length; range += RANGE_STRIDE) {
    const first = ranges[range]!
    const end = Math.min(first + ranges[range + 1]!, indices.length)
    if (first < cursor || end <= first) continue
    cursor = end
    while (batch < batches.length && first >= batches[batch]!.indexStart + batches[batch]!.indexCount) batch++
    const owner = batches[batch]
    if (!owner || LEFT_OUT.has(owner.surface)) continue
    if (hidden && hidden[ranges[range + 3]!]) continue

    for (let t = first; t + 2 < end; t += 3) {
      const a = indices[t]! * 3
      const b = indices[t + 1]! * 3
      const c = indices[t + 2]! * 3
      const nx = normals[a]!
      const ny = normals[a + 1]!
      const nz = normals[a + 2]!
      // Faces that point away from the viewer are removed. Written so that NaN is removed too.
      if (!(FORWARD[0] * nx + FORWARD[1] * ny + FORWARD[2] * nz < FACING)) continue

      const ax = positions[a]!
      const ay = positions[a + 1]!
      const az = positions[a + 2]!
      const bx = positions[b]!
      const by = positions[b + 1]!
      const bz = positions[b + 2]!
      const cx = positions[c]!
      const cy = positions[c + 1]!
      const cz = positions[c + 2]!
      const x0 = (RIGHT[0] * ax + RIGHT[1] * ay) * scale + offsetX
      const y0 = offsetY - (UP[0] * ax + UP[1] * ay + UP[2] * az) * scale
      const x1 = (RIGHT[0] * bx + RIGHT[1] * by) * scale + offsetX
      const y1 = offsetY - (UP[0] * bx + UP[1] * by + UP[2] * bz) * scale
      const x2 = (RIGHT[0] * cx + RIGHT[1] * cy) * scale + offsetX
      const y2 = offsetY - (UP[0] * cx + UP[1] * cy + UP[2] * cz) * scale
      // Twice the area on screen; negative for a front face. Zero, NaN and infinite ones are skipped.
      const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
      if (!(area < 0 && area > -Infinity)) continue

      // The pixels whose centres can be inside, cut to the picture.
      const left = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5))
      const right = Math.min(size - 1, Math.floor(Math.max(x0, x1, x2) - 0.5))
      const top = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5))
      const bottom = Math.min(size - 1, Math.floor(Math.max(y0, y1, y2) - 0.5))
      if (!(left <= right && top <= bottom)) continue
      const cost = (right - left + 1) * (bottom - top + 1)
      if (tests + cost > budget) return none('budget', tests)
      tests += cost

      // Edge k is opposite corner k, so its value is that corner's weight.
      setEdge(e0, x1, y1, x2, y2)
      setEdge(e1, x2, y2, x0, y0)
      setEdge(e2, x0, y0, x1, y1)
      const d0 = FORWARD[0] * ax + FORWARD[1] * ay + FORWARD[2] * az
      const d1 = FORWARD[0] * bx + FORWARD[1] * by + FORWARD[2] * bz
      const d2 = FORWARD[0] * cx + FORWARD[1] * cy + FORWARD[2] * cz
      const shade =
        nx * nx * (nx > 0 ? SHADE.east : SHADE.west) + ny * ny * (ny > 0 ? SHADE.north : SHADE.south) + nz * nz * (nz > 0 ? SHADE.up : SHADE.down)

      for (let row = top; row <= bottom; row++) {
        const py = row + 0.5
        for (let column = left; column <= right; column++) {
          const px = column + 0.5
          const w0 = e0.sign * (e0.dx * (py - e0.fromY) - e0.dy * (px - e0.fromX))
          if (!(w0 >= 0)) continue
          const w1 = e1.sign * (e1.dx * (py - e1.fromY) - e1.dy * (px - e1.fromX))
          if (!(w1 >= 0)) continue
          const w2 = e2.sign * (e2.dx * (py - e2.fromY) - e2.dy * (px - e2.fromX))
          if (!(w2 >= 0)) continue
          const sum = w0 + w1 + w2
          if (!(sum > 0)) continue
          const away = (w0 * d0 + w1 * d1 + w2 * d2) / sum
          const pixel = row * size + column
          // Strictly nearer: of two surfaces at one depth the first stays.
          if (!(away < depth[pixel]!)) continue
          depth[pixel] = away
          drawn = true

          const z = (w0 * az + w1 * bz + w2 * cz) / sum
          const level = heightSpan > 0 ? clamp01((z - frame.low) / heightSpan) * 2 : 1
          const from = level < 1 ? LOW : MIDDLE
          const to = level < 1 ? MIDDLE : HIGH
          const mix = level < 1 ? level : level - 1
          const at = pixel * 4
          pixels[at] = Math.round((from[0] + (to[0] - from[0]) * mix) * shade)
          pixels[at + 1] = Math.round((from[1] + (to[1] - from[1]) * mix) * shade)
          pixels[at + 2] = Math.round((from[2] + (to[2] - from[2]) * mix) * shade)
        }
      }
    }
  }

  return drawn ? { status: 'drawn', pixels, pixelTests: tests } : none('nothing-to-draw', tests)
}

/** Draws the thumbnail. Never throws: any error is the status 'error' and no picture. */
export function drawThumbnail(geometry: QuakeGeometry, options: ThumbnailOptions = {}): ThumbnailResult {
  try {
    return rasterize(geometry, options)
  } catch {
    return { status: 'error', pixels: null, pixelTests: 0 }
  }
}
