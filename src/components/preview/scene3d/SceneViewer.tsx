'use client'

import { OrbitControls } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

import type { SceneEnvironment } from '@/engine/scene3d'
import type { CameraState, SyncBus } from '@/preview/sync'
import type { Scene3dSource } from '@/preview/types'
import type { ViewportPrefs } from '@/preview/viewport'

import { fitBounds } from '../animationFit'
import { Lighting, RoomEnv } from '../Lighting'
import {
  SETTLE_FRAMES,
  applyRenderSettings,
  backgroundCss,
  linkCamera,
  makeUvChecker,
  stampFrame,
  useViewportPrefsState,
  type OrbitControlsHandle as Orbit,
} from '../r3fViewport'
import { SceneOutliner } from '../SceneOutliner'
import { applySubjectViewMode } from '../viewModeOverride'
import { ViewportControls } from '../ViewportControls'
import { buildScene3d, type BuiltScene3d } from './buildScene3d'
import { Viewport3dCanvas } from '../Viewport3dCanvas'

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
  collidersOn,
  resetTick,
  onFirstFrame,
  sync,
}: {
  built: BuiltScene3d
  environment?: SceneEnvironment
  nodeHidden: Record<number, boolean>
  prefs: ViewportPrefs
  sceneLightsOn: boolean
  collidersOn: boolean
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
    built.setCollidersVisible(collidersOn)
    redraw()
  }, [built, collidersOn, redraw])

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
  const [collidersOn, setCollidersOn] = useState(() => source.stats.meshCount === 0 && (source.stats.colliderCount ?? 0) > 0)
  const [resetTick, setResetTick] = useState(0)
  const [outlinerOpen, setOutlinerOpen] = useState(false)
  const [selectedNode, setSelectedNode] = useState<number | null>(null)
  const outlinerToggleRef = useRef<HTMLButtonElement>(null)
  const [hiddenNodes, setHiddenNodes] = useState<Record<number, boolean>>(() => {
    const out: Record<number, boolean> = {}
    source.nodes.forEach((n, idx) => {
      if (n.visible === false) out[idx] = true
    })
    return out
  })

  const outlinerItems = useMemo(
    () =>
      source.nodes.map((node, idx) => {
        let depth = 0
        let p = node.parent
        const guard = new Set<number>()
        while (p >= 0 && p < source.nodes.length && !guard.has(p)) {
          guard.add(p)
          depth++
          p = source.nodes[p]!.parent
        }
        return { idx, name: node.name, type: node.type, depth }
      }),
    [source.nodes],
  )

  const { prefs, change } = useViewportPrefsState(viewport, onViewportChange)
  const onEmptyRef = useRef(onEmpty)
  useEffect(() => {
    onEmptyRef.current = onEmpty
  }, [onEmpty])

  const [seenSource, setSeenSource] = useState(source)
  if (source !== seenSource) {
    setSeenSource(source)
    setBuilt(null)
    setError(null)
    setSelectedNode(null)
    setCollidersOn(source.stats.meshCount === 0 && (source.stats.colliderCount ?? 0) > 0)
    const nextHidden: Record<number, boolean> = {}
    source.nodes.forEach((n, idx) => {
      if (n.visible === false) nextHidden[idx] = true
    })
    setHiddenNodes(nextHidden)
  }

  useEffect(() => {
    const abort = new AbortController()
    let active: BuiltScene3d | null = null
    buildScene3d(source, abort.signal)
      .then((b) => {
        if (abort.signal.aborted) return b.dispose()
        active = b
        setBuilt(b)
        if (b.empty) onEmptyRef.current?.()
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(`Could not preview this ${engineLabel} scene.`)
      })
    return () => {
      abort.abort()
      active?.dispose()
    }
  }, [source, engineLabel])

  const closeOutliner = useCallback((returnFocus: boolean) => {
    setOutlinerOpen(false)
    if (returnFocus) outlinerToggleRef.current?.focus()
  }, [])

  if (error) return <p role="alert">{error}</p>

  const { stats } = source
  const parts = [
    `${stats.meshCount} ${stats.meshCount === 1 ? 'mesh' : 'meshes'}`,
    `${stats.nodeCount} ${stats.nodeCount === 1 ? 'node' : 'nodes'}`,
  ]
  if (stats.subSceneCount > 0) parts.push(`${stats.subSceneCount} instanced ${stats.subSceneCount === 1 ? 'scene' : 'scenes'}`)
  if (stats.lightCount > 0) parts.push(`${stats.lightCount} ${stats.lightCount === 1 ? 'light' : 'lights'}`)
  if ((stats.colliderCount ?? 0) > 0) parts.push(`${stats.colliderCount} ${stats.colliderCount === 1 ? 'collider' : 'colliders'}`)

  const toHex = (rgb: [number, number, number]) =>
    `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`
  const envBgCss =
    sceneLightsOn && source.environment?.backgroundColor
      ? toHex(source.environment.backgroundColor)
      : sceneLightsOn && source.environment?.skyTopColor && source.environment?.skyHorizonColor
        ? `linear-gradient(180deg, ${toHex(source.environment.skyTopColor)} 0%, ${toHex(source.environment.skyHorizonColor)} 100%)`
        : backgroundCss(prefs.background)

  return (
    <div data-viewport-preset={prefs.lighting.preset} data-view-mode={prefs.viewMode} data-testid="godot-scene-viewer">
      {built?.empty ? (
        <p role="status" data-testid="godot-scene-empty">
          This {engineLabel} 3D scene has no 3D geometry to preview (nodes, lights, or cameras only, or its mesh files could not be loaded).
        </p>
      ) : (
        <div className="gg-vp" style={{ background: envBgCss }}>
          <Viewport3dCanvas fov={prefs.fov} cameraPosition={[2.2, 1.8, 2.5]} active={!error && !built?.empty}>
            {built && (
              <SceneStage
                built={built}
                environment={source.environment}
                nodeHidden={hiddenNodes}
                prefs={prefs}
                sceneLightsOn={sceneLightsOn}
                collidersOn={collidersOn}
                resetTick={resetTick}
                onFirstFrame={onRendered}
                sync={sync}
              />
            )}
          </Viewport3dCanvas>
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
            {(stats.colliderCount ?? 0) > 0 ? (
              <button
                type="button"
                aria-pressed={collidersOn}
                data-testid="scene-colliders-toggle"
                className="gg-vp-btn"
                onClick={() => setCollidersOn((v) => !v)}
              >
                Colliders
              </button>
            ) : null}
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
          <SceneOutliner
            open={outlinerOpen}
            onClose={closeOutliner}
            toggleRef={outlinerToggleRef}
            testId="godot-scene-outliner"
            ariaLabel={`${engineLabel} scene tree outliner`}
            items={outlinerItems}
            hiddenNodes={hiddenNodes}
            onToggleVisible={(idx, vis) => setHiddenNodes((prev) => ({ ...prev, [idx]: !vis }))}
            selectedIdx={selectedNode}
            onSelect={(idx) => setSelectedNode((cur) => (cur === idx ? null : idx))}
            overlay
          />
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
