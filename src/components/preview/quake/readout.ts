/**
 * What is under the crosshair while flying (docs/engines/quake.md §2.3), and when that is worked out:
 * for a drawn frame, at most every `everyMs`, with one more for the last frame of a movement. A still
 * view draws no frame, so nothing is picked and no timer runs. Nothing here draws or touches React.
 */
import { pickScene, type PickFilter } from '@/engine/quake/pick'
import type { ViewerScene } from '@/engine/quake/viewerScene'

import { flyLens, forwardOf, type Pose } from './flyController'

/** What is under the crosshair: a row of the entity table, or one of these. */
export const READOUT = { nothing: -1, world: -2, everyMs: 100 } as const

/** `ceiling` is the viewer height of the cut, null while flying. */
export function readoutAt(scene: Pick<ViewerScene, 'entities' | 'pick' | 'markers' | 'bounds'>, pose: Pose, filter: PickFilter, ceiling: number | null = null): number {
  const hit = pickScene(scene, { origin: pose.position, direction: forwardOf(pose), ...flyLens(scene.bounds), ceiling }, filter)
  if (!hit) return READOUT.nothing
  // What has no row is a brush of the world, a layer or a group.
  const row = scene.entities.rowOfEntity[hit.entity]!
  return row < 0 ? READOUT.world : row
}

export interface ReadoutPorts {
  pick: () => number
  /** Called only when what is under the crosshair changes. */
  show: (under: number) => void
  now: () => number
}

export function createReadout(ports: ReadoutPorts) {
  let live: ReadoutPorts | null = ports
  let shown: number = READOUT.nothing
  let timer: ReturnType<typeof setTimeout> | null = null
  let last = -Infinity

  const stop = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  const put = (under: number) => {
    if (under === shown) return
    shown = under
    live?.show(under)
  }
  const run = () => {
    stop()
    if (!live) return
    last = live.now()
    put(live.pick())
  }

  return {
    /** A frame was drawn: the view may have changed. */
    frame(): void {
      if (!live) return
      const left = last + READOUT.everyMs - live.now()
      if (left <= 0) run()
      else timer ??= setTimeout(run, left)
    },
    /** Picks at once, and returns what is there. */
    now(): number {
      run()
      return live ? shown : READOUT.nothing
    },
    /** Nothing is under the crosshair: orbit view, or no picture. */
    clear(): void {
      stop()
      last = -Infinity
      put(READOUT.nothing)
    },
    /** Lets go of what it picks with, and so of the pick data. */
    dispose(): void {
      stop()
      live = null
    },
  }
}

export type Readout = ReturnType<typeof createReadout>
