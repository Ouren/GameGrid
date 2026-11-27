/**
 * Test hooks (docs/engines/quake.md §4.5): data-camera-mode, data-camera-position (map units) and
 * data-camera-yaw (map degrees), written to the element itself at a throttled rate, never through
 * React state. The last position always arrives.
 */
import { FLY, normalizeDegrees, type FlyMode, type Vec3 } from './flyController'

type Target = { dataset: Record<string, string | undefined> }

const fixed = (n: number) => (Math.round(n * 100) / 100 + 0).toFixed(2)

/** `told` is told what was written, at the same rate: the overview's arrow follows it. */
export function createCameraHooks(element: () => Target | null, now: () => number, told?: (position: Vec3, yaw: number) => void) {
  let waiting: { position: string; yaw: string; at: Vec3; turned: number } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let written = -Infinity

  const stop = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  const flush = () => {
    stop()
    const target = element()
    if (!waiting || !target) return
    target.dataset.cameraPosition = waiting.position
    target.dataset.cameraYaw = waiting.yaw
    told?.(waiting.at, waiting.turned)
    waiting = null
    written = now()
  }

  return {
    mode(mode: FlyMode): void {
      const target = element()
      if (target) target.dataset.cameraMode = mode
    },
    sample(position: Vec3, yaw: number): void {
      const turned = normalizeDegrees(Math.round(yaw * 100) / 100)
      waiting = { position: position.map(fixed).join(','), yaw: fixed(turned), at: position, turned }
      const left = written + FLY.hookThrottleMs - now()
      if (left <= 0) flush()
      else timer ??= setTimeout(flush, left)
    },
    /** When motion stops. */
    flush,
    dispose(): void {
      stop()
      waiting = null
    },
  }
}

export type CameraHooks = ReturnType<typeof createCameraHooks>
