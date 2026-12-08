'use client'

import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import { fromRelativeCamera, toRelativeCamera, type CameraState, type SyncBus } from '@/preview/sync'
import type { GodotMaterialSource } from '@/preview/types'
import { defaultViewport, type ToneMappingName, type ViewportPrefs } from '@/preview/viewport'

import { Lighting } from '../Lighting'
import { ViewportControls } from '../ViewportControls'
import { buildGodotMaterialScene, PREVIEW_SHAPES, type BuiltGodotMaterial, type PreviewShape } from './buildGodotMaterial'

const TONE: Record<ToneMappingName, THREE.ToneMapping> = {
  none: THREE.NoToneMapping,
  linear: THREE.LinearToneMapping,
  reinhard: THREE.ReinhardToneMapping,
  cineon: THREE.CineonToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
}

const SETTLE_FRAMES = 4
const backgroundCss = (b: ViewportPrefs['background']) => (b.mode === 'solid' ? b.color : `linear-gradient(180deg, ${b.color}, ${b.color2})`)

interface Orbit {
  target: THREE.Vector3
  update(): void
  addEventListener(type: 'change', fn: () => void): void
  removeEventListener(type: 'change', fn: () => void): void
}

function makeUvChecker(): THREE.CanvasTexture {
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

function stampFrame(gl: THREE.WebGLRenderer): void {
  gl.domElement.dataset.frames = String(Number(gl.domElement.dataset.frames ?? '0') + 1)
}

function applyRenderSettings(gl: THREE.WebGLRenderer, cam: THREE.PerspectiveCamera, prefs: ViewportPrefs): void {
  gl.toneMapping = TONE[prefs.toneMapping]
  gl.toneMappingExposure = prefs.exposure * LIGHTING_PRESET_DATA[prefs.lighting.preset].exposure
  if (cam.fov !== prefs.fov) {
    cam.fov = prefs.fov
    cam.updateProjectionMatrix()
  }
}

function applyMaterialCameraPose(cam: THREE.PerspectiveCamera, controls: Orbit | null, built: BuiltGodotMaterial, fov: number): void {
  if (built.isSky) {
    cam.position.set(0, 0, 0.1)
    controls?.target.set(0, 0, -1)
  } else if (built.is2d) {
    cam.position.set(0, 1.0, 2.8)
    controls?.target.set(0, 1.0, 0)
  } else {
    cam.position.set(1.9, 1.65, 2.3)
    controls?.target.set(0, 1.0, 0)
  }
  cam.fov = fov
  cam.updateProjectionMatrix()
  controls?.update()
}

function applyMaterialViewMode(scene: THREE.Scene, built: BuiltGodotMaterial, mode: ViewportPrefs['viewMode']): () => void {
  const m = built.material as THREE.MeshStandardMaterial
  if ('wireframe' in m) m.wireframe = mode === 'wireframe'
  let override: THREE.Material | null = null
  if (!built.isSky && !built.is2d) {
    if (mode === 'normals') override = new THREE.MeshNormalMaterial()
    else if (mode === 'uv') override = new THREE.MeshBasicMaterial({ map: makeUvChecker() })
  }
  scene.overrideMaterial = override
  return () => {
    scene.overrideMaterial = null
    const bm = override as THREE.MeshBasicMaterial | null
    bm?.map?.dispose()
    override?.dispose()
  }
}

function MaterialStage({
  built,
  shape,
  tiling,
  prefs,
  resetTick,
  onFirstFrame,
  sync,
}: {
  built: BuiltGodotMaterial
  shape: PreviewShape
  tiling: number
  prefs: ViewportPrefs
  resetTick: number
  onFirstFrame: () => void
  sync?: SyncBus<CameraState>
}) {
  const { camera, gl, scene, invalidate } = useThree()
  const controls = useRef<Orbit | null>(null)
  const settle = useRef(0)
  const drawn = useRef(false)

  const redraw = useCallback(() => {
    settle.current = SETTLE_FRAMES
    invalidate()
  }, [invalidate])

  useEffect(() => {
    built.setShape(shape)
    redraw()
  }, [built, shape, redraw])

  useEffect(() => {
    built.setTiling(tiling)
    redraw()
  }, [built, tiling, redraw])

  useEffect(() => {
    applyMaterialCameraPose(camera as THREE.PerspectiveCamera, controls.current, built, prefs.fov)
    redraw()
  }, [built, camera, resetTick, prefs.fov, redraw])

  useEffect(() => {
    if (!sync || !controls.current) return
    const c = controls.current
    const id = Symbol('mat-camera')
    let applying = false
    const onChange = () => {
      if (!applying) sync.publish(id, toRelativeCamera(camera.position.toArray(), c.target.toArray(), built.radius))
    }
    if (!sync.last()) onChange()
    const unsub = sync.subscribe(id, (state) => {
      const next = fromRelativeCamera(state, built.radius)
      applying = true
      camera.position.fromArray(next.position)
      c.target.fromArray(next.target)
      c.update()
      applying = false
      redraw()
    })
    c.addEventListener('change', onChange)
    return () => {
      c.removeEventListener('change', onChange)
      unsub()
    }
  }, [sync, built, camera, redraw])

  useEffect(() => {
    applyRenderSettings(gl, camera as THREE.PerspectiveCamera, prefs)
    redraw()
  }, [gl, camera, prefs, redraw])

  useEffect(() => {
    const cleanup = applyMaterialViewMode(scene, built, prefs.viewMode)
    redraw()
    return cleanup
  }, [scene, built, prefs.viewMode, redraw])

  useFrame(() => {
    stampFrame(gl)
    if (!drawn.current) {
      drawn.current = true
      onFirstFrame()
    }
    if (settle.current > 0) {
      settle.current--
      invalidate()
    }
  })

  return (
    <>
      <primitive object={built.scene} />
      {!built.isSky && !built.is2d && <Lighting prefs={prefs} radius={built.radius} />}
      {!built.isSky && !built.is2d && prefs.grid && <gridHelper args={[built.radius * 8, 16, '#777777', '#444444']} position-y={0.002} />}
      {!built.isSky && !built.is2d && prefs.axes && <axesHelper args={[built.radius * 1.2]} position-y={0.004} />}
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

export function MaterialViewer({
  source,
  onRendered,
  viewport,
  onViewportChange,
  sync,
}: {
  source: GodotMaterialSource
  onRendered: () => void
  viewport?: ViewportPrefs
  onViewportChange?: (next: ViewportPrefs) => void
  sync?: SyncBus<CameraState>
}) {
  const [built, setBuilt] = useState<BuiltGodotMaterial | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [shape, setShape] = useState<PreviewShape>('sphere')
  const [tiling, setTiling] = useState(1)
  const [contextLost, setContextLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const [resetTick, setResetTick] = useState(0)
  const unmountingRef = useRef(false)
  const rendererCleanupRef = useRef<(() => void) | null>(null)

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
    let active: BuiltGodotMaterial | null = null
    buildGodotMaterialScene(source, abort.signal, 'sphere')
      .then((b) => {
        if (abort.signal.aborted) return b.dispose()
        active = b
        setBuilt(b)
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Could not preview this Godot material.')
      })
    return () => {
      abort.abort()
      active?.dispose()
    }
  }, [source])

  const showCanvas = !error && !contextLost
  useEffect(() => {
    if (!showCanvas) return
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
      rendererCleanupRef.current?.()
      rendererCleanupRef.current = null
    }
  }, [showCanvas, canvasKey])

  if (error) return <p role="alert">{error}</p>

  const isPbr = source.material.materialType === 'StandardMaterial3D' || source.material.materialType === 'ORMMaterial3D'
  const unsupported =
    source.material.materialType === 'StandardMaterial3D' || source.material.materialType === 'ORMMaterial3D'
      ? source.material.unsupportedFeatures
      : []

  return (
    <div data-viewport-preset={prefs.lighting.preset} data-view-mode={prefs.viewMode} data-testid="godot-material-viewer">
      <div
        className={`gg-vp${built?.is2d ? ' gg-checker' : ''}`}
        style={built?.is2d ? undefined : { background: backgroundCss(prefs.background) }}
      >
        {contextLost ? (
          <div role="alert" className="gg-vp-lost">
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
            camera={{ fov: prefs.fov, position: [1.9, 1.65, 2.3] }}
            gl={{ preserveDrawingBuffer: true, antialias: true, alpha: true }}
            onCreated={({ gl, scene }) => {
              unmountingRef.current = false
              rendererCleanupRef.current?.()
              const onContextLost = (e: Event) => {
                if (unmountingRef.current) return
                e.preventDefault()
                setContextLost(true)
              }
              gl.domElement.addEventListener('webglcontextlost', onContextLost)
              rendererCleanupRef.current = () => {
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
                  gl.dispose()
                  if (!gl.getContext?.()?.isContextLost?.()) gl.forceContextLoss()
                } catch {
                  // Renderer or context may already be disposed by R3F.
                }
              }
            }}
          >
            {built && (
              <MaterialStage
                built={built}
                shape={shape}
                tiling={tiling}
                prefs={prefs}
                resetTick={resetTick}
                onFirstFrame={onRendered}
                sync={sync}
              />
            )}
          </Canvas>
        )}
        {!built?.isSky && !built?.is2d && (
          <ViewportControls prefs={prefs} onChange={change} onResetView={() => setResetTick((t) => t + 1)} />
        )}
        {isPbr && (
          <div
            role="group"
            aria-label="Material preview geometry"
            data-testid="material-shape-bar"
            className="gg-vp-bar gg-vp-bottom"
          >
            {PREVIEW_SHAPES.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={shape === s.id}
                data-testid={`shape-${s.id}`}
                className="gg-vp-btn"
                onClick={() => setShape(s.id)}
              >
                {s.label}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={tiling === 2}
              data-testid="material-tiling-toggle"
              className="gg-vp-btn"
              onClick={() => setTiling((v) => (v === 1 ? 2 : 1))}
              style={{ marginLeft: 2 }}
            >
              UV {tiling}x
            </button>
          </div>
        )}
      </div>
      {(source.missingSlots.length > 0 || unsupported.length > 0) && (
        <div data-testid="material-notices" style={{ marginTop: 6, fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>
          {source.missingSlots.length > 0 && (
            <p style={{ margin: '2px 0' }}>
              Missing or unsupported textures: {source.missingSlots.map((m) => `${m.slot} (${m.reason})`).join('; ')}.
            </p>
          )}
          {unsupported.length > 0 && (
            <p style={{ margin: '2px 0' }}>Approximated in browser preview: {unsupported.join(', ')}.</p>
          )}
        </div>
      )}
    </div>
  )
}
