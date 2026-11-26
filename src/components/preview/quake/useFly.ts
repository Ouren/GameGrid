'use client'

/**
 * The fly camera of one loaded map, for React: the controller, its events on the viewport, the saved
 * preferences, the key names and what is announced. Nothing here sets React state per frame.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'

import { VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'
import type { ViewportPrefs } from '@/preview/viewport'

import { useViewportPrefs } from '../useViewportPrefs'
import { browserFlyDom } from './browserFlyDom'
import { createCameraHooks, type CameraHooks } from './cameraHooks'
import { createDeferredSave } from './deferredSave'
import { bindFly } from './flyBindings'
import { FLY, FlyController, startPoses, type FlyMode, type FlySettings } from './flyController'

const ANNOUNCE: Record<FlyMode, string> = {
  orbit: 'Orbit view.',
  'fly-paused': 'Fly camera, paused. Press Enter on the 3D view to look around with the mouse.',
  'fly-locked': 'Fly camera, looking with the mouse. Press Escape to release the pointer.',
}
export const REFUSED_TEXT = 'The mouse could not be captured. Try again in a moment.'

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

export function useFly(scene: ViewerScene, prefs: ViewportPrefs, rootRef: RefObject<HTMLDivElement | null>, viewportRef: RefObject<HTMLDivElement | null>) {
  const [controller] = useState(() => new FlyController({ ...startPoses(scene), settings: prefs.fly, unit: VIEWER_UNIT, now: () => performance.now() }))
  const [mode, setMode] = useState<FlyMode>(() => controller.mode())
  const [refused, setRefused] = useState(false)
  const [announcement, setAnnouncement] = useState('')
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

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const root = rootRef.current
    const written = createCameraHooks(
      () => root,
      () => performance.now(),
    )
    hooksRef.current = written
    const saver = createDeferredSave<FlySettings>((fly) => targetRef.current.save?.({ ...targetRef.current.base, fly }), FLY.saveDelayMs)
    saverRef.current = saver
    const unbind = bindFly(controller, browserFlyDom(viewport), (event) => {
      if (event.type === 'mode') {
        written.mode(event.mode)
        setMode(event.mode)
        setAnnouncement(ANNOUNCE[event.mode])
      } else if (event.type === 'refused') {
        setRefused(event.refused)
        // Cleared when a new request starts, so that a second refusal is a change and is spoken.
        setAnnouncement((said) => (event.refused ? REFUSED_TEXT : said === REFUSED_TEXT ? '' : said))
      } else if (event.type === 'speed') {
        setSettings(controller.currentSettings())
        saver.later(controller.currentSettings())
      } else if (event.type === 'spawn') {
        // One text for both: two updates in one action would speak only the last.
        const at = `At player start ${event.index + 1} of ${event.count}.`
        setAnnouncement(event.entered ? `${ANNOUNCE['fly-paused']} ${at}` : at)
      } else if (viewport.offsetWidth > 0) {
        // Never while the preview is hidden.
        drawRef.current?.()
      }
    })
    written.mode(controller.mode())
    return () => {
      unbind()
      written.dispose()
      // A speed still waiting is saved when the viewer goes.
      saver.flush()
      hooksRef.current = null
      saverRef.current = null
    }
  }, [controller, rootRef, viewportRef])

  /** A control in the fly panel: applied at once, saved when it is committed. */
  const change = (patch: Partial<FlySettings>) => {
    const next = { ...controller.currentSettings(), ...patch }
    controller.setSettings(next)
    setSettings(next)
    // A speed still waiting to be saved must not bring the older settings back over this one.
    saverRef.current?.replace(next)
  }
  const commit = () => saverRef.current?.now(controller.currentSettings())

  return { controller, mode, refused, announcement, settings, change, commit, layout, drawRef, hooksRef }
}

export type Fly = ReturnType<typeof useFly>
