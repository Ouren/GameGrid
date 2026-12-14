'use client'

import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

import { fromRelativeCamera, toRelativeCamera, type CameraState, type SyncBus } from '@/preview/sync'
import type { ModelSource } from '@/preview/types'
import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import { defaultViewport, type ToneMappingName, type ViewportPrefs } from '@/preview/viewport'

import { pickClip, readChoice, saveChoice } from './clipChoice'
import { isStaticClip } from './animationFit'
import type { ClipInfo } from './ClipControls'
import { loadClipFile } from './loadClipFiles'
import type { ClipMatchesResult } from '@/preview/clipMatches'
import { Lighting } from './Lighting'
import { disposeObject, fitCamera, loadModel, type Loaded } from './loadModel'
import { buildHumanScaleRef, disposeDiagnosticGroup, formatBoundsDimensions, formatMeshStats, hasSkinnedMesh, inspectMeshStats } from './meshDiagnostics'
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

/** The local transform of every object now, so a model can be put back to what the file says after a clip. */
/** The name a clip of another file shows: the file's, or "file: clip" when the file holds several. */
function extraName(e: { label: string; many: boolean; names: Record<string, string> }, c: THREE.AnimationClip): string {
  return e.many ? `${e.label}: ${e.names[c.name] ?? c.name}` : e.label
}

function snapshotPose(root: THREE.Object3D): () => void {
  const saved: { o: THREE.Object3D; p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }[] = []
  root.traverse((o) => saved.push({ o, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() }))
  return () => {
    for (const { o, p, q, s } of saved) {
      o.position.copy(p)
      o.quaternion.copy(q)
      o.scale.copy(s)
    }
    root.updateMatrixWorld(true)
  }
}

interface ModelPlayback {
  /** The model's own clips, then those of other files. */
  clips: THREE.AnimationClip[]
  clip: number
  playing: boolean
  loop: boolean
  speed: number
  /** A request to jump to a time; `n` makes the same time asked twice count twice. */
  seek: { t: number; n: number } | null
  /** Written every frame with where the clip is, for the time slider. */
  setTime: (seconds: number) => void
  /** A clip that does not loop reached its end. */
  onEnded: () => void
}

interface ModelDiagnostics {
  showScaleRef: boolean
  showBones: boolean
  turntable: boolean
}

function Model({ loaded, playback, prefs, diagnostics, resetTick, onFirstFrame, sync }: { loaded: Loaded; playback: ModelPlayback; prefs: ViewportPrefs; diagnostics: ModelDiagnostics; resetTick: number; onFirstFrame: () => void; sync?: SyncBus<CameraState> }) {
  const { clips, clip, playing, loop, speed, seek, setTime, onEnded } = playback
  const current = clips[clip]
  const { camera, gl, scene, clock, invalidate } = useThree()
  const settle = useRef(0)
  const visible = useRef(true)
  const controls = useRef<Orbit | null>(null)
  const mixer = useRef<THREE.AnimationMixer | null>(null)
  const action = useRef<THREE.AnimationAction | null>(null)
  const drawn = useRef(false)
  const turntableGroup = useRef<THREE.Group | null>(null)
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
    action.current = null
    setTime(0)
    if (!current) return
    const restore = snapshotPose(loaded.content) // the model as the file has it, before this clip moves it
    const m = new THREE.AnimationMixer(loaded.content)
    const a = m.clipAction(current)
    a.clampWhenFinished = true // a clip that does not loop stays on its last frame
    a.play()
    mixer.current = m
    action.current = a
    return () => {
      m.stopAllAction()
      m.uncacheRoot(loaded.content)
      restore()
    }
  }, [loaded, current, setTime])

  // Loop and speed: they change how the clip goes on, not what is on screen now.
  useEffect(() => {
    action.current?.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity)
    if (mixer.current) mixer.current.timeScale = speed
  }, [loaded, clip, loop, speed])

  // Playing again after a clip that did not loop has ended starts it from the beginning.
  useEffect(() => {
    if (playing && action.current?.paused) action.current.reset().play()
  }, [playing, loaded, clip])

  // The time slider: jump there and show that pose, also while paused.
  useEffect(() => {
    const a = action.current
    if (!seek || !a) return
    a.paused = false
    a.time = Math.min(Math.max(seek.t, 0), a.getClip().duration)
    mixer.current?.update(0)
    setTime(a.time)
    settle.current = SETTLE_FRAMES
    invalidate()
  }, [seek, setTime, invalidate])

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

  useEffect(() => {
    if (!diagnostics.showScaleRef) return
    loaded.scene.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(loaded.scene)
    if (box.isEmpty()) return
    const refGroup = buildHumanScaleRef(box)
    const boxHelper = new THREE.Box3Helper(box, new THREE.Color('#74c0fc'))
    scene.add(refGroup)
    scene.add(boxHelper)
    redraw()
    return () => {
      scene.remove(refGroup)
      scene.remove(boxHelper)
      disposeDiagnosticGroup(refGroup)
      boxHelper.dispose()
      redraw()
    }
  }, [diagnostics.showScaleRef, loaded, scene, redraw])

  useEffect(() => {
    if (!diagnostics.showBones || !hasSkinnedMesh(loaded.scene)) return
    const helper = new THREE.SkeletonHelper(loaded.scene)
    scene.add(helper)
    redraw()
    return () => {
      scene.remove(helper)
      helper.dispose()
      redraw()
    }
  }, [diagnostics.showBones, loaded, scene, redraw])

  useEffect(() => {
    if (diagnostics.turntable) return
    if (turntableGroup.current) turntableGroup.current.rotation.y = 0
    redraw()
  }, [diagnostics.turntable, loaded, redraw])

  useEffect(() => {
    if (resetTick > 0 && turntableGroup.current) turntableGroup.current.rotation.y = 0
  }, [loaded, resetTick])

  useFrame((_, dt) => {
    stampCanvas(gl, null)
    stampCamera(gl, camera, loaded.radius)
    if (diagnostics.turntable && visible.current && turntableGroup.current) {
      turntableGroup.current.rotation.y += Math.min(dt, 0.1) * 0.6
    }
    if (playing) mixer.current?.update(dt)
    const a = action.current
    if (a) {
      setTime(a.time)
      if (playing && !loop && a.paused) onEnded()
    }
    if (!drawn.current) {
      drawn.current = true
      onFirstFrame()
    }
    // The only places that ask for a further frame: a change still settling, or turntable/clip active in view.
    const animating = visible.current && (diagnostics.turntable || (playing && mixer.current !== null))
    if (settle.current > 0) settle.current--
    if (settle.current > 0 || animating) invalidate()
  })

  return (
    <>
      <group ref={turntableGroup}>
        <primitive object={loaded.scene} />
      </group>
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
  const [loop, setLoop] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [seek, setSeek] = useState<{ t: number; n: number } | null>(null)
  const time = useRef(0)
  // Clips from other files that fit this model (src/preview/clipMatches.ts), and the ones loaded for the used matches.
  const modelId = source.kind === 'mesh' ? source.fileRecordId : null
  const [library, setLibrary] = useState<ClipMatchesResult | null>(null)
  const [libTick, setLibTick] = useState(0)
  const [extras, setExtras] = useState<{ label: string; many: boolean; names: Record<string, string>; clips: THREE.AnimationClip[] }[]>([])
  const [failedFiles, setFailedFiles] = useState<string[]>([])
  const loadedExtras = useRef(new Map<string, THREE.AnimationClip[] | null>())
  const touched = useRef(false)
  const fileKey = source.kind === 'mesh' ? source.glbUrl : source.url
  const [contextLost, setContextLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const [resetTick, setResetTick] = useState(0)
  const [showScaleRef, setShowScaleRef] = useState(false)
  const [showBones, setShowBones] = useState(false)
  const [turntable, setTurntable] = useState(false)
  const [showStats, setShowStats] = useState(false)
  const unmountingRef = useRef(false)
  const hasSkinned = useMemo(() => (loaded ? hasSkinnedMesh(loaded.content) : false), [loaded])
  const boundsLabel = useMemo(
    () => (loaded && showScaleRef ? formatBoundsDimensions(new THREE.Box3().setFromObject(loaded.scene)) : ''),
    [loaded, showScaleRef],
  )
  const statsLabel = useMemo(
    () => (loaded && showStats ? formatMeshStats(inspectMeshStats(loaded.content)) : ''),
    [loaded, showStats],
  )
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
    let model: Loaded | null = null
    loadModel(source, abort.signal)
      .then((m) => {
        if (abort.signal.aborted) return disposeObject(m.scene)
        model = m
        loadedExtras.current = new Map()
        touched.current = false
        setLibrary(null)
        setExtras([])
        setLoaded(m)
        // What the user chose for this file earlier in the session. A one-pose first clip would replace the
        // rest pose (and can tip the model over), so a file opens at rest when that is the clip it opens on.
        const choice = readChoice(fileKey)
        const first = pickClip(m.clips.map((c) => c.name), choice)
        setClip(first)
        setLoop(choice?.loop ?? true)
        setSpeed(choice?.speed ?? 1)
        setPlaying(!m.staticClips[first])
        setSeek(null)
        if (m.empty) onEmpty?.()
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Could not preview this file.')
      })
    return () => {
      abort.abort()
      if (model) disposeObject(model.scene)
    }
  }, [source, fileKey, onEmpty])

  const showCanvas = !loaded?.empty && !error && !contextLost
  useEffect(() => {
    if (!showCanvas) return
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
      rendererCleanupRef.current?.()
      rendererCleanupRef.current = null
    }
  }, [showCanvas, canvasKey])

  useEffect(() => {
    if (!loaded || modelId === null) return
    const abort = new AbortController()
    fetch(`/files/${modelId}/clip-matches`, { signal: abort.signal })
      .then((r) => (r.ok ? (r.json() as Promise<ClipMatchesResult | null>) : null))
      .then((r) => {
        if (!abort.signal.aborted) setLibrary(r)
      })
      .catch(() => undefined) // no suggestions is not an error worth showing
    return () => abort.abort()
  }, [loaded, modelId, libTick])

  useEffect(() => {
    if (!loaded || !library) return
    const abort = new AbortController()
    void (async () => {
      const out: { label: string; many: boolean; names: Record<string, string>; clips: THREE.AnimationClip[] }[] = []
      const bad: string[] = []
      for (const m of library.matches.filter((x) => x.used)) {
        let clips = loadedExtras.current.get(m.fileId)
        if (clips === undefined) {
          clips = (await loadClipFile(m.fileId, m.url, loaded.content, abort.signal))?.clips ?? null
          if (abort.signal.aborted) return
          loadedExtras.current.set(m.fileId, clips)
        }
        if (clips && clips.length > 0) out.push({ label: m.label, many: m.clips.length > 1, names: m.godotNames, clips })
        else bad.push(m.fileId)
      }
      setExtras(out)
      setFailedFiles(bad)
      // A clip of another file the user had chosen earlier comes back once its file has loaded.
      const wanted = readChoice(fileKey)?.clip
      const names = [...loaded.clips.map((c) => c.name), ...out.flatMap((e) => e.clips.map((c) => extraName(e, c)))]
      const at = wanted ? names.indexOf(wanted) : -1
      if (!touched.current && at >= loaded.clips.length) {
        setClip(at)
        setPlaying(true)
      }
    })()
    return () => abort.abort()
  }, [loaded, library, fileKey])

  const clipObjects = useMemo(() => [...(loaded?.clips ?? []), ...extras.flatMap((e) => e.clips)], [loaded, extras])
  const clipInfos = useMemo<ClipInfo[]>(
    () => [
      ...(loaded?.clips ?? []).map((c, i) => ({ name: library?.ownNames[c.name] ?? c.name, duration: c.duration, isStatic: loaded?.staticClips[i] ?? false })),
      ...extras.flatMap((e) => e.clips.map((c) => ({ name: extraName(e, c), duration: c.duration, isStatic: isStaticClip(c), group: 'From other files' }))),
    ],
    [loaded, extras, library],
  )
  /** The clip in use: a clip of another file that was switched off leaves the list, and this falls back. */
  const activeClip = Math.min(clip, Math.max(0, clipInfos.length - 1))

  // Kept for this file while the app is open: the clip (by name), loop and speed.
  useEffect(() => {
    // The model's own clips are kept by the name in the file (the list may show Godot's name); others by their shown name.
    const own = loaded?.clips[activeClip]
    const name = own ? own.name : clipInfos[activeClip]?.name
    if (name) saveChoice(fileKey, { clip: name, loop, speed })
  }, [fileKey, loaded, clipInfos, activeClip, loop, speed])

  const post = async (bodies: object[]) => {
    for (const body of bodies) await fetch(`/files/${modelId}/clip-matches`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined)
    setLibTick((t) => t + 1)
  }
  const libraryView = library
    ? {
        autoUse: library.autoUse,
        canSave: library.projectId !== null,
        matches: library.matches.map((m) => ({ fileId: m.fileId, label: m.label, relPath: m.relPath, kind: m.kind, used: m.used, clipCount: m.clips.length, failed: failedFiles.includes(m.fileId) })),
        missing: library.missing.map((m) => ({ name: m.name, relPath: m.relPath })),
        onChoose: (fileId: string, state: 'use' | 'reject') => void post([{ clipFileId: fileId, state }]),
        onUseAll: () => void post(library.matches.filter((m) => !m.used).map((m) => ({ clipFileId: m.fileId, state: 'use' }))),
        onAutoUse: (on: boolean) => void post([{ autoUse: on }]),
      }
    : undefined

  /** Picking a one-pose clip shows that pose and waits; any other clip plays. */
  const pickClipAt = (index: number) => {
    const still = clipInfos[index]?.isStatic ?? false
    touched.current = true
    setClip(index)
    setPlaying(!still)
    if (still) setSeek((s) => ({ t: 0, n: (s?.n ?? 0) + 1 }))
  }
  const playback: ModelPlayback = { clips: clipObjects, clip: activeClip, playing, loop, speed, seek, setTime: (t) => { time.current = t }, onEnded: () => setPlaying(false) }

  if (loaded?.empty) return <p role="status">This file has no geometry to preview (for example a skeleton or animation only).</p>
  if (error) return <p role="alert">{error}</p>
  return (
    <div data-viewport-preset={prefs.lighting.preset} data-view-mode={prefs.viewMode}>
      <div className="gg-vp" style={{ background: backgroundCss(prefs.background) }}>
        {contextLost ? (
          <div role="alert" style={{ color: 'white', padding: '72px 16px 16px' }}>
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
            {loaded && <Model loaded={loaded} playback={playback} prefs={prefs} diagnostics={{ showScaleRef, showBones, turntable }} resetTick={resetTick} onFirstFrame={onRendered} sync={sync} />}
          </Canvas>
        )}
        <ViewportControls
          prefs={prefs}
          onChange={change}
          onResetView={() => setResetTick((t) => t + 1)}
          animation={
            loaded
              ? {
                  clips: clipInfos,
                  clip: activeClip,
                  library: libraryView,
                  playing,
                  loop,
                  speed,
                  time,
                  onClip: pickClipAt,
                  onPlaying: setPlaying,
                  onLoop: setLoop,
                  onSpeed: setSpeed,
                  onSeek: (t) => setSeek((s) => ({ t, n: (s?.n ?? 0) + 1 })),
                }
              : undefined
          }
        />
        {loaded && !loaded.empty && !error && !contextLost && (
          <div
            data-vp-overlay=""
            data-testid="mesh-diagnostics-bar"
            style={{
              position: 'absolute',
              left: 10,
              bottom: 10,
              zIndex: 5,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: 'rgba(18, 20, 24, 0.78)',
              color: '#f1f3f5',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              borderRadius: 6,
              padding: '4px 8px',
              fontSize: 12,
            }}
          >
            <button
              type="button"
              aria-pressed={showScaleRef}
              data-testid="toggle-scale-ref"
              onClick={() => setShowScaleRef((v) => !v)}
              style={{
                background: showScaleRef ? '#228be6' : 'transparent',
                color: '#f1f3f5',
                border: '1px solid rgba(255, 255, 255, 0.2)',
                borderRadius: 4,
                padding: '2px 8px',
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              Scale 1.8m
            </button>
            <button
              type="button"
              aria-pressed={turntable}
              data-testid="toggle-turntable"
              onClick={() => setTurntable((v) => !v)}
              style={{
                background: turntable ? '#228be6' : 'transparent',
                color: '#f1f3f5',
                border: '1px solid rgba(255, 255, 255, 0.2)',
                borderRadius: 4,
                padding: '2px 8px',
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              Turntable
            </button>
            <button
              type="button"
              aria-pressed={showStats}
              data-testid="toggle-mesh-stats"
              onClick={() => setShowStats((v) => !v)}
              style={{
                background: showStats ? '#228be6' : 'transparent',
                color: '#f1f3f5',
                border: '1px solid rgba(255, 255, 255, 0.2)',
                borderRadius: 4,
                padding: '2px 8px',
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              Stats
            </button>
            {hasSkinned && (
              <button
                type="button"
                aria-pressed={showBones}
                data-testid="toggle-bones"
                onClick={() => setShowBones((v) => !v)}
                style={{
                  background: showBones ? '#228be6' : 'transparent',
                  color: '#f1f3f5',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  borderRadius: 4,
                  padding: '2px 8px',
                  cursor: 'pointer',
                  fontSize: 12,
                }}
              >
                Bones
              </button>
            )}
            {boundsLabel && (
              <span data-testid="mesh-bounds-label" style={{ opacity: 0.9 }}>
                {boundsLabel}
              </span>
            )}
            {statsLabel && (
              <span data-testid="mesh-stats-label" style={{ opacity: 0.9 }}>
                {statsLabel}
              </span>
            )}
          </div>
        )}
        {loaded && loaded.skippedInFit.length > 0 && (
          <p className="gg-vp-hint gg-vp-note" role="status" data-testid="fit-note">
            {`${loaded.skippedInFit.join(', ')} ${loaded.skippedInFit.length === 1 ? 'is' : 'are'} far larger than the rest of the model, so the view is fitted without ${loaded.skippedInFit.length === 1 ? 'it' : 'them'}.`}
          </p>
        )}
      </div>
    </div>
  )
}
