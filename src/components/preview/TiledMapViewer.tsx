'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { parseTiled, TILED_FLIP_MASK, type ParsedTiled, type TiledTilesetRef } from '@/engine/tiled/parse'
import type { PreviewSource } from '@/preview/types'

import { boundedUnzlib } from './boundedUnzlib'
import { fitBoundsToCamera, loadImageBitmaps, useCanvas2dViewport } from './useCanvas2dViewport'

type TiledSource = Extract<PreviewSource, { kind: 'tiled-map' }>

const FALLBACK_COLORS = [
  '#4f6d7a',
  '#6b8f71',
  '#b56576',
  '#e56b6f',
  '#eaac8b',
  '#5f7470',
  '#8d99ae',
  '#7f5539',
  '#588157',
  '#3d5a80',
]

function fallbackTileColor(gid: number): string {
  return FALLBACK_COLORS[Math.abs(gid * 2654435761) % FALLBACK_COLORS.length]!
}

function joinRelativeDir(baseRef: string, childRef: string): string {
  const normBase = baseRef.replace(/\\/g, '/')
  const slash = normBase.lastIndexOf('/')
  if (slash < 0) return childRef
  const dir = normBase.slice(0, slash)
  const parts = [...dir.split('/'), ...childRef.replace(/\\/g, '/').split('/')]
  const out: string[] = []
  for (const seg of parts) {
    if (!seg || seg === '.') continue
    if (seg === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
    else out.push(seg)
  }
  return out.join('/')
}

/**
 * Pure 2D canvas viewer for Tiled `.tmx`, `.tmj`, and `.tsj` maps and tilesets.
 * Reuses `useCanvas2dViewport` for non-passive cursor-anchored zoom and `rAF`-coalesced pan.
 * Redraws only on interaction, resize, or layer toggle (zero idle frames).
 */
export function TiledMapViewer({ source, onRendered }: { source: TiledSource; onRendered: () => void }) {
  return <TiledMapBody key={source.url} source={source} onRendered={onRendered} />
}

function TiledMapBody({ source, onRendered }: { source: TiledSource; onRendered: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const renderedRef = useRef(false)
  const frameCountRef = useRef(0)
  const bitmapsRef = useRef<Map<string, ImageBitmap>>(new Map())
  const sizeRef = useRef({ w: 640, h: 420 })

  const [parsed, setParsed] = useState<ParsedTiled | null>(null)
  const [tilesets, setTilesets] = useState<TiledTilesetRef[]>([])
  const [images, setImages] = useState<Map<number, ImageBitmap>>(new Map())
  const [layerVis, setLayerVis] = useState<boolean[]>([])
  const [showObjects, setShowObjects] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [size, setSize] = useState({ w: 640, h: 420 })

  const worldBounds = useMemo(() => {
    if (!parsed) return { w: 1, h: 1 }
    if (parsed.kind === 'tileset') {
      const ts = tilesets[0] ?? parsed.tilesets[0]
      const w = ts?.imageWidth || Math.max(1, parsed.width * parsed.tileWidth)
      const h = ts?.imageHeight || Math.max(1, parsed.height * parsed.tileHeight)
      return { w, h }
    }
    return {
      w: Math.max(1, parsed.width * parsed.tileWidth),
      h: Math.max(1, parsed.height * parsed.tileHeight),
    }
  }, [parsed, tilesets])

  const fitCameraFn = useCallback(
    () =>
      fitBoundsToCamera(
        { minX: 0, minY: 0, maxX: worldBounds.w, maxY: worldBounds.h },
        sizeRef.current.w,
        sizeRef.current.h,
        24,
        8,
      ),
    [worldBounds.w, worldBounds.h],
  )

  const vp = useCanvas2dViewport({
    canvasRef,
    viewW: size.w,
    viewH: size.h,
    initialCamera: { zoom: 1, x: 0, y: 0 },
    fitCameraFn,
    minZoom: 0.1,
    maxZoom: 16,
  })
  const { setCam, cam, dpr } = vp

  useEffect(() => {
    return () => {
      for (const bmp of bitmapsRef.current.values()) bmp.close()
      bitmapsRef.current = new Map()
    }
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      const w = Math.max(160, Math.round(r.width))
      const h = Math.max(200, Math.round(r.height))
      if (sizeRef.current.w !== w || sizeRef.current.h !== h) {
        sizeRef.current = { w, h }
        setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    let active = true

    fetch(source.url, { signal: abort.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.arrayBuffer()
      })
      .then(async (buf) => {
        if (!active || abort.signal.aborted) return
        const doc = parseTiled(new Uint8Array(buf), source.format, boundedUnzlib)
        if (!doc) throw new Error('File does not match the Tiled format')

        const resolvedTs: TiledTilesetRef[] = doc.tilesets.map((ts) => ({ ...ts }))
        await Promise.all(
          resolvedTs.map(async (ts) => {
            if (!ts.image && ts.source && ts.source.toLowerCase().endsWith('.tsj')) {
              try {
                const tsRes = await fetch(`${source.resolveBase}${encodeURIComponent(ts.source)}`, { signal: abort.signal })
                if (tsRes.ok) {
                  const tsDoc = parseTiled(new Uint8Array(await tsRes.arrayBuffer()), 'tsj', boundedUnzlib)
                  const extTs = tsDoc?.tilesets[0]
                  if (extTs) {
                    ts.name = ts.name ?? extTs.name
                    ts.image = extTs.image ? joinRelativeDir(ts.source, extTs.image) : undefined
                    ts.imageWidth = extTs.imageWidth
                    ts.imageHeight = extTs.imageHeight
                    ts.tileWidth = extTs.tileWidth ?? ts.tileWidth
                    ts.tileHeight = extTs.tileHeight ?? ts.tileHeight
                    ts.columns = extTs.columns ?? ts.columns
                    ts.margin = extTs.margin ?? ts.margin
                    ts.spacing = extTs.spacing ?? ts.spacing
                  }
                }
              } catch {
                // Keep fallback tile shading when external tileset is unavailable.
              }
            }
          }),
        )

        const imgEntries: [string, string][] = []
        for (const ts of resolvedTs) {
          if (ts.image) imgEntries.push([String(ts.firstgid), `${source.resolveBase}${encodeURIComponent(ts.image)}`])
        }
        const loaded = await loadImageBitmaps(imgEntries, abort.signal)
        if (!active || abort.signal.aborted) {
          for (const bmp of loaded.values()) bmp.close()
          return
        }
        for (const bmp of bitmapsRef.current.values()) bmp.close()
        bitmapsRef.current = loaded
        const imgMap = new Map<number, ImageBitmap>()
        for (const [k, bmp] of loaded) imgMap.set(Number(k), bmp)

        setParsed(doc)
        setTilesets(resolvedTs)
        setImages(imgMap)
        setLayerVis(doc.layers.map((l) => l.visible))

        const rect = containerRef.current?.getBoundingClientRect()
        const vw = rect ? Math.max(160, Math.round(rect.width)) : sizeRef.current.w
        const vh = rect ? Math.max(200, Math.round(rect.height)) : sizeRef.current.h
        sizeRef.current = { w: vw, h: vh }
        const bw =
          doc.kind === 'tileset'
            ? resolvedTs[0]?.imageWidth || Math.max(1, doc.width * doc.tileWidth)
            : Math.max(1, doc.width * doc.tileWidth)
        const bh =
          doc.kind === 'tileset'
            ? resolvedTs[0]?.imageHeight || Math.max(1, doc.height * doc.tileHeight)
            : Math.max(1, doc.height * doc.tileHeight)
        setCam(fitBoundsToCamera({ minX: 0, minY: 0, maxX: bw, maxY: bh }, vw, vh, 24, 8))
      })
      .catch((err) => {
        if (!active || abort.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Could not load Tiled file')
      })

    return () => {
      active = false
      abort.abort()
    }
  }, [source.url, source.format, source.resolveBase, setCam])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !parsed) return
    const nextW = Math.round(size.w * dpr)
    const nextH = Math.round(size.h * dpr)
    if (canvas.width !== nextW || canvas.height !== nextH) {
      canvas.width = nextW
      canvas.height = nextH
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#1b1d21'
    ctx.fillRect(0, 0, size.w, size.h)

    ctx.save()
    ctx.scale(cam.zoom, cam.zoom)
    ctx.translate(-cam.x, -cam.y)
    ctx.imageSmoothingEnabled = false

    ctx.fillStyle = parsed.backgroundColor || '#262930'
    ctx.fillRect(0, 0, worldBounds.w, worldBounds.h)

    const visMinX = cam.x
    const visMinY = cam.y
    const visMaxX = cam.x + size.w / cam.zoom
    const visMaxY = cam.y + size.h / cam.zoom

    if (parsed.kind === 'tileset') {
      const ts = tilesets[0]
      const img = ts ? images.get(ts.firstgid) : undefined
      if (img) ctx.drawImage(img, 0, 0)
      const tw = parsed.tileWidth
      const th = parsed.tileHeight
      if (tw > 0 && th > 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.2)'
        ctx.lineWidth = 1 / cam.zoom
        for (let x = 0; x <= worldBounds.w; x += tw) {
          ctx.beginPath()
          ctx.moveTo(x, 0)
          ctx.lineTo(x, worldBounds.h)
          ctx.stroke()
        }
        for (let y = 0; y <= worldBounds.h; y += th) {
          ctx.beginPath()
          ctx.moveTo(0, y)
          ctx.lineTo(worldBounds.w, y)
          ctx.stroke()
        }
      }
    } else {
      const sortedTs = [...tilesets].sort((a, b) => a.firstgid - b.firstgid)
      const findTileset = (gid: number): TiledTilesetRef | undefined => {
        let best: TiledTilesetRef | undefined
        for (const ts of sortedTs) {
          if (ts.firstgid <= gid) best = ts
          else break
        }
        return best
      }

      for (let li = 0; li < parsed.layers.length; li++) {
        const layer = parsed.layers[li]!
        if (layerVis[li] === false) continue
        ctx.save()
        ctx.globalAlpha = layer.opacity

        if (layer.type === 'tilelayer' && layer.data) {
          const tw = parsed.tileWidth
          const th = parsed.tileHeight
          const lw = layer.width || parsed.width
          if (lw > 0 && tw > 0 && th > 0) {
            const lh = Math.ceil(layer.data.length / lw)
            const colStart = Math.max(0, Math.floor(visMinX / tw))
            const colEnd = Math.min(lw - 1, Math.ceil(visMaxX / tw))
            const rowStart = Math.max(0, Math.floor(visMinY / th))
            const rowEnd = Math.min(lh - 1, Math.ceil(visMaxY / th))

            for (let row = rowStart; row <= rowEnd; row++) {
              const rowOffset = row * lw
              for (let col = colStart; col <= colEnd; col++) {
                const i = rowOffset + col
                if (i >= layer.data.length) break
                const gid = layer.data[i]! & TILED_FLIP_MASK
                if (gid === 0) continue
                const dx = col * tw
                const dy = row * th
                const ts = findTileset(gid)
                const img = ts ? images.get(ts.firstgid) : undefined
                const tTw = ts?.tileWidth ?? tw
                const tTh = ts?.tileHeight ?? th
                if (ts && img && tTw > 0 && tTh > 0) {
                  const localId = gid - ts.firstgid
                  const margin = ts.margin ?? 0
                  const spacing = ts.spacing ?? 0
                  const strideX = tTw + spacing
                  const strideY = tTh + spacing
                  const cols =
                    ts.columns && ts.columns > 0
                      ? ts.columns
                      : Math.max(1, Math.floor((img.width - margin * 2 + spacing) / strideX))
                  const sx = margin + (localId % cols) * strideX
                  const sy = margin + Math.floor(localId / cols) * strideY
                  ctx.drawImage(img, sx, sy, tTw, tTh, dx, dy, tw, th)
                } else {
                  ctx.fillStyle = fallbackTileColor(gid)
                  ctx.fillRect(dx, dy, tw, th)
                }
              }
            }
          }
        } else if (layer.type === 'objectgroup' && showObjects && layer.objects) {
          ctx.lineWidth = Math.max(1, 1.5 / cam.zoom)
          ctx.font = `${Math.max(9, Math.round(11 / cam.zoom))}px sans-serif`
          for (const obj of layer.objects) {
            const w = obj.width > 0 ? obj.width : 8
            const h = obj.height > 0 ? obj.height : 8
            ctx.strokeStyle = '#ffd166'
            ctx.fillStyle = 'rgba(255, 209, 102, 0.16)'
            ctx.fillRect(obj.x, obj.y, w, h)
            ctx.strokeRect(obj.x, obj.y, w, h)
            if (obj.name) {
              ctx.fillStyle = '#fff3c4'
              ctx.fillText(obj.name, obj.x + 2, obj.y - 3)
            }
          }
        }
        ctx.restore()
      }
    }

    ctx.restore()
    frameCountRef.current += 1
    canvas.setAttribute('data-frames', String(frameCountRef.current))
    if (!renderedRef.current) {
      renderedRef.current = true
      onRendered()
    }
  }, [parsed, tilesets, images, layerVis, showObjects, cam, dpr, size, worldBounds, onRendered])

  if (error) {
    return (
      <p role="alert" style={{ padding: 12 }}>
        Could not load Tiled file: {error}
      </p>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12 }}>
        <button type="button" onClick={vp.fitView}>
          Fit
        </button>
        {parsed?.kind === 'map' && parsed.objectCount > 0 && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
            <input type="checkbox" checked={showObjects} onChange={(e) => setShowObjects(e.target.checked)} />
            Objects ({parsed.objectCount})
          </label>
        )}
        {parsed && parsed.layers.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {parsed.layers.map((layer, idx) => (
              <label key={`${layer.id}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={layerVis[idx] !== false}
                  onChange={(e) => {
                    const checked = e.target.checked
                    setLayerVis((prev) => prev.map((v, i) => (i === idx ? checked : v)))
                  }}
                />
                {layer.name}
              </label>
            ))}
          </div>
        )}
      </div>
      <div
        ref={containerRef}
        style={{ width: '100%', height: 420, overflow: 'hidden', borderRadius: 4, border: '1px solid rgba(255,255,255,0.1)' }}
      >
        <canvas
          ref={canvasRef}
          tabIndex={0}
          style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab', outline: 'none' }}
          onPointerDown={vp.onPointerDown}
          onPointerMove={vp.onPointerMove}
          onPointerUp={vp.onPointerUp}
          onPointerCancel={vp.onPointerCancel}
          onKeyDown={vp.onKeyDown}
        />
      </div>
    </div>
  )
}
