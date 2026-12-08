'use client'

/**
 * The read-only 3D preview of a Quake .map (docs/engines/quake.md §2.7, §2.8). The map is read in a
 * browser worker; this draws the result and rewrites its buffers for each toggle. The canvas draws
 * only when something changes: the fly camera (§4, useFly.ts) asks for frames while it moves. Every
 * string from a file is rendered as React text.
 */
import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import * as THREE from 'three'

import { QUAKE_LIMITS } from '@/engine/quake/limits'
import { pickFilter, type PickFilter } from '@/engine/quake/pick'
import { defaultView, type ViewerItem, type ViewerScene } from '@/engine/quake/viewerScene'
import type { PreviewSource } from '@/preview/types'
import { defaultViewport, type ViewportPrefs } from '@/preview/viewport'

import { GameIcon } from '../../app/GameIcon'
import { Tip } from '../../app/Tip'
import { notShown } from './entityList'
import { EntityPanel } from './EntityPanel'
import { fetchCapped } from './fetchCapped'
import { aheadOf, flyLens, toQuake, type FlyMode, type Pose } from './flyController'
import { ControlsList, FlyOverlay, FlySettingsPanel, ModeButtons } from './FlyUi'
import { applyCeiling, applyLook, applyPose, applyView, buildLevel, framing, keyedPosition, MARKER_COLOURS, startsCut, yawOfDirection, type LevelView, type Look, type RenderMode } from './level'
import { LevelFactsPanel } from './LevelFactsPanel'
import { loadMapScene, type LoadedScene } from './loadMapScene'
import { closeAll, type DecodedImage } from './loadTextures'
import { OverviewPanel } from './OverviewPanel'
import { Crosshair, ReadoutPanel } from './ReadoutUi'
import { TextureSheetPanel } from './TextureSheetPanel'
import { useFly, type Fly } from './useFly'
import { brightnessFilter, ViewModeControls } from './ViewModeControls'
import { PaletteBanner } from './WadNoteList'
import { VIEWER_NOTICES } from './viewerNotices'
import { mapWadNotes, paletteBanner, type WadNote } from './wadNotes'

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>

interface Preview extends LoadedScene {
  /** Which source this came from. */
  key: string
}

/** Where the ceiling cut starts: this far up the framed level, below the roof of a closed room. */
const CEILING_START = 0.75
const SLIDER_STEPS = 200

async function loadPreview(source: MapSource, key: string, signal: AbortSignal): Promise<Preview> {
  const bytes = await fetchCapped(source.url, QUAKE_LIMITS.mapBytes, signal)
  return { key, ...(await loadMapScene(source, bytes, { signal, baseUrl: window.location.href })) }
}

interface Orbit {
  target: THREE.Vector3
  maxDistance: number
  update(): void
}

/** Plain functions: they change three.js objects. */
function setLens(camera: THREE.PerspectiveCamera, fov: number, lens: { near: number; far: number }): void {
  camera.fov = fov
  camera.near = lens.near
  camera.far = lens.far
  camera.updateProjectionMatrix()
}

const orbitView = (scene: ViewerScene, fov: number, aspect: number) => framing(scene.framingBounds ?? { min: [-1, -1, -1], max: [1, 1, 1] }, scene.bounds, fov, aspect)

function aimOrbit(camera: THREE.PerspectiveCamera, controls: Orbit | null, target: [number, number, number], far: number): void {
  camera.lookAt(...target)
  if (!controls) return
  controls.target.fromArray(target)
  controls.maxDistance = far / 2
  controls.update()
}

function placeCamera(camera: THREE.PerspectiveCamera, controls: Orbit | null, scene: ViewerScene, fov: number, aspect: number): void {
  const view = orbitView(scene, fov, aspect)
  setLens(camera, fov, view)
  camera.position.fromArray(view.position)
  aimOrbit(camera, controls, view.target, view.far)
}

/** Back from flying: the same place and direction, orbiting a point straight ahead. */
function resumeOrbit(camera: THREE.PerspectiveCamera, controls: Orbit | null, scene: ViewerScene, fov: number, aspect: number, pose: Pose): void {
  const view = orbitView(scene, fov, aspect)
  setLens(camera, fov, view)
  // New controls have already turned the camera toward their first target: put the pose back.
  applyPose(camera, pose)
  aimOrbit(camera, controls, aheadOf(pose, scene.framingBounds), view.far)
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

interface CameraProps {
  preview: Preview
  prefs: ViewportPrefs
  resetTick: number
  keysRef: { current: KeyHandler | null }
  fly: Fly
}

/** Mounted in orbit mode only, so that nothing else moves the camera while it flies. */
function OrbitCamera({ preview, prefs, resetTick, keysRef, fly }: CameraProps) {
  const { camera, size, invalidate } = useThree()
  const controls = useRef<Orbit | null>(null)
  const placed = useRef<string | null>(null)
  const { controller } = fly

  // On coming here, on Reset view and when the field of view changes; not on a resize.
  useLayoutEffect(() => {
    const key = `${resetTick}|${prefs.fov}`
    if (placed.current === key) return
    const first = placed.current === null
    placed.current = key
    const view = camera as THREE.PerspectiveCamera
    const aspect = size.width / Math.max(size.height, 1)
    if (first && controller.hasFlown()) resumeOrbit(view, controls.current, preview.scene, prefs.fov, aspect, controller.pose())
    else placeCamera(view, controls.current, preview.scene, prefs.fov, aspect)
    invalidate()
  }, [camera, size, preview, prefs.fov, resetTick, controller, invalidate])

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

  return (
    <OrbitControls
      ref={controls as never}
      makeDefault
      enableDamping={false}
      rotateSpeed={prefs.orbitSpeed * (prefs.invertOrbit ? -1 : 1)}
      panSpeed={prefs.panSpeed * (prefs.invertPan ? -1 : 1)}
      zoomSpeed={prefs.zoomSpeed * (prefs.invertZoom ? -1 : 1)}
    />
  )
}

interface SceneProps extends CameraProps {
  view: LevelView
  look: Look
  ceiling: number | null
  mode: FlyMode
  onFirstFrame: () => void
}

function LevelScene({ view, look, ceiling, mode, onFirstFrame, ...cameraProps }: SceneProps) {
  const { preview, fly } = cameraProps
  const { camera, gl, invalidate } = useThree()
  const drawn = useRef(false)
  const applied = useRef(false)
  const wasMoving = useRef(false)
  const [direction] = useState(() => new THREE.Vector3())
  const level = useMemo(() => buildLevel(preview.scene, preview.images), [preview])
  useEffect(() => () => level.dispose(), [level])

  const { drawRef, controller, hooksRef, readoutRef } = fly
  useEffect(() => {
    drawRef.current = () => invalidate()
    invalidate()
    return () => {
      drawRef.current = null
    }
  }, [drawRef, invalidate])

  // The fly camera has its own near and far planes and field of view (§4.4).
  const flying = mode !== 'orbit'
  const flyFov = fly.settings.fov
  useEffect(() => {
    if (!flying) return
    setLens(camera as THREE.PerspectiveCamera, flyFov, flyLens(preview.scene.bounds))
    invalidate()
  }, [flying, flyFov, camera, preview, invalidate])

  useEffect(() => {
    applyView(level, preview.scene, view)
    applied.current = true
    invalidate()
  }, [level, preview, view, invalidate])

  // The view mode and the highlighted texture: materials only, no buffer is written.
  useEffect(() => {
    if (applyLook(level, preview.scene, look)) invalidate()
  }, [level, preview, look, invalidate])

  // Apart from the toggles: a slider drag moves the plane and rewrites nothing.
  useEffect(() => {
    applyCeiling(level, ceiling)
    invalidate()
  }, [level, ceiling, invalidate])

  useFrame(() => {
    let moving = false
    if (controller.mode() !== 'orbit') {
      moving = controller.frame()
      applyPose(camera, controller.pose())
      // Another frame only while something moves: a still camera draws nothing.
      if (moving) invalidate()
    }
    stampCanvas(gl, camera)
    // What is under the crosshair follows the frames: a still view draws none, and picks nothing.
    if (controller.mode() === 'orbit') readoutRef.current?.clear()
    else readoutRef.current?.frame()
    hooksRef.current?.sample(toQuake(camera.position.toArray(), preview.scene.origin), yawOfDirection(camera.getWorldDirection(direction)))
    if (wasMoving.current && !moving) hooksRef.current?.flush()
    wasMoving.current = moving
    // A frame before the view is applied would be empty, and is not "rendered".
    if (!drawn.current && applied.current) {
      drawn.current = true
      onFirstFrame()
    }
  })

  return (
    <>
      <primitive object={level.root} />
      {mode === 'orbit' && <OrbitCamera {...cameraProps} />}
    </>
  )
}

const backgroundCss = (b: ViewportPrefs['background']) => (b.mode === 'solid' ? b.color : `linear-gradient(180deg, ${b.color}, ${b.color2})`)

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** How many layers and groups hold this one, as far as it matters for indenting. */
function depthOf(item: ViewerItem, byEntity: ReadonlyMap<number, ViewerItem>): number {
  let depth = 0
  for (let parent = byEntity.get(item.parent); parent && depth < 8; parent = byEntity.get(parent.parent)) depth++
  return depth
}

function Check({ label, tip, checked, onChange, testId }: { label: string; tip: string; checked: boolean; onChange: (on: boolean) => void; testId: string }) {
  return (
    <label className="gg-vp-check" title={tip}>
      <input type="checkbox" data-testid={testId} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

function Layers({ scene, hidden, onToggle }: { scene: ViewerScene; hidden: Uint8Array; onToggle: (entity: number, shown: boolean) => void }) {
  const byEntity = useMemo(() => new Map(scene.items.map((item) => [item.entity, item])), [scene])
  if (scene.items.length === 0) {
    return (
      <p data-testid="quake-layers" style={{ margin: '4px 0' }}>
        This map has no layers or groups.
      </p>
    )
  }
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

export type QuakeInspectorTab = 'entities' | 'layers' | 'textures' | 'facts'

const INSPECTOR_TABS: readonly { id: QuakeInspectorTab; label: string; testId: string }[] = [
  { id: 'entities', label: 'Entities', testId: 'quake-tab-entities' },
  { id: 'layers', label: 'Layers', testId: 'quake-tab-layers' },
  { id: 'textures', label: 'Textures', testId: 'quake-tab-textures' },
  { id: 'facts', label: 'About this level', testId: 'quake-tab-facts' },
]

const tabListStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
  borderBottom: '1px solid #8886',
  paddingBottom: 6,
  marginBottom: 8,
}
const tabBaseStyle: CSSProperties = {
  padding: '4px 10px',
  borderRadius: 4,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: '#8886',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 'inherit',
  fontWeight: 400,
}
const tabActiveStyle: CSSProperties = {
  ...tabBaseStyle,
  borderColor: '#1c7ed6',
  background: 'rgba(28, 126, 214, 0.16)',
  fontWeight: 700,
  textDecoration: 'underline',
  textUnderlineOffset: 4,
}

export interface QuakeInspectorTabsProps {
  scene: ViewerScene
  images: ReadonlyMap<string, DecodedImage>
  fileName: string
  origins?: ReadonlyMap<string, string>
  wadNotes: readonly WadNote[]
  hidden: Uint8Array
  onToggleLayer: (entity: number, shown: boolean) => void
  selectedTexture: number | null
  onSelectTexture: (index: number | null) => void
  showTools: boolean
  showSky: boolean
  filter: PickFilter
  onGoTo: (row: number) => void
}

/**
 * Tabbed bottom inspector strip: keeps Entities, Layers, Textures and About this level organized
 * behind accessible tabs. Holds its own tab state so switching tabs never re-renders the WebGL
 * canvas or triggers redraws.
 */
export function QuakeInspectorTabs({
  scene,
  images,
  fileName,
  origins,
  wadNotes,
  hidden,
  onToggleLayer,
  selectedTexture,
  onSelectTexture,
  showTools,
  showSky,
  filter,
  onGoTo,
}: QuakeInspectorTabsProps) {
  const [activeTab, setActiveTab] = useState<QuakeInspectorTab>('entities')
  const tabsId = useId()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const texturesTabRef = useRef<HTMLButtonElement | null>(null)

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    let next: number | null = null
    if (event.key === 'ArrowRight') next = (index + 1) % INSPECTOR_TABS.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + INSPECTOR_TABS.length) % INSPECTOR_TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = INSPECTOR_TABS.length - 1
    if (next === null) return
    event.preventDefault()
    setActiveTab(INSPECTOR_TABS[next]!.id)
    tabRefs.current[next]?.focus()
  }

  return (
    <div data-testid="quake-inspector-tabs" style={{ marginTop: 8 }}>
      <div role="tablist" aria-label="Map inspector" style={tabListStyle}>
        {INSPECTOR_TABS.map((tab, index) => {
          const selected = activeTab === tab.id
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[index] = el
                if (tab.id === 'textures') texturesTabRef.current = el
              }}
              type="button"
              role="tab"
              id={`${tabsId}-tab-${tab.id}`}
              data-testid={tab.testId}
              aria-selected={selected}
              aria-controls={`${tabsId}-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              style={selected ? tabActiveStyle : tabBaseStyle}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => onTabKeyDown(e, index)}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {/* TextureSheetPanel keeps quake-texture-chosen always mounted and unmounts the tile grid when inactive. */}
      <TextureSheetPanel
        scene={scene}
        images={images}
        selected={selectedTexture}
        onSelect={onSelectTexture}
        showTools={showTools}
        showSky={showSky}
        origins={origins}
        wadNotes={wadNotes}
        active={activeTab === 'textures'}
        panelId={`${tabsId}-panel-textures`}
        tabId={`${tabsId}-tab-textures`}
        clearFocusRef={texturesTabRef}
      />

      <div id={`${tabsId}-panel-entities`} role="tabpanel" aria-labelledby={`${tabsId}-tab-entities`} hidden={activeTab !== 'entities'}>
        <EntityPanel table={scene.entities} notShown={(row) => notShown(scene, row, filter)} onGoTo={onGoTo} />
      </div>

      <div id={`${tabsId}-panel-layers`} role="tabpanel" aria-labelledby={`${tabsId}-tab-layers`} hidden={activeTab !== 'layers'}>
        <Layers scene={scene} hidden={hidden} onToggle={onToggleLayer} />
      </div>

      <LevelFactsPanel
        scene={scene}
        images={images}
        fileName={fileName}
        active={activeTab === 'facts'}
        panelId={`${tabsId}-panel-facts`}
        tabId={`${tabsId}-tab-facts`}
      />
    </div>
  )
}

function Notes({ source, scene, wadNotes }: { source: MapSource; scene: ViewerScene; wadNotes: readonly WadNote[] }) {
  const { counts, markers } = scene
  return (
    <div data-testid="quake-notices">
      <p style={{ margin: 0 }}>
        {counts.brushesDrawn} of {plural(counts.brushes, 'brush', 'brushes')} drawn, {plural(markers.total, 'point entity', 'point entities')}.
      </p>
      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
        {scene.notices.map((notice) => (
          <li key={notice.kind} data-notice={notice.kind}>
            {VIEWER_NOTICES[notice.kind](notice.count)}
          </li>
        ))}
        {wadNotes.map((note, i) => (
          <li key={i} data-notice={note.key} style={{ overflowWrap: 'anywhere' }}>
            {note.text}
          </li>
        ))}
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
  const unmountingRef = useRef(false)
  const rendererCleanupRef = useRef<(() => void) | null>(null)
  const [renderMode, setRenderMode] = useState<RenderMode>('textured')
  const [brightness, setBrightness] = useState(1)
  const [highlightTexture, setHighlightTexture] = useState<number | null>(null)
  const look = useMemo<Look>(() => ({ mode: renderMode, highlight: highlightTexture }), [renderMode, highlightTexture])
  const keysRef = useRef<KeyHandler | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const controlsId = useId()
  // What the crosshair and "Go to" can see: what is drawn. Made when a toggle changes, not per pick.
  const filter = useMemo(() => pickFilter(scene, { hidden, showTools, showSky, showMarkers }), [scene, hidden, showTools, showSky, showMarkers])
  const filterRef = useRef<PickFilter>(filter)
  // A layout effect: in place before the frame that shows the change is drawn.
  useLayoutEffect(() => {
    filterRef.current = filter
  }, [filter])
  const fly = useFly(scene, prefs, rootRef, viewportRef, filterRef)
  const { controller, mode } = fly
  const spawns = scene.spawns.length

  const showCanvas = !contextLost
  useEffect(() => {
    if (!showCanvas) return
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
      rendererCleanupRef.current?.()
      rendererCleanupRef.current = null
    }
  }, [showCanvas, canvasKey])

  const wadNotes = useMemo(() => mapWadNotes(source, preview.wad), [source, preview])
  const banner = preview.wad ? paletteBanner(preview.wad.palette, source.paletteUnsearched === true, 'map', preview.wad.textures.some((t) => t.colours === 'placeholder'), source) : null
  const view = useMemo<LevelView>(() => ({ hidden, highlight, showTools, showSky, showMarkers }), [hidden, highlight, showTools, showSky, showMarkers])
  // The cut is the orbit view's: flying, it would take the roof off the room you are in. The setting is kept.
  const ceiling = cut && mode === 'orbit' ? height : null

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

  /** The orbit view's keys. The fly camera's, and Enter and Escape, are read by useFly. */
  const onKeyDown = (event: KeyboardEvent) => {
    if (controller.mode() !== 'orbit' || event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return
    if (keysRef.current?.(event.key)) event.preventDefault()
  }

  return (
    <div data-testid="quake-viewer" ref={rootRef}>
      <PaletteBanner message={banner} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
        <div
          ref={viewportRef}
          className="gg-vp"
          style={{ background: backgroundCss(prefs.background), flex: '999 1 460px', minWidth: 0 }}
          tabIndex={0}
          role="group"
          aria-label={contextLost ? '3D view of the map, paused.' : mode === 'orbit' ? '3D view of the map. Arrow keys turn the view, plus and minus zoom, Enter flies.' : '3D view of the map, fly camera.'}
          aria-describedby={controlsId}
          onKeyDown={onKeyDown}
        >
          {contextLost ? (
            <div role="alert" style={{ color: 'white', padding: '72px 16px 16px' }}>
              Preview paused: the graphics context was lost.{' '}
              <button
                type="button"
                onClick={() => {
                  controller.setSuspended(false)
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
              // Scrolling the page is no change of the picture. Measured with the scroll, the canvas's
              // place counts as its size, and the whole map is drawn again. Nothing here uses it.
              resize={{ scroll: false, debounce: { scroll: 50, resize: 0 } }}
              // On the canvas's own element: the brightness changes no pixel of the render, and draws nothing.
              style={{ filter: brightnessFilter(brightness) }}
              // No tone mapping: unlit textures show their own colours.
              flat
              camera={{ fov: prefs.fov, position: [10, 10, 10] }}
              gl={{ preserveDrawingBuffer: true, antialias: true, alpha: true }}
              onCreated={({ gl, scene: r3fScene }) => {
                unmountingRef.current = false
                rendererCleanupRef.current?.()
                gl.localClippingEnabled = true
                const onContextLost = (e: Event) => {
                  if (unmountingRef.current) return
                  e.preventDefault()
                  controller.setSuspended(true)
                  setContextLost(true)
                }
                gl.domElement.addEventListener('webglcontextlost', onContextLost)
                rendererCleanupRef.current = () => {
                  gl.domElement.removeEventListener('webglcontextlost', onContextLost)
                  const env = r3fScene.environment
                  if (env) {
                    r3fScene.environment = null
                    env.dispose()
                  }
                  if (r3fScene.background instanceof THREE.Texture) {
                    const bg = r3fScene.background
                    r3fScene.background = null
                    if (bg !== env) bg.dispose()
                  }
                  if (r3fScene.overrideMaterial) {
                    const mat = r3fScene.overrideMaterial
                    r3fScene.overrideMaterial = null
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
              <LevelScene preview={preview} view={view} look={look} ceiling={ceiling} mode={mode} fly={fly} prefs={prefs} resetTick={resetTick} keysRef={keysRef} onFirstFrame={onFirstFrame} />
            </Canvas>
          )}

          <div className="gg-vp-bar gg-vp-tools" role="group" aria-label="Viewport tools">
            <ModeButtons fly={fly} spawns={spawns} />
            {mode === 'orbit' && (
              <Tip label="Reset view: frame the whole level again" position="bottom">
                <button type="button" className="gg-vp-tool" data-testid="quake-reset-view" aria-label="Reset view" onClick={() => setResetTick((t) => t + 1)}>
                  <GameIcon name="reset" size={24} />
                </button>
              </Tip>
            )}
          </div>

          <details className="gg-vp-panel" data-testid="quake-display" onKeyDown={onPanelKeyDown}>
            <summary title="What the map view shows">
              <GameIcon name="controls" size={28} />
              <span className="gg-sr">Map display settings</span>
            </summary>
            <div className="gg-vp-panel-body">
              <fieldset>
                <legend>Show</legend>
                <Check testId="quake-highlight" tip="Tint every brush that belongs to an entity" label="Highlight brush entities" checked={highlight} onChange={setHighlight} />
                <Check testId="quake-show-tools" tip="Brushes that a game never draws, such as triggers and clip" label="Show trigger and tool brushes" checked={showTools} onChange={setShowTools} />
                <Check testId="quake-show-sky" tip="Sky brushes in a flat colour. Hide them to see in" label="Show sky" checked={showSky} onChange={setShowSky} />
                <Check testId="quake-show-markers" tip="A coloured mark at each point entity" label="Show point entity markers" checked={showMarkers} onChange={setShowMarkers} />
              </fieldset>
              <ViewModeControls mode={renderMode} onMode={setRenderMode} brightness={brightness} onBrightness={setBrightness} />
            </div>
          </details>

          {mode === 'orbit' && (
            <div className="gg-vp-bar gg-vp-anim" role="group" aria-label="Ceiling cut">
              <Check testId="quake-ceiling-on" tip="Hide what is above the cut, to see inside" label="Cut the ceiling" checked={cut} onChange={setCut} />
              <input
                type="range"
                data-testid="quake-ceiling-height"
                title="How high the ceiling is cut"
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
          )}

          {!contextLost && <FlyOverlay mode={mode} refused={fly.refused} />}
          {!contextLost && mode !== 'orbit' && <Crosshair table={scene.entities} under={fly.under} />}
        </div>

        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          {/* First: the readout appears when flying starts, and must not push the plan out from under the pointer. */}
          <OverviewPanel scene={scene} filter={filter} fly={fly} />
          {mode !== 'orbit' && !contextLost && <ReadoutPanel table={scene.entities} fly={fly} />}
          <ControlsList id={controlsId} fly={fly} spawns={spawns} />
          <FlySettingsPanel fly={fly} />
        </div>
      </div>
      <p className="gg-sr" role="status" data-testid="quake-camera-status">
        {/* A new node for each announcement, so that the same words twice are spoken twice. */}
        <span key={fly.said.count}>{fly.said.text}</span>
      </p>

      <ul data-testid="quake-legend" aria-label="Marker colours" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', listStyle: 'none', padding: 0, margin: '8px 0' }}>
        {MARKER_COLOURS.map(({ family, colour, label }) => (
          <li key={family} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <span aria-hidden="true" style={{ width: 12, height: 12, background: colour, border: '1px solid #555', transform: 'rotate(45deg)' }} />
            {label}
          </li>
        ))}
      </ul>
      <Notes source={source} scene={scene} wadNotes={wadNotes} />
      <QuakeInspectorTabs
        scene={scene}
        images={preview.images}
        fileName={source.name}
        origins={preview.origins}
        wadNotes={wadNotes}
        hidden={hidden}
        onToggleLayer={toggle}
        selectedTexture={highlightTexture}
        onSelectTexture={setHighlightTexture}
        showTools={showTools}
        showSky={showSky}
        filter={filter}
        onGoTo={fly.goTo}
      />
    </div>
  )
}

/** `viewport` is the saved preference: the speeds, inversions, background, field of view and fly camera are used. */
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
    // The worker (with its fetches of WADs), the other fetches and the decoded pictures all end here.
    return () => {
      abort.abort()
      if (images) closeAll(images)
    }
  }, [key, onEmpty])

  if (failedKey === key) return <p role="alert">Could not preview this file. The Analysis section may say why.</p>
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
        <Notes source={source} scene={preview.scene} wadNotes={mapWadNotes(source, preview.wad)} />
      </div>
    )
  }
  return <Loaded key={key} source={source} preview={preview} prefs={prefs} onFirstFrame={onRendered} />
}
