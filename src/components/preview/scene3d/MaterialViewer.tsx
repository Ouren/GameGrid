'use client'

import { OrbitControls } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

import type { CameraState, SyncBus } from '@/preview/sync'
import type { MaterialSource } from '@/preview/types'
import type { ViewportPrefs } from '@/preview/viewport'

import { Lighting } from '../Lighting'
import {
  SETTLE_FRAMES,
  applyRenderSettings,
  backgroundCss,
  linkCamera,
  makeUvChecker,
  stampFrame,
  useViewportPrefsState,
  watchVisibility,
  type OrbitControlsHandle as Orbit,
} from '../r3fViewport'
import { applySubjectViewMode } from '../viewModeOverride'
import { ViewportControls } from '../ViewportControls'
import { buildMaterialScene, PREVIEW_SHAPES, type BuiltMaterial, type PreviewShape } from './buildMaterial'
import { Viewport3dCanvas } from '../Viewport3dCanvas'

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
  normalFormat,
  heightScale,
  spin,
  prefs,
  resetTick,
  onFirstFrame,
  sync,
}: {
  built: BuiltMaterial
  shape: PreviewShape
  tiling: number
  normalFormat: 'gl' | 'dx'
  heightScale: number
  spin: boolean
  prefs: ViewportPrefs
  resetTick: number
  onFirstFrame: () => void
  sync?: SyncBus<CameraState>
}) {
  const { camera, gl, invalidate } = useThree()
  const controls = useRef<Orbit | null>(null)
  const spinGroupRef = useRef<THREE.Group | null>(null)
  const settle = useRef(0)
  const drawn = useRef(false)
  const visible = useRef(true)
  const fovRef = useRef(prefs.fov)
  useEffect(() => {
    fovRef.current = prefs.fov
  }, [prefs.fov])

  const redraw = useCallback(() => {
    settle.current = SETTLE_FRAMES
    invalidate()
  }, [invalidate])

  useEffect(
    () =>
      watchVisibility(gl.domElement, (now) => {
        if (now === visible.current) return
        visible.current = now
        if (now && spin) redraw()
      }),
    [gl, spin, redraw],
  )

  useEffect(() => {
    built.setShape(shape)
    redraw()
  }, [built, shape, redraw])

  useEffect(() => {
    built.setTiling(tiling)
    redraw()
  }, [built, tiling, redraw])

  useEffect(() => {
    built.setNormalFormat(normalFormat)
    redraw()
  }, [built, normalFormat, redraw])

  useEffect(() => {
    built.setDisplacementScale(heightScale)
    redraw()
  }, [built, heightScale, redraw])

  useEffect(() => {
    if (spin) redraw()
  }, [spin, redraw])

  useEffect(() => {
    if (spinGroupRef.current) spinGroupRef.current.rotation.y = 0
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
    const mode =
      (built.isSky || built.is2d) && prefs.viewMode !== 'shaded' && prefs.viewMode !== 'wireframe'
        ? 'shaded'
        : prefs.viewMode
    const cleanup = applySubjectViewMode(built.scene, mode, makeUvChecker)
    redraw()
    return cleanup
  }, [built, prefs.viewMode, tiling, redraw])

  useFrame((_, delta) => {
    if (spin && visible.current && !built.isSky && !built.is2d && spinGroupRef.current) {
      spinGroupRef.current.rotation.y += Math.min(delta, 0.05) * 0.6
      invalidate()
    }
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
      <group ref={spinGroupRef}>
        <primitive object={built.scene} />
      </group>
      {!built.isSky && !built.is2d && (
        <Lighting
          prefs={prefs}
          radius={built.radius}
          contactShadowKey={`${shape}:${Math.round(heightScale * 100)}`}
        />
      )}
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

function initialNormalFormat(source: MaterialSource): 'gl' | 'dx' {
  const m = source.material
  if ((m.materialType === 'StandardMaterial3D' || m.materialType === 'ORMMaterial3D') && m.normalFormat === 'dx') {
    return 'dx'
  }
  return 'gl'
}

function initialHeightScale(source: MaterialSource): number {
  const m = source.material
  if (m.materialType === 'StandardMaterial3D' || m.materialType === 'ORMMaterial3D') {
    return m.heightScale ?? 0.08
  }
  return 0.08
}

const ENGINE_LABELS: Readonly<Record<MaterialSource['engine'], string>> = {
  unity: 'Unity',
  'pbr-set': 'PBR',
  mtl: 'MTL',
  usd: 'USD',
  blender: 'Blender',
  godot: 'Godot',
}

export function MaterialViewer({
  source,
  onRendered,
  viewport,
  onViewportChange,
  sync,
  compact = false,
  testId = 'godot-material-viewer',
}: {
  source: MaterialSource
  onRendered: () => void
  viewport?: ViewportPrefs
  onViewportChange?: (next: ViewportPrefs) => void
  sync?: SyncBus<CameraState>
  compact?: boolean
  testId?: string
}) {
  const engineLabel = ENGINE_LABELS[source.engine] ?? 'Godot'
  const [built, setBuilt] = useState<BuiltMaterial | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [shape, setShape] = useState<PreviewShape>('sphere')
  const [tiling, setTiling] = useState(1)
  const [spin, setSpin] = useState(false)
  const [normalFormat, setNormalFormat] = useState<'gl' | 'dx'>(() => initialNormalFormat(source))
  const [heightScale, setHeightScale] = useState<number>(() => initialHeightScale(source))
  const [resetTick, setResetTick] = useState(0)

  const { prefs, change } = useViewportPrefsState(viewport, onViewportChange)
  const [seenSource, setSeenSource] = useState(source)
  if (source !== seenSource) {
    setSeenSource(source)
    setBuilt(null)
    setError(null)
    setNormalFormat(initialNormalFormat(source))
    setHeightScale(initialHeightScale(source))
  }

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

  if (error) return <p role="alert">{error}</p>

  const isPbr = source.material.materialType === 'StandardMaterial3D' || source.material.materialType === 'ORMMaterial3D'
  const unsupported =
    source.material.materialType === 'StandardMaterial3D' || source.material.materialType === 'ORMMaterial3D'
      ? source.material.unsupportedFeatures
      : []

  return (
    <div data-viewport-preset={prefs.lighting.preset} data-view-mode={prefs.viewMode} data-testid={testId}>
      <div
        className={`gg-vp${built?.is2d ? ' gg-checker' : ''}`}
        style={
          built?.is2d
            ? compact
              ? { height: 320, minHeight: 320 }
              : undefined
            : {
                background: backgroundCss(prefs.background),
                ...(compact ? { height: 320, minHeight: 320 } : {}),
              }
        }
      >
        <Viewport3dCanvas fov={prefs.fov} cameraPosition={[1.9, 1.65, 2.3]} active={!error}>
          {built && (
            <MaterialStage
              built={built}
              shape={shape}
              tiling={tiling}
              normalFormat={normalFormat}
              heightScale={heightScale}
              spin={spin}
              prefs={prefs}
              resetTick={resetTick}
              onFirstFrame={onRendered}
              sync={sync}
            />
          )}
        </Viewport3dCanvas>
        {!built?.isSky && !built?.is2d && (
          <ViewportControls prefs={prefs} onChange={change} onResetView={() => setResetTick((t) => t + 1)} />
        )}
        {isPbr && (
          <div
            role="group"
            aria-label="Material preview geometry"
            data-testid="material-shape-bar"
            className="gg-vp-bar gg-vp-bottom"
            style={{ flexWrap: 'wrap' }}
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
              aria-pressed={tiling > 1}
              data-testid="material-tiling-toggle"
              className="gg-vp-btn"
              onClick={() => setTiling((v) => (v === 1 ? 2 : v === 2 ? 4 : 1))}
              style={{ marginLeft: 2 }}
            >
              UV {tiling}x
            </button>
            <button
              type="button"
              aria-pressed={spin}
              data-testid="material-spin-toggle"
              className="gg-vp-btn"
              onClick={() => setSpin((v) => !v)}
            >
              Spin
            </button>
            {built?.hasNormalMap && (
              <button
                type="button"
                aria-pressed={normalFormat === 'dx'}
                data-testid="material-normal-format-toggle"
                className="gg-vp-btn"
                title="Toggle tangent-space normal map Y direction (OpenGL +Y / DirectX -Y)"
                onClick={() => setNormalFormat((v) => (v === 'gl' ? 'dx' : 'gl'))}
              >
                Normal: {normalFormat === 'dx' ? 'DX' : 'GL'}
              </button>
            )}
            {built?.hasHeightMap && (
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  marginLeft: 4,
                }}
              >
                <span>Height</span>
                <input
                  type="range"
                  min={0}
                  max={0.25}
                  step={0.01}
                  value={heightScale}
                  aria-label="Height displacement"
                  data-testid="material-height-slider"
                  onChange={(e) => setHeightScale(Number(e.target.value))}
                  style={{ width: 64 }}
                />
              </label>
            )}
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
