'use client'

import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

import { fromRelativeCamera, toRelativeCamera, type CameraState, type SyncBus } from '@/preview/sync'
import type { ModelSource } from '@/preview/types'
import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import { defaultViewport, type ToneMappingName, type ViewportPrefs } from '@/preview/viewport'

import { Lighting } from './Lighting'
import { disposeObject, fitCamera, loadModel, type Loaded } from './loadModel'
import { ViewportControls } from './ViewportControls'

type MeshSource = ModelSource

const TONE: Record<ToneMappingName, THREE.ToneMapping> = {
  none: THREE.NoToneMapping,
  linear: THREE.LinearToneMapping,
  reinhard: THREE.ReinhardToneMapping,
  cineon: THREE.CineonToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
}

/** Renderer and camera settings that change live (plain function: mutates three.js objects). */
function applyRenderSettings(gl: THREE.WebGLRenderer, cam: THREE.PerspectiveCamera, prefs: ViewportPrefs): void {
  gl.toneMapping = TONE[prefs.toneMapping]
  gl.toneMappingExposure = prefs.exposure * LIGHTING_PRESET_DATA[prefs.lighting.preset].exposure
  if (cam.fov !== prefs.fov) {
    cam.fov = prefs.fov
    cam.updateProjectionMatrix()
  }
}

/** Test hooks on the canvas: the settings last applied (data-applied) and a frame counter (data-frames). */
function stampCanvas(gl: THREE.WebGLRenderer, key: string | null): void {
  const d = gl.domElement.dataset
  if (key !== null) d.applied = key
  else d.frames = String(Number(d.frames ?? '0') + 1)
}

function makeChecker(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 512
  const g = c.getContext('2d')!
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    g.fillStyle = (x + y) % 2 ? '#f2f2f2' : '#3a3a3a'
    g.fillRect(x * 64, y * 64, 64, 64)
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

function setWireframe(root: THREE.Object3D, on: boolean): void {
  root.traverse((o) => {
    const mats = (o as THREE.Mesh).material
    for (const m of Array.isArray(mats) ? mats : mats ? [mats] : []) (m as THREE.MeshBasicMaterial).wireframe = on
  })
}

function setShadowCasting(root: THREE.Object3D, on: boolean): void {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = on
  })
}

interface Orbit {
  target: THREE.Vector3
  update(): void
  addEventListener(type: 'change', fn: () => void): void
  removeEventListener(type: 'change', fn: () => void): void
}

/** Test hook: where the camera is, relative to the model's size. */
function stampCamera(gl: THREE.WebGLRenderer, cam: THREE.Camera, radius: number): void {
  gl.domElement.dataset.camera = cam.position.toArray().map((n) => (n / (radius || 1)).toFixed(3)).join(',')
}

/** Publishes the user's orbit, pan and zoom to `bus`, and applies the other viewer's. Returns cleanup. */
function linkCamera(bus: SyncBus<CameraState>, cam: THREE.Camera, controls: Orbit, radius: number): () => void {
  const id = Symbol('camera')
  let applying = false
  const onChange = () => {
    // controls.update() fires 'change' at once, so a camera we are applying is never sent back.
    if (!applying) bus.publish(id, toRelativeCamera(cam.position.toArray(), controls.target.toArray(), radius))
  }
  // The first viewer to be ready sets the shared starting point.
  if (!bus.last()) onChange()
  const unsubscribe = bus.subscribe(id, (state) => {
    const next = fromRelativeCamera(state, radius)
    applying = true
    cam.position.fromArray(next.position)
    controls.target.fromArray(next.target)
    controls.update()
    applying = false
  })
  controls.addEventListener('change', onChange)
  return () => {
    controls.removeEventListener('change', onChange)
    unsubscribe()
  }
}

/** Shaded and wireframe use the model's own materials; normals and the UV checker override them. */
function applyViewMode(scene: THREE.Scene, root: THREE.Object3D, mode: ViewportPrefs['viewMode']): THREE.Material | null {
  setWireframe(root, mode === 'wireframe')
  let override: THREE.Material | null = null
  if (mode === 'normals') override = new THREE.MeshNormalMaterial()
  else if (mode === 'uv') override = new THREE.MeshBasicMaterial({ map: makeChecker() })
  scene.overrideMaterial = override
  return override
}

/**
 * Frames drawn after a change. The canvas renders on demand, and some of what changes is only complete a
 * frame or two later (environment, shadows, scene objects that mount in a later commit).
 */
const SETTLE_FRAMES = 4

/** Calls `onChange` with whether the canvas can be seen: in the viewport and in a visible document. Returns cleanup. */
function watchVisibility(el: Element, onChange: (visible: boolean) => void): () => void {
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

function Model({ loaded,clip, playing, prefs, resetTick, onFirstFrame, sync }: { loaded: Loaded; clip: number; playing: boolean; prefs: ViewportPrefs; resetTick: number; onFirstFrame: () => void; sync?: SyncBus<CameraState> }) {
  const { camera, gl, scene, clock, invalidate } = useThree()
  const settle = useRef(0)
  const visible = useRef(true)
  const controls = useRef<Orbit | null>(null)
  const mixer = useRef<THREE.AnimationMixer | null>(null)
  const drawn = useRef(false)
  const lift = loaded.radius * 0.002

  useEffect(() => {
    fitCamera(camera as THREE.PerspectiveCamera, loaded.scene, controls.current)
  }, [loaded, camera, resetTick])

  // After the fit above, so a shared camera wins over the automatic one.
  useEffect(() => {
    if (sync && controls.current) return linkCamera(sync, camera, controls.current, loaded.radius)
  }, [sync, loaded, camera])

  useEffect(() => {
    applyRenderSettings(gl, camera as THREE.PerspectiveCamera, prefs)
    stampCanvas(gl, JSON.stringify([prefs.lighting, prefs.viewMode, prefs.exposure, prefs.fov, prefs.toneMapping, prefs.grid, prefs.axes, prefs.background]))
    invalidate()
  }, [gl, camera, prefs, invalidate])

  useEffect(() => {
    const override = applyViewMode(scene, loaded.scene, prefs.viewMode)
    invalidate()
    return () => {
      scene.overrideMaterial = null
      const m = override as THREE.MeshBasicMaterial | null
      m?.map?.dispose()
      override?.dispose()
    }
  }, [scene, loaded, prefs.viewMode, invalidate])

  useEffect(() => {
    setShadowCasting(loaded.scene, prefs.lighting.shadows === 'soft')
  }, [loaded, prefs.lighting.shadows])

  useEffect(() => {
    mixer.current?.stopAllAction()
    mixer.current = null
    const c = loaded.clips[clip]
    if (!c) return
    const m = new THREE.AnimationMixer(loaded.content)
    m.clipAction(c).play()
    mixer.current = m
    return () => {
      m.stopAllAction()
      m.uncacheRoot(loaded.content)
    }
  }, [loaded, clip])

  /** Something changed: draw it. After idle time the next animation step must not jump ahead. */
  const redraw = useCallback(
    (resumed = false) => {
      if (resumed) clock.getDelta()
      settle.current = SETTLE_FRAMES
      invalidate()
    },
    [clock, invalidate],
  )

  // Offscreen or hidden, an animation stops asking for frames; it carries on when it is seen again.
  useEffect(
    () =>
      watchVisibility(gl.domElement, (now) => {
        if (now === visible.current) return
        visible.current = now
        if (now) redraw(true)
      }),
    [gl, redraw],
  )

  // Declared after the effects above, so the frames are drawn with all of their changes applied.
  useEffect(() => {
    redraw(true)
  }, [loaded, clip, playing, prefs, resetTick, sync, redraw])

  // Textures that arrive after the loader stopped waiting for them.
  useEffect(() => loaded.onLateTextures?.(() => redraw()), [loaded, redraw])

  useFrame((_, dt) => {
    stampCanvas(gl, null)
    stampCamera(gl, camera, loaded.radius)
    if (playing) mixer.current?.update(dt)
    if (!drawn.current) {
      drawn.current = true
      onFirstFrame()
    }
    // The only places that ask for a further frame: a change still settling, or a clip playing in view.
    const animating = playing && visible.current && mixer.current !== null
    if (settle.current > 0) settle.current--
    if (settle.current > 0 || animating) invalidate()
  })

  return (
    <>
      <primitive object={loaded.scene} />
      <Lighting prefs={prefs} radius={loaded.radius} />
      {prefs.grid && <gridHelper args={[loaded.radius * 8, 16, '#777777', '#444444']} position-y={lift} />}
      {prefs.axes && <axesHelper args={[loaded.radius * 1.2]} position-y={lift * 2} />}
      <OrbitControls
        ref={controls as never}
        makeDefault
        enableDamping={false}
        rotateSpeed={prefs.orbitSpeed * (prefs.invertOrbit ? -1 : 1)}
        panSpeed={prefs.panSpeed * (prefs.invertPan ? -1 : 1)}
        zoomSpeed={prefs.zoomSpeed * (prefs.invertZoom ? -1 : 1)}
      />
    </>
  )
}

const backgroundCss = (b: ViewportPrefs['background']) => (b.mode === 'solid' ? b.color : `linear-gradient(180deg, ${b.color}, ${b.color2})`)

/**
 * `viewport` is the user's saved preference; quick changes in the panel are applied live, reported
 * through `onViewportChange`, and replaced whenever a new `viewport` object arrives.
 */
export function MeshViewer({ source, onRendered, onEmpty, viewport, onViewportChange, sync }: { source: MeshSource; onRendered: () => void; onEmpty?: () => void; viewport?: ViewportPrefs; onViewportChange?: (next: ViewportPrefs) => void; sync?: SyncBus<CameraState> }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [clip, setClip] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [contextLost, setContextLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const [resetTick, setResetTick] = useState(0)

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

  useEffect(() => {
    const abort = new AbortController()
    let model: Loaded | null = null
    loadModel(source, abort.signal)
      .then((m) => {
        if (abort.signal.aborted) return disposeObject(m.scene)
        model = m
        setLoaded(m)
        if (m.empty) onEmpty?.()
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Could not preview this file.')
      })
    return () => {
      abort.abort()
      if (model) disposeObject(model.scene)
    }
  }, [source, onEmpty])

  if (loaded?.empty) return <p role="status">This file has no geometry to preview (for example a skeleton or animation only).</p>
  if (error) return <p role="alert">{error}</p>
  return (
    <div data-viewport-preset={prefs.lighting.preset} data-view-mode={prefs.viewMode}>
      <div style={{ height: 400, background: backgroundCss(prefs.background), position: 'relative' }}>
        {contextLost ? (
          <div role="alert" style={{ color: 'white', padding: 16 }}>
            Preview paused: the graphics context was lost.{' '}
            <button
              type="button"
              onClick={() => {
                setContextLost(false)
                setCanvasKey((k) => k + 1)
              }}
            >
              Reload preview
            </button>
          </div>
        ) : (
          <Canvas
            key={canvasKey}
            frameloop="demand"
            shadows
            camera={{ fov: prefs.fov, position: [2, 2, 2] }}
            gl={{ preserveDrawingBuffer: true, antialias: true, alpha: true }}
            onCreated={({ gl }) => {
              gl.domElement.addEventListener('webglcontextlost', (e) => {
                e.preventDefault()
                setContextLost(true)
              })
            }}
          >
            {loaded && <Model loaded={loaded} clip={clip} playing={playing} prefs={prefs} resetTick={resetTick} onFirstFrame={onRendered} sync={sync} />}
          </Canvas>
        )}
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
        <label>
          <input
            type="checkbox"
            checked={prefs.viewMode === 'wireframe'}
            onChange={(e) => change({ ...prefs, viewMode: e.target.checked ? 'wireframe' : 'shaded' })}
            aria-label="Wireframe"
          />{' '}
          Wireframe
        </label>
        {loaded && loaded.clips.length > 0 && (
          <>
            <label>
              Animation{' '}
              <select value={clip} onChange={(e) => setClip(Number(e.target.value))} aria-label="Animation clip">
                {loaded.clips.map((c, i) => (
                  <option key={i} value={i}>
                    {c.name || `Clip ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause animation' : 'Play animation'}>
              {playing ? 'Pause' : 'Play'}
            </button>
          </>
        )}
      </div>
      <ViewportControls prefs={prefs} onChange={change} onResetView={() => setResetTick((t) => t + 1)} />
    </div>
  )
}
