'use client'

/**
 * The read-only 3D preview of a Quake .map (docs/engines/quake.md §2.7, §2.8). The map is read in a
 * browser worker; this draws the result and rewrites its buffers for each toggle. The canvas draws
 * only when something changes. Every string from a file is rendered as React text.
 */
import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import * as THREE from 'three'

import { QUAKE_LIMITS } from '@/engine/quake/limits'
import { defaultView, type ViewerItem, type ViewerNoticeKind, type ViewerScene } from '@/engine/quake/viewerScene'
import type { PreviewSource } from '@/preview/types'
import { defaultViewport, type ViewportPrefs } from '@/preview/viewport'

import { GameIcon } from '../../app/GameIcon'
import { Tip } from '../../app/Tip'
import { fetchCapped } from './fetchCapped'
import { applyCeiling, applyView, buildLevel, framing, keyedPosition, MARKER_COLOURS, startsCut, type LevelView } from './level'
import { closeAll, loadTextures, type DecodedImage } from './loadTextures'
import { QUAKE_WORKER_DEADLINE_MS, runQuakeWorker } from './runQuakeWorker'

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>

interface Preview {
  /** Which source this came from. */
  key: string
  scene: ViewerScene
  images: Map<string, DecodedImage>
}

/** Where the ceiling cut starts: this far up the framed level, below the roof of a closed room. */
const CEILING_START = 0.75
const SLIDER_STEPS = 200

async function loadPreview(source: MapSource, key: string, signal: AbortSignal): Promise<Preview> {
  const bytes = await fetchCapped(source.url, QUAKE_LIMITS.mapBytes, signal)
  // Textures first: the worker divides the texture coordinates by their sizes.
  const images = await loadTextures(source.textures, { signal })
  try {
    const textureSizes = [...images].map(([name, image]) => ({ name, width: image.width, height: image.height }))
    const scene = await runQuakeWorker({ bytes, textureSizes, deadlineMs: QUAKE_WORKER_DEADLINE_MS }, { signal })
    return { key, scene, images }
  } catch (e) {
    closeAll(images)
    throw e
  }
}

interface Orbit {
  target: THREE.Vector3
  maxDistance: number
  update(): void
}

/** Plain functions: they change three.js objects. */
function placeCamera(camera: THREE.PerspectiveCamera, controls: Orbit | null, scene: ViewerScene, fov: number, aspect: number): void {
  const box = scene.framingBounds ?? { min: [-1, -1, -1], max: [1, 1, 1] }
  const view = framing(box, scene.bounds, fov, aspect)
  camera.fov = fov
  camera.near = view.near
  camera.far = view.far
  camera.position.fromArray(view.position)
  camera.updateProjectionMatrix()
  camera.lookAt(...view.target)
  if (!controls) return
  controls.target.fromArray(view.target)
  controls.maxDistance = view.far / 2
  controls.update()
}

function turnCamera(camera: THREE.Camera, controls: Orbit, key: string): boolean {
  const next = keyedPosition(camera.position.toArray(), controls.target.toArray(), key)
  if (!next) return false
  camera.position.fromArray(next)
  controls.update()
  return true
}

/** Test hooks on the canvas: a frame counter (data-frames) and where the camera is (data-camera). */
function stampCanvas(gl: THREE.WebGLRenderer, camera: THREE.Camera): void {
  const data = gl.domElement.dataset
  data.frames = String(Number(data.frames ?? '0') + 1)
  data.camera = camera.position.toArray().map((n) => n.toFixed(3)).join(',')
}

type KeyHandler = (key: string) => boolean

function LevelScene({ preview, view, ceiling, prefs, resetTick, keysRef, onFirstFrame }: { preview: Preview; view: LevelView; ceiling: number | null; prefs: ViewportPrefs; resetTick: number; keysRef: { current: KeyHandler | null }; onFirstFrame: () => void }) {
  const { camera, gl, size, invalidate } = useThree()
  const controls = useRef<Orbit | null>(null)
  const drawn = useRef(false)
  const applied = useRef(false)
  const aspect = useRef(1)
  const level = useMemo(() => buildLevel(preview.scene, preview.images), [preview])
  useEffect(() => () => level.dispose(), [level])

  useEffect(() => {
    aspect.current = size.width / Math.max(size.height, 1)
  }, [size])

  // On a new map, on Reset view and when the field of view changes; not on a resize.
  useEffect(() => {
    placeCamera(camera as THREE.PerspectiveCamera, controls.current, preview.scene, prefs.fov, aspect.current)
    invalidate()
  }, [camera, preview, prefs.fov, resetTick, invalidate])

  useEffect(() => {
    applyView(level, preview.scene, view)
    applied.current = true
    invalidate()
  }, [level, preview, view, invalidate])

  // Apart from the toggles: a slider drag moves the plane and rewrites nothing.
  useEffect(() => {
    applyCeiling(level, ceiling)
    invalidate()
  }, [level, ceiling, invalidate])

  useEffect(() => {
    keysRef.current = (key) => {
      if (!controls.current || !turnCamera(camera, controls.current, key)) return false
      invalidate()
      return true
    }
    return () => {
      keysRef.current = null
    }
  }, [keysRef, camera, invalidate])

  useFrame(() => {
    stampCanvas(gl, camera)
    // A frame before the view is applied would be empty, and is not "rendered".
    if (!drawn.current && applied.current) {
      drawn.current = true
      onFirstFrame()
    }
  })

  return (
    <>
      <primitive object={level.root} />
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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const NOTICES: Record<ViewerNoticeKind, (n: number) => string> = {
  'approximate-uv': (n) => `Texture alignment is approximate on ${plural(n, 'face')} in the Standard format.`,
  patches: (n) => `${plural(n, 'patch', 'patches')} not drawn.`,
  'brush-primitives': (n) => `${plural(n, 'brush primitive')} not drawn.`,
  'invalid-brushes': (n) => `${plural(n, 'invalid brush', 'invalid brushes')} not drawn.`,
  'partial-time': (n) => `Partial preview: reading the map took too long, so ${plural(n, 'brush', 'brushes')} are not drawn.`,
  'partial-work': (n) => `Partial preview: the map is too complex, so ${plural(n, 'brush', 'brushes')} are not drawn.`,
  'partial-vertices': (n) => `Partial preview: the map is too large, so ${plural(n, 'brush', 'brushes')} are not drawn.`,
  outliers: (n) => `${plural(n, 'brush lies', 'brushes lie')} far from the rest of the level, and may be outside the view.`,
  'markers-truncated': (n) => `Too many point entities: ${n} have no marker.`,
}

/** How many layers and groups hold this one, as far as it matters for indenting. */
function depthOf(item: ViewerItem, byEntity: ReadonlyMap<number, ViewerItem>): number {
  let depth = 0
  for (let parent = byEntity.get(item.parent); parent && depth < 8; parent = byEntity.get(parent.parent)) depth++
  return depth
}

function Check({ label, checked, onChange, testId }: { label: string; checked: boolean; onChange: (on: boolean) => void; testId: string }) {
  return (
    <label className="gg-vp-check">
      <input type="checkbox" data-testid={testId} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

function Layers({ scene, hidden, onToggle }: { scene: ViewerScene; hidden: Uint8Array; onToggle: (entity: number, shown: boolean) => void }) {
  const byEntity = useMemo(() => new Map(scene.items.map((item) => [item.entity, item])), [scene])
  if (scene.items.length === 0) return null
  const hiddenByAuthor = scene.items.some((item) => item.hidden)
  return (
    <fieldset data-testid="quake-layers" style={{ maxHeight: 220, overflow: 'auto' }}>
      <legend>Layers and groups</legend>
      {hiddenByAuthor && <p style={{ margin: '0 0 4px' }}>Some start hidden because the map file hides them.</p>}
      {scene.items.map((item) => (
        <div key={item.entity} style={{ paddingLeft: depthOf(item, byEntity) * 18, overflowWrap: 'anywhere' }}>
          <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" data-testid="quake-layer" data-entity={item.entity} checked={!hidden[item.entity]} onChange={(e) => onToggle(item.entity, e.target.checked)} />
            <span>
              {item.kind === 'layer' ? 'Layer' : 'Group'}: {item.name || '(no name)'}
              {item.hidden ? ' (hidden in the file)' : ''}
              {item.omitFromExport ? ' (omitted from export)' : ''}
            </span>
          </label>
        </div>
      ))}
      {scene.itemsTotal > scene.items.length && (
        <p style={{ margin: '4px 0 0' }}>
          Only the first {scene.items.length} of {scene.itemsTotal} layers and groups are listed.
        </p>
      )}
    </fieldset>
  )
}

function Notes({ source, scene }: { source: MapSource; scene: ViewerScene }) {
  const { counts, markers } = scene
  return (
    <div data-testid="quake-notices">
      <p style={{ margin: 0 }}>
        {counts.brushesDrawn} of {plural(counts.brushes, 'brush', 'brushes')} drawn, {plural(markers.total, 'point entity', 'point entities')}.
      </p>
      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
        {scene.notices.map((notice) => (
          <li key={notice.kind} data-notice={notice.kind}>
            {NOTICES[notice.kind](notice.count)}
          </li>
        ))}
        {source.wads.length > 0 && (
          <li data-notice="wads" style={{ overflowWrap: 'anywhere' }}>
            This map lists WAD files ({source.wads.join(', ')}). Textures inside WAD files are not shown yet.
          </li>
        )}
        {source.texturesIncomplete && <li data-notice="textures-incomplete">The search for textures stopped early, so some may be missing.</li>}
      </ul>
      {scene.missingTotal > 0 && (
        <details data-testid="quake-missing">
          <summary>{plural(scene.missingTotal, 'texture')} not shown (not found, too large or unreadable): drawn as a magenta and grey checker</summary>
          <ul style={{ maxHeight: 160, overflow: 'auto', overflowWrap: 'anywhere' }}>
            {scene.missingTextures.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
          {scene.missingTotal > scene.missingTextures.length && <p>Only the first {scene.missingTextures.length} are listed.</p>}
        </details>
      )}
    </div>
  )
}

function Loaded({ source, preview, prefs, onFirstFrame }: { source: MapSource; preview: Preview; prefs: ViewportPrefs; onFirstFrame: () => void }) {
  const { scene } = preview
  const low = scene.framingBounds?.min[1] ?? 0
  const high = scene.framingBounds?.max[1] ?? 0

  const [hidden, setHidden] = useState(() => defaultView(scene).hidden)
  const [highlight, setHighlight] = useState(false)
  const [showTools, setShowTools] = useState(false)
  const [showSky, setShowSky] = useState(true)
  const [showMarkers, setShowMarkers] = useState(true)
  const [cut, setCut] = useState(() => startsCut(scene))
  const [height, setHeight] = useState(() => low + (high - low) * CEILING_START)
  const [resetTick, setResetTick] = useState(0)
  const [contextLost, setContextLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const keysRef = useRef<KeyHandler | null>(null)

  const view = useMemo<LevelView>(() => ({ hidden, highlight, showTools, showSky, showMarkers }), [hidden, highlight, showTools, showSky, showMarkers])
  const ceiling = cut ? height : null

  /** Escape closes the panel and leaves focus on its button, as in the model viewer. */
  const onPanelKeyDown = (event: KeyboardEvent<HTMLDetailsElement>) => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return
    event.currentTarget.open = false
    event.currentTarget.querySelector('summary')?.focus()
  }

  const toggle = (entity: number, shown: boolean) =>
    setHidden((before) => {
      const next = before.slice()
      next[entity] = shown ? 0 : 1
      return next
    })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target === event.currentTarget && !event.ctrlKey && !event.metaKey && !event.altKey && keysRef.current?.(event.key)) event.preventDefault()
  }

  return (
    <div data-testid="quake-viewer">
      <div
        className="gg-vp"
        style={{ background: backgroundCss(prefs.background) }}
        tabIndex={0}
        role="group"
        aria-label="3D view of the map. Arrow keys turn the view, plus and minus zoom."
        onKeyDown={onKeyDown}
      >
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
            // No tone mapping: unlit textures show their own colours.
            flat
            camera={{ fov: prefs.fov, position: [10, 10, 10] }}
            gl={{ preserveDrawingBuffer: true, antialias: true, alpha: true }}
            onCreated={({ gl }) => {
              gl.localClippingEnabled = true
              gl.domElement.addEventListener('webglcontextlost', (e) => {
                e.preventDefault()
                setContextLost(true)
              })
            }}
          >
            <LevelScene preview={preview} view={view} ceiling={ceiling} prefs={prefs} resetTick={resetTick} keysRef={keysRef} onFirstFrame={onFirstFrame} />
          </Canvas>
        )}

        <div className="gg-vp-bar gg-vp-tools" role="group" aria-label="Viewport tools">
          <Tip label="Reset view: frame the whole level again" position="bottom">
            <button type="button" className="gg-vp-tool" data-testid="quake-reset-view" aria-label="Reset view" onClick={() => setResetTick((t) => t + 1)}>
              <GameIcon name="reset" size={24} />
            </button>
          </Tip>
        </div>

        <details className="gg-vp-panel" data-testid="quake-display" onKeyDown={onPanelKeyDown}>
          <summary title="What the map view shows">
            <GameIcon name="controls" size={28} />
            <span className="gg-sr">Map display settings</span>
          </summary>
          <div className="gg-vp-panel-body">
            <fieldset>
              <legend>Show</legend>
              <Check testId="quake-highlight" label="Highlight brush entities" checked={highlight} onChange={setHighlight} />
              <Check testId="quake-show-tools" label="Show trigger and tool brushes" checked={showTools} onChange={setShowTools} />
              <Check testId="quake-show-sky" label="Show sky" checked={showSky} onChange={setShowSky} />
              <Check testId="quake-show-markers" label="Show point entity markers" checked={showMarkers} onChange={setShowMarkers} />
            </fieldset>
          </div>
        </details>

        <div className="gg-vp-bar gg-vp-anim" role="group" aria-label="Ceiling cut">
          <Check testId="quake-ceiling-on" label="Cut the ceiling" checked={cut} onChange={setCut} />
          <input
            type="range"
            data-testid="quake-ceiling-height"
            aria-label="Ceiling height"
            min={low}
            max={high}
            step={Math.max(high - low, 0.001) / SLIDER_STEPS}
            value={height}
            disabled={!cut}
            aria-valuetext={`${Math.round((height - low) * 32)} units above the bottom`}
            onChange={(e) => setHeight(Number(e.target.value))}
          />
        </div>

        <p className="gg-vp-hint">Drag: rotate · Right-drag: pan · Scroll: zoom · Keys: arrows, + and −</p>
      </div>

      <ul data-testid="quake-legend" aria-label="Marker colours" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', listStyle: 'none', padding: 0, margin: '8px 0' }}>
        {MARKER_COLOURS.map(({ family, colour, label }) => (
          <li key={family} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <span aria-hidden="true" style={{ width: 12, height: 12, background: colour, border: '1px solid #555', transform: 'rotate(45deg)' }} />
            {label}
          </li>
        ))}
      </ul>
      <Layers scene={scene} hidden={hidden} onToggle={toggle} />
      <Notes source={source} scene={scene} />
    </div>
  )
}

/** `viewport` is the saved preference: the speeds, inversions, background and field of view are used. */
export function QuakeMapViewer({ source, onRendered, onEmpty, viewport }: { source: MapSource; onRendered: () => void; onEmpty?: () => void; viewport?: ViewportPrefs }) {
  const prefs = viewport ?? defaultViewport()
  // By content: a new object that says the same does not read the map again.
  const key = JSON.stringify(source)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    let images: Map<string, DecodedImage> | null = null
    loadPreview(JSON.parse(key) as MapSource, key, abort.signal)
      .then((loaded) => {
        if (abort.signal.aborted) return closeAll(loaded.images)
        images = loaded.images
        setPreview(loaded)
        if (loaded.scene.indices.length === 0 && loaded.scene.markers.entity.length === 0) onEmpty?.()
      })
      .catch((e: unknown) => {
        if (abort.signal.aborted) return
        console.warn('[preview] the map could not be previewed:', e instanceof Error ? `${e.name}: ${e.message}` : 'unknown')
        setFailedKey(key)
      })
    // The worker, the fetches and the decoded pictures all end here.
    return () => {
      abort.abort()
      if (images) closeAll(images)
    }
  }, [key, onEmpty])

  if (failedKey === key) return <p role="alert">Could not preview this file.</p>
  if (preview?.key !== key) {
    return (
      <p role="status" data-testid="quake-loading">
        Reading the map…
      </p>
    )
  }
  if (preview.scene.indices.length === 0 && preview.scene.markers.entity.length === 0) {
    return (
      <div data-testid="quake-viewer">
        <p role="status">This map has no brushes or point entities to preview.</p>
        <Notes source={source} scene={preview.scene} />
      </div>
    )
  }
  return <Loaded key={key} source={source} preview={preview} prefs={prefs} onFirstFrame={onRendered} />
}
