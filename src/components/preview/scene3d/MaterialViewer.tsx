'use client'

import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

import type { CameraState, SyncBus } from '@/preview/sync'
import type { MaterialSource } from '@/preview/types'
import type { ViewportPrefs } from '@/preview/viewport'

import { Lighting, disposeHdriCache } from '../Lighting'
import {
  SETTLE_FRAMES,
  applyRenderSettings,
  attachWebGlCleanup,
  backgroundCss,
  linkCamera,
  makeUvChecker,
  stampFrame,
  useViewportPrefsState,
  type OrbitControlsHandle as Orbit,
} from '../r3fViewport'
import { applySubjectViewMode } from '../viewModeOverride'
import { ViewportControls } from '../ViewportControls'
import { buildMaterialScene, PREVIEW_SHAPES, type BuiltMaterial, type PreviewShape } from './buildMaterial'

function applyMaterialCameraPose(cam: THREE.PerspectiveCamera, controls: Orbit | null, built: BuiltMaterial, fov: number): void {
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

function MaterialStage({
  built,
  shape,
  tiling,
  prefs,
  resetTick,
  onFirstFrame,
  sync,
}: {
  built: BuiltMaterial
  shape: PreviewShape
  tiling: number
  prefs: ViewportPrefs
  resetTick: number
  onFirstFrame: () => void
  sync?: SyncBus<CameraState>
}) {
  const { camera, gl, invalidate } = useThree()
  const controls = useRef<Orbit | null>(null)
  const settle = useRef(0)
  const drawn = useRef(false)
  const fovRef = useRef(prefs.fov)
  useEffect(() => {
    fovRef.current = prefs.fov
  }, [prefs.fov])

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
    applyMaterialCameraPose(camera as THREE.PerspectiveCamera, controls.current, built, fovRef.current)
    redraw()
  }, [built, camera, resetTick, redraw])

  useEffect(() => {
    if (!sync || !controls.current) return
    return linkCamera(sync, camera, controls.current, built.radius, { id: Symbol('mat-camera'), onRemote: redraw })
  }, [sync, built, camera, redraw])

  useEffect(() => {
    applyRenderSettings(gl, camera as THREE.PerspectiveCamera, prefs)
    redraw()
  }, [gl, camera, prefs, redraw])

  useEffect(() => {
    const mode = (built.isSky || built.is2d) && (prefs.viewMode === 'normals' || prefs.viewMode === 'uv') ? 'shaded' : prefs.viewMode
    const cleanup = applySubjectViewMode(built.scene, mode, makeUvChecker)
    redraw()
    return cleanup
  }, [built, prefs.viewMode, redraw])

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
  source: MaterialSource
  onRendered: () => void
  viewport?: ViewportPrefs
  onViewportChange?: (next: ViewportPrefs) => void
  sync?: SyncBus<CameraState>
}) {
  const engineLabel = source.engine === 'unity' ? 'Unity' : 'Godot'
  const [built, setBuilt] = useState<BuiltMaterial | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [shape, setShape] = useState<PreviewShape>('sphere')
  const [tiling, setTiling] = useState(1)
  const [contextLost, setContextLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const [resetTick, setResetTick] = useState(0)
  const unmountingRef = useRef(false)
  const rendererCleanupRef = useRef<(() => void) | null>(null)

  const { prefs, change } = useViewportPrefsState(viewport, onViewportChange)

  useEffect(() => {
    const abort = new AbortController()
    let active: BuiltMaterial | null = null
    buildMaterialScene(source, abort.signal, 'sphere')
      .then((b) => {
        if (abort.signal.aborted) return b.dispose()
        active = b
        setBuilt(b)
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(`Could not preview this ${engineLabel} material.`)
      })
    return () => {
      abort.abort()
      active?.dispose()
    }
  }, [source, engineLabel])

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
            onCreated={({ gl, scene }) =>
              attachWebGlCleanup(gl, scene, {
                unmountingRef,
                rendererCleanupRef,
                onLost: () => setContextLost(true),
                onBeforeDispose: disposeHdriCache,
              })
            }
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
