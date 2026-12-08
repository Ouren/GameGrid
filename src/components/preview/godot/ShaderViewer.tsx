'use client'

import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

import type { GodotShaderUniform } from '@/engine/godot/shaderParse'
import { fromRelativeCamera, toRelativeCamera, type CameraState, type SyncBus } from '@/preview/sync'
import type { GodotShaderSource } from '@/preview/types'
import { defaultViewport, type ViewportPrefs } from '@/preview/viewport'

import { ViewportControls } from '../ViewportControls'
import { PREVIEW_SHAPES, type PreviewShape } from './buildGodotMaterial'
import { buildGodotShaderScene, type BuiltGodotShader, type UniformValueMap } from './buildGodotShader'
import type { BuiltinTestTexture } from './proceduralTextures'

const SETTLE_FRAMES = 4
const backgroundCss = (b: ViewportPrefs['background']) => (b.mode === 'solid' ? b.color : `linear-gradient(180deg, ${b.color}, ${b.color2})`)

const TEST_TEXTURES: readonly { id: BuiltinTestTexture; label: string }[] = [
  { id: 'uv-grid', label: 'UV Grid' },
  { id: 'checker', label: 'Checker' },
  { id: 'soft-circle', label: 'Soft Circle' },
  { id: 'noise', label: 'Noise' },
  { id: 'white', label: 'White' },
  { id: 'black', label: 'Black' },
  { id: 'flat-normal', label: 'Flat Normal' },
]

interface Orbit {
  target: THREE.Vector3
  update(): void
  addEventListener(type: 'change', fn: () => void): void
  removeEventListener(type: 'change', fn: () => void): void
}

function rgbToHex(vals: number[]): string {
  const toByte = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 255)
  return `#${[toByte(vals[0] ?? 1), toByte(vals[1] ?? 1), toByte(vals[2] ?? 1)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return [1, 1, 1]
  return [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255]
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false
  if (document.documentElement.getAttribute('data-motion') === 'reduce') return true
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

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

function stampFrame(gl: THREE.WebGLRenderer): void {
  gl.domElement.dataset.frames = String(Number(gl.domElement.dataset.frames ?? '0') + 1)
}

function applyShaderCameraPose(cam: THREE.PerspectiveCamera, controls: Orbit | null, built: BuiltGodotShader, fov: number): void {
  if (built.isSky) {
    cam.position.set(0, 0, 0.1)
    controls?.target.set(0, 0, -1)
  } else if (built.is2d) {
    cam.position.set(0, 1.0, 2.7)
    controls?.target.set(0, 1.0, 0)
  } else {
    cam.position.set(1.9, 1.65, 2.3)
    controls?.target.set(0, 1.0, 0)
  }
  cam.fov = fov
  cam.updateProjectionMatrix()
  controls?.update()
}

function ShaderStage({
  built,
  shape,
  prefs,
  playing,
  speed,
  timeRef,
  resetTick,
  uniformTick,
  onFirstFrame,
  onCompileError,
  sync,
}: {
  built: BuiltGodotShader
  shape: PreviewShape
  prefs: ViewportPrefs
  playing: boolean
  speed: number
  timeRef: React.MutableRefObject<number>
  resetTick: number
  uniformTick: number
  onFirstFrame: () => void
  onCompileError: (msg: string) => void
  sync?: SyncBus<CameraState>
}) {
  const { camera, gl, size, clock, invalidate } = useThree()
  const controls = useRef<Orbit | null>(null)
  const settle = useRef(0)
  const visible = useRef(true)
  const drawn = useRef(false)
  const checkedCompile = useRef(false)

  const redraw = useCallback(
    (resumed = false) => {
      if (resumed) clock.getDelta()
      settle.current = SETTLE_FRAMES
      invalidate()
    },
    [clock, invalidate],
  )

  useEffect(() => {
    built.setShape(shape)
    redraw()
  }, [built, shape, redraw])

  useEffect(() => {
    applyShaderCameraPose(camera as THREE.PerspectiveCamera, controls.current, built, prefs.fov)
    redraw()
  }, [built, camera, resetTick, prefs.fov, redraw])

  useEffect(() => {
    if (!sync || !controls.current) return
    const c = controls.current
    const id = Symbol('shader-camera')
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

  useEffect(
    () =>
      watchVisibility(gl.domElement, (now) => {
        if (now === visible.current) return
        visible.current = now
        if (now) redraw(true)
      }),
    [gl, redraw],
  )

  useEffect(() => {
    redraw(true)
  }, [built, prefs, playing, speed, uniformTick, redraw])

  // Verify WebGL2 compilation diagnostics cleanly once rendered
  useEffect(() => {
    checkedCompile.current = false
  }, [built])

  useFrame((_, dt) => {
    stampFrame(gl)
    if (playing && built.transpiled.usesTime && visible.current) {
      timeRef.current += Math.min(dt, 0.1) * speed
    }
    built.setFrameState(timeRef.current, size.width, size.height)
    built.applyLighting(prefs, camera)

    if (!checkedCompile.current) {
      checkedCompile.current = true
      const rawCtx = gl.getContext()
      if (rawCtx) {
        const checkCompile = (type: number, src: string): string | null => {
          const sh = rawCtx.createShader(type)
          if (!sh) return null
          rawCtx.shaderSource(sh, `#version 300 es\n${src}`)
          rawCtx.compileShader(sh)
          const ok = rawCtx.getShaderParameter(sh, rawCtx.COMPILE_STATUS)
          const log = ok ? null : (rawCtx.getShaderInfoLog(sh) ?? 'WebGL2 shader compilation failed')
          rawCtx.deleteShader(sh)
          return log
        }
        const err =
          checkCompile(rawCtx.VERTEX_SHADER, built.transpiled.vertexGlsl) ??
          checkCompile(rawCtx.FRAGMENT_SHADER, built.transpiled.fragmentGlsl)
        if (err) {
          onCompileError(err.slice(0, 400))
          return
        }
      }
    }

    if (!drawn.current) {
      drawn.current = true
      onFirstFrame()
    }
    const animating = playing && built.transpiled.usesTime && visible.current
    if (settle.current > 0) settle.current--
    if (settle.current > 0 || animating) invalidate()
  })

  return (
    <>
      <primitive object={built.scene} />
      {!built.isSky && !built.is2d && prefs.grid && <gridHelper args={[built.radius * 8, 16, '#777777', '#444444']} position-y={0.002} />}
      {!built.isSky && !built.is2d && prefs.axes && <axesHelper args={[built.radius * 1.2]} position-y={0.004} />}
      <OrbitControls
        ref={controls as never}
        makeDefault
        enableDamping={false}
        enableRotate={!built.is2d}
        rotateSpeed={prefs.orbitSpeed * (prefs.invertOrbit ? -1 : 1)}
        panSpeed={prefs.panSpeed * (prefs.invertPan ? -1 : 1)}
        zoomSpeed={prefs.zoomSpeed * (prefs.invertZoom ? -1 : 1)}
      />
    </>
  )
}

export function ShaderViewer({
  source,
  onRendered,
  viewport,
  onViewportChange,
  sync,
}: {
  source: GodotShaderSource
  onRendered: () => void
  viewport?: ViewportPrefs
  onViewportChange?: (next: ViewportPrefs) => void
  sync?: SyncBus<CameraState>
}) {
  const [built, setBuilt] = useState<BuiltGodotShader | null>(null)
  const [fallbackReason, setFallbackReason] = useState<string | null>(
    source.compatibility === 'unsupported'
      ? (source.compatibilityNotes[0] ?? `Preview is not supported for ${source.shaderType} shaders.`)
      : null,
  )
  const [warnings, setWarnings] = useState<string[]>(source.compatibilityNotes)
  const [shape, setShape] = useState<PreviewShape>('sphere')
  const [playing, setPlaying] = useState(() => source.usesTime && !prefersReducedMotion())
  const [speed, setSpeed] = useState(1)
  const timeRef = useRef(0)
  const [values, setValues] = useState<UniformValueMap>({})
  const [baseTexKind, setBaseTexKind] = useState<BuiltinTestTexture>('uv-grid')
  const [uniformTick, setUniformTick] = useState(0)
  const [showUniforms, setShowUniforms] = useState(true)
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
    if (source.compatibility === 'unsupported') {
      onRendered()
      return
    }
    const abort = new AbortController()
    let active: BuiltGodotShader | null = null
    timeRef.current = 0
    buildGodotShaderScene(source, abort.signal, 'sphere')
      .then((res) => {
        if (abort.signal.aborted) {
          if (res.ok) res.built.dispose()
          return
        }
        if (!res.ok) {
          setFallbackReason(res.reason)
          setWarnings(res.warnings)
          onRendered()
          return
        }
        active = res.built
        setBuilt(res.built)
        setValues({ ...res.built.initialValues })
        setWarnings(res.built.transpiled.warnings)
        setPlaying(res.built.transpiled.usesTime && !prefersReducedMotion())
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setFallbackReason('Could not prepare shader preview.')
          onRendered()
        }
      })
    return () => {
      abort.abort()
      active?.dispose()
    }
  }, [source, onRendered])

  const showCanvas = !fallbackReason && !contextLost
  useEffect(() => {
    if (!showCanvas) return
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
      rendererCleanupRef.current?.()
      rendererCleanupRef.current = null
    }
  }, [showCanvas, canvasKey])

  const handleCompileError = useCallback(
    (msg: string) => {
      setFallbackReason(`WebGL2 approximation could not compile this shader: ${msg}`)
      onRendered()
    },
    [onRendered],
  )

  const updateUniform = (u: GodotShaderUniform, nextVal: boolean | number | number[]) => {
    built?.setUniformValue(u, nextVal)
    setValues((prev) => ({ ...prev, [u.name]: nextVal }))
    setUniformTick((t) => t + 1)
  }

  const resetUniforms = () => {
    if (!built) return
    for (const u of built.transpiled.uniforms) {
      const init = built.initialValues[u.name]
      if (u.type.startsWith('sampler')) {
        if (typeof init === 'string' && TEST_TEXTURES.some((t) => t.id === init)) {
          built.setSamplerTestTexture(u.name, init as BuiltinTestTexture)
        }
      } else if (init !== undefined && typeof init !== 'string') {
        built.setUniformValue(u, init)
      }
    }
    setValues({ ...built.initialValues })
    setUniformTick((t) => t + 1)
  }

  const editableUniforms = built?.transpiled.uniforms ?? []

  return (
    <div data-testid="godot-shader-viewer" data-shader-type={source.shaderType}>
      {fallbackReason ? (
        <div
          data-testid="shader-fallback"
          style={{
            padding: 16,
            borderRadius: 6,
            border: '1px solid var(--mantine-color-default-border)',
            background: 'var(--gg-card)',
          }}
        >
          <p style={{ margin: '0 0 6px', fontWeight: 600 }}>Shader preview unavailable ({source.shaderType})</p>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--mantine-color-dimmed)' }}>{fallbackReason}</p>
        </div>
      ) : (
        <div
          className={`gg-vp${built?.is2d ? ' gg-checker' : ''}`}
          style={built?.is2d ? undefined : { background: backgroundCss(prefs.background) }}
        >
          {contextLost ? (
            <div role="alert" className="gg-vp-lost">
              Shader preview paused: the graphics context was lost.{' '}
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
                <ShaderStage
                  built={built}
                  shape={shape}
                  prefs={prefs}
                  playing={playing}
                  speed={speed}
                  timeRef={timeRef}
                  resetTick={resetTick}
                  uniformTick={uniformTick}
                  onFirstFrame={onRendered}
                  onCompileError={handleCompileError}
                  sync={sync}
                />
              )}
            </Canvas>
          )}
          {built && !built.isSky && !built.is2d && (
            <ViewportControls prefs={prefs} onChange={change} onResetView={() => setResetTick((t) => t + 1)} />
          )}
          {built && (
            <div
              role="group"
              aria-label="Shader preview controls"
              data-testid="shader-controls-bar"
              className="gg-vp-bar gg-vp-bottom"
            >
              {!built.isSky && !built.is2d && (
                <>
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
                </>
              )}
              {built.is2d && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  Base texture
                  <select
                    aria-label="Base texture"
                    value={baseTexKind}
                    onChange={(e) => {
                      const next = e.target.value as BuiltinTestTexture
                      setBaseTexKind(next)
                      built.setSamplerTestTexture('TEXTURE', next)
                      setUniformTick((t) => t + 1)
                    }}
                  >
                    {TEST_TEXTURES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {built.transpiled.usesTime && (
                <>
                  <button
                    type="button"
                    data-testid="shader-play-toggle"
                    aria-label={playing ? 'Pause shader animation' : 'Play shader animation'}
                    className="gg-vp-btn"
                    onClick={() => setPlaying((p) => !p)}
                  >
                    {playing ? 'Pause' : 'Play'}
                  </button>
                  <button
                    type="button"
                    data-testid="shader-time-reset"
                    aria-label="Reset shader time to zero"
                    className="gg-vp-btn"
                    onClick={() => {
                      timeRef.current = 0
                      setUniformTick((t) => t + 1)
                    }}
                  >
                    t=0
                  </button>
                  <select
                    aria-label="Playback speed"
                    value={String(speed)}
                    onChange={(e) => setSpeed(Number(e.target.value))}
                  >
                    <option value="0.25">0.25x</option>
                    <option value="0.5">0.5x</option>
                    <option value="1">1x</option>
                    <option value="2">2x</option>
                  </select>
                </>
              )}
              {editableUniforms.length > 0 && (
                <button
                  type="button"
                  aria-expanded={showUniforms}
                  data-testid="shader-uniforms-toggle"
                  className="gg-vp-btn"
                  onClick={() => setShowUniforms((v) => !v)}
                >
                  Uniforms ({editableUniforms.length})
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {built && !fallbackReason && showUniforms && editableUniforms.length > 0 && (
        <div
          data-testid="shader-uniform-controls"
          style={{
            marginTop: 8,
            padding: '8px 12px',
            borderRadius: 6,
            border: '1px solid var(--mantine-color-default-border)',
            background: 'var(--gg-card)',
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <strong>Preview uniforms (display only)</strong>
            <button type="button" onClick={resetUniforms} data-testid="shader-uniforms-reset" style={{ fontSize: 12, cursor: 'pointer' }}>
              Reset
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(200px, 100%), 1fr))', gap: 8 }}>
            {editableUniforms.map((u) => {
              const cur = values[u.name]
              if (u.type === 'bool') {
                return (
                  <label key={u.name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input type="checkbox" checked={Boolean(cur)} onChange={(e) => updateUniform(u, e.target.checked)} />
                    <span>{u.name}</span>
                  </label>
                )
              }
              if (u.type === 'float' || u.type === 'int' || u.type === 'uint') {
                const n = typeof cur === 'number' ? cur : 0
                const min = u.range?.min ?? 0
                const max = u.range?.max ?? (u.type === 'float' ? 10 : 100)
                const step = u.range?.step ?? (u.type === 'float' ? 0.01 : 1)
                return (
                  <label key={u.name} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span>
                      {u.name}: <strong>{Number(n.toFixed(3))}</strong>
                    </span>
                    <input
                      type="range"
                      aria-label={u.name}
                      min={min}
                      max={max}
                      step={step}
                      value={n}
                      onChange={(e) => updateUniform(u, Number(e.target.value))}
                    />
                  </label>
                )
              }
              if ((u.type === 'vec3' || u.type === 'vec4') && u.hints.includes('source_color')) {
                const arr = Array.isArray(cur) ? cur : [1, 1, 1, 1]
                return (
                  <label key={u.name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="color"
                      aria-label={u.name}
                      value={rgbToHex(arr)}
                      onChange={(e) => {
                        const [r, g, b] = hexToRgb(e.target.value)
                        updateUniform(u, u.type === 'vec4' ? [r, g, b, arr[3] ?? 1] : [r, g, b])
                      }}
                    />
                    <span>{u.name}</span>
                  </label>
                )
              }
              if (u.type.startsWith('sampler')) {
                const selected = typeof cur === 'string' && TEST_TEXTURES.some((t) => t.id === cur) ? cur : 'uv-grid'
                return (
                  <label key={u.name} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span>{u.name} (sampler)</span>
                    <select
                      aria-label={u.name}
                      value={selected}
                      onChange={(e) => {
                        const next = e.target.value as BuiltinTestTexture
                        built.setSamplerTestTexture(u.name, next)
                        setValues((prev) => ({ ...prev, [u.name]: next }))
                        setUniformTick((t) => t + 1)
                      }}
                    >
                      {TEST_TEXTURES.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )
              }
              return (
                <div key={u.name} style={{ opacity: 0.8 }}>
                  {u.name} ({u.type})
                </div>
              )
            })}
          </div>
        </div>
      )}

      {source.linkedMaterials && source.linkedMaterials.length > 0 && (
        <div data-testid="shader-linked-materials" style={{ marginTop: 6, fontSize: 12 }}>
          Preview with project material:{' '}
          {source.linkedMaterials.map((m, idx) => (
            <span key={String(m.id)}>
              {idx > 0 ? ', ' : ''}
              <Link className="gg-link" href={`/files/${m.id}`}>
                {m.name}
              </Link>
            </span>
          ))}
        </div>
      )}

      {(warnings.length > 0 || (source.missingTextures?.length ?? 0) > 0 || source.missingIncludes.length > 0) && (
        <div data-testid="shader-notices" style={{ marginTop: 6, fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>
          {warnings.map((w, i) => (
            <p key={i} style={{ margin: '2px 0' }}>
              {w}
            </p>
          ))}
          {source.missingIncludes.length > 0 && (
            <p style={{ margin: '2px 0' }}>Unresolved #include: {source.missingIncludes.join(', ')}.</p>
          )}
          {source.missingTextures && source.missingTextures.length > 0 && (
            <p style={{ margin: '2px 0' }}>
              Missing texture parameters: {source.missingTextures.map((m) => `${m.slot} (${m.reason})`).join('; ')}.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
