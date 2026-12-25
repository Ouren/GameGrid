'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { unzlibSync } from 'three/examples/jsm/libs/fflate.module.js'

import { parseTiled, TILED_FLIP_MASK, type ParsedTiled, type TiledTilesetRef } from '@/engine/tiled/parse'
import type { PreviewSource } from '@/preview/types'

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

function loadImg(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

/**
 * Pure 2D canvas viewer for Tiled `.tmx`, `.tmj`, and `.tsj` maps and tilesets.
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
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  const [parsed, setParsed] = useState<ParsedTiled | null>(null)
  const [tilesets, setTilesets] = useState<TiledTilesetRef[]>([])
  const [images, setImages] = useState<Map<number, HTMLImageElement>>(new Map())
  const [layerVis, setLayerVis] = useState<boolean[]>([])
  const [showObjects, setShowObjects] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cam, setCam] = useState({ x: 0, y: 0, zoom: 1 })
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

  const fitToView = useCallback(
    (viewW: number, viewH: number, bw: number, bh: number) => {
      const pad = 24
      const z = Math.max(0.1, Math.min(8, Math.min((viewW - pad * 2) / bw, (viewH - pad * 2) / bh)))
      setCam({ x: (viewW - bw * z) / 2, y: (viewH - bh * z) / 2, zoom: z })
    },
    [],
  )

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect
      if (!r) return
      setSize({ w: Math.max(160, Math.round(r.width)), h: Math.max(200, Math.round(r.height)) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    let active = true
    const inflate = (comp: Uint8Array, maxOut: number) => {
      const out = unzlibSync(comp)
      if (out.byteLength > maxOut * 2) throw new Error('Tiled layer exceeds safety bound')
      return out
    }

    fetch(source.url, { signal: abort.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.arrayBuffer()
      })
      .then(async (buf) => {
        if (!active || abort.signal.aborted) return
        const doc = parseTiled(new Uint8Array(buf), source.format, inflate)
        if (!doc) throw new Error('File does not match the Tiled format')

        const resolvedTs: TiledTilesetRef[] = doc.tilesets.map((ts) => ({ ...ts }))
        const imgMap = new Map<number, HTMLImageElement>()

        await Promise.all(
          resolvedTs.map(async (ts) => {
            if (!ts.image && ts.source && ts.source.toLowerCase().endsWith('.tsj')) {
              try {
                const tsRes = await fetch(`${source.resolveBase}${encodeURIComponent(ts.source)}`, { signal: abort.signal })
                if (tsRes.ok) {
                  const tsDoc = parseTiled(new Uint8Array(await tsRes.arrayBuffer()), 'tsj', inflate)
                  const extTs = tsDoc?.tilesets[0]
                  if (extTs) {
                    ts.name = ts.name ?? extTs.name
                    ts.image = extTs.image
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
            if (ts.image) {
              const img = await loadImg(`${source.resolveBase}${encodeURIComponent(ts.image)}`)
              if (img) imgMap.set(ts.firstgid, img)
            }
          }),
        )

        if (!active || abort.signal.aborted) return
        setParsed(doc)
        setTilesets(resolvedTs)
        setImages(imgMap)
        setLayerVis(doc.layers.map((l) => l.visible))
        const bw =
          doc.kind === 'tileset'
            ? resolvedTs[0]?.imageWidth || Math.max(1, doc.width * doc.tileWidth)
            : Math.max(1, doc.width * doc.tileWidth)
        const bh =
          doc.kind === 'tileset'
            ? resolvedTs[0]?.imageHeight || Math.max(1, doc.height * doc.tileHeight)
            : Math.max(1, doc.height * doc.tileHeight)
        fitToView(size.w, size.h, bw, bh)
      })
      .catch((err) => {
        if (!active || abort.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Could not load Tiled file')
      })

    return () => {
      active = false
      abort.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.url, source.format, source.resolveBase])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !parsed) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(size.w * dpr)
    canvas.height = Math.round(size.h * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.w, size.h)
    ctx.fillStyle = '#1b1d21'
    ctx.fillRect(0, 0, size.w, size.h)

    ctx.save()
    ctx.translate(cam.x, cam.y)
    ctx.scale(cam.zoom, cam.zoom)
    ctx.imageSmoothingEnabled = false

    ctx.fillStyle = parsed.backgroundColor || '#262930'
    ctx.fillRect(0, 0, worldBounds.w, worldBounds.h)

    if (parsed.kind === 'tileset') {
      const ts = tilesets[0]
      const img = ts ? images.get(ts.firstgid) : undefined
      if (img) {
        ctx.drawImage(img, 0, 0)
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.2)'
      ctx.lineWidth = 1 / cam.zoom
      const tw = Math.max(1, parsed.tileWidth)
      const th = Math.max(1, parsed.tileHeight)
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
          for (let i = 0; i < layer.data.length; i++) {
            const rawGid = layer.data[i]!
            const gid = rawGid & TILED_FLIP_MASK
            if (gid === 0) continue
            const col = i % lw
            const row = Math.floor(i / lw)
            const dx = col * tw
            const dy = row * th
            const ts = findTileset(gid)
            const img = ts ? images.get(ts.firstgid) : undefined
            if (ts && img) {
              const localId = gid - ts.firstgid
              const tTw = ts.tileWidth ?? tw
              const tTh = ts.tileHeight ?? th
              const margin = ts.margin ?? 0
              const spacing = ts.spacing ?? 0
              const cols = ts.columns && ts.columns > 0 ? ts.columns : Math.max(1, Math.floor((img.naturalWidth - margin * 2 + spacing) / (tTw + spacing)))
              const sx = margin + (localId % cols) * (tTw + spacing)
              const sy = margin + Math.floor(localId / cols) * (tTh + spacing)
              ctx.drawImage(img, sx, sy, tTw, tTh, dx, dy, tw, th)
            } else {
              ctx.fillStyle = fallbackTileColor(gid)
              ctx.fillRect(dx, dy, tw, th)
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
  }, [parsed, tilesets, images, layerVis, showObjects, cam, size, worldBounds, onRendered])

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
        <button type="button" onClick={() => fitToView(size.w, size.h, worldBounds.w, worldBounds.h)}>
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
          style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab' }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            dragRef.current = { x: e.clientX, y: e.clientY, px: cam.x, py: cam.y }
          }}
          onPointerMove={(e) => {
            const d = dragRef.current
            if (!d) return
            setCam((prev) => ({ ...prev, x: d.px + (e.clientX - d.x), y: d.py + (e.clientY - d.y) }))
          }}
          onPointerUp={() => {
            dragRef.current = null
          }}
          onPointerCancel={() => {
            dragRef.current = null
          }}
          onWheel={(e) => {
            e.preventDefault()
            const rect = e.currentTarget.getBoundingClientRect()
            const mx = e.clientX - rect.left
            const my = e.clientY - rect.top
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
            setCam((prev) => {
              const nextZoom = Math.max(0.1, Math.min(16, prev.zoom * factor))
              const wx = (mx - prev.x) / prev.zoom
              const wy = (my - prev.y) / prev.zoom
              return { zoom: nextZoom, x: mx - wx * nextZoom, y: my - wy * nextZoom }
            })
          }}
        />
      </div>
    </div>
  )
}
