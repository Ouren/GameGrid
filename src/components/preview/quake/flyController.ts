/**
 * The fly camera of the .map preview (docs/engines/quake.md §4): orbit / fly locked / fly paused,
 * the keys, the mouse, the wheel and the clock. No React and no DOM: events are handed in, and the
 * clock and the pointer lock are passed in. flyBindings.ts connects it to a page.
 *
 * The pose is in the viewer's space, three = (x, z, -y) / unit of the map; yaw is the map's own
 * (degrees from +X toward +Y) and pitch is up. There is no roll and no collision.
 */
import type { Box3, ViewerScene } from '@/engine/quake/viewerScene'
import { VIEWER_UNIT } from '@/engine/quake/viewerScene'
import type { ViewportPrefs } from '@/preview/viewport'

export const FLY = {
  /** Map units per second, before Shift and the speed multiplier. */
  unitsPerSecond: 320,
  shift: 2.5,
  speedMin: 0.25,
  speedMax: 4,
  /** What - and = step through. */
  speedSteps: [0.25, 0.35, 0.5, 0.7, 1, 1.4, 2, 2.8, 4],
  lookDegreesPerSecond: 90,
  /** At sensitivity 1. */
  mouseDegreesPerPixel: 0.1,
  /** A single mouse movement longer than this (either axis) is ignored; the next one in a row is not. */
  mouseSpikePx: 500,
  /** The wheel: this many pixels double or halve the speed, and one event counts for at most `wheelEventPx`. */
  wheelPxPerDoubling: 400,
  wheelEventPx: 100,
  wheelLinePx: 40,
  wheelPagePx: 800,
  pitchLimit: 89,
  maxFrameMs: 50,
  /** An Esc keydown this soon after the lock ended is taken to be the press that ended it. */
  escAfterUnlockMs: 250,
  /** Map units above the spawn's origin. */
  eyeHeight: 22,
  /** Where Fly looks when there is no spawn: north, as the first orbit view does. */
  fallbackYaw: 90,
  nearUnits: 4,
  /** The far plane is never nearer than this, in map units, and never more than this many near planes away. */
  minFarUnits: 1024,
  maxDepthRatio: 1e6,
  hookThrottleMs: 100,
  /** A speed changed by wheel or keys is saved once it has rested this long. */
  saveDelayMs: 1000,
} as const

export type FlyMode = 'orbit' | 'fly-locked' | 'fly-paused'
export type FlySettings = ViewportPrefs['fly']
export type Vec3 = [number, number, number]

export interface Pose {
  position: Vec3
  yaw: number
  pitch: number
}

export interface LockPort {
  locked(): boolean
  /** False for a hidden window, a hidden view and under a dialog: no lock is asked for then. */
  available(): boolean
  /** Resolves false when refused. Never rejects. */
  request(): Promise<boolean>
  /** The state changes later; lockChanged() reports it. */
  exit(): void
  focus(): void
}

export type FlyEvent =
  | { type: 'mode'; mode: FlyMode }
  | { type: 'refused'; refused: boolean }
  | { type: 'speed'; speed: number }
  /** `entered`: the jump also left the orbit view. */
  | { type: 'spawn'; index: number; count: number; entered: boolean }
  /** The camera went to an entity of the list. */
  | { type: 'goto'; name: string; entered: boolean; note?: string }
  /** The camera went to a place picked on the overview: it is there, looking level. */
  | { type: 'place'; entered: boolean }
  /** "Go to" was asked for while there is no picture. */
  | { type: 'unavailable' }
  /** There is no picture (the graphics context is lost), or there is one again. */
  | { type: 'suspended'; suspended: boolean; mode: FlyMode }
  /** The person asked what is under the crosshair. */
  | { type: 'identify' }
  /** Something to see changed: draw a frame. */
  | { type: 'draw' }

export interface KeyInput {
  /** KeyboardEvent.code: the place of the key, whatever the layout. */
  code: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  repeat: boolean
  defaultPrevented: boolean
  /** The viewport itself is the event's target, not a control on it. */
  onViewport: boolean
}

export interface WheelInput {
  deltaY: number
  deltaMode: number
  ctrlKey: boolean
  viewportFocused: boolean
}

export interface FlyOptions {
  /** The player starts, the preferred one first. */
  spawns: readonly Pose[]
  /** Where to fly when there is none. */
  fallback: Pose
  settings: FlySettings
  /** Map units per viewer unit. */
  unit: number
  /** Milliseconds, only ever compared with itself. */
  now: () => number
}

const MOTION: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyC', 'KeyQ', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])
const SHIFT: ReadonlySet<string> = new Set(['ShiftLeft', 'ShiftRight'])

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const radians = (degrees: number) => (degrees * Math.PI) / 180
const copy = (pose: Pose): Pose => ({ position: [...pose.position], yaw: pose.yaw, pitch: pose.pitch })

/** Into [0, 360). */
export function normalizeDegrees(degrees: number): number {
  const turned = ((degrees % 360) + 360) % 360
  return turned > 360 - 1e-9 ? 0 : turned
}

/** The unit vector a pose looks along, in viewer space. */
export function forwardOf(pose: Pick<Pose, 'yaw' | 'pitch'>): Vec3 {
  const yaw = radians(pose.yaw)
  const pitch = radians(pose.pitch)
  return [Math.cos(pitch) * Math.cos(yaw), Math.sin(pitch), -Math.cos(pitch) * Math.sin(yaw)]
}

/** A viewer position in map units. `origin` is the map point at the viewer's zero. */
export function toQuake(position: readonly number[], origin: readonly number[]): Vec3 {
  return [position[0]! * VIEWER_UNIT + origin[0]!, origin[1]! - position[2]! * VIEWER_UNIT, position[1]! * VIEWER_UNIT + origin[2]!]
}

/** §4.4: the eye is above the spawn's origin; without a spawn, the centre of the level (stray brushes left out). */
export function startPoses(scene: Pick<ViewerScene, 'spawns' | 'framingBounds' | 'bounds'>): { spawns: Pose[]; fallback: Pose } {
  const spawns = scene.spawns.map(({ position: [x, y, z], yaw }): Pose => ({ position: [x, y + FLY.eyeHeight / VIEWER_UNIT, z], yaw: normalizeDegrees(yaw), pitch: 0 }))
  const box = scene.framingBounds ?? scene.bounds
  const centre: Vec3 = box ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2] : [0, 0, 0]
  return { spawns, fallback: { position: centre, yaw: FLY.fallbackYaw, pitch: 0 } }
}

const diagonal = (box: Box3 | null) => (box ? Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) : 0)

/** The fly camera's near and far planes (§4.4), in viewer units. */
export function flyLens(bounds: Box3 | null): { near: number; far: number } {
  const near = FLY.nearUnits / VIEWER_UNIT
  return { near, far: clamp(2 * diagonal(bounds), FLY.minFarUnits / VIEWER_UNIT, near * FLY.maxDepthRatio) }
}

/** An orbit target straight ahead of a fly pose, so that going back to orbit does not turn the view. */
export function aheadOf(pose: Pose, framed: Box3 | null): Vec3 {
  const distance = clamp(diagonal(framed) / 8, 2, 16)
  const forward = forwardOf(pose)
  return [pose.position[0] + forward[0] * distance, pose.position[1] + forward[1] * distance, pose.position[2] + forward[2] * distance]
}

export class FlyController {
  private readonly options: FlyOptions
  private port: LockPort | null = null
  private listener: (event: FlyEvent) => void = () => {}
  private state: FlyMode
  private view: Pose
  private flown: boolean
  private settings: FlySettings
  private readonly held = new Set<string>()
  /** When the pose was last advanced; null while nothing moves. */
  private last: number | null = null
  private spawnIndex = 0
  /** A lock asked for and not since called off. Any other lock is given back. */
  private wanted = false
  private pending = false
  private refusedLock = false
  private unlockedAt = -Infinity
  private dropMouse = false
  private lastSpike = false
  private suspended = false

  constructor(options: FlyOptions) {
    this.options = options
    this.settings = { ...options.settings }
    // §4.1: a map with a spawn opens paused at it, and takes neither focus nor lock.
    this.flown = options.spawns.length > 0
    this.state = this.flown ? 'fly-paused' : 'orbit'
    this.view = copy(options.spawns[0] ?? options.fallback)
  }

  attach(port: LockPort, listener: (event: FlyEvent) => void): void {
    this.port = port
    this.listener = listener
  }

  /** Releases the lock and the keys. A lock that is granted afterwards is given back. */
  detach(): void {
    this.release()
    this.port = null
    this.listener = () => {}
  }

  mode(): FlyMode {
    return this.state
  }

  pose(): Pose {
    return copy(this.view)
  }

  speed(): number {
    return this.settings.speed
  }

  currentSettings(): FlySettings {
    return { ...this.settings }
  }

  refused(): boolean {
    return this.refusedLock
  }

  /** The pose is one the person has been at, in fly mode. */
  hasFlown(): boolean {
    return this.flown
  }

  moving(): boolean {
    if (this.state === 'orbit') return false
    for (const code of this.held) if (MOTION.has(code)) return true
    return false
  }

  setSettings(settings: FlySettings): void {
    this.settings = { ...settings }
  }

  /** Advances by the time since the last step. True while another frame is wanted. */
  frame(): boolean {
    this.advance()
    return this.moving()
  }

  /** While there is no picture to look at, as after a lost graphics context, no lock is asked for. */
  setSuspended(suspended: boolean): void {
    const changed = suspended !== this.suspended
    this.suspended = suspended
    if (suspended) this.release()
    if (changed) this.emit({ type: 'suspended', suspended, mode: this.state })
  }

  /** "Go to" of the entity list: paused fly at `pose`, looking at the entity. */
  goTo(pose: Pose, name: string, note = ''): void {
    this.arrive(pose, (entered) => ({ type: 'goto', name, entered, ...(note ? { note } : {}) }))
  }

  /** A click on the overview: paused fly at `pose`. */
  goToPlace(pose: Pose): void {
    this.arrive(pose, (entered) => ({ type: 'place', entered }))
  }

  /** Paused fly at `pose`, with no lock and without moving focus. */
  private arrive(pose: Pose, said: (entered: boolean) => FlyEvent): void {
    if (this.suspended) return this.emit({ type: 'unavailable' })
    this.release()
    this.view = copy(pose)
    this.flown = true
    const entered = this.state === 'orbit'
    if (entered) this.setMode('fly-paused')
    this.emit(said(entered))
    this.draw()
  }

  /** The Fly button and Enter: fly, and ask for the pointer. Only ever from a user gesture. */
  fly(): void {
    if (!this.port) return
    if (this.state === 'orbit') {
      this.flown = true
      this.setMode('fly-paused')
    }
    this.port.focus()
    this.askForLock()
  }

  /** A click on the picture. */
  click(): void {
    if (this.state === 'fly-paused') this.fly()
  }

  orbit(): void {
    if (this.state === 'orbit') return
    this.release()
    this.setRefused(false)
    this.setMode('orbit')
  }

  resetToSpawn(): void {
    this.jump(0)
  }

  nextSpawn(): void {
    this.jump(this.options.spawns.length ? (this.spawnIndex + 1) % this.options.spawns.length : 0)
  }

  /**
   * Focus lost, window blurred, tab or preview hidden, dialog, context menu, context lost, unmount.
   * The mode is not set here: pointerlockchange does that (§4.3).
   */
  release(): void {
    this.wanted = false
    this.clearKeys()
    if (this.port?.locked()) this.port.exit()
  }

  clearKeys(): void {
    this.held.clear()
    this.last = null
  }

  /** pointerlockchange. */
  lockChanged(): void {
    const port = this.port
    if (!port) return
    this.clearKeys()
    if (port.locked()) {
      if (!this.wanted || this.state === 'orbit') return port.exit()
      this.dropMouse = true
      this.lastSpike = false
      this.setRefused(false)
      this.setMode('fly-locked')
    } else if (this.state === 'fly-locked') {
      this.wanted = false
      this.unlockedAt = this.options.now()
      this.setMode('fly-paused')
    }
  }

  /** pointerlockerror. While a request is waiting, its own answer says what happened. */
  lockError(): void {
    if (!this.pending && !this.port?.locked()) this.setRefused(true)
  }

  /** True when the key's default action is to be prevented. */
  keyDown(input: KeyInput): boolean {
    if (input.defaultPrevented) return false
    // The keyups of other keys may never arrive while the Meta key is down.
    if (input.code.startsWith('Meta') || input.code.startsWith('OS')) {
      this.clearKeys()
      return false
    }
    if (input.ctrlKey || input.metaKey || input.altKey) return false
    if (input.code === 'Escape') {
      this.escape(input)
      return false
    }
    if (!input.onViewport) return false
    if (input.code === 'Enter') {
      if (!input.repeat) this.fly()
      return false
    }
    if (this.state === 'orbit') return false
    if (MOTION.has(input.code) || SHIFT.has(input.code)) {
      if (!input.repeat) this.press(input.code)
      return MOTION.has(input.code)
    }
    if (input.code === 'Minus' || input.code === 'Equal') {
      if (!input.repeat) this.stepSpeed(input.code === 'Equal' ? 1 : -1)
      return true
    }
    if (!input.repeat && input.code === 'KeyR') this.resetToSpawn()
    if (!input.repeat && input.code === 'KeyN') this.nextSpawn()
    if (!input.repeat && input.code === 'KeyI' && !this.suspended) this.emit({ type: 'identify' })
    return false
  }

  keyUp(code: string): void {
    if (!this.held.has(code)) return
    // Up to now the key was down, even if no frame has been drawn since.
    this.advance()
    this.held.delete(code)
    if (!this.moving()) this.last = null
    if (MOTION.has(code)) this.draw()
  }

  mouseMove(dx: number, dy: number): void {
    if (this.state !== 'fly-locked' || !this.port?.locked()) return
    if (this.dropMouse) {
      this.dropMouse = false
      return
    }
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
    const spike = Math.max(Math.abs(dx), Math.abs(dy)) > FLY.mouseSpikePx
    const isolated = spike && !this.lastSpike
    this.lastSpike = spike
    if (isolated || (dx === 0 && dy === 0)) return
    const per = FLY.mouseDegreesPerPixel * this.settings.sensitivity
    this.turn(-dx * per, -dy * per * (this.settings.invertY ? -1 : 1))
    this.draw()
  }

  /** True when the wheel changed the speed, so the page must not scroll. */
  wheel(input: WheelInput): boolean {
    if (input.ctrlKey || this.state === 'orbit' || (this.state !== 'fly-locked' && !input.viewportFocused)) return false
    if (!Number.isFinite(input.deltaY) || input.deltaY === 0) return false
    const scale = input.deltaMode === 1 ? FLY.wheelLinePx : input.deltaMode === 2 ? FLY.wheelPagePx : 1
    const pixels = clamp(input.deltaY * scale, -FLY.wheelEventPx, FLY.wheelEventPx)
    this.setSpeed(this.settings.speed * 2 ** (-pixels / FLY.wheelPxPerDoubling))
    return true
  }

  private emit(event: FlyEvent): void {
    this.listener(event)
  }

  private draw(): void {
    this.emit({ type: 'draw' })
  }

  private setMode(mode: FlyMode): void {
    if (mode === this.state) return
    this.state = mode
    this.clearKeys()
    this.emit({ type: 'mode', mode })
    this.draw()
  }

  private setRefused(refused: boolean): void {
    if (refused === this.refusedLock) return
    this.refusedLock = refused
    this.emit({ type: 'refused', refused })
  }

  /** Once per gesture; a refusal is shown and never retried by itself. */
  private askForLock(): void {
    const port = this.port
    if (!port || this.suspended || this.pending || this.state === 'fly-locked' || !port.available()) return
    this.wanted = true
    this.pending = true
    this.setRefused(false)
    void port.request().then((granted) => {
      this.pending = false
      if (this.port !== port) {
        if (port.locked()) port.exit()
      } else if (!granted && this.wanted && !port.locked()) this.setRefused(true)
    })
  }

  private escape(input: KeyInput): void {
    // While locked, the press only releases: it never also goes to orbit, and never sets the state.
    if (this.port?.locked()) return this.port.exit()
    if (!input.onViewport || input.repeat || this.state !== 'fly-paused') return
    if (this.options.now() - this.unlockedAt >= FLY.escAfterUnlockMs) this.orbit()
  }

  private press(code: string): void {
    if (this.held.has(code)) return
    const wasMoving = this.moving()
    if (wasMoving) this.advance()
    this.held.add(code)
    if (!wasMoving && this.moving()) {
      // From here, however long the camera was still before.
      this.last = this.options.now()
      this.draw()
    }
  }

  private jump(index: number): void {
    const spawn = this.options.spawns[index]
    this.spawnIndex = spawn ? index : 0
    this.view = copy(spawn ?? this.options.fallback)
    this.flown = true
    const entered = this.state === 'orbit'
    if (entered) this.setMode('fly-paused')
    if (spawn) this.emit({ type: 'spawn', index, count: this.options.spawns.length, entered })
    this.draw()
  }

  private stepSpeed(direction: 1 | -1): void {
    const speed = this.settings.speed
    const next = direction > 0 ? FLY.speedSteps.find((s) => s > speed + 1e-3) : [...FLY.speedSteps].reverse().find((s) => s < speed - 1e-3)
    this.setSpeed(next ?? (direction > 0 ? FLY.speedMax : FLY.speedMin))
  }

  private setSpeed(value: number): void {
    const speed = clamp(Math.round(value * 1000) / 1000, FLY.speedMin, FLY.speedMax)
    if (speed === this.settings.speed) return
    this.settings = { ...this.settings, speed }
    this.emit({ type: 'speed', speed })
  }

  private turn(yaw: number, pitch: number): void {
    this.view.yaw = normalizeDegrees(this.view.yaw + yaw)
    this.view.pitch = clamp(this.view.pitch + pitch, -FLY.pitchLimit, FLY.pitchLimit)
  }

  private axis(plus: readonly string[], minus: readonly string[]): number {
    return Number(plus.some((code) => this.held.has(code))) - Number(minus.some((code) => this.held.has(code)))
  }

  private advance(): void {
    if (!this.moving()) {
      this.last = null
      return
    }
    const now = this.options.now()
    const seconds = clamp(now - (this.last ?? now), 0, FLY.maxFrameMs) / 1000
    this.last = now

    const look = FLY.lookDegreesPerSecond * seconds
    this.turn(this.axis(['ArrowLeft'], ['ArrowRight']) * look, this.axis(['ArrowUp'], ['ArrowDown']) * look)

    const ahead = this.axis(['KeyW'], ['KeyS'])
    const right = this.axis(['KeyD'], ['KeyA'])
    const up = this.axis(['Space', 'KeyE'], ['KeyC', 'KeyQ'])
    const forward = forwardOf(this.view)
    const yaw = radians(this.view.yaw)
    const x = forward[0] * ahead + Math.sin(yaw) * right
    const y = forward[1] * ahead + up
    const z = forward[2] * ahead + Math.cos(yaw) * right
    const length = Math.hypot(x, y, z)
    if (length < 1e-9) return
    const fast = [...SHIFT].some((code) => this.held.has(code)) ? FLY.shift : 1
    // Two directions at once are no faster than one.
    const step = (FLY.unitsPerSecond * this.settings.speed * fast * seconds) / this.options.unit / Math.max(length, 1)
    this.view.position[0] += x * step
    this.view.position[1] += y * step
    this.view.position[2] += z * step
  }
}
