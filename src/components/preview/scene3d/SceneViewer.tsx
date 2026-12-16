'use client'

import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

import type { SceneEnvironment } from '@/engine/scene3d'
import type { CameraState, SyncBus } from '@/preview/sync'
import type { Scene3dSource } from '@/preview/types'
import type { ViewportPrefs } from '@/preview/viewport'

import { fitBounds } from '../animationFit'
import { Lighting, RoomEnv, disposeHdriCache } from '../Lighting'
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
import { buildScene3d, type BuiltScene3d } from './buildScene3d'

function fitSceneCamera(cam: THREE.PerspectiveCamera, controls: Orbit | null, built: BuiltScene3d, fov: number): void {
  const { box } = fitBounds(built.scene)
  const r = built.radius || 1
  if (box.isEmpty()) {
    cam.position.set(1.8, 1.5, 2.2)
    if (controls) controls.target.set(0, 0.5, 0)
    else cam.lookAt(0, 0.5, 0)
  } else {
    const center = box.getCenter(new THREE.Vector3())
    const d = (r / Math.sin(((fov || 45) * Math.PI) / 360)) * 1.15
    cam.position.set(center.x + d * 0.65, center.y + d * 0.45, center.z + d * 0.72)
    if (controls) controls.target.copy(center)
    else cam.lookAt(center)
  }
  cam.near = Math.max(r / 1000, 0.01)
  cam.far = Math.max(r * 200, 100)
  cam.fov = fov
  cam.updateProjectionMatrix()
  controls?.update()
}

export function SceneStage({
  built,
  environment,
  nodeHidden,
  prefs,
  sceneLightsOn,
  resetTick,
  onFirstFrame,
  sync,
}: {
  built: BuiltScene3d
  environment?: SceneEnvironment
  nodeHidden: Record<number, boolean>
  prefs: ViewportPrefs
  sceneLightsOn: boolean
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
    fitSceneCamera(camera as THREE.PerspectiveCamera, controls.current, built, fovRef.current)
    redraw()
  }, [built, camera, resetTick, redraw])

  useEffect(() => {
    built.setSceneLightsEnabled(sceneLightsOn)
    redraw()
  }, [built, sceneLightsOn, redraw])

  useEffect(() => {
    Object.entries(nodeHidden).forEach(([k, hidden]) => {
      built.setNodeVisible(Number(k), !hidden)
    })
    redraw()
  }, [built, nodeHidden, redraw])

  useEffect(() => {
    applyRenderSettings(gl, camera as THREE.PerspectiveCamera, prefs)
    redraw()
  }, [gl, camera, prefs, redraw])

  useEffect(() => {
    const cleanup = applySubjectViewMode(built.content, prefs.viewMode, makeUvChecker)
    redraw()
    return cleanup
  }, [built, prefs.viewMode, redraw])

  useEffect(() => {
    if (!sync || !controls.current) return
    return linkCamera(sync, camera, controls.current, built.radius, { id: Symbol('scene-3d-camera'), onRemote: redraw })
  }, [sync, built, camera, redraw])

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

  const lift = Math.max(built.radius * 0.001, 0.002)

  const envAmbientHex = environment?.ambientColor
    ? `#${environment.ambientColor.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`
    : '#ffffff'
  const envAmbientEnergy = environment?.ambientEnergy ?? 0.25

  return (
    <>
      <primitive object={built.scene} />
      {sceneLightsOn ? (
        <>
          <RoomEnv rotationRad={0} showBackground={false} intensity={0.35} backgroundBlur={0} />
          <ambientLight color={envAmbientHex} intensity={envAmbientEnergy} />
        </>
      ) : (
        <Lighting prefs={prefs} radius={built.radius} />
      )}
      {prefs.grid && <gridHelper args={[built.radius * 8, 16, '#777777', '#444444']} position-y={lift} />}
      {prefs.axes && <axesHelper args={[built.radius * 1.2]} position-y={lift * 2} />}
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

export function SceneViewer({
  source,
  onRendered,
  onEmpty,
  viewport,
  onViewportChange,
  sync,
}: {
  source: Scene3dSource
  onRendered: () => void
  onEmpty?: () => void
  viewport?: ViewportPrefs
  onViewportChange?: (next: ViewportPrefs) => void
  sync?: SyncBus<CameraState>
}) {
  const engineLabel = source.engine === 'unity' ? 'Unity' : 'Godot'
  const [built, setBuilt] = useState<BuiltScene3d | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sceneLightsOn, setSceneLightsOn] = useState(false)
  const [contextLost, setContextLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const [resetTick, setResetTick] = useState(0)
  const [outlinerOpen, setOutlinerOpen] = useState(false)
  const [selectedNode, setSelectedNode] = useState<number | null>(null)
  const outlinerToggleRef = useRef<HTMLButtonElement>(null)
  const outlinerRef = useRef<HTMLElement>(null)
  const unmountingRef = useRef(false)
  const rendererCleanupRef = useRef<(() => void) | null>(null)
  const [hiddenNodes, setHiddenNodes] = useState<Record<number, boolean>>(() => {
    const out: Record<number, boolean> = {}
    source.nodes.forEach((n, idx) => {
      if (n.visible === false) out[idx] = true
    })
    return out
  })

  const nodeDepths = source.nodes.map((_, idx) => {
    let d = 0
    let p = source.nodes[idx]?.parent ?? -1
    const guard = new Set<number>()
    while (p >= 0 && p < source.nodes.length && !guard.has(p)) {
      guard.add(p)
      d++
      p = source.nodes[p]!.parent
    }
    return d
  })

  const { prefs, change } = useViewportPrefsState(viewport, onViewportChange)

  useEffect(() => {
    const abort = new AbortController()
    let active: BuiltScene3d | null = null
    buildScene3d(source, abort.signal)
      .then((b) => {
        if (abort.signal.aborted) return b.dispose()
        active = b
        setBuilt(b)
        if (b.empty) onEmpty?.()
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(`Could not preview this ${engineLabel} scene.`)
      })
    return () => {
      abort.abort()
      active?.dispose()
    }
  }, [source, onEmpty, engineLabel])

  const showCanvas = !error && !built?.empty && !contextLost
  useEffect(() => {
    if (!showCanvas) return
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
      rendererCleanupRef.current?.()
      rendererCleanupRef.current = null
    }
  }, [showCanvas, canvasKey])

  const closeOutliner = useCallback((returnFocus: boolean) => {
    setOutlinerOpen(false)
    if (returnFocus) outlinerToggleRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!outlinerOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('details.gg-vp-panel[open]')) return
      const insideOutliner = Boolean(outlinerRef.current && target && outlinerRef.current.contains(target))
      e.preventDefault()
      closeOutliner(insideOutliner)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [outlinerOpen, closeOutliner])

  if (error) return <p role="alert">{error}</p>

  const { stats } = source
  const parts = [
    `${stats.meshCount} ${stats.meshCount === 1 ? 'mesh' : 'meshes'}`,
    `${stats.nodeCount} ${stats.nodeCount === 1 ? 'node' : 'nodes'}`,
  ]
  if (stats.subSceneCount > 0) parts.push(`${stats.subSceneCount} instanced ${stats.subSceneCount === 1 ? 'scene' : 'scenes'}`)
  if (stats.lightCount > 0) parts.push(`${stats.lightCount} ${stats.lightCount === 1 ? 'light' : 'lights'}`)

  const envBgCss =
    sceneLightsOn && source.environment?.backgroundColor
      ? `#${source.environment.backgroundColor.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`
      : backgroundCss(prefs.background)

  return (
    <div data-viewport-preset={prefs.lighting.preset} data-view-mode={prefs.viewMode} data-testid="godot-scene-viewer">
      {built?.empty ? (
        <p role="status" data-testid="godot-scene-empty">
          This {engineLabel} 3D scene has no 3D geometry to preview (nodes, lights, or cameras only, or its mesh files could not be loaded).
        </p>
      ) : (
        <div className="gg-vp" style={{ background: envBgCss }}>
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
              camera={{ fov: prefs.fov, position: [2.2, 1.8, 2.5] }}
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
                <SceneStage
                  built={built}
                  environment={source.environment}
                  nodeHidden={hiddenNodes}
                  prefs={prefs}
                  sceneLightsOn={sceneLightsOn}
                  resetTick={resetTick}
                  onFirstFrame={onRendered}
                  sync={sync}
                />
              )}
            </Canvas>
          )}
          <ViewportControls prefs={prefs} onChange={change} onResetView={() => setResetTick((t) => t + 1)} />
          <div role="group" aria-label="Scene lighting and outliner" className="gg-vp-bar gg-vp-bottom">
            <button
              ref={outlinerToggleRef}
              type="button"
              aria-pressed={outlinerOpen}
              data-testid="godot-outliner-toggle"
              className="gg-vp-btn"
              onClick={() => setOutlinerOpen((v) => !v)}
            >
              Tree ({source.nodes.length})
            </button>
            {(built ? built.sceneLights.length > 0 : stats.lightCount > 0) || Boolean(source.environment) ? (
              <>
                <button
                  type="button"
                  aria-pressed={!sceneLightsOn}
                  data-testid="studio-lights-toggle"
                  className="gg-vp-btn"
                  onClick={() => setSceneLightsOn(false)}
                >
                  Studio lights
                </button>
                <button
                  type="button"
                  aria-pressed={sceneLightsOn}
                  data-testid="scene-lights-toggle"
                  className="gg-vp-btn"
                  onClick={() => setSceneLightsOn(true)}
                >
                  Scene lights
                </button>
              </>
            ) : null}
          </div>
          {outlinerOpen ? (
            <aside
              ref={outlinerRef}
              data-testid="godot-scene-outliner"
              data-vp-overlay=""
              className="gg-vp-outliner"
              aria-label={`${engineLabel} scene tree outliner`}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.preventDefault()
                e.stopPropagation()
                closeOutliner(true)
              }}
              style={{
                position: 'absolute',
                top: 56,
                left: 8,
                maxHeight: 'calc(100% - 108px)',
                width: 'min(240px, calc(100cqw - 16px))',
                overflowY: 'auto',
                background: 'rgba(18, 20, 24, 0.88)',
                color: '#eef1f6',
                borderRadius: 6,
                padding: '6px 8px',
                fontSize: 12,
                zIndex: 4,
                border: '1px solid rgba(255,255,255,0.14)',
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: 4 }}>Scene tree</div>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {source.nodes.map((node, idx) => {
                  const isHidden = hiddenNodes[idx] === true
                  const depth = nodeDepths[idx] ?? 0
                  return (
                    <li
                      key={`${idx}-${node.name}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '2px 4px',
                        paddingLeft: 4 + Math.min(depth, 6) * 10,
                        borderRadius: 4,
                        background: selectedNode === idx ? 'rgba(90, 150, 255, 0.25)' : 'transparent',
                      }}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Toggle ${node.name} visibility`}
                        checked={!isHidden}
                        onChange={(e) => {
                          const vis = e.target.checked
                          setHiddenNodes((prev) => ({ ...prev, [idx]: !vis }))
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => setSelectedNode((cur) => (cur === idx ? null : idx))}
                        style={{
                          all: 'unset',
                          cursor: 'pointer',
                          flex: '1 1 auto',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          opacity: isHidden ? 0.5 : 1,
                        }}
                        title={`${node.name}${node.type ? ` (${node.type})` : ''}`}
                      >
                        {node.name}
                        {node.type ? <span style={{ opacity: 0.65 }}> · {node.type}</span> : null}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </aside>
          ) : null}
        </div>
      )}
      <div style={{ marginTop: 6, fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>
        <p style={{ margin: '2px 0' }} data-testid="godot-scene-summary">
          {engineLabel} 3D scene: {parts.join(' · ')}.{source.truncated ? ' (Capped at scene node/nesting limit.)' : ''}
        </p>
        {source.missingAssets.length > 0 && (
          <p style={{ margin: '2px 0', color: 'var(--gg-warn)', overflowWrap: 'anywhere' }} data-testid="godot-scene-notices">
            <span aria-hidden="true">▲ </span>Unresolved assets: {source.missingAssets.map((m) => `${m.path} (${m.reason})`).join('; ')}.
          </p>
        )}
      </div>
    </div>
  )
}
