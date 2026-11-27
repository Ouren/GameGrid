'use client'

/**
 * The fly camera of one loaded map, for React: the controller, its events on the viewport, the saved
 * preferences, the key names, what is announced, what is under the crosshair and "Go to". Nothing
 * here sets React state per frame.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import type { PickFilter } from '@/engine/quake/pick'
import { VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'
import { registerFlush } from '@/prefs/flushRegistry'
import type { ViewportPrefs } from '@/preview/viewport'

import { useViewportPrefs } from '../useViewportPrefs'
import { browserFlyDom } from './browserFlyDom'
import { createCameraHooks, type CameraHooks } from './cameraHooks'
import { createDeferredSave } from './deferredSave'
import { classnameOf, crosshairText, goToNote, notShown } from './entityList'
import { announceFly, sayText, SILENT } from './flyAnnounce'
import { bindFly } from './flyBindings'
import { FLY, FlyController, startPoses, type FlyMode, type FlySettings, type Pose } from './flyController'
import { goToEntity } from './goTo'
import { createReadout, READOUT, readoutAt, type Readout } from './readout'

type Keyboard = { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> }

/** The names the keyboard layout gives the keys, or null where the browser cannot say. */
function useLayoutNames(): ReadonlyMap<string, string> | null {
  const [layout, setLayout] = useState<ReadonlyMap<string, string> | null>(null)
  useEffect(() => {
    let gone = false
    const keyboard = (navigator as Navigator & { keyboard?: Keyboard }).keyboard
    keyboard
      ?.getLayoutMap?.()
      .then((map) => {
        if (!gone) setLayout(map)
      })
      .catch(() => undefined)
    return () => {
      gone = true
    }
  }, [])
  return layout
}

/** `filterRef` holds what is switched on now: the crosshair and "Go to" see what is drawn. */
export function useFly(scene: ViewerScene, prefs: ViewportPrefs, rootRef: RefObject<HTMLDivElement | null>, viewportRef: RefObject<HTMLDivElement | null>, filterRef: RefObject<PickFilter>) {
  const [controller] = useState(() => new FlyController({ ...startPoses(scene), settings: prefs.fly, unit: VIEWER_UNIT, now: () => performance.now() }))
  const [mode, setMode] = useState<FlyMode>(() => controller.mode())
  const [refused, setRefused] = useState(false)
  const [said, setSaid] = useState(SILENT)
  /** What is under the crosshair: a row of the entity table, or one of READOUT. Set only when it changes. */
  const [under, setUnder] = useState<number>(READOUT.nothing)
  const readoutRef = useRef<Readout | null>(null)
  /** Set by the overview: told where the camera is, at the rate of the test hooks. */
  const cameraListenerRef = useRef<((position: readonly number[], yaw: number) => void) | null>(null)
  const [settings, setSettings] = useState<FlySettings>(prefs.fly)
  const layout = useLayoutNames()
  /** Set by the canvas: draws one frame. */
  const drawRef = useRef<(() => void) | null>(null)

  // What a save is added to: the stored preferences, so that nothing else in them is touched.
  const { viewport: stored, save } = useViewportPrefs()
  const targetRef = useRef({ save, base: stored ?? prefs })
  useEffect(() => {
    targetRef.current = { save, base: stored ?? prefs }
  })
  const saverRef = useRef<ReturnType<typeof createDeferredSave<FlySettings>> | null>(null)
  const hooksRef = useRef<CameraHooks | null>(null)

  // A saved value that changed, here or elsewhere.
  const savedKey = JSON.stringify(prefs.fly)
  const [seenKey, setSeenKey] = useState(savedKey)
  if (seenKey !== savedKey) {
    setSeenKey(savedKey)
    setSettings(prefs.fly)
  }
  useEffect(() => controller.setSettings(JSON.parse(savedKey) as FlySettings), [savedKey, controller])

  /** For the I key and the button beside the readout: what is under the crosshair, said once. */
  const identify = useCallback(() => {
    const now = readoutRef.current?.now() ?? READOUT.nothing
    setSaid((before) => sayText(before, crosshairText(scene.entities, now)))
  }, [scene])

  // The picking, and with it the hold on the pick data, ends with the viewer.
  useEffect(() => {
    const readout = createReadout({
      pick: () => (controller.mode() === 'orbit' ? READOUT.nothing : readoutAt(scene, controller.pose(), filterRef.current)),
      show: setUnder,
      now: () => performance.now(),
    })
    readoutRef.current = readout
    // For the frames drawn before this ran.
    if (controller.mode() !== 'orbit') readout.frame()
    return () => {
      readout.dispose()
      readoutRef.current = null
    }
  }, [scene, controller, filterRef])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const root = rootRef.current
    const written = createCameraHooks(
      () => root,
      () => performance.now(),
      (position, yaw) => cameraListenerRef.current?.(position, yaw),
    )
    hooksRef.current = written
    const saver = createDeferredSave<FlySettings>((fly) => targetRef.current.save?.({ ...targetRef.current.base, fly }), FLY.saveDelayMs)
    saverRef.current = saver
    // Quitting runs no cleanup: the desktop app asks for a waiting speed through the registry.
    const unregisterFlush = registerFlush(saver.flush)
    const unbind = bindFly(controller, browserFlyDom(viewport), (event) => {
      if (event.type === 'draw') {
        // Never while the preview is hidden. No React state here: a mouse sends many of these.
        if (viewport.offsetWidth > 0) drawRef.current?.()
        return
      }
      if (event.type === 'speed') {
        setSettings(controller.currentSettings())
        saver.later(controller.currentSettings())
        return
      }
      if (event.type === 'identify') return identify()
      if (event.type === 'mode') {
        written.mode(event.mode)
        setMode(event.mode)
      } else if (event.type === 'refused') setRefused(event.refused)
      else if (event.type === 'suspended' && event.suspended) readoutRef.current?.clear()
      setSaid((before) => announceFly(before, event))
    })
    written.mode(controller.mode())
    return () => {
      unbind()
      written.dispose()
      // A speed still waiting is saved when the viewer goes.
      unregisterFlush()
      saver.flush()
      hooksRef.current = null
      saverRef.current = null
    }
  }, [controller, rootRef, viewportRef, identify])

  /** A control in the fly panel: applied at once, saved when it is committed. */
  const change = (patch: Partial<FlySettings>) => {
    const next = { ...controller.currentSettings(), ...patch }
    controller.setSettings(next)
    setSettings(next)
    // A speed still waiting to be saved must not bring the older settings back over this one.
    saverRef.current?.replace(next)
  }
  const commit = () => saverRef.current?.now(controller.currentSettings())

  /** Paused fly looking at a row of the entity table. The focus stays where it is, in the list. */
  const goTo = (row: number) => {
    const pose = goToEntity(scene, row, filterRef.current, controller.currentSettings().fov)
    if (!pose) return
    controller.goTo(pose, classnameOf(scene.entities, row), goToNote(notShown(scene, row, filterRef.current)))
    // The list is below the picture, which may be scrolled out of view.
    viewportRef.current?.scrollIntoView({ block: 'nearest' })
  }

  /**
   * Paused fly at a place picked on the overview, heading as before; north, as the overview shows it,
   * for someone who has not flown. The focus stays on the overview, and the page does not scroll.
   */
  const goToPlace = (position: Pose['position']) => {
    const yaw = controller.hasFlown() ? controller.pose().yaw : FLY.fallbackYaw
    controller.goToPlace({ position, yaw, pitch: 0 })
  }

  return { controller, mode, refused, said, under, identify, goTo, goToPlace, settings, change, commit, layout, drawRef, hooksRef, readoutRef, cameraListenerRef }
}

export type Fly = ReturnType<typeof useFly>
