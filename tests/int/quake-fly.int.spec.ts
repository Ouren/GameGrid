/**
 * The fly camera of the .map preview (docs/engines/quake.md §4), without a browser: the controller's
 * states, keys, clock and mouse; the pointer lock request; the events it is bound to (on stand-in
 * targets); the coordinate and yaw conversion against the viewer's own mapping; and the test hooks.
 * A real pointer lock and Chromium's Esc handling are not covered: they need a real keyboard.
 */
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createCameraHooks } from '@/components/preview/quake/cameraHooks'
import { createDeferredSave } from '@/components/preview/quake/deferredSave'
import { bindFly, type FlyDom } from '@/components/preview/quake/flyBindings'
import { aheadOf, FLY, FlyController, flyLens, startPoses, toQuake, type FlyEvent, type KeyInput, type LockPort, type Pose } from '@/components/preview/quake/flyController'
import { flyKeyLabels } from '@/components/preview/quake/flyLabels'
import { applyPose, yawOfDirection } from '@/components/preview/quake/level'
import { requestLock } from '@/components/preview/quake/pointerLock'
import { buildViewerScene, VIEWER_LIMITS, VIEWER_UNIT } from '@/engine/quake/viewerScene'
import { defaultViewport } from '@/preview/viewport'

import { boxBrush, entity, mapText, utf8, worldspawn } from '../helpers/fixturesQuake'
import { OPEN_MAP, openMap, ROOM_MAP, roomMap } from '../helpers/fixturesQuakeRoom'

const settings = () => ({ ...defaultViewport().fly })
const spawn = (x = 0, yaw = 90): Pose => ({ position: [x, 1, 0], yaw, pitch: 0 })

/** A pointer lock that does what the test says. */
function fakeLock() {
  const lock = {
    held: false,
    shown: true,
    requests: 0,
    exits: 0,
    focused: 0,
    answer: (() => {}) as (ok: boolean) => void,
    port: null as unknown as LockPort,
  }
  lock.port = {
    locked: () => lock.held,
    available: () => lock.shown,
    request: () => {
      lock.requests++
      return new Promise<boolean>((resolve) => (lock.answer = resolve))
    },
    // As in a browser, the state changes later, and pointerlockchange says so.
    exit: () => void lock.exits++,
    focus: () => void lock.focused++,
  }
  return lock
}

function make(options: { spawns?: Pose[]; fallback?: Pose } = {}) {
  let now = 1000
  const events: FlyEvent[] = []
  const lock = fakeLock()
  const controller = new FlyController({ spawns: options.spawns ?? [spawn()], fallback: options.fallback ?? spawn(7, 90), settings: settings(), unit: VIEWER_UNIT, now: () => now })
  controller.attach(lock.port, (e) => events.push(e))
  const tick = (ms: number) => void (now += ms)
  const key = (code: string, extra: Partial<KeyInput> = {}) => controller.keyDown({ code, ctrlKey: false, metaKey: false, altKey: false, repeat: false, defaultPrevented: false, onViewport: true, ...extra })
  /** The browser takes or drops the lock, then says so. */
  const browserLock = (held: boolean) => {
    lock.held = held
    controller.lockChanged()
  }
  const locked = async () => {
    controller.fly()
    browserLock(true)
    lock.answer(true)
    await Promise.resolve()
  }
  const draws = () => events.filter((e) => e.type === 'draw').length
  /** Holds a key for `frames` frames of 16 ms and says how far the camera went, in Quake units. */
  const travel = (codes: string[], frames = 10): [number, number, number] => {
    const from = controller.pose().position
    for (const code of codes) key(code)
    for (let i = 0; i < frames; i++) {
      tick(16)
      controller.frame()
    }
    for (const code of codes) controller.keyUp(code)
    return controller.pose().position.map((v, i) => (v - from[i]!) * VIEWER_UNIT) as [number, number, number]
  }
  return { controller, events, lock, tick, key, browserLock, locked, draws, travel, at: () => now }
}

const expectVector = (got: readonly number[], want: readonly number[], digits = 6) => want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, digits))

describe('the modes of §4.1', () => {
  it('opens paused at the first spawn, asking for neither focus nor lock', () => {
    const t = make({ spawns: [spawn(3), spawn(5)] })
    expect(t.controller.mode()).toBe('fly-paused')
    expect(t.controller.pose()).toEqual(spawn(3))
    expect([t.lock.requests, t.lock.focused]).toEqual([0, 0])
    expect(t.controller.hasFlown()).toBe(true)
  })

  it('opens in orbit without a spawn, and Fly starts at the fallback pose, paused until the lock is given', () => {
    const t = make({ spawns: [] })
    expect(t.controller.mode()).toBe('orbit')
    expect(t.controller.hasFlown()).toBe(false)
    t.controller.fly()
    expect(t.controller.mode()).toBe('fly-paused')
    expect(t.controller.pose()).toEqual(spawn(7, 90))
    expect([t.lock.requests, t.lock.focused]).toEqual([1, 1])
    t.browserLock(true)
    expect(t.controller.mode()).toBe('fly-locked')
  })

  it('Fly again after orbit goes back to where the flight was left', () => {
    const t = make()
    t.travel(['KeyW'])
    const left = t.controller.pose()
    t.controller.orbit()
    t.controller.fly()
    expect(t.controller.pose()).toEqual(left)
  })

  it('Enter on the focused viewport flies and asks for the lock, from orbit and from paused', () => {
    const t = make({ spawns: [] })
    t.key('Enter')
    expect([t.controller.mode(), t.lock.requests]).toEqual(['fly-paused', 1])
    const paused = make()
    paused.key('Enter')
    expect(paused.lock.requests).toBe(1)
  })

  it('Enter elsewhere, repeated or with a modifier does nothing', () => {
    const t = make()
    t.key('Enter', { onViewport: false })
    t.key('Enter', { repeat: true })
    t.key('Enter', { ctrlKey: true })
    expect(t.lock.requests).toBe(0)
  })

  it('a click on the view asks for the lock while paused only', async () => {
    const orbit = make({ spawns: [] })
    orbit.controller.click()
    expect(orbit.lock.requests).toBe(0)
    const t = make()
    t.controller.click()
    expect(t.lock.requests).toBe(1)
    t.browserLock(true)
    t.controller.click()
    expect(t.lock.requests).toBe(1)
  })

  it('Esc while paused goes to orbit', () => {
    const t = make()
    t.key('Escape')
    expect(t.controller.mode()).toBe('orbit')
    expect(t.lock.exits).toBe(0)
    t.key('Escape')
    expect(t.controller.mode()).toBe('orbit')
  })

  it('Esc elsewhere or repeated leaves the mode alone', () => {
    const t = make()
    t.key('Escape', { onViewport: false })
    t.key('Escape', { repeat: true })
    t.key('Escape', { defaultPrevented: true })
    expect(t.controller.mode()).toBe('fly-paused')
  })

  it('the Orbit button releases the lock, and the late pointerlockchange leaves orbit alone', async () => {
    const t = make()
    await t.locked()
    t.controller.orbit()
    expect([t.controller.mode(), t.lock.exits]).toEqual(['orbit', 1])
    t.browserLock(false)
    expect(t.controller.mode()).toBe('orbit')
  })

  it('says each change of mode once', async () => {
    const t = make()
    await t.locked()
    t.browserLock(false)
    t.controller.orbit()
    expect(t.events.flatMap((e) => (e.type === 'mode' ? [e.mode] : []))).toEqual(['fly-locked', 'fly-paused', 'orbit'])
  })
})

describe('pointer lock, §4.3', () => {
  it('Esc while still locked only releases the lock: the state waits for pointerlockchange', async () => {
    const t = make()
    await t.locked()
    t.key('Escape')
    expect(t.lock.exits).toBe(1)
    expect(t.controller.mode()).toBe('fly-locked')
    t.browserLock(false)
    expect(t.controller.mode()).toBe('fly-paused')
  })

  it('an Esc keydown that arrives with the unlock does not also switch to orbit; a later one does', async () => {
    const t = make()
    await t.locked()
    t.browserLock(false)
    t.tick(FLY.escAfterUnlockMs - 1)
    t.key('Escape')
    expect(t.controller.mode()).toBe('fly-paused')
    t.tick(1)
    t.key('Escape')
    expect(t.controller.mode()).toBe('orbit')
  })

  it('Esc with the lock taken but not yet reported only releases it', () => {
    const t = make()
    t.controller.fly()
    t.lock.held = true
    t.key('Escape')
    expect([t.controller.mode(), t.lock.exits]).toEqual(['fly-paused', 1])
  })

  it('Esc between the release and pointerlockchange does nothing', async () => {
    const t = make()
    await t.locked()
    t.lock.held = false
    t.key('Escape')
    expect(t.controller.mode()).toBe('fly-locked')
  })

  it('only pointerlockchange pauses: releasing for focus loss does not set the state itself', async () => {
    const t = make()
    await t.locked()
    t.controller.release()
    expect([t.controller.mode(), t.lock.exits]).toEqual(['fly-locked', 1])
    t.browserLock(false)
    expect(t.controller.mode()).toBe('fly-paused')
  })

  it('a refused lock says so, stays paused and is never asked for again by itself', async () => {
    const t = make()
    t.controller.fly()
    t.lock.answer(false)
    await Promise.resolve()
    expect([t.controller.mode(), t.controller.refused(), t.lock.requests]).toEqual(['fly-paused', true, 1])
    t.tick(60_000)
    t.controller.frame()
    expect(t.lock.requests).toBe(1)
    // The next gesture asks again, and a lock clears the message.
    await t.locked()
    expect([t.controller.refused(), t.lock.requests]).toEqual([false, 2])
  })

  it('pointerlockerror says so too, but not while a request is still being answered', async () => {
    const t = make()
    t.controller.fly()
    t.controller.lockError()
    expect(t.controller.refused()).toBe(false)
    t.lock.answer(true)
    await Promise.resolve()
    t.controller.lockError()
    expect(t.controller.refused()).toBe(true)
  })

  it('pointerlockerror while locked is ignored', async () => {
    const t = make()
    await t.locked()
    t.controller.lockError()
    expect(t.controller.refused()).toBe(false)
  })

  it('asks for no lock from a hidden window or a hidden view', () => {
    const t = make()
    t.lock.shown = false
    t.controller.fly()
    t.controller.click()
    t.key('Enter')
    expect(t.lock.requests).toBe(0)
  })

  it('does not ask twice while one request is waiting', () => {
    const t = make()
    t.controller.fly()
    t.controller.fly()
    t.controller.click()
    expect(t.lock.requests).toBe(1)
  })

  it.each<[string, (t: ReturnType<typeof make>) => void]>([
    ['orbit', (t) => t.controller.orbit()],
    ['an interruption', (t) => t.controller.release()],
  ])('a lock that arrives after %s is given back', async (_, stop) => {
    const t = make()
    t.controller.fly()
    stop(t)
    const before = t.lock.exits
    t.browserLock(true)
    expect(t.lock.exits).toBe(before + 1)
    expect(t.controller.mode()).not.toBe('fly-locked')
  })

  it('a lock that arrives after unmounting is given back', async () => {
    const t = make()
    t.controller.fly()
    t.controller.detach()
    t.lock.held = true
    t.lock.answer(true)
    await Promise.resolve()
    expect(t.lock.exits).toBe(1)
  })

  it('unmounting releases the lock and lets go of the keys', async () => {
    const t = make()
    await t.locked()
    t.key('KeyW')
    t.controller.detach()
    expect([t.lock.exits, t.controller.moving()]).toEqual([1, false])
  })
})

describe('requestLock', () => {
  const failing = (name: string) => Object.assign(new Error('text that nobody reads'), { name })

  it('asks for unadjusted movement first', async () => {
    const asked: unknown[] = []
    expect(await requestLock({ requestPointerLock: async (o?: unknown) => void asked.push(o) })).toBe(true)
    expect(asked).toEqual([{ unadjustedMovement: true }])
  })

  it('falls back to a plain request on NotSupportedError only', async () => {
    const asked: unknown[] = []
    const ok = await requestLock({
      requestPointerLock: async (o?: unknown) => {
        asked.push(o)
        if (o) throw failing('NotSupportedError')
      },
    })
    expect(ok).toBe(true)
    expect(asked).toEqual([{ unadjustedMovement: true }, undefined])
  })

  it.each(['SecurityError', 'NotAllowedError', 'WrongDocumentError', 'InUseAttributeError'])('says no, once, on %s', async (name) => {
    let calls = 0
    const ok = await requestLock({
      requestPointerLock: async () => {
        calls++
        throw failing(name)
      },
    })
    expect([ok, calls]).toEqual([false, 1])
  })

  it('says no when the plain request fails too, or when it throws at once', async () => {
    expect(
      await requestLock({
        requestPointerLock: async (o?: unknown) => {
          throw failing(o ? 'NotSupportedError' : 'SecurityError')
        },
      }),
    ).toBe(false)
    expect(
      await requestLock({
        requestPointerLock: () => {
          throw failing('SecurityError')
        },
      }),
    ).toBe(false)
  })

  it('takes a request that returns nothing as asked: pointerlockerror reports a failure', async () => {
    expect(await requestLock({ requestPointerLock: () => undefined })).toBe(true)
  })
})

describe('keys and movement, §4.2 and §4.4', () => {
  // Yaw 90 is north: +Y in the map, which is -Z in the viewer. East is +X in both.
  const step = FLY.unitsPerSecond * 0.16

  it.each<[string, [number, number, number]]>([
    ['KeyW', [0, 0, -step]],
    ['KeyS', [0, 0, step]],
    ['KeyD', [step, 0, 0]],
    ['KeyA', [-step, 0, 0]],
    ['Space', [0, step, 0]],
    ['KeyE', [0, step, 0]],
    ['KeyC', [0, -step, 0]],
    ['KeyQ', [0, -step, 0]],
  ])('%s moves 320 Quake units a second', (code, want) => {
    expectVector(make().travel([code]), want)
  })

  it('Shift is two and a half times as fast, from either side', () => {
    for (const shift of ['ShiftLeft', 'ShiftRight']) expectVector(make().travel([shift, 'KeyW']), [0, 0, -step * 2.5])
  })

  it('the speed multiplier scales it', () => {
    const t = make()
    t.controller.setSettings({ ...settings(), speed: 0.25 })
    expectVector(t.travel(['KeyW']), [0, 0, -step * 0.25])
  })

  it('two directions are no faster than one, and opposite ones cancel', () => {
    expect(Math.hypot(...make().travel(['KeyW', 'KeyD']))).toBeCloseTo(step)
    expectVector(make().travel(['KeyW', 'KeyS']), [0, 0, 0])
  })

  it('forward follows the pitch; strafing stays level', () => {
    const t = make({ spawns: [{ position: [0, 0, 0], yaw: 90, pitch: 30 }] })
    const ahead = t.travel(['KeyW'])
    expect(ahead[1]).toBeCloseTo(step * 0.5)
    expect(t.travel(['KeyD'])[1]).toBeCloseTo(0)
  })

  it('arrows turn: left raises the Quake yaw, up raises the pitch, and Shift changes neither', () => {
    const turn = (codes: string[]) => {
      const t = make()
      t.travel(codes)
      return t.controller.pose()
    }
    const by = FLY.lookDegreesPerSecond * 0.16
    expect(turn(['ArrowLeft']).yaw).toBeCloseTo(90 + by)
    expect(turn(['ArrowRight']).yaw).toBeCloseTo(90 - by)
    expect(turn(['ArrowUp']).pitch).toBeCloseTo(by)
    expect(turn(['ShiftLeft', 'ArrowDown']).pitch).toBeCloseTo(-by)
  })

  it('pitch stops at 89 degrees both ways, and yaw stays within one turn', () => {
    const t = make()
    t.travel(['ArrowUp'], 500)
    expect(t.controller.pose().pitch).toBe(89)
    t.travel(['ArrowDown'], 1000)
    expect(t.controller.pose().pitch).toBe(-89)
    t.travel(['ArrowLeft'], 500)
    expect(t.controller.pose().yaw).toBeGreaterThanOrEqual(0)
    expect(t.controller.pose().yaw).toBeLessThan(360)
  })

  it('prevents the default of movement, look and speed keys on the viewport, and of nothing else', () => {
    const t = make()
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyC', 'KeyQ', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Minus', 'Equal']) {
      expect(t.key(code), code).toBe(true)
      expect(t.key(code, { repeat: true }), `${code} repeated`).toBe(true)
    }
    for (const code of ['Tab', 'ShiftLeft', 'BracketLeft', 'BracketRight', 'Escape', 'Enter', 'KeyR', 'KeyN', 'KeyG', 'ControlLeft', 'F5']) expect(t.key(code), code).toBe(false)
  })

  it('acts only when the viewport itself has the key', () => {
    const t = make()
    for (const code of ['KeyW', 'Space', 'Equal', 'KeyR']) expect(t.key(code, { onViewport: false })).toBe(false)
    expect(t.controller.moving()).toBe(false)
    expect(t.controller.speed()).toBe(1)
  })

  it('leaves the movement keys alone in orbit', () => {
    const t = make({ spawns: [] })
    for (const code of ['KeyW', 'ArrowUp', 'Equal', 'KeyR']) expect(t.key(code)).toBe(false)
    expect([t.controller.mode(), t.controller.moving(), t.controller.speed()]).toEqual(['orbit', false, 1])
  })

  it.each(['ctrlKey', 'metaKey', 'altKey', 'defaultPrevented'] as const)('ignores a keydown with %s', (flag) => {
    const t = make()
    expect(t.key('KeyW', { [flag]: true })).toBe(false)
    expect(t.controller.moving()).toBe(false)
  })

  it('Ctrl is bound to nothing', () => {
    const t = make()
    for (const code of ['ControlLeft', 'ControlRight']) expect(t.key(code, { ctrlKey: true })).toBe(false)
    expect(t.controller.moving()).toBe(false)
  })

  it('a repeat starts no movement', () => {
    const t = make()
    t.key('KeyW', { repeat: true })
    expect(t.controller.moving()).toBe(false)
  })

  it('- and = change the speed in steps from 0.25 to 4, once per press', () => {
    const t = make()
    for (let i = 0; i < 20; i++) t.key('Equal')
    expect(t.controller.speed()).toBe(4)
    t.key('Equal', { repeat: true })
    for (let i = 0; i < 20; i++) t.key('Minus')
    expect(t.controller.speed()).toBe(0.25)
    t.key('Equal', { repeat: true })
    expect(t.controller.speed()).toBe(0.25)
    t.key('Equal')
    expect(t.controller.speed()).toBeGreaterThan(0.25)
    expect(t.events.at(-1)).toEqual({ type: 'speed', speed: t.controller.speed() })
    // From a value between two steps.
    t.controller.setSettings({ ...settings(), speed: 1.1 })
    t.key('Minus')
    expect(t.controller.speed()).toBe(1)
  })

  it('R goes back to the first spawn, N goes round the spawns', () => {
    const spawns = [spawn(1, 0), spawn(2, 90), spawn(3, 180)]
    const t = make({ spawns })
    const seen: number[] = []
    for (let i = 0; i < 4; i++) {
      t.key('KeyN')
      seen.push(t.controller.pose().position[0])
    }
    expect(seen).toEqual([2, 3, 1, 2])
    expect(t.events.filter((e) => e.type === 'spawn').at(-1)).toEqual({ type: 'spawn', index: 1, count: 3, entered: false })
    t.travel(['ArrowUp'])
    t.key('KeyR')
    expect(t.controller.pose()).toEqual(spawns[0])
    t.key('KeyN')
    expect(t.controller.pose()).toEqual(spawns[1])
    t.key('KeyR', { repeat: true })
    expect(t.controller.pose()).toEqual(spawns[1])
  })

  it('without a spawn, back to spawn goes to the fallback pose; from orbit it flies there, paused and unlocked', () => {
    const t = make({ spawns: [] })
    t.controller.resetToSpawn()
    expect([t.controller.mode(), t.lock.requests]).toEqual(['fly-paused', 0])
    expect(t.controller.pose()).toEqual(spawn(7, 90))
    t.travel(['KeyW'])
    t.controller.nextSpawn()
    expect(t.controller.pose()).toEqual(spawn(7, 90))
  })

  it('keeps its own copy of a pose', () => {
    const t = make()
    t.controller.pose().position[0] = 99
    expect(t.controller.pose().position[0]).toBe(0)
  })
})

describe('what a jump to a spawn says', () => {
  it('says when it also left the orbit view, so that both can be spoken together', () => {
    const t = make()
    t.controller.orbit()
    t.controller.resetToSpawn()
    expect(t.events.filter((e) => e.type === 'spawn').at(-1)).toMatchObject({ entered: true })
    t.controller.resetToSpawn()
    expect(t.events.filter((e) => e.type === 'spawn').at(-1)).toMatchObject({ entered: false })
  })
})

describe('stuck keys', () => {
  const held = (t: ReturnType<typeof make>) => {
    t.key('KeyW')
    expect(t.controller.moving()).toBe(true)
  }
  const still = (t: ReturnType<typeof make>) => {
    expect(t.controller.moving()).toBe(false)
    const from = t.controller.pose()
    t.tick(40)
    t.controller.frame()
    expect(t.controller.pose()).toEqual(from)
  }

  it.each<[string, (t: ReturnType<typeof make>) => void]>([
    ['keyup', (t) => t.controller.keyUp('KeyW')],
    ['an interruption (blur, focus out, hidden, dialog, context menu, context lost)', (t) => t.controller.release()],
    ['letting go of the keys', (t) => t.controller.clearKeys()],
    ['taking the lock', (t) => t.browserLock(true)],
    ['a change to orbit and back', (t) => (t.controller.orbit(), t.controller.fly())],
    ['unmounting', (t) => t.controller.detach()],
    ['the Meta key, whose keyups may never come', (t) => void t.key('MetaLeft', { metaKey: true })],
  ])('%s stops the movement', (_, act) => {
    const t = make()
    held(t)
    act(t)
    still(t)
  })

  it('losing the lock lets go of the keys', async () => {
    const t = make()
    await t.locked()
    held(t)
    t.browserLock(false)
    still(t)
  })

  it('one of two keys can be let go', () => {
    const t = make()
    t.key('KeyW')
    t.key('KeyD')
    t.controller.keyUp('KeyW')
    expect(t.controller.moving()).toBe(true)
    t.controller.keyUp('KeyD')
    expect(t.controller.moving()).toBe(false)
  })

  it('Shift alone moves nothing and asks for no frame', () => {
    const t = make()
    t.key('ShiftLeft')
    expect([t.controller.moving(), t.draws()]).toEqual([false, 0])
  })
})

describe('the clock', () => {
  it('does not jump after being idle: the first frame counts from the key press', () => {
    const t = make()
    t.tick(3_600_000)
    t.key('KeyW')
    t.tick(10)
    t.controller.frame()
    expect(t.controller.pose().position[2] * VIEWER_UNIT).toBeCloseTo(-FLY.unitsPerSecond * 0.01)
  })

  it('counts at most 50 ms for one frame', () => {
    const t = make()
    t.key('KeyW')
    t.tick(5000)
    t.controller.frame()
    expect(FLY.maxFrameMs).toBe(50)
    expect(t.controller.pose().position[2] * VIEWER_UNIT).toBeCloseTo(-FLY.unitsPerSecond * 0.05)
  })

  it('starts again from the next press after a stop', () => {
    const t = make()
    t.travel(['KeyW'], 2)
    const from = t.controller.pose().position[2]
    t.tick(10_000)
    t.key('KeyW')
    t.controller.frame()
    expect(t.controller.pose().position[2]).toBe(from)
  })

  it('a tap shorter than a frame still moves for as long as it was held', () => {
    const t = make()
    t.key('KeyW')
    t.tick(8)
    t.controller.keyUp('KeyW')
    expect(t.controller.pose().position[2] * VIEWER_UNIT).toBeCloseTo(-FLY.unitsPerSecond * 0.008)
  })

  it('a clock that goes backwards moves nothing', () => {
    const t = make()
    t.key('KeyW')
    t.tick(-100)
    t.controller.frame()
    expect(t.controller.pose().position[2]).toBeCloseTo(0)
  })
})

describe('drawing on demand', () => {
  it('asks for no frame while paused and still, or locked and still', async () => {
    const t = make()
    expect(t.controller.frame()).toBe(false)
    expect(t.draws()).toBe(0)
    await t.locked()
    const after = t.draws()
    t.tick(1000)
    expect(t.controller.frame()).toBe(false)
    expect(t.draws()).toBe(after)
  })

  it('asks for a frame when a movement starts, wants more while it lasts, and stops with it', () => {
    const t = make()
    t.key('KeyW')
    expect(t.draws()).toBe(1)
    t.tick(16)
    expect(t.controller.frame()).toBe(true)
    t.tick(16)
    t.controller.keyUp('KeyW')
    expect(t.controller.frame()).toBe(false)
    const done = t.draws()
    t.tick(1000)
    t.controller.frame()
    expect(t.draws()).toBe(done)
  })

  it('asks for a frame on a change of mode and on a jump to a spawn', () => {
    const t = make()
    t.controller.orbit()
    expect(t.draws()).toBe(1)
    t.controller.resetToSpawn()
    expect(t.draws()).toBeGreaterThan(1)
  })
})

describe('mouse look', () => {
  const moved = async (moves: [number, number][], change: Partial<ReturnType<typeof settings>> = {}) => {
    const t = make()
    t.controller.setSettings({ ...settings(), ...change })
    await t.locked()
    for (const [x, y] of moves) t.controller.mouseMove(x, y)
    return t.controller.pose()
  }
  const per = FLY.mouseDegreesPerPixel

  it('drops the first movement after locking', async () => {
    expect(await moved([[200, 50]])).toEqual(spawn())
    expect((await moved([[200, 50], [10, 0]])).yaw).toBeCloseTo(90 - 10 * per)
  })

  it('right turns clockwise, down looks down, and invert Y turns only the pitch round', async () => {
    const pose = await moved([[0, 0], [20, 30]], { sensitivity: 2 })
    expect(pose.yaw).toBeCloseTo(90 - 40 * per)
    expect(pose.pitch).toBeCloseTo(-60 * per)
    const inverted = await moved([[0, 0], [20, 30]], { invertY: true })
    expect(inverted.pitch).toBeCloseTo(30 * per)
    expect(inverted.yaw).toBeCloseTo(90 - 20 * per)
  })

  it('ignores one huge movement, but not a run of them', async () => {
    const huge = FLY.mouseSpikePx + 1
    expect((await moved([[0, 0], [5, 0], [huge, 0], [5, 0]])).yaw).toBeCloseTo(90 - 10 * per)
    expect((await moved([[0, 0], [5, 0], [0, -huge], [5, 0]])).pitch).toBeCloseTo(0)
    const run = await moved([[0, 0], [huge, 0], [huge, 0]])
    expect(run.yaw).toBeCloseTo((((90 - huge * per) % 360) + 360) % 360)
  })

  it('ignores numbers that are not finite', async () => {
    expect(await moved([[0, 0], [NaN, Infinity]])).toEqual(spawn())
  })

  it('clamps the pitch', async () => {
    const down = Array.from({ length: 30 }, (): [number, number] => [0, 100])
    expect((await moved(down)).pitch).toBe(-89)
  })

  it('does nothing unless locked, and draws one frame for each movement that turns', async () => {
    const t = make()
    t.controller.mouseMove(10, 10)
    t.controller.mouseMove(10, 10)
    expect(t.controller.pose()).toEqual(spawn())
    await t.locked()
    t.controller.mouseMove(3, 3)
    const before = t.draws()
    t.controller.mouseMove(3, 3)
    t.controller.mouseMove(0, 0)
    expect(t.draws()).toBe(before + 1)
    expect(t.controller.moving()).toBe(false)
  })
})

describe('the wheel', () => {
  const wheel = (t: ReturnType<typeof make>, extra: Partial<Parameters<FlyController['wheel']>[0]> = {}) => t.controller.wheel({ deltaY: -100, deltaMode: 0, ctrlKey: false, viewportFocused: true, ...extra })

  it('changes the speed in fly mode with the viewport focused, within the range', () => {
    const t = make()
    expect(wheel(t)).toBe(true)
    expect(t.controller.speed()).toBeGreaterThan(1)
    for (let i = 0; i < 50; i++) wheel(t)
    expect(t.controller.speed()).toBe(4)
    for (let i = 0; i < 50; i++) wheel(t, { deltaY: 3, deltaMode: 1 })
    expect(t.controller.speed()).toBe(0.25)
  })

  it('works while locked', async () => {
    const t = make()
    await t.locked()
    expect(wheel(t, { viewportFocused: false })).toBe(true)
  })

  it('leaves the page to scroll in orbit, without focus, with Ctrl and for sideways wheels', () => {
    const t = make()
    expect(wheel(t, { viewportFocused: false })).toBe(false)
    expect(wheel(t, { ctrlKey: true })).toBe(false)
    expect(wheel(t, { deltaY: 0 })).toBe(false)
    expect(wheel(make({ spawns: [] }))).toBe(false)
    expect(t.controller.speed()).toBe(1)
  })
})

/** A viewport, a document and a window that only pass events on. */
function fakeDom() {
  const child = { tagName: 'BUTTON' }
  const canvas = { tagName: 'CANVAS' }
  const panelChild = { tagName: 'DIV', closest: (s: string) => (s === '.gg-vp-panel' ? {} : null) }
  const inside = new Set<unknown>([child, canvas, panelChild])
  const viewport = Object.assign(new EventTarget(), {
    offsetWidth: 800,
    asked: 0,
    contains: (n: unknown): boolean => n === viewport || inside.has(n),
    focus: () => void (doc.activeElement = viewport),
    requestPointerLock: async () => void viewport.asked++,
  })
  const doc = Object.assign(new EventTarget(), {
    pointerLockElement: null as unknown,
    visibilityState: 'visible',
    activeElement: null as unknown,
    exits: 0,
    exitPointerLock: () => void doc.exits++,
  })
  const win = new EventTarget()
  const state = { dialog: false, resized: () => {}, mutated: () => {}, stopped: 0 }
  const dom: FlyDom = {
    viewport: viewport as never,
    doc: doc as never,
    win,
    dialogOpen: () => state.dialog,
    watchSize: (cb) => ((state.resized = cb), () => void state.stopped++),
    watchPage: (cb) => ((state.mutated = cb), () => void state.stopped++),
  }
  const send = (to: EventTarget, type: string, props: Record<string, unknown> = {}) => {
    const event = new Event(type, { cancelable: true })
    for (const [name, value] of Object.entries(props)) Object.defineProperty(event, name, { value })
    to.dispatchEvent(event)
    return event
  }
  const lockNow = (held: boolean) => {
    doc.pointerLockElement = held ? viewport : null
    send(doc, 'pointerlockchange')
  }
  return { dom, viewport, doc, win, state, send, lockNow, child, canvas, panelChild }
}

describe('the events the controller listens to', () => {
  function bound() {
    const d = fakeDom()
    const controller = new FlyController({ spawns: [spawn()], fallback: spawn(), settings: settings(), unit: VIEWER_UNIT, now: () => 0 })
    const events: FlyEvent[] = []
    const unbind = bindFly(controller, d.dom, (e) => events.push(e))
    const down = (code: string, extra: Record<string, unknown> = {}) => d.send(d.viewport, 'keydown', { code, ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...extra })
    const flyingAndLocked = () => {
      d.viewport.focus()
      down('Enter')
      d.lockNow(true)
      down('KeyW')
      expect([controller.mode(), controller.moving()]).toEqual(['fly-locked', true])
    }
    return { ...d, controller, events, unbind, down, flyingAndLocked }
  }

  it('passes keys on, preventing the default only of keys it takes on the viewport itself', () => {
    const t = bound()
    expect(t.down('KeyW').defaultPrevented).toBe(true)
    expect(t.down('Tab').defaultPrevented).toBe(false)
    expect(t.down('Space', { target: t.child }).defaultPrevented).toBe(false)
    expect(t.down('BracketLeft').defaultPrevented).toBe(false)
    t.send(t.win, 'keyup', { code: 'KeyW' })
    expect(t.controller.moving()).toBe(false)
  })

  it.each<[string, (t: ReturnType<typeof bound>) => void]>([
    ['the viewport losing focus', (t) => void t.send(t.viewport, 'focusout', { relatedTarget: null })],
    ['focus moving to a button on the view', (t) => void t.send(t.viewport, 'focusout', { relatedTarget: t.child })],
    ['focus leaving from a button on the view', (t) => void t.send(t.viewport, 'focusout', { target: t.child, relatedTarget: {} })],
    ['window blur', (t) => void t.send(t.win, 'blur')],
    ['a hidden tab', (t) => ((t.doc.visibilityState = 'hidden'), void t.send(t.doc, 'visibilitychange'))],
    ['the context menu', (t) => void t.send(t.viewport, 'contextmenu')],
    ['a dialog opening', (t) => ((t.state.dialog = true), t.state.mutated())],
    ['the preview becoming hidden', (t) => ((t.viewport.offsetWidth = 0), t.state.resized())],
    ['unmounting', (t) => t.unbind()],
  ])('%s releases the lock and the keys', (_, act) => {
    const t = bound()
    t.flyingAndLocked()
    act(t)
    expect(t.doc.exits).toBe(1)
    expect(t.controller.moving()).toBe(false)
  })

  it('keeps flying while nothing interrupts: a resize, a page change, a return to the tab, focus within', () => {
    const t = bound()
    t.flyingAndLocked()
    t.state.resized()
    t.state.mutated()
    t.send(t.doc, 'visibilitychange')
    t.send(t.viewport, 'focusout', { target: t.child, relatedTarget: t.viewport })
    expect([t.doc.exits, t.controller.moving()]).toEqual([0, true])
  })

  it('ignores keys while a dialog is open', () => {
    const t = bound()
    t.state.dialog = true
    expect(t.down('KeyW').defaultPrevented).toBe(false)
    expect(t.controller.moving()).toBe(false)
  })

  it('takes the paused state from pointerlockchange, and pointerlockerror shows the refusal', async () => {
    const t = bound()
    t.flyingAndLocked()
    t.down('Escape')
    expect([t.controller.mode(), t.doc.exits]).toEqual(['fly-locked', 1])
    t.lockNow(false)
    expect([t.controller.mode(), t.controller.moving()]).toEqual(['fly-paused', false])
    await new Promise((r) => setTimeout(r, 0))
    t.send(t.doc, 'pointerlockerror')
    expect(t.controller.refused()).toBe(true)
  })

  it('looks with the mouse only while its own element holds the lock', () => {
    const t = bound()
    t.flyingAndLocked()
    t.send(t.doc, 'mousemove', { movementX: 0, movementY: 0 })
    t.send(t.doc, 'mousemove', { movementX: 100, movementY: 0 })
    expect(t.controller.pose().yaw).toBeCloseTo(80)
    t.doc.pointerLockElement = {}
    t.send(t.doc, 'mousemove', { movementX: 100, movementY: 0 })
    expect(t.controller.pose().yaw).toBeCloseTo(80)
  })

  it('a click on the picture asks for the lock; a click on a button over it does not', () => {
    const t = bound()
    t.send(t.viewport, 'click', { target: t.child, button: 0 })
    expect(t.viewport.asked).toBe(0)
    t.send(t.viewport, 'click', { target: t.canvas, button: 0 })
    expect(t.viewport.asked).toBe(1)
  })

  it('a press on a button, dragged off and let go over the picture, asks for no lock', () => {
    const t = bound()
    // The browser then clicks the nearest element that holds both ends: the viewport itself.
    t.send(t.viewport, 'mousedown', { target: t.child, button: 0 })
    t.send(t.viewport, 'click', { target: t.viewport, button: 0 })
    expect(t.viewport.asked).toBe(0)
    t.send(t.viewport, 'mousedown', { target: t.canvas, button: 0 })
    t.send(t.viewport, 'click', { target: t.canvas, button: 0 })
    expect(t.viewport.asked).toBe(1)
  })

  it('asks for no lock while there is no picture, as after a lost graphics context', () => {
    const t = bound()
    t.viewport.focus()
    t.controller.setSuspended(true)
    t.send(t.viewport, 'click', { target: t.canvas, button: 0 })
    t.down('Enter')
    expect(t.viewport.asked).toBe(0)
    t.controller.setSuspended(false)
    t.down('Enter')
    expect(t.viewport.asked).toBe(1)
  })

  it('never asks for the lock from a hidden window', () => {
    const t = bound()
    t.doc.visibilityState = 'hidden'
    t.send(t.viewport, 'click', { target: t.canvas, button: 0 })
    expect(t.viewport.asked).toBe(0)
  })

  it('takes the wheel only with the viewport focused, never over a settings panel', () => {
    const t = bound()
    const roll = (extra: Record<string, unknown> = {}) => t.send(t.viewport, 'wheel', { deltaY: -100, deltaMode: 0, ctrlKey: false, ...extra }).defaultPrevented
    expect(roll()).toBe(false)
    t.viewport.focus()
    expect(roll({ ctrlKey: true })).toBe(false)
    expect(roll({ target: t.panelChild })).toBe(false)
    expect(roll()).toBe(true)
    expect(t.controller.speed()).toBeGreaterThan(1)
  })

  it('listens to nothing after unmounting, and can be bound again', () => {
    const t = bound()
    t.unbind()
    expect(t.state.stopped).toBe(2)
    t.down('KeyW')
    t.send(t.viewport, 'click', { target: t.canvas, button: 0 })
    expect([t.controller.moving(), t.viewport.asked]).toEqual([false, 0])
    bindFly(t.controller, t.dom, () => {})
    t.down('KeyW')
    expect(t.controller.moving()).toBe(true)
  })
})

describe('coordinates and yaw against the viewer mapping three = (x, z, -y) / 32', () => {
  // A spawn at (32, 48, 40) looking along `angle`, a light 64 units from it in each direction.
  const build = (angle: string) =>
    buildViewerScene(
      utf8(
        mapText([
          worldspawn([boxBrush({ min: [0, 0, 0], max: [256, 256, 16] })]),
          entity([['classname', 'info_player_start'], ['origin', '32 48 40'], ['angle', angle]]),
          entity([['classname', 'light'], ['origin', '96 48 62']]),
          entity([['classname', 'light'], ['origin', '32 112 62']]),
        ]),
      ),
      [],
    )

  it.each([
    ['0', 0, [1, 0, 0]],
    ['90', 1, [0, 1, 0]],
  ] as const)('angle %s looks at what lies that way in the map', (angle, light, mapDirection) => {
    const scene = build(angle)
    const [start] = startPoses(scene).spawns
    const camera = new THREE.PerspectiveCamera(70, 1.5, 0.125, 100)
    applyPose(camera, start!)
    camera.updateMatrixWorld()
    const seen = new THREE.Vector3().fromArray(scene.markers.positions, (light + 1) * 3).project(camera)
    expect(seen.x).toBeCloseTo(0)
    expect(seen.y).toBeCloseTo(0)
    expect(seen.z).toBeLessThan(1)
    const forward = camera.getWorldDirection(new THREE.Vector3())
    const [x, y, z] = mapDirection
    expectVector(forward.toArray(), [x, z, -y])
    expect(yawOfDirection(forward)).toBeCloseTo(Number(angle))
    expect(camera.rotation.order).toBe('YXZ')
    expect(camera.rotation.z).toBeCloseTo(0)
  })

  it('puts the eye 22 units above the spawn origin, and reads the position back in map units', () => {
    const scene = build('90')
    const [start] = startPoses(scene).spawns
    expectVector(toQuake(start!.position, scene.origin), [32, 48, 62], 3)
    expect(start).toMatchObject({ yaw: 90, pitch: 0 })
  })

  it('moving forward at angle 0 goes +X in the map', () => {
    const scene = build('0')
    const poses = startPoses(scene)
    const t = make({ spawns: poses.spawns })
    t.travel(['KeyW'])
    expectVector(toQuake(t.controller.pose().position, scene.origin), [32 + 320 * 0.16, 48, 62], 3)
  })

  it('has the room spawn as the app spec expects it', () => {
    const scene = buildViewerScene(utf8(roomMap()), [])
    expect(ROOM_MAP).not.toBe(OPEN_MAP)
    expectVector(toQuake(startPoses(scene).spawns[0]!.position, scene.origin), [192, 128, 62], 3)
    const open = buildViewerScene(utf8(openMap()), [])
    expect(startPoses(open).spawns).toEqual([])
    expectVector(toQuake(startPoses(open).fallback.position, open.origin), [120, 128, 48], 3)
  })

  it('keeps every player start with a usable origin, info_player_start first, and has a limit', () => {
    const start = (classname: string, origin: string, extra: [string, string][] = []) => entity([['classname', classname], ['origin', origin], ...extra])
    const scene = buildViewerScene(
      utf8(
        mapText([
          worldspawn([boxBrush()]),
          start('info_player_deathmatch', '1 0 0'),
          start('info_player_start', 'nonsense'),
          start('info_player_coop', '2 0 0', [['angle', '-1']]),
          start('info_player_start', '3 0 0', [['angles', '10 45 0']]),
          start('info_player_intermission', '4 0 0'),
        ]),
      ),
      [],
    )
    expect(scene.spawns.map((s) => [Math.round(toQuake(s.position, scene.origin)[0]), s.yaw])).toEqual([
      [3, 45],
      [2, 0],
      [1, 0],
    ])
    expect(scene.spawn).toEqual(scene.spawns[0])
    const many = buildViewerScene(utf8(mapText([worldspawn([boxBrush()]), ...Array.from({ length: VIEWER_LIMITS.spawns + 20 }, () => start('info_player_deathmatch', '0 0 0'))])), [])
    expect(many.spawns).toHaveLength(VIEWER_LIMITS.spawns)
  })

  it('without a spawn, starts at the centre of the bounds, looking north', () => {
    const scene = buildViewerScene(utf8(mapText([worldspawn([boxBrush({ min: [0, 0, 0], max: [128, 64, 32] })])])), [])
    const { spawns, fallback } = startPoses(scene)
    expect(spawns).toEqual([])
    expectVector(toQuake(fallback.position, scene.origin), [64, 32, 16], 3)
    expect(fallback).toMatchObject({ yaw: 90, pitch: 0 })
    expect(startPoses({ ...scene, bounds: null, framingBounds: null }).fallback.position).toEqual([0, 0, 0])
  })

  it('sets the near plane 4 units away and the far plane twice the map diagonal', () => {
    const lens = flyLens({ min: [0, 0, 0], max: [300, 400, 0] })
    expect(lens.near).toBe(4 / VIEWER_UNIT)
    expect(lens.far).toBeCloseTo(1000)
    // A very small map still sees a room, and a stray brush cannot stretch the depth range without end.
    expect(flyLens(null).far).toBeGreaterThanOrEqual(32)
    expect(flyLens({ min: [0, 0, 0], max: [1e12, 0, 0] }).far).toBe((4 / VIEWER_UNIT) * 1e6)
  })

  it('puts the orbit target straight ahead of the camera, so the view does not jump', () => {
    const pose: Pose = { position: [3, 4, 5], yaw: 30, pitch: -20 }
    const camera = new THREE.PerspectiveCamera()
    applyPose(camera, pose)
    const target = new THREE.Vector3().fromArray(aheadOf(pose, null))
    const toTarget = target.clone().sub(camera.position)
    expect(toTarget.length()).toBeGreaterThan(1)
    expect(toTarget.normalize().dot(camera.getWorldDirection(new THREE.Vector3()))).toBeCloseTo(1)
    // lookAt the target is the same view.
    const again = camera.clone()
    again.lookAt(target)
    expect(Math.abs(again.quaternion.dot(camera.quaternion))).toBeCloseTo(1)
  })
})

describe('the names of the keys', () => {
  it('says "WASD positions" without a layout map', () => {
    expect(flyKeyLabels(null)).toMatchObject({ move: 'WASD positions', up: 'Space or E', down: 'C or Q', spawn: 'R', next: 'N', named: false })
    expect(flyKeyLabels(new Map([['KeyW', 'z']])).move).toBe('WASD positions')
  })

  it('names the keys from the layout map, AZERTY included', () => {
    const azerty = new Map(Object.entries({ KeyW: 'z', KeyA: 'q', KeyS: 's', KeyD: 'd', KeyE: 'e', KeyC: 'c', KeyQ: 'a', KeyR: 'r', KeyN: 'n', Minus: ')', Equal: '=' }))
    expect(flyKeyLabels(azerty)).toEqual({ move: 'ZQSD', up: 'Space or E', down: 'C or A', spawn: 'R', next: 'N', slower: ')', faster: '=', identify: 'I', named: true })
  })
})

describe('the camera test hooks', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const make = () => {
    let writes = 0
    const dataset = new Proxy({} as Record<string, string>, {
      set(target, key: string, value: string) {
        if (key === 'cameraPosition') writes++
        target[key] = value
        return true
      },
    })
    const hooks = createCameraHooks(() => ({ dataset }), () => Date.now())
    return { hooks, dataset, writes: () => writes }
  }

  it('writes the mode at once', () => {
    const t = make()
    t.hooks.mode('fly-paused')
    expect(t.dataset.cameraMode).toBe('fly-paused')
  })

  it('writes the position at a throttled rate, and the last one always arrives', () => {
    const t = make()
    for (let i = 0; i < 60; i++) {
      t.hooks.sample([i, 0.004, -2], 90)
      vi.advanceTimersByTime(16)
    }
    expect(t.writes()).toBeLessThan(15)
    expect(t.writes()).toBeGreaterThan(5)
    vi.advanceTimersByTime(FLY.hookThrottleMs)
    expect(t.dataset.cameraPosition).toBe('59.00,0.00,-2.00')
    expect(t.dataset.cameraYaw).toBe('90.00')
  })

  it('writes once when motion stops, without waiting', () => {
    const t = make()
    t.hooks.sample([1, 1, 1], 0)
    t.hooks.sample([2, 2, 2], 359.999)
    t.hooks.flush()
    expect(t.dataset.cameraPosition).toBe('2.00,2.00,2.00')
    expect(t.dataset.cameraYaw).toBe('0.00')
    const done = t.writes()
    t.hooks.flush()
    vi.advanceTimersByTime(1000)
    expect(t.writes()).toBe(done)
  })

  it('writes nothing after it is disposed', () => {
    const t = make()
    t.hooks.sample([1, 1, 1], 0)
    t.hooks.sample([2, 2, 2], 0)
    t.hooks.dispose()
    vi.advanceTimersByTime(1000)
    expect(t.dataset.cameraPosition).toBe('1.00,1.00,1.00')
  })
})

describe('saving the speed', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('saves once after the ticks stop, with the last value', () => {
    const saved: number[] = []
    const later = createDeferredSave<number>((v) => saved.push(v), FLY.saveDelayMs)
    for (let i = 1; i <= 20; i++) {
      later.later(i)
      vi.advanceTimersByTime(50)
    }
    expect(saved).toEqual([])
    vi.advanceTimersByTime(FLY.saveDelayMs)
    expect(saved).toEqual([20])
  })

  it('takes a newer value for the save that is waiting, and starts none by itself', () => {
    const saved: number[] = []
    const later = createDeferredSave<number>((v) => saved.push(v), 1000)
    later.replace(1)
    vi.advanceTimersByTime(5000)
    expect(saved).toEqual([])
    // A speed waits to be saved; a slider then moves: the save must not bring the old settings back.
    later.later(2)
    later.replace(3)
    vi.advanceTimersByTime(5000)
    expect(saved).toEqual([3])
  })

  it('a commit saves at once and drops what was waiting; flush saves what waits, once', () => {
    const saved: number[] = []
    const later = createDeferredSave<number>((v) => saved.push(v), 1000)
    later.later(1)
    later.now(2)
    vi.advanceTimersByTime(5000)
    expect(saved).toEqual([2])
    later.later(3)
    later.flush()
    later.flush()
    vi.advanceTimersByTime(5000)
    expect(saved).toEqual([2, 3])
  })
})

describe('going to an entity of the list', () => {
  const target: Pose = { position: [4, 5, 6], yaw: 180, pitch: -20 }

  it('from orbit it flies there, paused, asking for neither lock nor focus', () => {
    const t = make({ spawns: [] })
    t.controller.goTo(target, 'light')
    expect(t.controller.mode()).toBe('fly-paused')
    expect(t.controller.pose()).toEqual(target)
    expect([t.lock.requests, t.lock.focused, t.controller.hasFlown()]).toEqual([0, 0, true])
    expect(t.events.filter((e) => e.type === 'goto')).toEqual([{ type: 'goto', name: 'light', entered: true }])
    expect(t.draws()).toBeGreaterThan(0)
  })

  it('in fly mode it moves, lets go of the keys and keeps its own copy; Fly after orbit comes back there', () => {
    const t = make()
    t.key('KeyW')
    const pose: Pose = { position: [4, 5, 6], yaw: 180, pitch: -20 }
    t.controller.goTo(pose, 'light')
    pose.position[0] = 99
    expect(t.controller.moving()).toBe(false)
    expect(t.controller.pose()).toEqual(target)
    expect(t.events.filter((e) => e.type === 'goto')).toEqual([{ type: 'goto', name: 'light', entered: false }])
    t.controller.orbit()
    t.controller.fly()
    expect(t.controller.pose()).toEqual(target)
  })

  it('while locked it gives the pointer back', async () => {
    const t = make()
    await t.locked()
    t.controller.goTo(target, 'light')
    expect(t.lock.exits).toBe(1)
    t.browserLock(false)
    expect([t.controller.mode(), t.controller.pose()]).toEqual(['fly-paused', target])
  })

  it('a place picked on the overview is its own event, with the same rules as an entity', () => {
    const t = make({ spawns: [] })
    t.controller.goToPlace(target)
    expect([t.controller.mode(), t.controller.pose(), t.lock.requests, t.lock.focused]).toEqual(['fly-paused', target, 0, 0])
    expect(t.events.filter((e) => e.type === 'goto' || e.type === 'place')).toEqual([{ type: 'place', entered: true }])
    t.controller.setSuspended(true)
    t.events.length = 0
    t.controller.goToPlace({ position: [9, 9, 9], yaw: 0, pitch: 0 })
    expect(t.events).toEqual([{ type: 'unavailable' }])
    expect(t.controller.pose()).toEqual(target)
  })

  it('the same place twice is two events, so that it can be said twice', () => {
    const t = make()
    t.controller.goTo(target, 'light')
    t.controller.goTo(target, 'light')
    expect(t.events.filter((e) => e.type === 'goto')).toHaveLength(2)
  })
})

describe('asking what is under the crosshair', () => {
  const asked = (t: ReturnType<typeof make>) => t.events.filter((e) => e.type === 'identify').length

  it('I on the focused viewport asks, in fly mode only, once per press', () => {
    const t = make()
    t.key('KeyI')
    t.key('KeyI', { repeat: true })
    t.key('KeyI', { onViewport: false })
    t.key('KeyI', { ctrlKey: true })
    expect(asked(t)).toBe(1)
    t.controller.orbit()
    t.key('KeyI')
    expect(asked(t)).toBe(1)
  })

  it('is named by the keyboard layout', () => {
    expect(flyKeyLabels(null).identify).toBe('I')
    expect(flyKeyLabels(new Map([['KeyI', 'c']])).identify).toBe('C')
  })
})

describe('with no picture, as after a lost graphics context', () => {
  it('answers nothing about the crosshair, and goes to no entity', () => {
    const t = make()
    t.controller.setSuspended(true)
    const before = t.controller.pose()
    t.events.length = 0
    t.key('KeyI')
    t.controller.goTo({ position: [9, 9, 9], yaw: 0, pitch: 0 }, 'light')
    expect(t.events.filter((e) => e.type === 'identify' || e.type === 'goto')).toEqual([])
    expect(t.controller.pose()).toEqual(before)
    t.controller.setSuspended(false)
    t.key('KeyI')
    expect(t.events.filter((e) => e.type === 'identify')).toHaveLength(1)
  })
})

describe('saying that there is no picture', () => {
  it('says so when it changes, with the mode there is then', () => {
    const t = make()
    t.controller.setSuspended(true)
    t.controller.setSuspended(true)
    t.controller.setSuspended(false)
    expect(t.events.filter((e) => e.type === 'suspended')).toEqual([
      { type: 'suspended', suspended: true, mode: 'fly-paused' },
      { type: 'suspended', suspended: false, mode: 'fly-paused' },
    ])
  })
})
