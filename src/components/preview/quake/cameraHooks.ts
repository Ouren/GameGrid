/**
 * Test hooks (docs/engines/quake.md §4.5): data-camera-mode, data-camera-position (map units) and
 * data-camera-yaw (map degrees), written to the element itself at a throttled rate, never through
 * React state. The last position always arrives.
 */
import { FLY, normalizeDegrees, type FlyMode, type Vec3 } from './flyController'

type Target = { dataset: Record<string, string | undefined> }

const fixed = (n: number) => (Math.round(n * 100) / 100 + 0).toFixed(2)

export function createCameraHooks(element: () => Target | null, now: () => number) {
  let waiting: { position: string; yaw: string } | null = null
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
    waiting = null
    written = now()
  }

  return {
    mode(mode: FlyMode): void {
      const target = element()
      if (target) target.dataset.cameraMode = mode
    },
    sample(position: Vec3, yaw: number): void {
      waiting = { position: position.map(fixed).join(','), yaw: fixed(normalizeDegrees(Math.round(yaw * 100) / 100)) }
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
