/**
 * Where "Go to" puts the camera (docs/engines/quake.md §4.5): outside the target, facing its middle,
 * far enough to see all of it. Pure, in viewer space.
 */
import { TARGET } from '@/engine/quake/entities'
import { PICK_MARKER_RADIUS, pickScene, type PickFilter } from '@/engine/quake/pick'
import { VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'

import { FLY, forwardOf, type Pose, type Vec3 } from './flyController'

export const GO_TO = {
  /** Degrees the camera looks down. */
  pitchDown: 20,
  /** Map units between the camera and the ball around the target, at least. */
  clearUnits: 96,
  /** Room left around the target. */
  margin: 1.1,
  /** The ways to look: north (from the south) first among equals, as the first orbit view does. */
  yaws: [90, 0, 180, 270],
} as const

const middle = (min: readonly number[], max: readonly number[]): Vec3 => [(min[0]! + max[0]!) / 2, (min[1]! + max[1]!) / 2, (min[2]! + max[2]!) / 2]

/** `fov` is the vertical field of view in degrees: a wider picture only sees more to the sides. */
export function goToPose(min: readonly number[], max: readonly number[], fov: number, yaw: number = GO_TO.yaws[0]): Pose {
  const radius = Math.max(Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) / 2, PICK_MARKER_RADIUS)
  const fit = (radius / Math.sin((fov * Math.PI) / 360)) * GO_TO.margin
  const distance = Math.max(fit, radius + GO_TO.clearUnits / VIEWER_UNIT)
  const pitch = -GO_TO.pitchDown
  const forward = forwardOf({ yaw, pitch })
  const centre = middle(min, max)
  return { position: [centre[0] - forward[0] * distance, centre[1] - forward[1] * distance, centre[2] - forward[2] * distance], yaw, pitch }
}

/**
 * The ways to look, the widest side of the target first, so that a thin brush is not seen along its
 * edge. Sides as wide as each other keep the order of GO_TO.yaws.
 */
function sidesOf(min: readonly number[], max: readonly number[]): number[] {
  // Looking north or south shows the width from west to east (viewer x); east or west, that along z.
  const width = (yaw: number) => (yaw % 180 === 0 ? max[2]! - min[2]! : max[0]! - min[0]!)
  return [...GO_TO.yaws].sort((a, b) => width(b) - width(a))
}

/**
 * The viewpoint for a row of the entity table, or null when it has none. Of the four sides, widest
 * first, the first from which nothing else is drawn before the target's middle; when each is blocked,
 * the first of them (flying goes through walls).
 */
export function goToEntity(scene: Pick<ViewerScene, 'entities' | 'pick' | 'markers'>, row: number, filter: PickFilter, fov: number): Pose | null {
  const { entities } = scene
  const target = entities.target[row]
  if (target !== TARGET.bounds && target !== TARGET.origin) return null
  const min = Array.from(entities.targetBox.subarray(row * 6, row * 6 + 3))
  const max = Array.from(entities.targetBox.subarray(row * 6 + 3, row * 6 + 6))
  const centre = middle(min, max)
  const clear = (pose: Pose): boolean => {
    const direction = centre.map((v, a) => v - pose.position[a]!)
    const hit = pickScene(scene, { origin: pose.position, direction, near: FLY.nearUnits / VIEWER_UNIT, far: Math.hypot(...direction) }, filter)
    return !hit || hit.entity === entities.entity[row]
  }
  const sides = sidesOf(min, max)
  for (const yaw of sides) {
    const pose = goToPose(min, max, fov, yaw)
    if (clear(pose)) return pose
  }
  return goToPose(min, max, fov, sides[0])
}
