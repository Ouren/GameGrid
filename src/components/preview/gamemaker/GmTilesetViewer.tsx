'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import type { PreviewSource } from '@/preview/types'

type TilesetSource = Extract<PreviewSource, { kind: 'gm-tileset' }>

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

/** Interactive tileset preview: renders the tileset sprite with a toggleable tile grid and hover cell readout. */
export function GmTilesetViewer({ source, onRendered }: { source: TilesetSource; onRendered: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const animCanvasRef = useRef<HTMLCanvasElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showGrid, setShowGrid] = useState(true)
  const [zoom, setZoom] = useState(2)
  const [hover, setHover] = useState<{ index: number; col: number; row: number } | null>(null)
  const [selectedAnim, setSelectedAnim] = useState(0)
  const [animPlaying, setAnimPlaying] = useState(true)
  const [animStep, setAnimStep] = useState(0)

  const anims = source.animations ?? []
  const activeAnim = anims[selectedAnim] ?? anims[0] ?? null
  const activeTileIndex = activeAnim?.frames.length ? activeAnim.frames[animStep % activeAnim.frames.length] ?? null : null

  const stepX = source.tileWidth + source.hsep
  const stepY = source.tileHeight + source.vsep

  useEffect(() => {
    if (!loaded || !activeAnim || !activeAnim.frames.length || !animPlaying) return
    const fps = Math.max(1, Math.min(60, source.animationSpeed || 15))
    const timer = window.setInterval(() => {
      setAnimStep((s) => (s + 1) % activeAnim.frames.length)
    }, Math.max(16, Math.round(1000 / fps)))
    return () => window.clearInterval(timer)
  }, [loaded, activeAnim, animPlaying, source.animationSpeed])

  useEffect(() => {
    const animCanvas = animCanvasRef.current
    const img = imgRef.current
    if (!loaded || !animCanvas || !img || activeTileIndex === null || stepX <= 0 || stepY <= 0) return
    const cols = Math.max(1, Math.floor((img.naturalWidth - source.xoff + source.hsep) / stepX))
    const col = activeTileIndex % cols
    const row = Math.floor(activeTileIndex / cols)
    const sx = source.xoff + col * stepX
    const sy = source.yoff + row * stepY
    const scale = Math.max(2, Math.min(4, Math.floor(64 / Math.max(1, Math.max(source.tileWidth, source.tileHeight)))))
    animCanvas.width = Math.max(1, source.tileWidth * scale)
    animCanvas.height = Math.max(1, source.tileHeight * scale)
    const ctx = animCanvas.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, animCanvas.width, animCanvas.height)
    if (sx >= 0 && sy >= 0 && sx + source.tileWidth <= img.naturalWidth && sy + source.tileHeight <= img.naturalHeight) {
      ctx.drawImage(img, sx, sy, source.tileWidth, source.tileHeight, 0, 0, animCanvas.width, animCanvas.height)
    }
  }, [loaded, activeTileIndex, stepX, stepY, source.xoff, source.yoff, source.hsep, source.tileWidth, source.tileHeight])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    const img = imgRef.current
    if (!canvas || !img) return
    const w = img.naturalWidth
    const h = img.naturalHeight
    const cw = Math.max(1, Math.round(w * zoom))
    const ch = Math.max(1, Math.round(h * zoom))
    canvas.width = cw
    canvas.height = ch
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, cw, ch)
    ctx.drawImage(img, 0, 0, cw, ch)

    if (showGrid && stepX > 0 && stepY > 0) {
      const cols = Math.floor((w - source.xoff + source.hsep) / stepX)
      const rows = Math.floor((h - source.yoff + source.vsep) / stepY)
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.7)'
      ctx.lineWidth = 1
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = (source.xoff + c * stepX) * zoom + 0.5
          const y = (source.yoff + r * stepY) * zoom + 0.5
          ctx.strokeRect(x, y, source.tileWidth * zoom, source.tileHeight * zoom)
        }
      }
      if (activeTileIndex !== null && cols > 0) {
        const ac = activeTileIndex % cols
        const ar = Math.floor(activeTileIndex / cols)
        const ax = (source.xoff + ac * stepX) * zoom
        const ay = (source.yoff + ar * stepY) * zoom
        ctx.strokeStyle = '#ffd60a'
        ctx.lineWidth = 2
        ctx.strokeRect(ax, ay, source.tileWidth * zoom, source.tileHeight * zoom)
      }
      if (hover) {
        const hx = (source.xoff + hover.col * stepX) * zoom
        const hy = (source.yoff + hover.row * stepY) * zoom
        ctx.strokeStyle = '#ff3b30'
        ctx.lineWidth = 2
        ctx.strokeRect(hx, hy, source.tileWidth * zoom, source.tileHeight * zoom)
      }
    }
  }, [zoom, showGrid, hover, activeTileIndex, source.tileWidth, source.tileHeight, source.xoff, source.yoff, source.hsep, source.vsep, stepX, stepY])

  useEffect(() => {
    let live = true
    const img = new Image()
    img.onload = () => {
      if (!live) return
      imgRef.current = img
      const autoZoom = Math.max(1, Math.min(4, Math.floor(Math.min(640 / img.naturalWidth, 400 / img.naturalHeight))))
      setZoom(autoZoom)
      setLoaded(true)
      onRendered()
    }
    img.onerror = () => {
      if (live) setError('Tileset image could not be loaded.')
    }
    img.src = source.imageUrl
    return () => {
      live = false
    }
  }, [source.imageUrl, onRendered])

  useEffect(() => {
    if (loaded) draw()
  }, [loaded, draw])

  const onMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const img = imgRef.current
    const canvas = canvasRef.current
    if (!img || !canvas || stepX <= 0 || stepY <= 0) return
    const rect = canvas.getBoundingClientRect()
    const px = (e.clientX - rect.left) / zoom - source.xoff
    const py = (e.clientY - rect.top) / zoom - source.yoff
    if (px < 0 || py < 0) return setHover(null)
    const col = Math.floor(px / stepX)
    const row = Math.floor(py / stepY)
    const inTileX = px - col * stepX
    const inTileY = py - row * stepY
    const cols = Math.floor((img.naturalWidth - source.xoff + source.hsep) / stepX)
    const rows = Math.floor((img.naturalHeight - source.yoff + source.vsep) / stepY)
    if (col < 0 || row < 0 || col >= cols || row >= rows || inTileX > source.tileWidth || inTileY > source.tileHeight) {
      setHover(null)
    } else {
      setHover({ index: row * cols + col, col, row })
    }
  }

  if (error) return <p role="alert">{error}</p>
  return (
    <div>
      <div className="gg-checker" style={{ overflow: 'auto', maxHeight: 'min(68vh, 640px)', padding: 8, display: 'grid', placeItems: 'center' }}>
        <canvas
          ref={canvasRef}
          aria-label={`Tileset ${source.name}`}
          style={{ imageRendering: 'pixelated', cursor: 'crosshair', display: 'block', margin: 'auto' }}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        />
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 8, fontSize: 13 }}>
        <label>
          <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} /> Tile grid ({source.tileWidth} × {source.tileHeight} px)
        </label>
        <span role="group" aria-label="Zoom" style={{ display: 'inline-flex', gap: 4 }}>
          {[1, 2, 4].map((z) => (
            <button key={z} type="button" onClick={() => setZoom(z)} aria-pressed={zoom === z} style={activeBtnStyle(zoom === z)}>
              {z}×
            </button>
          ))}
        </span>
        {hover ? (
          <span>
            Tile #{hover.index} (col {hover.col}, row {hover.row})
          </span>
        ) : (
          <span style={{ color: 'var(--mantine-color-dimmed)' }}>Hover a tile to inspect its index</span>
        )}
      </div>
      {anims.length > 0 && activeAnim ? (
        <div
          data-testid="gm-tileset-animations"
          style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--mantine-color-default-border, #333)', fontSize: 13 }}
        >
          <canvas
            ref={animCanvasRef}
            aria-label={`Animated tileset preview ${activeAnim.name}`}
            className="gg-checker"
            style={{ imageRendering: 'pixelated', borderRadius: 4, border: '1px solid var(--mantine-color-default-border, #444)' }}
          />
          <label>
            Animation{' '}
            <select
              value={selectedAnim}
              onChange={(e) => {
                setSelectedAnim(Number(e.target.value))
                setAnimStep(0)
              }}
            >
              {anims.map((a, idx) => (
                <option key={a.name} value={idx}>
                  {a.name} ({a.frames.length} frames)
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => setAnimPlaying((p) => !p)}>
            {animPlaying ? 'Pause' : 'Play'}
          </button>
          <span style={{ color: 'var(--mantine-color-dimmed)' }}>
            Tile #{activeTileIndex ?? 0} · {source.animationSpeed || 15} fps
          </span>
        </div>
      ) : null}
    </div>
  )
}
