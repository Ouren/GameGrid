/**
 * The overview's page side that needs no React (docs/engines/quake.md §2.7): the floor steps of its
 * slider, which pictures are the same and are kept, the drawing in slices of time, and where the
 * camera's arrow goes.
 */
import { toOverview, type OverviewDrawing, type OverviewFrame, type OverviewPicture } from '@/engine/quake/overview'
import type { PickFilter } from '@/engine/quake/pick'
import { VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'

/** Steps of the floor slider; the last one cuts nothing. */
export const FLOOR_STEPS = 64
/** Map units above a player start's origin: over its head, under an ordinary ceiling. */
const ABOVE_SPAWN_UNITS = 48
const WITHOUT_SPAWN = 0.75
/** Pictures kept, each of about 740 KB (pixels and heights). */
export const OVERVIEW_CACHE = 12

type FloorScene = Pick<ViewerScene, 'framingBounds' | 'spawn'>

const heights = (scene: FloorScene) => ({ low: scene.framingBounds?.min[1] ?? 0, high: scene.framingBounds?.max[1] ?? 0 })

/** The viewer height a step cuts at, or null for the whole level. */
export function floorCut(scene: FloorScene, step: number): number | null {
  const { low, high } = heights(scene)
  return step >= FLOOR_STEPS ? null : low + ((high - low) * Math.max(step, 0)) / FLOOR_STEPS
}

/** The floor of the player start; without one, three quarters up, as the ceiling cut starts. */
export function defaultFloorStep(scene: FloorScene): number {
  const { low, high } = heights(scene)
  if (!scene.spawn || !(high > low)) return Math.round(FLOOR_STEPS * WITHOUT_SPAWN)
  const wanted = scene.spawn.position[1] + ABOVE_SPAWN_UNITS / VIEWER_UNIT
  // Between two steps: rounding to a step of a tall level could cut below the start's own floor.
  return Math.min(Math.max(((wanted - low) / (high - low)) * FLOOR_STEPS, 0), FLOOR_STEPS)
}

const NOTHING_BELOW = 'Nothing is at or below this height.'
const NOTHING_AT_ALL = 'Nothing is drawn here: the plan leaves out switched-off layers, hidden tool brushes and sky.'

/**
 * What the overview says out loud: about the picture shown now (`whole`: it has no cut), then where
 * the keyboard pointer is. That a picture is being drawn is shown, never said: a drag of the slider
 * would say it at every step.
 */
export function overviewStatus(status: OverviewPicture['status'] | undefined, said: string, whole: boolean): string {
  const about = status === 'partial' ? 'This level is too large to draw whole: parts of the overview are missing.' : status === 'empty' ? (whole ? NOTHING_AT_ALL : NOTHING_BELOW) : ''
  return [about, said].filter(Boolean).join(' ')
}

/** Equal for two views whose overviews look the same: markers and the sky are never on it. */
export function overviewKey(filter: PickFilter, step: number): string {
  let hash = 0x811c9dc5
  let count = 0
  for (let entity = 0; entity < filter.hidden.length; entity++) {
    if (!filter.hidden[entity]) continue
    count++
    hash = Math.imul(hash ^ entity, 0x01000193) >>> 0
  }
  return `${step}|${filter.showTools ? 1 : 0}|${count}|${hash}`
}

/** The last `max` pictures used. */
export function createOverviewCache<T>(max: number = OVERVIEW_CACHE) {
  const kept = new Map<string, T>()
  return {
    get(key: string): T | undefined {
      const value = kept.get(key)
      if (value !== undefined) {
        kept.delete(key)
        kept.set(key, value)
      }
      return value
    },
    set(key: string, value: T): void {
      kept.delete(key)
      kept.set(key, value)
      if (kept.size > max) kept.delete(kept.keys().next().value!)
    },
  }
}

export interface RunOptions {
  /** Calls `next` once the page has had a turn; returns how to call that off. */
  schedule?: (next: () => void) => () => void
  now?: () => number
  /** How long the page is kept at a time. */
  sliceMs?: number
  /** Work between two looks at the clock. */
  work?: number
}

const later = (next: () => void): (() => void) => {
  const timer = setTimeout(next, 0)
  return () => clearTimeout(timer)
}

/** Draws in short slices, so that the largest map never holds the page. Returns how to stop it. */
export function runOverview(drawing: OverviewDrawing, done: (picture: OverviewPicture) => void, options: RunOptions = {}): () => void {
  const { schedule = later, now = () => performance.now(), sliceMs = 8, work = 50_000 } = options
  let stopped = false
  let callOff = () => {}
  const slice = () => {
    if (stopped) return
    const start = now()
    do {
      if (drawing.step(work)) return done(drawing.picture)
    } while (now() - start < sliceMs)
    callOff = schedule(slice)
  }
  callOff = schedule(slice)
  return () => {
    stopped = true
    callOff()
  }
}

export interface ArrowPlace {
  /** Percent of the picture. */
  left: number
  top: number
  /** Degrees clockwise, for an arrow drawn pointing east. */
  turn: number
  /** The camera is beyond the picture: the arrow stays on its edge. */
  outside: boolean
}

/** `position` is in map units and `yaw` in map degrees, as the camera hooks give them. */
export function arrowPlace(frame: OverviewFrame, origin: readonly number[], position: readonly number[], yaw: number): ArrowPlace {
  const [px, py] = toOverview(frame, (position[0]! - origin[0]!) / VIEWER_UNIT, (origin[1]! - position[1]!) / VIEWER_UNIT)
  const percent = (pixel: number) => Math.round((pixel / frame.size) * 10_000) / 100
  const left = percent(px)
  const top = percent(py)
  const held = (value: number) => Math.min(Math.max(value, 0), 100)
  return { left: held(left), top: held(top), turn: 0 - yaw, outside: left !== held(left) || top !== held(top) }
}
