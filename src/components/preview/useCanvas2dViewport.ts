'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from 'react'

export interface Camera2D {
  /** Pixels on canvas per world pixel. */
  zoom: number
  /** World-space coordinate at the top-left of the canvas. */
  x: number
  y: number
}

const MAX_CONCURRENT_DEFAULT = 6

/** Computes a centered fit camera for world-space bounds inside a `viewW x viewH` viewport. */
export function fitBoundsToCamera(
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  viewW: number,
  viewH: number,
  pad = 32,
  maxZoom = 8,
): Camera2D {
  const w = Math.max(16, bounds.maxX - bounds.minX)
  const h = Math.max(16, bounds.maxY - bounds.minY)
  const zoom = Math.min(maxZoom, Math.max(0.05, Math.min((viewW - pad * 2) / w, (viewH - pad * 2) / h)))
  const cx = (bounds.minX + bounds.maxX) / 2
  const cy = (bounds.minY + bounds.maxY) / 2
  return { zoom, x: cx - viewW / (2 * zoom), y: cy - viewH / (2 * zoom) }
}

/**
 * Fetches and decodes image URLs into `ImageBitmap`s with bounded concurrency and abort cleanup.
 * Every decoded bitmap is closed automatically if `signal` aborts mid-flight.
 */
export async function loadImageBitmaps(
  entries: readonly (readonly [string, string])[],
  signal: AbortSignal,
  opts?: { maxConcurrent?: number; onLoaded?: (loaded: Map<string, ImageBitmap>) => void },
): Promise<Map<string, ImageBitmap>> {
  const out = new Map<string, ImageBitmap>()
  if (entries.length === 0) return out
  const limit = Math.min(opts?.maxConcurrent ?? MAX_CONCURRENT_DEFAULT, entries.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < entries.length && !signal.aborted) {
      const [key, url] = entries[cursor++]!
      try {
        const res = await fetch(url, { signal })
        if (!res.ok) continue
        const blob = await res.blob()
        if (signal.aborted) return
        const bmp = await createImageBitmap(blob)
        if (signal.aborted) {
          bmp.close()
          return
        }
        out.get(key)?.close()
        out.set(key, bmp)
      } catch {
        // Missing/broken texture degrades cleanly to placeholder rectangle.
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()))
  if (signal.aborted) {
    for (const bmp of out.values()) bmp.close()
    return new Map()
  }
  opts?.onLoaded?.(out)
  return out
}

export interface UseCanvas2dViewportOptions {
  canvasRef: RefObject<HTMLCanvasElement | null>
  viewW: number
  viewH: number
  initialCamera: Camera2D | (() => Camera2D)
  fitCameraFn: () => Camera2D
  onPick?: (clientX: number, clientY: number) => void
  onEscape?: () => void
  panKeyStep?: number
  maxZoom?: number
  minZoom?: number
}

export interface Canvas2dViewportHandle {
  cam: Camera2D
  setCam: Dispatch<SetStateAction<Camera2D>>
  camRef: MutableRefObject<Camera2D>
  /** Capped device pixel ratio (1..2) to avoid runaway fill-rate on 3x/4K screens. */
  dpr: number
  onPointerDown: (e: ReactPointerEvent<HTMLCanvasElement>) => void
  onPointerMove: (e: ReactPointerEvent<HTMLCanvasElement>) => void
  onPointerUp: (e: ReactPointerEvent<HTMLCanvasElement>) => void
  onPointerCancel: () => void
  onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void
  zoomIn: (factor?: number) => void
  zoomOut: (factor?: number) => void
  fitView: () => void
}

/**
 * Shared 2D canvas camera hook: non-passive cursor-anchored wheel zoom, pointer-capture drag pan
 * (with 3 px click-vs-drag detection for picking), keyboard navigation, and capped HiDPI DPR.
 */
export function useCanvas2dViewport({
  canvasRef,
  viewW,
  viewH,
  initialCamera,
  fitCameraFn,
  onPick,
  onEscape,
  panKeyStep = 48,
  maxZoom = 16,
  minZoom = 0.05,
}: UseCanvas2dViewportOptions): Canvas2dViewportHandle {
  const [cam, setCam] = useState<Camera2D>(initialCamera)
  const camRef = useRef<Camera2D>(cam)
  const dragRef = useRef<{ startX: number; startY: number; x: number; y: number; moved: boolean; rect: DOMRect } | null>(null)
  const pendingPanRef = useRef<{ dx: number; dy: number; scaleX: number; scaleY: number } | null>(null)
  const pendingWheelRef = useRef<{ cx: number; cy: number; factor: number } | null>(null)
  const rafRef = useRef<number | null>(null)
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1

  const flushRaf = useCallback(() => {
    rafRef.current = null
    const wheel = pendingWheelRef.current
    const pan = pendingPanRef.current
    pendingWheelRef.current = null
    pendingPanRef.current = null
    if (!wheel && !pan) return
    setCam((cur) => {
      let next = cur
      if (pan) {
        next = {
          ...next,
          x: next.x - (pan.dx * pan.scaleX) / next.zoom,
          y: next.y - (pan.dy * pan.scaleY) / next.zoom,
        }
      }
      if (wheel) {
        const nextZoom = Math.min(maxZoom, Math.max(minZoom, next.zoom * wheel.factor))
        const wx = next.x + wheel.cx / next.zoom
        const wy = next.y + wheel.cy / next.zoom
        next = { zoom: nextZoom, x: wx - wheel.cx / nextZoom, y: wy - wheel.cy / nextZoom }
      }
      return next
    })
  }, [maxZoom, minZoom])

  const scheduleFlush = useCallback(() => {
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(flushRaf)
    }
  }, [flushRaf])

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    },
    [],
  )

  useEffect(() => {
    camRef.current = cam
  }, [cam])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const cx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * viewW
      const cy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * viewH
      const factor = Math.exp(-e.deltaY * 0.0015)
      const prev = pendingWheelRef.current
      pendingWheelRef.current = prev ? { cx, cy, factor: prev.factor * factor } : { cx, cy, factor }
      scheduleFlush()
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [canvasRef, scheduleFlush, viewH, viewW])

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      moved: false,
      rect: e.currentTarget.getBoundingClientRect(),
    }
  }, [])

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      const d = dragRef.current
      if (!d) return
      const dx = e.clientX - d.x
      const dy = e.clientY - d.y
      if (Math.abs(e.clientX - d.startX) > 3 || Math.abs(e.clientY - d.startY) > 3) d.moved = true
      d.x = e.clientX
      d.y = e.clientY
      const scaleX = viewW / Math.max(1, d.rect.width)
      const scaleY = viewH / Math.max(1, d.rect.height)
      const prev = pendingPanRef.current
      pendingPanRef.current = prev ? { dx: prev.dx + dx, dy: prev.dy + dy, scaleX, scaleY } : { dx, dy, scaleX, scaleY }
      scheduleFlush()
    },
    [scheduleFlush, viewH, viewW],
  )

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      const d = dragRef.current
      dragRef.current = null
      if (d && !d.moved) onPick?.(e.clientX, e.clientY)
    },
    [onPick],
  )

  const onPointerCancel = useCallback(() => {
    dragRef.current = null
  }, [])

  const zoomIn = useCallback(
    (factor = 1.25) => setCam((c) => ({ ...c, zoom: Math.min(maxZoom, c.zoom * factor) })),
    [maxZoom],
  )
  const zoomOut = useCallback(
    (factor = 1.25) => setCam((c) => ({ ...c, zoom: Math.max(minZoom, c.zoom / factor) })),
    [minZoom],
  )
  const fitView = useCallback(() => setCam(fitCameraFn()), [fitCameraFn])

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      const step = panKeyStep / Math.max(0.1, camRef.current.zoom)
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setCam((c) => ({ ...c, x: c.x - step }))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        setCam((c) => ({ ...c, x: c.x + step }))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setCam((c) => ({ ...c, y: c.y - step }))
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setCam((c) => ({ ...c, y: c.y + step }))
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        zoomIn(1.25)
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault()
        zoomOut(1.25)
      } else if (e.key === '0') {
        e.preventDefault()
        fitView()
      } else if (e.key === 'Escape') {
        onEscape?.()
      }
    },
    [fitView, onEscape, panKeyStep, zoomIn, zoomOut],
  )

  return {
    cam,
    setCam,
    camRef,
    dpr,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onKeyDown,
    zoomIn,
    zoomOut,
    fitView,
  }
}
