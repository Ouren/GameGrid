/**
 * The top-down overview of the .map viewer (docs/engines/quake.md §2.7): a floor plan seen straight
 * from above, drawn from the viewer's own arrays by a small rasterizer of our own, and the mapping
 * between its pixels and the level. Pure: no DOM, no Node, no clock. It is not the thumbnail
 * (thumbnail.ts), which is stored and must not change with this.
 *
 * Everything is in the viewer's space, three = (x, z, -y) / 32 of the map. Pixel x grows with viewer
 * x (map east) and pixel y with viewer z (map south), by one scale, so north is up and nothing is
 * mirrored.
 *
 * A floor cut leaves out everything above one height: faces that look up are filled up to it, the
 * highest on top, and where a face goes through it a line is drawn, which gives the walls.
 *
 * Cost: the drawing is made in steps, so that a page can stop between them. One step looks at
 * triangles until about the work it was given is done: one unit per triangle and per pixel looked at.
 * One triangle never looks at more pixels than the picture has, and every pixel looked at is paid for
 * first from a budget for the whole drawing; when the next triangle does not fit, the picture stays as
 * it is and says it is partial. No number in the arrays, however large or not a number, makes a long
 * loop.
 */
import { RANGE_STRIDE, SURFACE } from './geometryTypes'
import type { Box3, ViewerScene } from './viewerScene'
import { VIEWER_UNIT } from './viewerScene'

export const OVERVIEW = {
  /** The picture is size x size pixels. */
  size: 384,
  /** Free space on each side, as a part of the size. */
  margin: 0.04,
  /** Pixels looked at in one drawing. Callers may lower it; nothing raises it. */
  pixelTests: 20_000_000,
  background: [22, 24, 29] as const,
  /** Where the cut goes through a face. */
  section: [236, 238, 242] as const,
  /** Map units above the surface clicked on: where the eye is above a floor at a player start. */
  eyeUnits: 46,
} as const

/** The colours by height, from the bottom of the level to the cut. */
const LOW = [74, 104, 150] as const
const MIDDLE = [140, 160, 138] as const
const HIGH = [238, 208, 146] as const

export interface OverviewFrame {
  size: number
  /** pixel x = viewer x * scale + offsetX; pixel y = viewer z * scale + offsetY. */
  scale: number
  offsetX: number
  offsetY: number
}

/** The frame that shows all of `box` from above, or null for a box no picture can be fitted to. */
export function overviewFrame(box: Box3, size: number = OVERVIEW.size): OverviewFrame | null {
  const width = box.max[0] - box.min[0]
  const depth = box.max[2] - box.min[2]
  // A single point still has a picture: a level is never framed tighter than one viewer unit.
  const span = Math.max(width, depth, 1)
  const scale = (size * (1 - 2 * OVERVIEW.margin)) / span
  const offsetX = size / 2 - ((box.min[0] + box.max[0]) / 2) * scale
  const offsetY = size / 2 - ((box.min[2] + box.max[2]) / 2) * scale
  if (!Number.isFinite(width) || !Number.isFinite(depth) || !(scale > 0) || !Number.isFinite(offsetX) || !Number.isFinite(offsetY)) return null
  return { size, scale, offsetX, offsetY }
}

export const toOverview = (frame: OverviewFrame, x: number, z: number): [number, number] => [x * frame.scale + frame.offsetX, z * frame.scale + frame.offsetY]

export const fromOverview = (frame: OverviewFrame, px: number, py: number): [number, number] => [(px - frame.offsetX) / frame.scale, (py - frame.offsetY) / frame.scale]

export type OverviewScene = Pick<ViewerScene, 'positions' | 'indices' | 'batches' | 'ranges' | 'triggerEntity' | 'framingBounds'>

export interface OverviewOptions {
  /** Per entity: 1 when it, or a layer or group that holds it, is switched off (PickFilter.hidden). */
  hidden: Uint8Array
  /** Tool and trigger brushes. Sky is never drawn: from above it would be a lid on the level. */
  showTools: boolean
  /** The viewer height everything above is left out from; null leaves nothing out. */
  cut: number | null
  /** For tests. Never above OVERVIEW.pixelTests. */
  budget?: number
}

export interface OverviewPicture {
  /** size * size * 4 bytes, top row (north) first, every alpha 255. */
  pixels: Uint8ClampedArray<ArrayBuffer>
  /** Per pixel: the viewer height of the highest surface filled there; -Infinity for none. */
  heights: Float32Array
  /** 'partial': the pixel budget ran out. 'empty': complete, and nothing is on it. */
  status: 'drawing' | 'drawn' | 'partial' | 'empty'
  pixelTests: number
}

export interface OverviewDrawing {
  /** Does about `work` units of drawing. True once there is nothing more to do. */
  step(work: number): boolean
  readonly picture: OverviewPicture
}

const clamp01 = (value: number): number => (value > 0 ? (value < 1 ? value : 1) : 0)

export function createOverviewDrawing(scene: OverviewScene, frame: OverviewFrame, options: OverviewOptions): OverviewDrawing {
  const { positions, indices, batches, ranges, triggerEntity } = scene
  const { size, scale, offsetX, offsetY } = frame
  const { hidden, showTools, cut } = options
  const asked = options.budget
  const budget = asked !== undefined && asked < OVERVIEW.pixelTests ? Math.max(0, Math.floor(asked)) : OVERVIEW.pixelTests
  /** A surface lying in the cut itself is kept. */
  const top = cut === null ? Infinity : cut + 1e-4
  const low = scene.framingBounds?.min[1] ?? 0
  const high = cut ?? scene.framingBounds?.max[1] ?? 0
  const span = high - low

  const pixels = new Uint8ClampedArray(size * size * 4)
  const blank = [...OVERVIEW.background, 255]
  for (let at = 0; at < pixels.length; at += 4) pixels.set(blank, at)
  const heights = new Float32Array(size * size).fill(-Infinity)
  /** Pixels that hold a line of the cut: a surface filled later does not paint over it. */
  const lined = new Uint8Array(size * size)
  const picture: OverviewPicture = { pixels, heights, status: 'drawing', pixelTests: 0 }

  let range = 0
  let batch = 0
  /** Where the drawing goes on inside the current range, and where that range ends; -1: not entered. */
  let next = -1
  let end = 0
  let drawn = false

  /** False when the budget does not hold `cost` more pixels: the drawing ends there. */
  const pay = (cost: number): boolean => {
    if (picture.pixelTests + cost > budget) {
      picture.status = 'partial'
      return false
    }
    picture.pixelTests += cost
    return true
  }

  /** A line from (x0, y0) to (x1, y1) in pixels, cut to the picture before it is walked. */
  const line = (x0: number, y0: number, x1: number, y1: number): number => {
    const dx = x1 - x0
    const dy = y1 - y0
    let from = 0
    let to = 1
    const edge = size - 1e-3
    for (const [p, q] of [
      [-dx, x0],
      [dx, edge - x0],
      [-dy, y0],
      [dy, edge - y0],
    ] as const) {
      if (p === 0) {
        if (!(q >= 0)) return 0
        continue
      }
      const t = q / p
      if (p < 0) from = Math.max(from, t)
      else to = Math.min(to, t)
    }
    // Written so that NaN ends here too.
    if (!(from <= to)) return 0
    const ax = x0 + dx * from
    const ay = y0 + dy * from
    const bx = x0 + dx * to
    const by = y0 + dy * to
    const length = Math.max(Math.abs(bx - ax), Math.abs(by - ay))
    if (!(length <= 2 * size)) return 0
    const steps = Math.ceil(length) + 1
    if (!pay(steps)) return 0
    for (let i = 0; i <= steps; i++) {
      const column = Math.floor(ax + ((bx - ax) * i) / steps)
      const row = Math.floor(ay + ((by - ay) * i) / steps)
      if (!(column >= 0 && column < size && row >= 0 && row < size)) continue
      const pixel = row * size + column
      lined[pixel] = 1
      pixels.set(OVERVIEW.section, pixel * 4)
      drawn = true
    }
    return steps
  }

  /** One triangle, from the index `at`. Returns the pixels it looked at. */
  const triangle = (at: number): number => {
    const a = indices[at]! * 3
    const b = indices[at + 1]! * 3
    const c = indices[at + 2]! * 3
    const ax = positions[a]!
    const ay = positions[a + 1]!
    const az = positions[a + 2]!
    const bx = positions[b]!
    const by = positions[b + 1]!
    const bz = positions[b + 2]!
    const cx = positions[c]!
    const cy = positions[c + 1]!
    const cz = positions[c + 2]!
    const x0 = ax * scale + offsetX
    const y0 = az * scale + offsetY
    const x1 = bx * scale + offsetX
    const y1 = bz * scale + offsetY
    const x2 = cx * scale + offsetX
    const y2 = cz * scale + offsetY
    let looked = 0

    // The line of the cut: the two places where the triangle's edges go through it.
    if (cut !== null) {
      const above = Number(ay > cut) + Number(by > cut) + Number(cy > cut)
      if (above === 1 || above === 2) {
        const ends: number[] = []
        const cross = (fromX: number, fromY: number, fromH: number, toX: number, toY: number, toH: number) => {
          if (fromH > cut === toH > cut) return
          const t = (cut - fromH) / (toH - fromH)
          ends.push(fromX + (toX - fromX) * t, fromY + (toY - fromY) * t)
        }
        cross(x0, y0, ay, x1, y1, by)
        cross(x1, y1, by, x2, y2, cy)
        cross(x2, y2, cy, x0, y0, ay)
        if (ends.length === 4) looked += line(ends[0]!, ends[1]!, ends[2]!, ends[3]!)
        if (picture.status !== 'drawing') return looked
      }
    }

    // Counterclockwise seen from outside, and pixel y grows to the south: a face that looks up has a
    // negative area here. One that is seen edge on, or from below, is not filled. NaN neither.
    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    if (!(area < 0 && area > -Infinity)) return looked
    const left = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5))
    const right = Math.min(size - 1, Math.floor(Math.max(x0, x1, x2) - 0.5))
    const first = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5))
    const last = Math.min(size - 1, Math.floor(Math.max(y0, y1, y2) - 0.5))
    if (!(left <= right && first <= last)) return looked
    if (Math.min(ay, by, cy) > top) return looked
    const cost = (right - left + 1) * (last - first + 1)
    if (!pay(cost)) return looked

    // The upward part of the face's normal: a slope is a little darker than a floor.
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const vx = cx - ax
    const vy = cy - ay
    const vz = cz - az
    const ny = uz * vx - ux * vz
    const length = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx)
    const shade = 0.6 + 0.4 * clamp01(ny / length)

    for (let row = first; row <= last; row++) {
      const py = row + 0.5
      for (let column = left; column <= right; column++) {
        const px = column + 0.5
        // Each is the weight of the corner opposite its edge, negative inside, as the area is.
        const w0 = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1)
        const w1 = (x0 - x2) * (py - y2) - (y0 - y2) * (px - x2)
        const w2 = area - w0 - w1
        // A little over zero, so that rounding leaves no crack between two triangles.
        if (!(w0 <= 1e-7 && w1 <= 1e-7 && w2 <= 1e-7)) continue
        const y = (w0 * ay + w1 * by + w2 * cy) / area
        if (!(y <= top)) continue
        const pixel = row * size + column
        if (!(y > heights[pixel]!)) continue
        heights[pixel] = y
        drawn = true
        if (lined[pixel]) continue
        const level = span > 0 ? clamp01((y - low) / span) * 2 : 1
        const from = level < 1 ? LOW : MIDDLE
        const to = level < 1 ? MIDDLE : HIGH
        const mix = level < 1 ? level : level - 1
        const out = pixel * 4
        pixels[out] = (from[0] + (to[0] - from[0]) * mix) * shade
        pixels[out + 1] = (from[1] + (to[1] - from[1]) * mix) * shade
        pixels[out + 2] = (from[2] + (to[2] - from[2]) * mix) * shade
      }
    }
    return looked + cost
  }

  /** Whether the triangles of the current range are on the picture at all. */
  const shown = (): boolean => {
    const first = ranges[range]!
    // Ranges and batches are both in index order.
    while (batch < batches.length && first >= batches[batch]!.indexStart + batches[batch]!.indexCount) batch++
    const surface = batches[batch]?.surface
    if (surface === undefined || surface === SURFACE.sky) return false
    const entity = ranges[range + 3]!
    if (hidden[entity]) return false
    return showTools || !(surface === SURFACE.tool || surface === SURFACE.trigger || triggerEntity[entity])
  }

  return {
    picture,
    step(work: number): boolean {
      let done = 0
      while (picture.status === 'drawing' && done < work) {
        if (range + RANGE_STRIDE > ranges.length) {
          picture.status = drawn ? 'drawn' : 'empty'
          break
        }
        if (next < 0) {
          done++
          if (!shown()) {
            range += RANGE_STRIDE
            continue
          }
          next = ranges[range]!
          end = Math.min(next + ranges[range + 1]!, indices.length)
        }
        if (next + 2 < end) {
          done += 1 + triangle(next)
          next += 3
        } else {
          next = -1
          range += RANGE_STRIDE
        }
      }
      return picture.status !== 'drawing'
    },
  }
}

const within = (value: number, max: number): number => (Number.isFinite(value) ? Math.min(Math.max(value, 0), max) : max / 2)

/**
 * Where a click on the picture takes the eye, in viewer space: above the surface seen at that pixel,
 * as high as the eye is above a floor at a player start. Where the picture shows nothing: at the cut,
 * or with no cut at the middle of the level's height.
 */
export function landingPoint(scene: Pick<ViewerScene, 'framingBounds'>, frame: OverviewFrame, picture: OverviewPicture, px: number, py: number, cut: number | null): [number, number, number] {
  const x = within(px, frame.size)
  const y = within(py, frame.size)
  const surface = picture.heights[Math.min(Math.floor(y), frame.size - 1) * frame.size + Math.min(Math.floor(x), frame.size - 1)]!
  const middle = ((scene.framingBounds?.min[1] ?? 0) + (scene.framingBounds?.max[1] ?? 0)) / 2
  const eye = Number.isFinite(surface) ? surface + OVERVIEW.eyeUnits / VIEWER_UNIT : (cut ?? middle)
  const [wx, wz] = fromOverview(frame, x, y)
  return [wx, eye, wz]
}
