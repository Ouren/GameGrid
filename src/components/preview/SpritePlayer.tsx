'use client'

import 'pixi.js/unsafe-eval'
import { Application, Graphics, ImageSource, Rectangle, Sprite, Texture } from 'pixi.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { PlayState, SyncBus } from '@/preview/sync'
import type { PreviewSource } from '@/preview/types'

import { ViewerBar, type ViewerShortcut } from './ViewerBar'

type SpriteSource = Extract<PreviewSource, { kind: 'sprite' }>
type FrameRegion = { x: number; y: number; w: number; h: number } | null

const MAX_W = 640
const MAX_H = 400
const MAX_STRIP_FRAMES = 128

const SPRITE_SHORTCUTS: readonly ViewerShortcut[] = [
  { keys: 'Space', action: 'Play or pause animation' },
  { keys: '← or [', action: 'Previous frame' },
  { keys: '→ or ]', action: 'Next frame' },
]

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

async function fetchImageSource(
  url: string,
  signal: AbortSignal,
  cache: Map<string, ImageSource>,
  bitmaps: Set<ImageBitmap>,
): Promise<ImageSource> {
  const cached = cache.get(url)
  if (cached) return cached
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error('frame failed to load')
  const blob = await res.blob()
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
  const bitmap = await createImageBitmap(blob)
  if (signal.aborted) {
    bitmap.close?.()
    throw new DOMException('Aborted', 'AbortError')
  }
  bitmaps.add(bitmap)
  const imgSrc = new ImageSource({ resource: bitmap, scaleMode: 'nearest' })
  cache.set(url, imgSrc)
  return imgSrc
}

function makeTexture(imgSrc: ImageSource, region?: FrameRegion): Texture {
  if (region && region.w > 0 && region.h > 0) {
    const x = Math.max(0, Math.min(imgSrc.width - 1, region.x))
    const y = Math.max(0, Math.min(imgSrc.height - 1, region.y))
    const w = Math.max(1, Math.min(imgSrc.width - x, region.w))
    const h = Math.max(1, Math.min(imgSrc.height - y, region.h))
    return new Texture({ source: imgSrc, frame: new Rectangle(x, y, w, h) })
  }
  return new Texture({ source: imgSrc })
}

/** Creates a small data-URL thumbnail for the frame strip (handles AtlasTexture / gridSlice crops cleanly). */
function renderThumbUrl(imgSrc: ImageSource, region?: FrameRegion): string | null {
  if (typeof document === 'undefined') return null
  const resource = imgSrc.resource as ImageBitmap | undefined
  if (!resource) return null
  const sx = region ? region.x : 0
  const sy = region ? region.y : 0
  const sw = region ? region.w : imgSrc.width
  const sh = region ? region.h : imgSrc.height
  if (sw <= 0 || sh <= 0) return null
  const maxDim = 40
  const scale = Math.min(maxDim / sw, maxDim / sh)
  const dw = Math.max(1, Math.round(sw * scale))
  const dh = Math.max(1, Math.round(sh * scale))
  const c = document.createElement('canvas')
  c.width = dw
  c.height = dh
  const ctx = c.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(resource, sx, sy, sw, sh, 0, 0, dw, dh)
  try {
    return c.toDataURL('image/png')
  } catch {
    return null
  }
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

  const [animIdx, setAnimIdx] = useState(0)
  const activeAnim = useMemo(() => {
    if (source.animations && source.animations.length > 0) {
      return source.animations[Math.min(animIdx, source.animations.length - 1)]!
    }
    return {
      name: 'default',
      frames: source.frames,
      fps: source.fps,
      playback: source.playback,
      frameDurations: source.frameDurations,
      frameRegions: source.frameRegions,
    }
  }, [source, animIdx])

  const effectiveFrameCount = useMemo(() => {
    if (source.gridSlice && activeAnim.frames.length === 1) {
      return Math.max(1, source.gridSlice.cols * source.gridSlice.rows)
    }
    return activeAnim.frames.length
  }, [source.gridSlice, activeAnim.frames.length])

  const [playing, setPlaying] = useState(() => effectiveFrameCount > 1 && !prefersReducedMotion())
  const [frame, setFrame] = useState(0)
  const [fps, setFps] = useState(activeAnim.fps)
  const [loopEnabled, setLoopEnabled] = useState(() => (activeAnim.playback ?? 'loop') !== 'once')
  const [zoom, setZoom] = useState(1)
  const [bg, setBg] = useState<BgMode>('checker')
  const [showOrigin, setShowOrigin] = useState(false)
  const [showBbox, setShowBbox] = useState(false)
  const [showMask, setShowMask] = useState(false)
  const [showNineSlice, setShowNineSlice] = useState(false)
  const [layerVis, setLayerVis] = useState<boolean[]>(() => (source.layers ?? []).map((l) => l.visible))
  const [stripThumbs, setStripThumbs] = useState<(string | null)[]>([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [contextLost, setContextLost] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  const playbackMode: 'loop' | 'once' | 'pingpong' = !loopEnabled
    ? 'once'
    : activeAnim.playback === 'pingpong'
      ? 'pingpong'
      : 'loop'

  const durations = useMemo(
    () => (activeAnim.frameDurations?.length === effectiveFrameCount ? activeAnim.frameDurations : null),
    [activeAnim.frameDurations, effectiveFrameCount],
  )
  const compositeMissingSet = useMemo(
    () => new Set(source.compositeMissingFrames ?? []),
    [source.compositeMissingFrames],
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
      // Composite visible layers whenever the user customized layer toggles OR the frame's composite PNG was missing.
      const useLayers = (customLayers || compositeMissingSet.has(clamped)) && layerSprites.length > 0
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
    [customLayers, compositeMissingSet, layerVis, onFrame, source.layers],
  )

  // Initial PixiJS + texture load (re-runs when animation changes)
  useEffect(() => {
    const abort = new AbortController()
    const app = new Application()
    let initDone = false
    let appDestroyed = false
    let disposed = false
    let contextLostCleanup: (() => void) | null = null
    const imgCache = new Map<string, ImageSource>()
    const bitmaps = new Set<ImageBitmap>()
    const textures: Texture[] = []
    const layerTextures: (Texture | null)[][] = []
    frameRef.current = 0
    dirRef.current = 1

    const destroy = () => {
      disposed = true
      contextLostCleanup?.()
      contextLostCleanup = null
      spriteRef.current = null
      layerSpritesRef.current = []
      overlayRef.current = null
      canvasRef.current = null
      appRef.current = null
      texturesRef.current = []
      layerTexturesRef.current = []

      const hasRenderer = Boolean((app as unknown as { renderer?: unknown }).renderer)
      if ((initDone || hasRenderer) && !appDestroyed) {
        appDestroyed = true
        const renderer = (app as unknown as {
          renderer?: {
            gl?: WebGLRenderingContext | WebGL2RenderingContext
            context?: { gl?: WebGLRenderingContext | WebGL2RenderingContext }
          }
        }).renderer
        const gl = renderer?.gl ?? renderer?.context?.gl
        let canvas: HTMLCanvasElement | undefined
        try {
          canvas = app.canvas as HTMLCanvasElement | undefined
        } catch {
          canvas = undefined
        }
        try {
          app.destroy({ removeView: true }, { children: true, texture: true, textureSource: true })
        } catch {
          // Ignore partial-init teardown errors.
        }
        try {
          if (gl && !gl.isContextLost?.()) {
            gl.getExtension?.('WEBGL_lose_context')?.loseContext()
          }
        } catch {
          // Context may already be lost or unavailable in tests.
        }
        canvas?.remove()
      }

      for (const t of textures) {
        if (!t.destroyed) t.destroy(false)
      }
      textures.length = 0
      for (const row of layerTextures) {
        for (const t of row) {
          if (t && !t.destroyed) t.destroy(false)
        }
      }
      layerTextures.length = 0
      for (const s of imgCache.values()) {
        if (!s.destroyed) s.destroy()
      }
      imgCache.clear()
      for (const bm of bitmaps) {
        try {
          bm.close?.()
        } catch {
          // Ignore already-closed ImageBitmap.
        }
      }
      bitmaps.clear()
    }

    ;(async () => {
      try {
        const thumbs: (string | null)[] = []
        if (source.gridSlice && activeAnim.frames.length === 1) {
          const imgSrc = await fetchImageSource(activeAnim.frames[0]!, abort.signal, imgCache, bitmaps)
          const { cols, rows } = source.gridSlice
          const cw = Math.max(1, Math.floor(imgSrc.width / Math.max(1, cols)))
          const ch = Math.max(1, Math.floor(imgSrc.height / Math.max(1, rows)))
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const region = { x: c * cw, y: r * ch, w: cw, h: ch }
              textures.push(makeTexture(imgSrc, region))
              if (thumbs.length < MAX_STRIP_FRAMES) thumbs.push(renderThumbUrl(imgSrc, region))
            }
          }
        } else {
          for (let i = 0; i < activeAnim.frames.length; i++) {
            const url = activeAnim.frames[i]!
            const region = activeAnim.frameRegions?.[i] ?? null
            const imgSrc = await fetchImageSource(url, abort.signal, imgCache, bitmaps)
            textures.push(makeTexture(imgSrc, region))
            if (thumbs.length < MAX_STRIP_FRAMES) {
              thumbs.push(region ? renderThumbUrl(imgSrc, region) : url)
            }
          }
        }

        if (source.layers?.length && !source.animations?.length) {
          for (const layer of source.layers) {
            if (abort.signal.aborted) break
            const row: (Texture | null)[] = []
            for (const url of layer.frames) {
              if (abort.signal.aborted) break
              if (!url) {
                row.push(null)
                continue
              }
              const imgSrc = await fetchImageSource(url, abort.signal, imgCache, bitmaps).catch(() => null)
              row.push(imgSrc ? makeTexture(imgSrc) : null)
            }
            layerTextures.push(row)
          }
        }

        if (disposed || abort.signal.aborted || !textures.length) return destroy()
        const first = textures[0]!
        const hasRegions = Boolean(source.gridSlice || activeAnim.frameRegions?.some((r) => r !== null))
        const w = hasRegions ? first.width : (source.width ?? first.width)
        const h = hasRegions ? first.height : (source.height ?? first.height)
        const rawFit = Math.min(MAX_W / w, MAX_H / h)
        const baseScale = rawFit >= 1 ? Math.max(1, Math.floor(rawFit)) : rawFit
        const cw = Math.max(1, Math.round(w * baseScale))
        const ch = Math.max(1, Math.round(h * baseScale))
        await app.init({ width: cw, height: ch, backgroundAlpha: 0, antialias: false, autoDensity: true, preference: 'webgl', preserveDrawingBuffer: true })
        initDone = true
        if (disposed || abort.signal.aborted || !host.current) return destroy()
        const canvas = app.canvas as HTMLCanvasElement
        canvas.style.imageRendering = 'pixelated'
        canvas.style.display = 'block'
        const onContextLost = (e: Event) => {
          if (disposed) return
          e.preventDefault()
          setPlaying(false)
          setContextLost(true)
        }
        canvas.addEventListener('webglcontextlost', onContextLost)
        contextLostCleanup = () => canvas.removeEventListener('webglcontextlost', onContextLost)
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
        setStripThumbs(thumbs)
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
  }, [source, activeAnim, onRendered, reloadKey])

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
    if (!ready || !playing || effectiveFrameCount <= 1) return
    let handle: ReturnType<typeof setTimeout> | null = null
    let cancelled = false
    const schedule = () => {
      const weight = durations ? (durations[frameRef.current] ?? 1) : 1
      const ms = Math.max(16, Math.round((1000 / Math.max(1, fps)) * weight))
      handle = setTimeout(() => {
        if (cancelled) return
        const step = nextFrameIndex(frameRef.current, effectiveFrameCount, playbackMode, dirRef.current)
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
  }, [ready, playing, fps, playbackMode, durations, effectiveFrameCount, applyFrame])

  // Compare view playback sync
  useEffect(() => {
    if (!sync || !ready) return
    return sync.subscribe(syncId, (state) => {
      const idx = Math.max(0, Math.min(effectiveFrameCount - 1, Math.round(state.time)))
      applyFrame(idx)
      setPlaying(state.playing && effectiveFrameCount > 1)
    })
  }, [sync, syncId, ready, effectiveFrameCount, applyFrame])

  const publish = (nextPlaying: boolean, nextIdx: number) => {
    sync?.publish(syncId, { playing: nextPlaying, time: nextIdx })
  }

  const toggle = () => {
    if (effectiveFrameCount <= 1) return
    const next = !playing
    if (next && playbackMode === 'once' && frameRef.current >= effectiveFrameCount - 1) {
      applyFrame(0)
    }
    setPlaying(next)
    publish(next, frameRef.current)
  }

  const stepBy = (delta: number) => {
    if (effectiveFrameCount <= 1) return
    const next = (frameRef.current + delta + effectiveFrameCount) % effectiveFrameCount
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
    // Never hijack Space or Arrow keys when focus is on an interactive control or inside an open popover.
    if (target && target !== e.currentTarget && target.closest('button, input, select, textarea, a, [role="button"], [role="dialog"]')) return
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

  if (contextLost) {
    return (
      <div role="alert" data-testid="sprite-context-lost" style={{ padding: 12, display: 'flex', alignItems: 'center', gap: 10 }}>
        <span>Preview paused: the graphics context was lost.</span>
        <button
          type="button"
          data-testid="sprite-reload-preview"
          onClick={() => {
            setContextLost(false)
            setError(null)
            setReady(false)
            setReloadKey((k) => k + 1)
          }}
        >
          Reload preview
        </button>
      </div>
    )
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

      <ViewerBar
        ariaLabel="Sprite controls"
        testId="sprite-controls-bar"
        shortcuts={SPRITE_SHORTCUTS}
        shortcutsTitle="Sprite shortcuts"
        shortcutsLabel="Sprite keyboard shortcuts"
        shortcutsTriggerTestId="sprite-shortcuts-trigger"
        shortcutsPopoverTestId="sprite-shortcuts-popover"
        style={{ gap: 10, marginTop: 8 }}
      >
        {source.animations && source.animations.length > 1 && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
            Animation
            <select
              value={animIdx}
              onChange={(e) => {
                const nextIdx = Number(e.target.value)
                const nextAnim = source.animations?.[nextIdx]
                setAnimIdx(nextIdx)
                setReady(false)
                setError(null)
                setContextLost(false)
                setFrame(0)
                if (nextAnim) {
                  setFps(nextAnim.fps)
                  setLoopEnabled((nextAnim.playback ?? 'loop') !== 'once')
                  setPlaying(nextAnim.frames.length > 1 && !prefersReducedMotion())
                }
              }}
              aria-label="Animation clip"
            >
              {source.animations.map((a, i) => (
                <option key={`${i}-${a.name}`} value={i}>
                  {a.name} ({a.frames.length})
                </option>
              ))}
            </select>
          </label>
        )}
        {effectiveFrameCount > 1 && (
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
              max={effectiveFrameCount - 1}
              value={frame}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Frame scrubber"
              aria-valuetext={`Frame ${frame + 1} of ${effectiveFrameCount}`}
              style={{ width: 120 }}
            />
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
              <input type="checkbox" checked={loopEnabled} onChange={(e) => setLoopEnabled(e.target.checked)} /> Loop
            </label>
          </>
        )}
        <span aria-live="off">
          Frame {frame + 1} / {effectiveFrameCount} · {fps} fps
          {playbackMode === 'pingpong' ? ' · ping-pong' : playbackMode === 'once' ? ' · once' : ''}
        </span>
        {effectiveFrameCount > 1 && (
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
            {fps !== activeAnim.fps && (
              <button type="button" onClick={() => setFps(activeAnim.fps)} aria-label="Reset playback speed">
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
      </ViewerBar>

      {effectiveFrameCount > 1 && stripThumbs.length > 0 && (
        <div
          data-testid="sprite-frame-strip"
          role="region"
          aria-label="Frame strip"
          style={{
            display: 'flex',
            gap: 4,
            overflowX: 'auto',
            padding: '6px 2px',
            marginTop: 6,
            borderTop: '1px solid var(--mantine-color-default-border, #444)',
          }}
        >
          {stripThumbs.map((srcUrl, i) => {
            const current = i === frame
            return (
              <button
                key={i}
                type="button"
                onClick={() => seek(i)}
                aria-label={`Jump to frame ${i + 1} of ${effectiveFrameCount}`}
                aria-current={current ? 'true' : undefined}
                style={{
                  flex: '0 0 auto',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 2,
                  padding: 3,
                  minWidth: 44,
                  cursor: 'pointer',
                  borderRadius: 4,
                  background: current ? 'var(--gg-tint, var(--mantine-primary-color-light))' : 'var(--gg-card, transparent)',
                  border: current
                    ? '2px solid var(--mantine-primary-color-filled)'
                    : '1px solid var(--mantine-color-default-border, #555)',
                }}
              >
                <span
                  className="gg-checker"
                  style={{
                    width: 36,
                    height: 36,
                    display: 'grid',
                    placeItems: 'center',
                    overflow: 'hidden',
                    borderRadius: 2,
                  }}
                >
                  {srcUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- local sprite frame thumbnail
                    <img src={srcUrl} alt="" style={{ maxWidth: 36, maxHeight: 36, imageRendering: 'pixelated', display: 'block' }} />
                  ) : null}
                </span>
                <span style={{ fontSize: 11, fontWeight: current ? 600 : 400 }}>{i + 1}</span>
              </button>
            )
          })}
          {effectiveFrameCount > stripThumbs.length && (
            <span style={{ alignSelf: 'center', fontSize: 12, color: 'var(--mantine-color-dimmed)', paddingInline: 6 }}>
              +{effectiveFrameCount - stripThumbs.length} more
            </span>
          )}
        </div>
      )}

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
