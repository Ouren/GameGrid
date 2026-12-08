'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

import { fetchCapped } from '@/components/preview/quake/fetchCapped'
import { gmAbgrToCss } from '@/engine/gamemaker/helpers'
import { decodeRoomForRender, decodeTileCell, type DecodedGmRoom, type DecodedInstanceItem, type DecodedRoomLayer } from '@/engine/gamemaker/roomDecode'
import { LIMITS } from '@/engine/limits'
import type { PreviewSource } from '@/preview/types'

import { ViewerBar, type ViewerShortcut } from '../ViewerBar'
import { sampleGmPath } from './GmPathViewer'
import { runGmRoomWorker } from './runGmRoomWorker'

type RoomSource = Extract<PreviewSource, { kind: 'gm-room' }>

const VIEW_W = 840
const VIEW_H = 520
const MAX_CONCURRENT_IMAGES = 6
const PLACEHOLDER_SIZE = 32

const GM_ROOM_SHORTCUTS: readonly ViewerShortcut[] = [
  { keys: 'Drag', action: 'Pan room' },
  { keys: 'Scroll', action: 'Zoom at cursor' },
  { keys: 'Arrow keys', action: 'Pan room (when canvas has focus)' },
  { keys: '+ / −', action: 'Zoom in or out' },
  { keys: '0', action: 'Fit room to view' },
  { keys: 'Click', action: 'Inspect instance or asset' },
  { keys: 'Esc', action: 'Clear selection or close layers' },
]

interface Camera2D {
  /** Pixels on canvas per room pixel. */
  zoom: number
  /** Room-space coordinate at the top-left of the canvas. */
  x: number
  y: number
}

interface SelectedItem {
  kind: 'instance' | 'asset'
  layerName: string
  name: string
  objectName?: string
  objectFileId?: string | number
  x: number
  y: number
  scaleX: number
  scaleY: number
  rotation: number
  hasCreationCode?: boolean
}

function fitCamera(roomW: number, roomH: number, viewW: number, viewH: number): Camera2D {
  const pad = 24
  const zoom = Math.min(4, Math.max(0.05, Math.min((viewW - pad * 2) / Math.max(1, roomW), (viewH - pad * 2) / Math.max(1, roomH))))
  return {
    zoom,
    x: (roomW - viewW / zoom) / 2,
    y: (roomH - viewH / zoom) / 2,
  }
}

async function loadSpriteBitmaps(
  sprites: RoomSource['sprites'],
  signal: AbortSignal,
  onBatch: (loaded: Map<string, ImageBitmap>) => void,
): Promise<Map<string, ImageBitmap>> {
  const entries = Object.entries(sprites)
  const out = new Map<string, ImageBitmap>()
  let cursor = 0
  const worker = async () => {
    while (cursor < entries.length && !signal.aborted) {
      const idx = cursor++
      const [key, info] = entries[idx]!
      try {
        const res = await fetch(info.url, { signal })
        if (!res.ok) continue
        const bmp = await createImageBitmap(await res.blob())
        if (signal.aborted) {
          bmp.close()
          return
        }
        out.set(key, bmp)
      } catch {
        // Missing/broken sprite degrades to placeholder
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_IMAGES, entries.length) }, () => worker()))
  if (!signal.aborted) onBatch(out)
  return out
}

/** Interactive 2D Canvas viewer for GameMaker GMRoom files (backgrounds, tiles, assets, instances, paths, views). */
export function GmRoomViewer({
  source,
  onRendered,
  onEmpty,
}: {
  source: RoomSource
  onRendered: () => void
  onEmpty: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bitmapsRef = useRef<Map<string, ImageBitmap>>(new Map())
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const renderedOnceRef = useRef(false)

  const [room, setRoom] = useState<DecodedGmRoom | null>(null)
  const [imagesTick, setImagesTick] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [cam, setCam] = useState<Camera2D>(() => fitCamera(source.width, source.height, VIEW_W, VIEW_H))
  const [layerVis, setLayerVis] = useState<Record<number, boolean>>({})
  const [showGrid, setShowGrid] = useState(false)
  const [showViews, setShowViews] = useState(true)
  const [showLabels, setShowLabels] = useState(false)
  const [showLayersPanel, setShowLayersPanel] = useState(false)
  const [selected, setSelected] = useState<SelectedItem | null>(null)

  const camRef = useRef(cam)
  useEffect(() => {
    camRef.current = cam
  }, [cam])

  // Decode room .yy in worker + load referenced sprite bitmaps in parallel.
  useEffect(() => {
    const abort = new AbortController()
    renderedOnceRef.current = false

    const decodeOne = async (url: string): Promise<DecodedGmRoom> => {
      const bytes = await fetchCapped(url, LIMITS.textBytes, abort.signal)
      if (typeof Worker !== 'undefined') return runGmRoomWorker(bytes, { signal: abort.signal })
      return decodeRoomForRender(new TextDecoder('utf-8').decode(bytes))
    }

    const decodePromise = (async () => {
      const parentList = source.parentUrls ?? []
      const [childRoom, ...parentRooms] = await Promise.all([
        decodeOne(source.url),
        ...parentList.map((u) => decodeOne(u).catch(() => null)),
      ])
      if (abort.signal.aborted) return
      let mergedLayers = childRoom.layers
      const validParents = parentRooms.filter((p): p is DecodedGmRoom => p !== null)
      if (validParents.length > 0) {
        const byName = new Map(childRoom.layers.map((l) => [l.name, l]))
        const inherited: DecodedRoomLayer[] = []
        let nextSyntheticId = -1
        for (const pr of validParents) {
          for (const pl of pr.layers) {
            if (byName.has(pl.name)) continue
            inherited.push({ ...pl, id: nextSyntheticId-- })
          }
        }
        mergedLayers = [...childRoom.layers, ...inherited].sort((a, b) => b.depth - a.depth)
      }
      const decoded: DecodedGmRoom = { ...childRoom, layers: mergedLayers }
      const initialVis: Record<number, boolean> = {}
      for (const l of decoded.layers) initialVis[l.id] = l.visible
      setLayerVis(initialVis)
      setRoom(decoded)
      setCam(fitCamera(decoded.width, decoded.height, VIEW_W, VIEW_H))
    })()

    const imagesPromise = loadSpriteBitmaps(source.sprites, abort.signal, (loaded) => {
      bitmapsRef.current = loaded
      setImagesTick((n) => n + 1)
    })

    Promise.all([decodePromise, imagesPromise]).catch((e: unknown) => {
      if (abort.signal.aborted) return
      setError(e instanceof Error ? e.message : 'Room could not be loaded.')
      onEmpty()
    })

    return () => {
      abort.abort()
      for (const bmp of bitmapsRef.current.values()) bmp.close()
      bitmapsRef.current = new Map()
    }
  }, [source, onEmpty])

  // Non-passive wheel zoom anchored at cursor
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const cx = ((e.clientX - rect.left) / rect.width) * VIEW_W
      const cy = ((e.clientY - rect.top) / rect.height) * VIEW_H
      const cur = camRef.current
      const factor = Math.exp(-e.deltaY * 0.0015)
      const nextZoom = Math.min(16, Math.max(0.05, cur.zoom * factor))
      const worldX = cur.x + cx / cur.zoom
      const worldY = cur.y + cy / cur.zoom
      setCam({ zoom: nextZoom, x: worldX - cx / nextZoom, y: worldY - cy / nextZoom })
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [])

  const drawLayer = useCallback(
    (ctx: CanvasRenderingContext2D, layer: DecodedRoomLayer, viewRect: { minX: number; minY: number; maxX: number; maxY: number }) => {
      const bitmaps = bitmapsRef.current
      if (layer.kind === 'Background') {
        const bgCss = gmAbgrToCss(layer.colour, true)
        if (layer.spritePath) {
          const bmp = bitmaps.get(layer.spritePath)
          if (bmp) {
            ctx.save()
            if (layer.stretch) {
              ctx.drawImage(bmp, 0, 0, room!.width, room!.height)
            } else if (layer.htiled || layer.vtiled) {
              const startX = layer.htiled ? Math.floor((viewRect.minX - layer.x) / bmp.width) * bmp.width + layer.x : layer.x
              const endX = layer.htiled ? viewRect.maxX : layer.x + bmp.width
              const startY = layer.vtiled ? Math.floor((viewRect.minY - layer.y) / bmp.height) * bmp.height + layer.y : layer.y
              const endY = layer.vtiled ? viewRect.maxY : layer.y + bmp.height
              for (let yy = startY; yy < endY; yy += bmp.height) {
                for (let xx = startX; xx < endX; xx += bmp.width) {
                  ctx.drawImage(bmp, xx, yy)
                }
              }
            } else {
              ctx.drawImage(bmp, layer.x, layer.y)
            }
            ctx.restore()
            return
          }
        }
        ctx.fillStyle = bgCss
        ctx.fillRect(0, 0, room!.width, room!.height)
        return
      }

      if (layer.kind === 'Tile') {
        if (!layer.tilesetPath || layer.data.length === 0) return
        const ts = source.tilesets[layer.tilesetPath]
        if (!ts) return
        const bmp = bitmaps.get(ts.spritePath)
        if (!bmp) return
        const tw = ts.tileWidth
        const th = ts.tileHeight
        const stepX = tw + ts.hsep
        const stepY = th + ts.vsep
        const sheetCols = Math.max(1, Math.floor((bmp.width - ts.xoff + ts.hsep) / Math.max(1, stepX)))
        const c0 = Math.max(0, Math.floor((viewRect.minX - layer.x) / tw))
        const c1 = Math.min(layer.cols - 1, Math.ceil((viewRect.maxX - layer.x) / tw))
        const r0 = Math.max(0, Math.floor((viewRect.minY - layer.y) / th))
        const r1 = Math.min(layer.rows - 1, Math.ceil((viewRect.maxY - layer.y) / th))

        for (let r = r0; r <= r1; r++) {
          const rowOff = r * layer.cols
          for (let c = c0; c <= c1; c++) {
            const raw = layer.data[rowOff + c]!
            if (raw === 0) continue
            const cell = decodeTileCell(raw)
            if (cell.index === 0) continue
            const sc = cell.index % sheetCols
            const sr = Math.floor(cell.index / sheetCols)
            const sx = ts.xoff + sc * stepX
            const sy = ts.yoff + sr * stepY
            const dx = layer.x + c * tw
            const dy = layer.y + r * th
            if (!cell.mirror && !cell.flip && !cell.rotate) {
              ctx.drawImage(bmp, sx, sy, tw, th, dx, dy, tw, th)
            } else {
              ctx.save()
              ctx.translate(dx + tw / 2, dy + th / 2)
              if (cell.rotate) ctx.rotate(Math.PI / 2)
              ctx.scale(cell.mirror ? -1 : 1, cell.flip ? -1 : 1)
              ctx.drawImage(bmp, sx, sy, tw, th, -tw / 2, -th / 2, tw, th)
              ctx.restore()
            }
          }
        }
        return
      }

      if (layer.kind === 'Asset') {
        for (const a of layer.assets) {
          if (!a.spritePath) continue
          const info = source.sprites[a.spritePath]
          const bmp = bitmaps.get(a.spritePath)
          const ox = info?.xorigin ?? 0
          const oy = info?.yorigin ?? 0
          const w = bmp?.width ?? info?.width ?? PLACEHOLDER_SIZE
          const h = bmp?.height ?? info?.height ?? PLACEHOLDER_SIZE
          ctx.save()
          ctx.translate(layer.x + a.x, layer.y + a.y)
          if (a.angle) ctx.rotate((-a.angle * Math.PI) / 180)
          ctx.scale(a.scaleX, a.scaleY)
          if (bmp) {
            ctx.drawImage(bmp, -ox, -oy)
          } else {
            ctx.fillStyle = 'rgba(168, 85, 247, 0.35)'
            ctx.strokeStyle = 'rgba(168, 85, 247, 0.9)'
            ctx.fillRect(-ox, -oy, w, h)
            ctx.strokeRect(-ox, -oy, w, h)
          }
          ctx.restore()
        }
        return
      }

      if (layer.kind === 'Instance') {
        for (const inst of layer.instances) {
          const objInfo = inst.objectPath ? source.objects[inst.objectPath] : undefined
          const sprPath = objInfo?.spritePath ?? null
          const sprInfo = sprPath ? source.sprites[sprPath] : undefined
          const bmp = sprPath ? bitmaps.get(sprPath) : undefined
          const ox = sprInfo?.xorigin ?? 0
          const oy = sprInfo?.yorigin ?? 0
          const w = bmp?.width ?? sprInfo?.width ?? PLACEHOLDER_SIZE
          const h = bmp?.height ?? sprInfo?.height ?? PLACEHOLDER_SIZE
          ctx.save()
          ctx.translate(layer.x + inst.x, layer.y + inst.y)
          if (inst.rotation) ctx.rotate((-inst.rotation * Math.PI) / 180)
          ctx.scale(inst.scaleX, inst.scaleY)
          if (bmp) {
            ctx.drawImage(bmp, -ox, -oy)
          } else {
            ctx.fillStyle = 'rgba(56, 189, 248, 0.25)'
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)'
            ctx.lineWidth = 1 / Math.max(0.2, cam.zoom)
            ctx.fillRect(-w / 2, -h / 2, w, h)
            ctx.strokeRect(-w / 2, -h / 2, w, h)
          }
          ctx.restore()

          if (showLabels) {
            ctx.save()
            ctx.fillStyle = 'rgba(0,0,0,0.75)'
            const fontPx = Math.max(8, 11 / cam.zoom)
            ctx.font = `${fontPx}px system-ui, sans-serif`
            const label = inst.objectName
            const tw = ctx.measureText(label).width
            ctx.fillRect(layer.x + inst.x - tw / 2 - 2, layer.y + inst.y - fontPx - 2, tw + 4, fontPx + 4)
            ctx.fillStyle = '#f8fafc'
            ctx.fillText(label, layer.x + inst.x - tw / 2, layer.y + inst.y - 1)
            ctx.restore()
          }
        }
        return
      }

      if (layer.kind === 'Path' && layer.pathPath) {
        const p = source.paths[layer.pathPath]
        if (!p || p.points.length < 2) return
        const pts = sampleGmPath(p.points, p.closed, p.kind === 1, p.precision)
        ctx.save()
        ctx.strokeStyle = gmAbgrToCss(layer.colour, false)
        ctx.lineWidth = Math.max(1, 2 / cam.zoom)
        ctx.beginPath()
        ctx.moveTo(layer.x + pts[0]!.x, layer.y + pts[0]!.y)
        for (let i = 1; i < pts.length; i++) ctx.lineTo(layer.x + pts[i]!.x, layer.y + pts[i]!.y)
        ctx.stroke()
        ctx.restore()
      }
    },
    [room, source.sprites, source.tilesets, source.objects, source.paths, cam.zoom, showLabels],
  )

  // Render on demand (scaled by devicePixelRatio for crisp HiDPI / 150% display).
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !room) return
    const dpr = Math.min(3, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1)
    canvas.width = Math.round(VIEW_W * dpr)
    canvas.height = Math.round(VIEW_H * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#0f1115'
    ctx.fillRect(0, 0, VIEW_W, VIEW_H)

    ctx.save()
    ctx.imageSmoothingEnabled = false
    ctx.scale(cam.zoom, cam.zoom)
    ctx.translate(-cam.x, -cam.y)

    // Room backdrop
    ctx.fillStyle = '#1a1d24'
    ctx.fillRect(0, 0, room.width, room.height)

    const viewRect = {
      minX: cam.x,
      minY: cam.y,
      maxX: cam.x + VIEW_W / cam.zoom,
      maxY: cam.y + VIEW_H / cam.zoom,
    }

    for (const layer of room.layers) {
      if (!layerVis[layer.id]) continue
      drawLayer(ctx, layer, viewRect)
    }

    // Room grid overlay
    if (showGrid) {
      const step = room.width > 2048 || room.height > 2048 ? 64 : 32
      ctx.strokeStyle = 'rgba(255,255,255,0.12)'
      ctx.lineWidth = 1 / cam.zoom
      for (let gx = step; gx < room.width; gx += step) {
        ctx.beginPath()
        ctx.moveTo(gx, 0)
        ctx.lineTo(gx, room.height)
        ctx.stroke()
      }
      for (let gy = step; gy < room.height; gy += step) {
        ctx.beginPath()
        ctx.moveTo(0, gy)
        ctx.lineTo(room.width, gy)
        ctx.stroke()
      }
    }

    // Room boundary
    ctx.strokeStyle = 'rgba(255,255,255,0.45)'
    ctx.lineWidth = 1.5 / cam.zoom
    ctx.strokeRect(0, 0, room.width, room.height)

    // Camera viewports overlay
    if (showViews && room.views.length) {
      for (const v of room.views) {
        if (!v.visible && room.enableViews) continue
        ctx.strokeStyle = '#fbbf24'
        ctx.lineWidth = 2 / cam.zoom
        ctx.setLineDash([6 / cam.zoom, 4 / cam.zoom])
        ctx.strokeRect(v.xview, v.yview, v.wview, v.hview)
        ctx.setLineDash([])
      }
    }

    // Selection highlight
    if (selected) {
      ctx.strokeStyle = '#ff3b30'
      ctx.lineWidth = 2 / cam.zoom
      const r = Math.max(12, 16 / cam.zoom)
      ctx.strokeRect(selected.x - r, selected.y - r, r * 2, r * 2)
    }

    ctx.restore()

    if (!renderedOnceRef.current) {
      renderedOnceRef.current = true
      onRendered()
    }
  }, [room, imagesTick, cam, layerVis, showGrid, showViews, selected, drawLayer, onRendered])

  const pickAt = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas || !room) return
    const rect = canvas.getBoundingClientRect()
    const cx = ((clientX - rect.left) / rect.width) * VIEW_W
    const cy = ((clientY - rect.top) / rect.height) * VIEW_H
    const wx = cam.x + cx / cam.zoom
    const wy = cam.y + cy / cam.zoom

    // Hit-test front-to-back across visible instance and asset layers.
    for (let li = room.layers.length - 1; li >= 0; li--) {
      const layer = room.layers[li]!
      if (!layerVis[layer.id]) continue
      if (layer.kind === 'Instance') {
        for (let i = layer.instances.length - 1; i >= 0; i--) {
          const inst: DecodedInstanceItem = layer.instances[i]!
          const objInfo = inst.objectPath ? source.objects[inst.objectPath] : undefined
          const sprInfo = objInfo?.spritePath ? source.sprites[objInfo.spritePath] : undefined
          const w = (sprInfo?.width ?? PLACEHOLDER_SIZE) * Math.abs(inst.scaleX || 1)
          const h = (sprInfo?.height ?? PLACEHOLDER_SIZE) * Math.abs(inst.scaleY || 1)
          const ox = (sprInfo?.xorigin ?? w / 2) * Math.abs(inst.scaleX || 1)
          const oy = (sprInfo?.yorigin ?? h / 2) * Math.abs(inst.scaleY || 1)
          const left = layer.x + inst.x - ox
          const top = layer.y + inst.y - oy
          if (wx >= left && wx <= left + w && wy >= top && wy <= top + h) {
            setSelected({
              kind: 'instance',
              layerName: layer.name,
              name: inst.name,
              objectName: inst.objectName,
              objectFileId: objInfo?.fileId,
              x: inst.x,
              y: inst.y,
              scaleX: inst.scaleX,
              scaleY: inst.scaleY,
              rotation: inst.rotation,
              hasCreationCode: inst.hasCreationCode,
            })
            return
          }
        }
      } else if (layer.kind === 'Asset') {
        for (let i = layer.assets.length - 1; i >= 0; i--) {
          const a = layer.assets[i]!
          const sprInfo = a.spritePath ? source.sprites[a.spritePath] : undefined
          const w = (sprInfo?.width ?? PLACEHOLDER_SIZE) * Math.abs(a.scaleX || 1)
          const h = (sprInfo?.height ?? PLACEHOLDER_SIZE) * Math.abs(a.scaleY || 1)
          const ox = (sprInfo?.xorigin ?? 0) * Math.abs(a.scaleX || 1)
          const oy = (sprInfo?.yorigin ?? 0) * Math.abs(a.scaleY || 1)
          const left = layer.x + a.x - ox
          const top = layer.y + a.y - oy
          if (wx >= left && wx <= left + w && wy >= top && wy <= top + h) {
            setSelected({
              kind: 'asset',
              layerName: layer.name,
              name: a.name,
              x: a.x,
              y: a.y,
              scaleX: a.scaleX,
              scaleY: a.scaleY,
              rotation: a.angle,
            })
            return
          }
        }
      }
    }
    setSelected(null)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { x: e.clientX, y: e.clientY, moved: false }
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) d.moved = true
    d.x = e.clientX
    d.y = e.clientY
    const rect = e.currentTarget.getBoundingClientRect()
    const scaleX = VIEW_W / Math.max(1, rect.width)
    const scaleY = VIEW_H / Math.max(1, rect.height)
    setCam((c) => ({ ...c, x: c.x - (dx * scaleX) / c.zoom, y: c.y - (dy * scaleY) / c.zoom }))
  }
  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current
    dragRef.current = null
    if (d && !d.moved) pickAt(e.clientX, e.clientY)
  }

  const onCanvasKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const panStep = 64 / Math.max(0.1, cam.zoom)
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      setCam((c) => ({ ...c, x: c.x - panStep }))
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      setCam((c) => ({ ...c, x: c.x + panStep }))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setCam((c) => ({ ...c, y: c.y - panStep }))
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setCam((c) => ({ ...c, y: c.y + panStep }))
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault()
      setCam((c) => ({ ...c, zoom: Math.min(16, c.zoom * 1.25) }))
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault()
      setCam((c) => ({ ...c, zoom: Math.max(0.05, c.zoom / 1.25) }))
    } else if (e.key === '0' && room) {
      e.preventDefault()
      setCam(fitCamera(room.width, room.height, VIEW_W, VIEW_H))
    } else if (e.key === 'Escape') {
      setSelected(null)
    }
  }

  const notices = useMemo(() => {
    const list: string[] = []
    if (source.incomplete) list.push('Some room asset lookups hit the time limit; placeholders are shown for unresolved items.')
    if (source.missingSprites.length) list.push(`${source.missingSprites.length} referenced sprite(s) had no image file in the index.`)
    if (room?.truncated) list.push('This room exceeded display caps and was partially truncated.')
    return list
  }, [source.incomplete, source.missingSprites.length, room?.truncated])

  if (error) return <p role="alert">{error}</p>

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <ViewerBar
        ariaLabel="Room viewer controls"
        testId="gm-room-controls-bar"
        shortcuts={GM_ROOM_SHORTCUTS}
        shortcutsTitle="Room viewer shortcuts"
        shortcutsLabel="Room viewer keyboard shortcuts"
        shortcutsTriggerTestId="gm-room-shortcuts-trigger"
        shortcutsPopoverTestId="gm-room-shortcuts-popover"
      >
        <button type="button" onClick={() => room && setCam(fitCamera(room.width, room.height, VIEW_W, VIEW_H))}>
          Fit room
        </button>
        <button type="button" onClick={() => setCam((c) => ({ ...c, zoom: 1 }))}>
          1:1
        </button>
        <button type="button" onClick={() => setCam((c) => ({ ...c, zoom: Math.min(16, c.zoom * 1.5) }))} aria-label="Zoom in">
          +
        </button>
        <button type="button" onClick={() => setCam((c) => ({ ...c, zoom: Math.max(0.05, c.zoom / 1.5) }))} aria-label="Zoom out">
          −
        </button>
        <span style={{ color: 'var(--mantine-color-dimmed)' }}>{Math.round(cam.zoom * 100)}%</span>
        <label>
          <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} /> Grid
        </label>
        {room && room.views.length > 0 && (
          <label>
            <input type="checkbox" checked={showViews} onChange={(e) => setShowViews(e.target.checked)} /> Views ({room.views.length})
          </label>
        )}
        <label>
          <input type="checkbox" checked={showLabels} onChange={(e) => setShowLabels(e.target.checked)} /> Labels
        </label>
        {room && room.layers.length > 0 && (
          <button type="button" onClick={() => setShowLayersPanel((v) => !v)} aria-expanded={showLayersPanel}>
            Layers ({room.layers.length})
          </button>
        )}
      </ViewerBar>

      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <canvas
          ref={canvasRef}
          tabIndex={0}
          role="application"
          aria-label={`GameMaker room ${source.name}. Use arrow keys to pan, plus and minus to zoom, 0 to fit room, click an instance to inspect.`}
          style={{
            width: '100%',
            maxWidth: VIEW_W,
            aspectRatio: `${VIEW_W} / ${VIEW_H}`,
            borderRadius: 4,
            cursor: 'grab',
            touchAction: 'none',
            imageRendering: 'pixelated',
            display: 'block',
            flex: '1 1 480px',
          }}
          onKeyDown={onCanvasKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            dragRef.current = null
          }}
        />

        {showLayersPanel && room && (
          <div
            data-testid="gm-room-layers"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setShowLayersPanel(false)
            }}
            style={{
              minWidth: 200,
              maxWidth: 260,
              maxHeight: VIEW_H,
              overflowY: 'auto',
              border: '1px solid var(--mantine-color-default-border, #333)',
              borderRadius: 4,
              padding: 8,
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontWeight: 600 }}>Layers (front to back)</span>
              <button type="button" onClick={() => setShowLayersPanel(false)} aria-label="Close layers panel">
                ×
              </button>
            </div>
            {[...room.layers].reverse().map((l) => (
              <label key={l.id} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                <input
                  type="checkbox"
                  checked={layerVis[l.id] ?? true}
                  onChange={(e) => setLayerVis((prev) => ({ ...prev, [l.id]: e.target.checked }))}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.name}</span>
                <span style={{ color: 'var(--mantine-color-dimmed)', marginLeft: 'auto', fontSize: 11 }}>
                  {l.kind} · {l.depth}
                </span>
              </label>
            ))}
          </div>
        )}
      </div>

      {selected && (
        <div
          data-testid="gm-room-inspector"
          role="status"
          aria-live="polite"
          style={{
            padding: '6px 10px',
            borderRadius: 4,
            border: '1px solid var(--mantine-color-default-border, #333)',
            fontSize: 13,
            display: 'flex',
            gap: 12,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <strong>{selected.kind === 'instance' ? selected.objectName : selected.name}</strong>
          {selected.objectFileId !== undefined && (
            <Link className="gg-link" href={`/files/${selected.objectFileId}`}>
              Open object
            </Link>
          )}
          <span>Layer: {selected.layerName}</span>
          <span>
            Pos: ({Math.round(selected.x)}, {Math.round(selected.y)})
          </span>
          {(selected.scaleX !== 1 || selected.scaleY !== 1) && (
            <span>
              Scale: ({selected.scaleX.toFixed(2)}, {selected.scaleY.toFixed(2)})
            </span>
          )}
          {selected.rotation !== 0 && <span>Rot: {selected.rotation.toFixed(1)}°</span>}
          {selected.hasCreationCode && <span>Creation code present (not read)</span>}
          <button type="button" onClick={() => setSelected(null)} aria-label="Clear selection" style={{ marginLeft: 'auto' }}>
            Clear
          </button>
        </div>
      )}

      {notices.map((n) => (
        <p key={n} style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)', margin: 0 }}>
          {n}
        </p>
      ))}
    </div>
  )
}
