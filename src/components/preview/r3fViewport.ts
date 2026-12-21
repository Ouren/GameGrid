'use client'

import { useState, type MutableRefObject } from 'react'
import * as THREE from 'three'

import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import { fromRelativeCamera, toRelativeCamera, type CameraState, type SyncBus } from '@/preview/sync'
import { defaultViewport, type ToneMappingName, type ViewportPrefs } from '@/preview/viewport'

export const TONE: Record<ToneMappingName, THREE.ToneMapping> = {
  none: THREE.NoToneMapping,
  linear: THREE.LinearToneMapping,
  reinhard: THREE.ReinhardToneMapping,
  cineon: THREE.CineonToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
}

/**
 * Frames drawn after a change. The canvas renders on demand, and some of what changes is only complete a
 * frame or two later (environment, shadows, scene objects that mount in a later commit).
 */
export const SETTLE_FRAMES = 4

export const backgroundCss = (b: ViewportPrefs['background']): string =>
  b.mode === 'solid' ? b.color : `linear-gradient(180deg, ${b.color}, ${b.color2})`

/** Shared OrbitControls speed and axis-inversion props derived from `ViewportPrefs`. */
export function orbitControlSpeeds(
  prefs: Pick<ViewportPrefs, 'orbitSpeed' | 'panSpeed' | 'zoomSpeed' | 'invertOrbit' | 'invertPan' | 'invertZoom'>,
): { rotateSpeed: number; panSpeed: number; zoomSpeed: number } {
  return {
    rotateSpeed: prefs.orbitSpeed * (prefs.invertOrbit ? -1 : 1),
    panSpeed: prefs.panSpeed * (prefs.invertPan ? -1 : 1),
    zoomSpeed: prefs.zoomSpeed * (prefs.invertZoom ? -1 : 1),
  }
}

export interface OrbitControlsHandle {
  target: THREE.Vector3
  update(): void
  addEventListener(type: 'change', fn: () => void): void
  removeEventListener(type: 'change', fn: () => void): void
}

export function makeUvChecker(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 512
  const g = c.getContext('2d')!
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      g.fillStyle = (x + y) % 2 ? '#f2f2f2' : '#3a3a3a'
      g.fillRect(x * 64, y * 64, 64, 64)
    }
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

export function stampFrame(gl: THREE.WebGLRenderer): void {
  gl.domElement.dataset.frames = String(Number(gl.domElement.dataset.frames ?? '0') + 1)
}

/** Updates camera FOV in-place; returns true when the projection matrix changed. */
export function applyCameraFov(cam: THREE.PerspectiveCamera, fov: number): boolean {
  if (cam.fov === fov) return false
  cam.fov = fov
  cam.updateProjectionMatrix()
  return true
}

/** Renderer and camera settings that change live (plain function: mutates three.js objects). */
export function applyRenderSettings(gl: THREE.WebGLRenderer, cam: THREE.PerspectiveCamera, prefs: ViewportPrefs): void {
  gl.toneMapping = TONE[prefs.toneMapping]
  gl.toneMappingExposure = prefs.exposure * LIGHTING_PRESET_DATA[prefs.lighting.preset].exposure
  applyCameraFov(cam, prefs.fov)
}

/** Calls `onChange` with whether the canvas can be seen: in the viewport and in a visible document. Returns cleanup. */
export function watchVisibility(el: Element, onChange: (visible: boolean) => void): () => void {
  let onScreen = true
  const report = () => onChange(onScreen && document.visibilityState !== 'hidden')
  const observer = new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1]!.isIntersecting
    report()
  })
  observer.observe(el)
  document.addEventListener('visibilitychange', report)
  return () => {
    observer.disconnect()
    document.removeEventListener('visibilitychange', report)
  }
}

/** Publishes the user's orbit, pan and zoom to `bus`, and applies incoming camera updates. Returns cleanup. */
export function linkCamera(
  bus: SyncBus<CameraState>,
  cam: THREE.Camera,
  controls: OrbitControlsHandle,
  radius: number,
  options?: { id?: symbol; onRemote?: () => void },
): () => void {
  const id = options?.id ?? Symbol('camera')
  let applying = false
  const onChange = () => {
    // controls.update() fires 'change' at once, so a camera we are applying is never sent back.
    if (!applying) bus.publish(id, toRelativeCamera(cam.position.toArray(), controls.target.toArray(), radius))
  }
  if (!bus.last()) onChange()
  const unsubscribe = bus.subscribe(id, (state) => {
    const next = fromRelativeCamera(state, radius)
    applying = true
    cam.position.fromArray(next.position)
    controls.target.fromArray(next.target)
    controls.update()
    applying = false
    options?.onRemote?.()
  })
  controls.addEventListener('change', onChange)
  return () => {
    controls.removeEventListener('change', onChange)
    unsubscribe()
  }
}

/**
 * Syncs local viewport tweaks with incoming saved `viewport` preferences (resets local overrides
 * whenever the parent passes a new `viewport` object).
 */
export function useViewportPrefsState(
  viewport?: ViewportPrefs,
  onViewportChange?: (next: ViewportPrefs) => void,
): { prefs: ViewportPrefs; change: (next: ViewportPrefs) => void } {
  const [base, setBase] = useState(() => viewport ?? defaultViewport())
  const [seen, setSeen] = useState(viewport)
  const [local, setLocal] = useState<ViewportPrefs | null>(null)
  if (viewport !== seen) {
    setSeen(viewport)
    setBase(viewport ?? defaultViewport())
    setLocal(null)
  }
  const prefs = local ?? base
  const change = (next: ViewportPrefs) => {
    setLocal(next)
    onViewportChange?.(next)
  }
  return { prefs, change }
}

/** Registers `webglcontextlost` and stores full GPU/renderer cleanup for Canvas unmount. */
export function attachWebGlCleanup(
  gl: THREE.WebGLRenderer,
  scene: THREE.Scene,
  opts: {
    unmountingRef: MutableRefObject<boolean>
    rendererCleanupRef: MutableRefObject<(() => void) | null>
    onLost: () => void
    onBeforeDispose?: (gl: THREE.WebGLRenderer) => void
  },
): void {
  opts.unmountingRef.current = false
  opts.rendererCleanupRef.current?.()
  const onContextLost = (e: Event) => {
    if (opts.unmountingRef.current) return
    e.preventDefault()
    opts.onLost()
  }
  gl.domElement.addEventListener('webglcontextlost', onContextLost)
  opts.rendererCleanupRef.current = () => {
    gl.domElement.removeEventListener('webglcontextlost', onContextLost)
    const env = scene.environment
    if (env) {
      scene.environment = null
      env.dispose()
    }
    if (scene.background instanceof THREE.Texture) {
      const bg = scene.background
      scene.background = null
      if (bg !== env) bg.dispose()
    }
    if (scene.overrideMaterial) {
      const mat = scene.overrideMaterial
      scene.overrideMaterial = null
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
      else mat.dispose()
    }
    try {
      opts.onBeforeDispose?.(gl)
      gl.dispose()
      if (!gl.getContext?.()?.isContextLost?.()) gl.forceContextLoss()
    } catch {
      // Renderer or context may already be disposed by R3F.
    }
  }
}
