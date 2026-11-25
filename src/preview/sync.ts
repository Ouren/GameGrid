/**
 * A small channel that keeps two viewers in step (compare view). Each viewer publishes what the user did
 * to it and applies what the other one published. The last value is kept, so a viewer that finishes
 * loading later starts in the same place.
 */
export interface SyncBus<T> {
  publish(from: symbol, value: T): void
  /** Calls `apply` for every value published by someone else, starting with the last one. Returns unsubscribe. */
  subscribe(id: symbol, apply: (value: T) => void): () => void
  last(): T | undefined
}

export function createSyncBus<T>(): SyncBus<T> {
  const listeners = new Map<symbol, (value: T) => void>()
  let latest: { from: symbol; value: T } | undefined
  return {
    publish(from, value) {
      latest = { from, value }
      for (const [id, apply] of listeners) if (id !== from) apply(value)
    },
    subscribe(id, apply) {
      listeners.set(id, apply)
      if (latest && latest.from !== id) apply(latest.value)
      return () => {
        listeners.delete(id)
      }
    },
    last: () => latest?.value,
  }
}

type Vec3 = [number, number, number]

/** Camera and orbit target in units of the model's radius, so models of different size stay framed alike. */
export interface CameraState {
  position: Vec3
  target: Vec3
}
export interface PanZoomState {
  scale: number
  x: number
  y: number
}
export interface PlayState {
  playing: boolean
  time: number
}
export interface ViewSync {
  camera: SyncBus<CameraState>
  panZoom: SyncBus<PanZoomState>
  play: SyncBus<PlayState>
}

export const createViewSync = (): ViewSync => ({ camera: createSyncBus(), panZoom: createSyncBus(), play: createSyncBus() })

const scaled = (v: Vec3, by: number): Vec3 => [v[0] * by, v[1] * by, v[2] * by]
export const toRelativeCamera = (position: Vec3, target: Vec3, radius: number): CameraState => ({
  position: scaled(position, 1 / (radius || 1)),
  target: scaled(target, 1 / (radius || 1)),
})
export const fromRelativeCamera = (state: CameraState, radius: number): CameraState => ({
  position: scaled(state.position, radius || 1),
  target: scaled(state.target, radius || 1),
})

export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 32
export const IDENTITY_PAN_ZOOM: PanZoomState = { scale: 1, x: 0, y: 0 }

/** Zooms by `factor`, keeping the point (px, py), measured from the pane's centre, where it is. */
export function zoomAt(state: PanZoomState, factor: number, px: number, py: number): PanZoomState {
  const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, state.scale * factor))
  const k = scale / state.scale
  return { scale, x: px - (px - state.x) * k, y: py - (py - state.y) * k }
}
