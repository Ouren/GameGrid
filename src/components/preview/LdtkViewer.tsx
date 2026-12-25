'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { parseLdtk, type LdtkLevel, type ParsedLdtk } from '@/engine/ldtk/parse'
import type { PreviewSource } from '@/preview/types'

import { fitBoundsToCamera, loadImageBitmaps, useCanvas2dViewport } from './useCanvas2dViewport'

type LdtkSource = Extract<PreviewSource, { kind: 'ldtk' }>

const ALL_LEVELS = '__all__'

function computeBounds(levels: readonly LdtkLevel[], selectedLevel: string) {
  if (levels.length === 0) return { minX: 0, minY: 0, maxX: 1, maxY: 1 }
  if (levels.length === 1 && selectedLevel !== ALL_LEVELS) {
    const l = levels[0]!
    return { minX: 0, minY: 0, maxX: Math.max(1, l.pxWid), maxY: Math.max(1, l.pxHei) }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const l of levels) {
    minX = Math.min(minX, l.worldX)
    minY = Math.min(minY, l.worldY)
    maxX = Math.max(maxX, l.worldX + l.pxWid)
    maxY = Math.max(maxY, l.worldY + l.pxHei)
  }
  return { minX, minY, maxX: Math.max(minX + 1, maxX), maxY: Math.max(minY + 1, maxY) }
}

/**
 * Pure 2D canvas viewer for LDtk `.ldtk` projects and `.ldtkl` external levels.
 * Reuses `useCanvas2dViewport` for non-passive cursor-anchored zoom and `rAF`-coalesced pan.
 * Redraws only on interaction, resize, or selection changes (zero idle frames).
 */
export function LdtkViewer({ source, onRendered }: { source: LdtkSource; onRendered: () => void }) {
  return <LdtkBody key={source.url} source={source} onRendered={onRendered} />
}

function LdtkBody({ source, onRendered }: { source: LdtkSource; onRendered: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const renderedRef = useRef(false)
  const frameCountRef = useRef(0)
  const bitmapsRef = useRef<Map<string, ImageBitmap>>(new Map())
  const sizeRef = useRef({ w: 640, h: 420 })

  const [parsed, setParsed] = useState<ParsedLdtk | null>(null)
  const [tilesetImgs, setTilesetImgs] = useState<Map<number, ImageBitmap>>(new Map())
  const [selectedLevel, setSelectedLevel] = useState<string>(ALL_LEVELS)
  const [hiddenLayers, setHiddenLayers] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [size, setSize] = useState({ w: 640, h: 420 })

  const activeLevels = useMemo<LdtkLevel[]>(() => {
    if (!parsed) return []
    if (selectedLevel === ALL_LEVELS) return parsed.levels
    return parsed.levels.filter((l) => l.identifier === selectedLevel)
  }, [parsed, selectedLevel])

  const layerNames = useMemo(() => {
    const names = new Set<string>()
    for (const lvl of activeLevels) {
      for (const layer of lvl.layers) names.add(layer.identifier)
    }
    return [...names]
  }, [activeLevels])

  const viewBounds = useMemo(() => computeBounds(activeLevels, selectedLevel), [activeLevels, selectedLevel])

  const fitCameraFn = useCallback(
    () => fitBoundsToCamera(viewBounds, sizeRef.current.w, sizeRef.current.h, 24, 8),
    [viewBounds],
  )

  const vp = useCanvas2dViewport({
    canvasRef,
    viewW: size.w,
    viewH: size.h,
    initialCamera: { zoom: 1, x: 0, y: 0 },
    fitCameraFn,
    minZoom: 0.05,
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
        const doc = parseLdtk(new Uint8Array(buf), source.ext)
        const entries: [string, string][] = []
        for (const ts of doc.tilesets) {
          if (ts.relPath) entries.push([String(ts.uid), `${source.resolveBase}${encodeURIComponent(ts.relPath)}`])
        }
        const loaded = await loadImageBitmaps(entries, abort.signal)
        if (!active || abort.signal.aborted) {
          for (const bmp of loaded.values()) bmp.close()
          return
        }
        for (const bmp of bitmapsRef.current.values()) bmp.close()
        bitmapsRef.current = loaded
        const imgMap = new Map<number, ImageBitmap>()
        for (const [k, bmp] of loaded) imgMap.set(Number(k), bmp)

        const initialHidden = new Set<string>()
        for (const lvl of doc.levels) {
          for (const layer of lvl.layers) {
            if (!layer.visible) initialHidden.add(layer.identifier)
          }
        }
        const initialSel = doc.levels.length === 1 ? doc.levels[0]!.identifier : ALL_LEVELS
        const initialLevels = initialSel === ALL_LEVELS ? doc.levels : doc.levels.filter((l) => l.identifier === initialSel)
        const rect = containerRef.current?.getBoundingClientRect()
        const vw = rect ? Math.max(160, Math.round(rect.width)) : sizeRef.current.w
        const vh = rect ? Math.max(200, Math.round(rect.height)) : sizeRef.current.h
        sizeRef.current = { w: vw, h: vh }

        setParsed(doc)
        setTilesetImgs(imgMap)
        setHiddenLayers(initialHidden)
        setSelectedLevel(initialSel)
        setCam(fitBoundsToCamera(computeBounds(initialLevels, initialSel), vw, vh, 24, 8))
      })
      .catch((err) => {
        if (!active || abort.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Could not load LDtk file')
      })

    return () => {
      active = false
      abort.abort()
    }
  }, [source.url, source.ext, source.resolveBase, setCam])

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
    ctx.fillStyle = parsed.bgColor || '#1b1d21'
    ctx.fillRect(0, 0, size.w, size.h)

    ctx.save()
    ctx.scale(cam.zoom, cam.zoom)
    ctx.translate(-cam.x, -cam.y)
    ctx.imageSmoothingEnabled = false

    const useWorldPos = selectedLevel === ALL_LEVELS || activeLevels.length > 1
    for (const lvl of activeLevels) {
      const ox = useWorldPos ? lvl.worldX : 0
      const oy = useWorldPos ? lvl.worldY : 0

      ctx.save()
      ctx.translate(ox, oy)
      ctx.fillStyle = lvl.bgColor || '#262930'
      ctx.fillRect(0, 0, lvl.pxWid, lvl.pxHei)

      // LDtk lists layers top-to-bottom; draw bottom-to-top.
      for (let li = lvl.layers.length - 1; li >= 0; li--) {
        const layer = lvl.layers[li]!
        if (hiddenLayers.has(layer.identifier)) continue
        ctx.save()
        ctx.globalAlpha = layer.opacity

        if (layer.intGridCsv && layer.intGridCsv.length > 0 && layer.cWid > 0) {
          const g = layer.gridSize
          for (let i = 0; i < layer.intGridCsv.length; i++) {
            const v = layer.intGridCsv[i]!
            if (v <= 0) continue
            const cx = i % layer.cWid
            const cy = Math.floor(i / layer.cWid)
            ctx.fillStyle = layer.intGridColors?.[v] ?? '#4c6ef5'
            ctx.fillRect(cx * g, cy * g, g, g)
          }
        }

        if (layer.tiles.length > 0) {
          const img = layer.tilesetDefUid !== undefined ? tilesetImgs.get(layer.tilesetDefUid) : undefined
          const g = layer.gridSize
          for (const t of layer.tiles) {
            if (img) {
              const flipX = (t.f & 1) !== 0
              const flipY = (t.f & 2) !== 0
              if (flipX || flipY) {
                ctx.save()
                ctx.translate(t.px[0] + (flipX ? g : 0), t.px[1] + (flipY ? g : 0))
                ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1)
                ctx.drawImage(img, t.src[0], t.src[1], g, g, 0, 0, g, g)
                ctx.restore()
              } else {
                ctx.drawImage(img, t.src[0], t.src[1], g, g, t.px[0], t.px[1], g, g)
              }
            } else {
              ctx.fillStyle = '#6c757d'
              ctx.fillRect(t.px[0], t.px[1], g, g)
            }
          }
        }

        if (layer.entities.length > 0) {
          ctx.lineWidth = Math.max(1, 1.5 / cam.zoom)
          ctx.font = `${Math.max(9, Math.round(11 / cam.zoom))}px sans-serif`
          for (const ent of layer.entities) {
            const w = ent.width > 0 ? ent.width : layer.gridSize
            const h = ent.height > 0 ? ent.height : layer.gridSize
            ctx.strokeStyle = ent.color || '#74c0fc'
            ctx.fillStyle = 'rgba(116, 192, 252, 0.18)'
            ctx.fillRect(ent.px[0], ent.px[1], w, h)
            ctx.strokeRect(ent.px[0], ent.px[1], w, h)
            ctx.fillStyle = '#e7f5ff'
            ctx.fillText(ent.identifier, ent.px[0] + 2, ent.px[1] - 3)
          }
        }
        ctx.restore()
      }

      if (useWorldPos) {
        ctx.strokeStyle = 'rgba(255,255,255,0.28)'
        ctx.lineWidth = Math.max(1, 1 / cam.zoom)
        ctx.strokeRect(0, 0, lvl.pxWid, lvl.pxHei)
      }
      ctx.restore()
    }

    ctx.restore()
    frameCountRef.current += 1
    canvas.setAttribute('data-frames', String(frameCountRef.current))
    if (!renderedRef.current) {
      renderedRef.current = true
      onRendered()
    }
  }, [parsed, activeLevels, tilesetImgs, hiddenLayers, selectedLevel, cam, dpr, size, onRendered])

  if (error) {
    return (
      <p role="alert" style={{ padding: 12 }}>
        Could not load LDtk file: {error}
      </p>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12 }}>
        {parsed && parsed.levels.length > 1 && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            Level
            <select
              value={selectedLevel}
              onChange={(e) => {
                const next = e.target.value
                setSelectedLevel(next)
                const nextLevels = next === ALL_LEVELS ? parsed.levels : parsed.levels.filter((l) => l.identifier === next)
                setCam(fitBoundsToCamera(computeBounds(nextLevels, next), sizeRef.current.w, sizeRef.current.h, 24, 8))
              }}
            >
              <option value={ALL_LEVELS}>All levels (World)</option>
              {parsed.levels.map((l) => (
                <option key={l.identifier} value={l.identifier}>
                  {l.identifier}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="button" onClick={vp.fitView}>
          Fit
        </button>
        {layerNames.map((name) => (
          <label key={name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={!hiddenLayers.has(name)}
              onChange={(e) => {
                const checked = e.target.checked
                setHiddenLayers((prev) => {
                  const next = new Set(prev)
                  if (checked) next.delete(name)
                  else next.add(name)
                  return next
                })
              }}
            />
            {name}
          </label>
        ))}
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
