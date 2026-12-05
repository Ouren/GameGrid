'use client'

import { Application, Graphics, ImageSource, Sprite, Texture } from 'pixi.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { PlayState, SyncBus } from '@/preview/sync'
import type { PreviewSource } from '@/preview/types'

type SpriteSource = Extract<PreviewSource, { kind: 'sprite' }>

const MAX_W = 640
const MAX_H = 400

type BgMode = 'checker' | 'dark' | 'light'

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false
  if (typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduce') return true
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

const activeBtnStyle = (active: boolean): React.CSSProperties =>
  active
    ? {
        fontWeight: 600,
        background: 'var(--gg-tint, var(--mantine-primary-color-light))',
        border: '2px solid var(--mantine-primary-color-filled)',
        borderRadius: 4,
        padding: '2px 8px',
      }
    : {
        fontWeight: 400,
        border: '1px solid var(--mantine-color-default-border, #666)',
        borderRadius: 4,
        padding: '2px 8px',
      }

async function loadTexture(url: string, signal: AbortSignal): Promise<Texture> {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error('frame failed to load')
  const bitmap = await createImageBitmap(await res.blob())
  return new Texture({ source: new ImageSource({ resource: bitmap, scaleMode: 'nearest' }) })
}

function nextFrameIndex(
  cur: number,
  count: number,
  mode: 'loop' | 'once' | 'pingpong',
  dir: 1 | -1,
): { next: number; dir: 1 | -1; stop: boolean } {
  if (count <= 1) return { next: 0, dir: 1, stop: true }
  if (mode === 'once') {
    if (cur + 1 >= count) return { next: count - 1, dir: 1, stop: true }
    return { next: cur + 1, dir: 1, stop: false }
  }
  if (mode === 'pingpong') {
    const cand = cur + dir
    if (cand >= count) return { next: Math.max(0, count - 2), dir: -1, stop: false }
    if (cand < 0) return { next: Math.min(count - 1, 1), dir: 1, stop: false }
    return { next: cand, dir, stop: false }
  }
  return { next: (cur + 1) % count, dir: 1, stop: false }
}

export function SpritePlayer({
  source,
  onRendered,
  onFrame,
  sync,
}: {
  source: SpriteSource
  onRendered: () => void
  onFrame: (i: number) => void
  sync?: SyncBus<PlayState>
}) {
  const host = useRef<HTMLDivElement>(null)
  const appRef = useRef<Application | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const texturesRef = useRef<Texture[]>([])
  const layerTexturesRef = useRef<(Texture | null)[][]>([])
  const spriteRef = useRef<Sprite | null>(null)
  const layerSpritesRef = useRef<Sprite[]>([])
  const overlayRef = useRef<Graphics | null>(null)
  const dimsRef = useRef<{ w: number; h: number; baseScale: number; cw: number; ch: number }>({ w: 1, h: 1, baseScale: 1, cw: 1, ch: 1 })
  const frameRef = useRef(0)
  const dirRef = useRef<1 | -1>(1)
  const [syncId] = useState(() => Symbol('sprite-play'))

  const [playing, setPlaying] = useState(() => source.frames.length > 1 && !prefersReducedMotion())
  const [frame, setFrame] = useState(0)
  const [fps, setFps] = useState(source.fps)
  const [zoom, setZoom] = useState(1)
  const [bg, setBg] = useState<BgMode>('checker')
  const [showOrigin, setShowOrigin] = useState(false)
  const [showBbox, setShowBbox] = useState(false)
  const [showMask, setShowMask] = useState(false)
  const [showNineSlice, setShowNineSlice] = useState(false)
  const [layerVis, setLayerVis] = useState<boolean[]>(() => (source.layers ?? []).map((l) => l.visible))
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const playbackMode = source.playback ?? 'loop'
  const durations = useMemo(
    () => (source.frameDurations?.length === source.frames.length ? source.frameDurations : null),
    [source.frameDurations, source.frames.length],
  )
  const customLayers = useMemo(() => {
    if (!source.layers?.length) return false
    return source.layers.some((l, i) => layerVis[i] !== l.visible)
  }, [source.layers, layerVis])

  const drawOverlay = useCallback(() => {
    const g = overlayRef.current
    const app = appRef.current
    if (!g || !app) return
    const { w, h, baseScale } = dimsRef.current
    const s = baseScale
    g.clear()

    if (showBbox && source.bbox) {
      const { left, top, right, bottom } = source.bbox
      g.rect(left * s, top * s, (right - left + 1) * s, (bottom - top + 1) * s)
      g.stroke({ width: 1.5, color: 0x00e5ff, alpha: 0.9 })
    }
    if (showMask && source.maskBbox) {
      const { left, top, right, bottom } = source.maskBbox
      g.rect(left * s, top * s, (right - left + 1) * s, (bottom - top + 1) * s)
      g.stroke({ width: 1.5, color: 0xffb300, alpha: 0.9 })
    }
    if (showNineSlice && source.nineSlice) {
      const { left, top, right, bottom } = source.nineSlice
      if (left > 0) g.moveTo(left * s, 0).lineTo(left * s, h * s)
      if (right > 0) g.moveTo((w - right) * s, 0).lineTo((w - right) * s, h * s)
      if (top > 0) g.moveTo(0, top * s).lineTo(w * s, top * s)
      if (bottom > 0) g.moveTo(0, (h - bottom) * s).lineTo(w * s, (h - bottom) * s)
      g.stroke({ width: 1.5, color: 0xff4081, alpha: 0.9 })
    }
    if (showOrigin && source.origin) {
      const ox = source.origin.x * s
      const oy = source.origin.y * s
      const arm = Math.max(6, Math.round(Math.min(w, h) * s * 0.12))
      g.moveTo(ox - arm, oy).lineTo(ox + arm, oy)
      g.moveTo(ox, oy - arm).lineTo(ox, oy + arm)
      g.circle(ox, oy, 3)
      g.stroke({ width: 1.5, color: 0xff3b30, alpha: 0.95 })
    }
    app.render()
  }, [showOrigin, showBbox, showMask, showNineSlice, source.origin, source.bbox, source.maskBbox, source.nineSlice])

  const applyFrame = useCallback(
    (idx: number) => {
      const app = appRef.current
      const textures = texturesRef.current
      if (!app || !textures.length) return
      const clamped = Math.max(0, Math.min(textures.length - 1, idx))
      frameRef.current = clamped
      setFrame(clamped)
      onFrame(clamped)

      const main = spriteRef.current
      const layerSprites = layerSpritesRef.current
      const useLayers = customLayers && layerSprites.length > 0
      if (main) {
        main.visible = !useLayers
        main.texture = textures[clamped]!
      }
      if (useLayers) {
        const layers = source.layers ?? []
        const lTex = layerTexturesRef.current
        layerSprites.forEach((sp, li) => {
          const tex = lTex[li]?.[clamped] ?? null
          sp.visible = Boolean(layerVis[li] && tex)
          if (tex) sp.texture = tex
          sp.alpha = Math.min(1, Math.max(0, (layers[li]?.opacity ?? 100) / 100))
        })
      } else {
        layerSprites.forEach((sp) => {
          sp.visible = false
        })
      }
      app.render()
    },
    [customLayers, layerVis, onFrame, source.layers],
  )

  // Initial PixiJS + texture load
  useEffect(() => {
    const abort = new AbortController()
    const app = new Application()
    let initDone = false
    let destroyed = false
    const textures: Texture[] = []
    const layerTextures: (Texture | null)[][] = []

    const destroy = () => {
      if (destroyed) return
      destroyed = true
      spriteRef.current = null
      layerSpritesRef.current = []
      overlayRef.current = null
      canvasRef.current = null
      appRef.current = null
      texturesRef.current = []
      layerTexturesRef.current = []
      if (initDone) app.destroy({ removeView: true }, { children: true, texture: true, textureSource: true })
      else {
        textures.forEach((t) => t.destroy(true))
        layerTextures.flat().forEach((t) => t?.destroy(true))
      }
    }

    ;(async () => {
      try {
        for (const url of source.frames) textures.push(await loadTexture(url, abort.signal))
        if (source.layers?.length) {
          for (const layer of source.layers) {
            const row: (Texture | null)[] = []
            for (const url of layer.frames) {
              row.push(url ? await loadTexture(url, abort.signal).catch(() => null) : null)
            }
            layerTextures.push(row)
          }
        }
        if (abort.signal.aborted) return destroy()
        const first = textures[0]!
        const w = source.width ?? first.width
        const h = source.height ?? first.height
        const rawFit = Math.min(MAX_W / w, MAX_H / h)
        const baseScale = rawFit >= 1 ? Math.max(1, Math.floor(rawFit)) : rawFit
        const cw = Math.max(1, Math.round(w * baseScale))
        const ch = Math.max(1, Math.round(h * baseScale))
        await app.init({ width: cw, height: ch, backgroundAlpha: 0, antialias: false, autoDensity: true, preference: 'webgl', preserveDrawingBuffer: true })
        initDone = true
        if (abort.signal.aborted || !host.current) return destroy()
        const canvas = app.canvas as HTMLCanvasElement
        canvas.style.imageRendering = 'pixelated'
        canvas.style.display = 'block'
        canvas.addEventListener('webglcontextlost', (e) => {
          e.preventDefault()
          setError('Preview paused: the graphics context was lost.')
        })
        host.current.appendChild(canvas)
        canvasRef.current = canvas

        dimsRef.current = { w, h, baseScale, cw, ch }
        texturesRef.current = textures
        layerTexturesRef.current = layerTextures

        const main = new Sprite(textures[0]!)
        main.scale.set(baseScale)
        app.stage.addChild(main)
        spriteRef.current = main

        const lSprites: Sprite[] = []
        for (let i = 0; i < layerTextures.length; i++) {
          const firstTex = layerTextures[i]!.find((t): t is Texture => t !== null)
          const sp = new Sprite(firstTex ?? Texture.EMPTY)
          sp.scale.set(baseScale)
          sp.visible = false
          app.stage.addChild(sp)
          lSprites.push(sp)
        }
        layerSpritesRef.current = lSprites

        const overlay = new Graphics()
        app.stage.addChild(overlay)
        overlayRef.current = overlay

        // Always stop Pixi's internal 60fps ticker: we drive animation with our own timer so idle sprites burn zero GPU/CPU.
        app.ticker.stop()
        appRef.current = app
        app.render()
        setReady(true)
        onRendered()
      } catch {
        if (!abort.signal.aborted) setError('This sprite could not be loaded.')
        destroy()
      }
    })()

    return () => {
      abort.abort()
      destroy()
    }
  }, [source, onRendered])

  // Apply explicit CSS width/height for zoom so zoomed sprites scroll cleanly without top/left clipping.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!ready || !canvas) return
    const { cw, ch } = dimsRef.current
    canvas.style.width = `${Math.max(1, Math.round(cw * zoom))}px`
    canvas.style.height = `${Math.max(1, Math.round(ch * zoom))}px`
  }, [ready, zoom])

  // Re-draw overlays & layer visibility whenever toggles change
  useEffect(() => {
    if (!ready) return
    applyFrame(frameRef.current)
    drawOverlay()
  }, [ready, applyFrame, drawOverlay])

  // Animation timer (respects fps, variable frameDurations, and loop/once/pingpong modes; stops when paused)
  useEffect(() => {
    if (!ready || !playing || source.frames.length <= 1) return
    let handle: ReturnType<typeof setTimeout> | null = null
    let cancelled = false
    const schedule = () => {
      const weight = durations ? (durations[frameRef.current] ?? 1) : 1
      const ms = Math.max(16, Math.round((1000 / Math.max(1, fps)) * weight))
      handle = setTimeout(() => {
        if (cancelled) return
        const step = nextFrameIndex(frameRef.current, source.frames.length, playbackMode, dirRef.current)
        dirRef.current = step.dir
        applyFrame(step.next)
        if (step.stop) setPlaying(false)
        else schedule()
      }, ms)
    }
    schedule()
    return () => {
      cancelled = true
      if (handle !== null) clearTimeout(handle)
    }
  }, [ready, playing, fps, playbackMode, durations, source.frames.length, applyFrame])

  // Compare view playback sync
  useEffect(() => {
    if (!sync || !ready) return
    return sync.subscribe(syncId, (state) => {
      const idx = Math.max(0, Math.min(source.frames.length - 1, Math.round(state.time)))
      applyFrame(idx)
      setPlaying(state.playing && source.frames.length > 1)
    })
  }, [sync, syncId, ready, source.frames.length, applyFrame])

  const publish = (nextPlaying: boolean, nextIdx: number) => {
    sync?.publish(syncId, { playing: nextPlaying, time: nextIdx })
  }

  const toggle = () => {
    if (source.frames.length <= 1) return
    const next = !playing
    if (next && playbackMode === 'once' && frameRef.current >= source.frames.length - 1) {
      applyFrame(0)
    }
    setPlaying(next)
    publish(next, frameRef.current)
  }

  const stepBy = (delta: number) => {
    if (source.frames.length <= 1) return
    const next = (frameRef.current + delta + source.frames.length) % source.frames.length
    setPlaying(false)
    applyFrame(next)
    publish(false, next)
  }

  const seek = (idx: number) => {
    setPlaying(false)
    applyFrame(idx)
    publish(false, idx)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    // Never hijack Space or Arrow keys when focus is on an interactive control.
    if (target && target !== e.currentTarget && target.closest('button, input, select, textarea, a, [role="button"]')) return
    if (e.key === ' ') {
      e.preventDefault()
      toggle()
    } else if (e.key === 'ArrowLeft' || e.key === '[') {
      e.preventDefault()
      stepBy(-1)
    } else if (e.key === 'ArrowRight' || e.key === ']') {
      e.preventDefault()
      stepBy(1)
    }
  }

  if (error) return <p role="alert">{error}</p>

  const bgStyle: React.CSSProperties =
    bg === 'dark' ? { background: '#14161a' } : bg === 'light' ? { background: '#f2f3f5' } : {}

  return (
    <div tabIndex={0} onKeyDown={onKeyDown} aria-label="Sprite viewer (Space to play or pause, Left and Right arrows to step frames)">
      <div
        className={bg === 'checker' ? 'gg-checker' : undefined}
        style={{
          ...bgStyle,
          display: 'grid',
          placeItems: 'center',
          padding: 8,
          minHeight: 64,
          overflow: 'auto',
          maxHeight: 'min(68vh, 640px)',
        }}
        aria-label="Sprite animation"
      >
        <div ref={host} style={{ display: 'inline-flex', margin: 'auto' }} />
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
        {source.frames.length > 1 && (
          <>
            <button type="button" onClick={toggle} aria-label={playing ? 'Pause animation' : 'Play animation'}>
              {playing ? 'Pause' : 'Play'}
            </button>
            <button type="button" onClick={() => stepBy(-1)} aria-label="Previous frame">
              ◀
            </button>
            <button type="button" onClick={() => stepBy(1)} aria-label="Next frame">
              ▶
            </button>
            <input
              type="range"
              min={0}
              max={source.frames.length - 1}
              value={frame}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Frame scrubber"
              aria-valuetext={`Frame ${frame + 1} of ${source.frames.length}`}
              style={{ width: 120 }}
            />
          </>
        )}
        <span aria-live="off">
          Frame {frame + 1} / {source.frames.length} · {fps} fps
          {playbackMode !== 'loop' ? ` · ${playbackMode === 'pingpong' ? 'ping-pong' : 'once'}` : ''}
        </span>
        {source.frames.length > 1 && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              FPS
              <input
                type="number"
                min={1}
                max={60}
                value={fps}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  if (Number.isFinite(n) && n >= 1 && n <= 60) setFps(n)
                }}
                aria-label="Playback speed in frames per second"
                style={{ width: 52 }}
              />
            </label>
            {fps !== source.fps && (
              <button type="button" onClick={() => setFps(source.fps)} aria-label="Reset playback speed">
                Reset
              </button>
            )}
          </span>
        )}
        <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 13 }}>
          <button type="button" onClick={() => setZoom((z) => Math.max(0.25, +(z / 2).toFixed(2)))} aria-label="Zoom out">
            −
          </button>
          <button type="button" onClick={() => setZoom(1)} aria-label="Reset zoom">
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" onClick={() => setZoom((z) => Math.min(8, +(z * 2).toFixed(2)))} aria-label="Zoom in">
            +
          </button>
        </span>
        <span role="group" aria-label="Backdrop" style={{ display: 'inline-flex', gap: 4, fontSize: 13 }}>
          {(['checker', 'dark', 'light'] as const).map((m) => (
            <button key={m} type="button" onClick={() => setBg(m)} aria-pressed={bg === m} style={activeBtnStyle(bg === m)}>
              {m[0]!.toUpperCase() + m.slice(1)}
            </button>
          ))}
        </span>
      </div>

      {(source.origin || source.bbox || source.maskBbox || source.nineSlice) && (
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 6, fontSize: 13 }}>
          {source.origin && (
            <label>
              <input type="checkbox" checked={showOrigin} onChange={(e) => setShowOrigin(e.target.checked)} /> Origin ({source.origin.x}, {source.origin.y})
            </label>
          )}
          {source.bbox && (
            <label>
              <input type="checkbox" checked={showBbox} onChange={(e) => setShowBbox(e.target.checked)} /> Collision box
            </label>
          )}
          {source.maskBbox && (
            <label>
              <input type="checkbox" checked={showMask} onChange={(e) => setShowMask(e.target.checked)} /> Mask box
            </label>
          )}
          {source.nineSlice && (
            <label>
              <input type="checkbox" checked={showNineSlice} onChange={(e) => setShowNineSlice(e.target.checked)} /> 9-slice guides
            </label>
          )}
        </div>
      )}

      {source.layers && source.layers.length > 1 && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 6, fontSize: 13 }}>
          <span>Layers:</span>
          {source.layers.map((l, i) => (
            <label key={`${i}-${l.name}`}>
              <input
                type="checkbox"
                checked={layerVis[i] ?? true}
                onChange={(e) => setLayerVis((prev) => prev.map((v, idx) => (idx === i ? e.target.checked : v)))}
              />{' '}
              {l.displayName ?? l.name}
            </label>
          ))}
        </div>
      )}

      {source.speedNote && <p style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)', margin: '4px 0 0' }}>{source.speedNote}</p>}
    </div>
  )
}
