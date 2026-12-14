'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'

import {
  analyzeTextureStats,
  computeSpriteFrameRect,
  extractChannelPixels,
  extractDominantColors,
  isPixelArtSize,
  isPowerOfTwo,
  samplePixel,
  type DominantColorSwatch,
  type PreviewBg,
  type TextureChannel,
  type TexturePixelSample,
} from './textureInspectorMath'

const MAX_CANVAS_SIDE = 2048
const CHANNELS: readonly { id: TextureChannel; label: string }[] = [
  { id: 'rgba', label: 'RGBA' },
  { id: 'r', label: 'R' },
  { id: 'g', label: 'G' },
  { id: 'b', label: 'B' },
  { id: 'a', label: 'A' },
]
const BACKGROUNDS: readonly { id: PreviewBg; label: string }[] = [
  { id: 'checker', label: 'Checker' },
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
]

interface DecodedRaster {
  url: string
  naturalWidth: number
  naturalHeight: number
  canvasWidth: number
  canvasHeight: number
  rgba: Uint8ClampedArray
  hasVaryingAlpha: boolean
  palette: DominantColorSwatch[]
}

function decodeRasterFromImage(img: HTMLImageElement, url: string): DecodedRaster | null {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (nw <= 0 || nh <= 0) return null
  const scale = Math.min(1, MAX_CANVAS_SIDE / Math.max(nw, nh))
  const cw = Math.max(1, Math.round(nw * scale))
  const ch = Math.max(1, Math.round(nh * scale))
  try {
    const canvas = document.createElement('canvas')
    canvas.width = cw
    canvas.height = ch
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, cw, ch)
    const rgba = ctx.getImageData(0, 0, cw, ch).data
    const stats = analyzeTextureStats(rgba, cw, ch)
    const palette = extractDominantColors(rgba, cw, ch, 6)
    return {
      url,
      naturalWidth: nw,
      naturalHeight: nh,
      canvasWidth: cw,
      canvasHeight: ch,
      rgba,
      hasVaryingAlpha: stats.hasVaryingAlpha,
      palette,
    }
  } catch {
    return null
  }
}

function btnStyle(active: boolean): CSSProperties {
  return {
    padding: '2px 8px',
    fontSize: 12,
    borderRadius: 4,
    border: '1px solid var(--mantine-color-default-border, #444)',
    background: active ? 'var(--mantine-primary-color-filled, #228be6)' : 'transparent',
    color: active ? '#fff' : 'inherit',
    cursor: 'pointer',
  }
}

function bgStyleFor(bg: PreviewBg): { className?: string; style: CSSProperties } {
  if (bg === 'dark') return { style: { background: '#14161a' } }
  if (bg === 'light') return { style: { background: '#e9ecef' } }
  return { className: 'gg-checker', style: {} }
}

/**
 * Technical artist image previewer with RGBA/R/G/B/A channel isolation, 2x2 tileability
 * checker, background swatches, and live pixel eyedropper. Keeps standard `<img>` in default view.
 */
export function TextureInspector({ url, onRendered }: { url: string; onRendered: () => void }) {
  const imgRef = useRef<HTMLImageElement>(null)
  const channelCanvasRef = useRef<HTMLCanvasElement>(null)
  const spriteCanvasRef = useRef<HTMLCanvasElement>(null)

  const [failed, setFailed] = useState(false)
  const [dims, setDims] = useState<{ width: number; height: number } | null>(null)
  const [channel, setChannel] = useState<TextureChannel>('rgba')
  const [tiled, setTiled] = useState(false)
  const [bg, setBg] = useState<PreviewBg>('checker')
  const [sample, setSample] = useState<TexturePixelSample | null>(null)
  const [showPalette, setShowPalette] = useState(false)
  const [copiedHex, setCopiedHex] = useState<string | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [showSpriteSheet, setShowSpriteSheet] = useState(false)
  const [spriteCols, setSpriteCols] = useState(4)
  const [spriteRows, setSpriteRows] = useState(1)
  const [spriteFps, setSpriteFps] = useState(8)
  const [spriteFrame, setSpriteFrame] = useState(0)
  const [spritePlaying, setSpritePlaying] = useState(false)
  const [decodedRaster, setDecodedRaster] = useState<DecodedRaster | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!showSpriteSheet || !spritePlaying) return
    const fps = Math.max(1, Math.min(30, spriteFps))
    const total = Math.max(1, spriteCols * spriteRows)
    const timer = window.setInterval(() => {
      setSpriteFrame((prev) => (prev + 1) % total)
    }, Math.round(1000 / fps))
    return () => window.clearInterval(timer)
  }, [showSpriteSheet, spritePlaying, spriteFps, spriteCols, spriteRows])

  const spriteRect = useMemo(
    () => (showSpriteSheet && dims ? computeSpriteFrameRect(dims.width, dims.height, spriteCols, spriteRows, spriteFrame) : null),
    [showSpriteSheet, dims, spriteCols, spriteRows, spriteFrame],
  )

  useEffect(() => {
    if (!showSpriteSheet || !spriteRect) return
    const img = imgRef.current
    const canvas = spriteCanvasRef.current
    if (!img || !canvas || !img.complete || img.naturalWidth <= 0) return
    canvas.width = spriteRect.sw
    canvas.height = spriteRect.sh
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = !(spriteRect.sw <= 256 && spriteRect.sh <= 256)
    ctx.clearRect(0, 0, spriteRect.sw, spriteRect.sh)
    ctx.drawImage(img, spriteRect.sx, spriteRect.sy, spriteRect.sw, spriteRect.sh, 0, 0, spriteRect.sw, spriteRect.sh)
  }, [showSpriteSheet, spriteRect])

  const ensureRaster = useCallback((): DecodedRaster | null => {
    if (decodedRaster && decodedRaster.url === url) return decodedRaster
    const el = imgRef.current
    if (!el || !el.complete || el.naturalWidth <= 0) return null
    const decoded = decodeRasterFromImage(el, url)
    if (decoded) setDecodedRaster(decoded)
    return decoded
  }, [decodedRaster, url])

  const loaded = useCallback(
    (el: HTMLImageElement) => {
      setDims({ width: el.naturalWidth, height: el.naturalHeight })
      onRendered()
    },
    [onRendered],
  )

  useEffect(() => {
    const el = imgRef.current
    if (el?.complete) {
      if (el.naturalWidth > 0) loaded(el)
      else setFailed(true)
    }
  }, [loaded])

  const pixelArt = dims ? isPixelArtSize(dims.width, dims.height) : false

  const channelDataUrl = useMemo(() => {
    if (channel === 'rgba' || !tiled || !decodedRaster || decodedRaster.url !== url) return null
    try {
      const c = document.createElement('canvas')
      c.width = decodedRaster.canvasWidth
      c.height = decodedRaster.canvasHeight
      const ctx = c.getContext('2d')
      if (!ctx) return null
      const isolated = extractChannelPixels(decodedRaster.rgba, channel)
      const imgData = new ImageData(new Uint8ClampedArray(isolated), decodedRaster.canvasWidth, decodedRaster.canvasHeight)
      ctx.putImageData(imgData, 0, 0)
      return c.toDataURL()
    } catch {
      return null
    }
  }, [channel, tiled, url, decodedRaster])

  useEffect(() => {
    if (channel === 'rgba' || tiled || !decodedRaster || decodedRaster.url !== url) return
    const canvas = channelCanvasRef.current
    if (!canvas) return
    canvas.width = decodedRaster.canvasWidth
    canvas.height = decodedRaster.canvasHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const isolated = extractChannelPixels(decodedRaster.rgba, channel)
    ctx.putImageData(new ImageData(new Uint8ClampedArray(isolated), decodedRaster.canvasWidth, decodedRaster.canvasHeight), 0, 0)
  }, [channel, tiled, url, decodedRaster])

  const selectChannel = (next: TextureChannel) => {
    if (next !== 'rgba') ensureRaster()
    setChannel(next)
  }

  const handlePointerMove = (clientX: number, clientY: number, rect: DOMRect) => {
    if (rect.width <= 0 || rect.height <= 0) return
    const r = ensureRaster()
    if (!r) return
    const normX = ((clientX - rect.left) / rect.width) * (tiled ? 2 : 1)
    const normY = ((clientY - rect.top) / rect.height) * (tiled ? 2 : 1)
    const fracX = normX - Math.floor(normX)
    const fracY = normY - Math.floor(normY)
    const cx = Math.min(r.canvasWidth - 1, Math.max(0, Math.floor(fracX * r.canvasWidth)))
    const cy = Math.min(r.canvasHeight - 1, Math.max(0, Math.floor(fracY * r.canvasHeight)))
    const hit = samplePixel(r.rgba, r.canvasWidth, r.canvasHeight, cx, cy)
    if (!hit) return
    const realX = Math.min(r.naturalWidth - 1, Math.floor((cx / r.canvasWidth) * r.naturalWidth))
    const realY = Math.min(r.naturalHeight - 1, Math.floor((cy / r.canvasHeight) * r.naturalHeight))
    setSample({ ...hit, x: realX, y: realY })
  }

  if (failed) return <p role="alert">This image could not be loaded.</p>

  const bgProps = bgStyleFor(bg)
  const tileSrc = channel === 'rgba' ? url : (channelDataUrl ?? url)
  const activePalette = showPalette && decodedRaster?.url === url ? decodedRaster.palette : []

  const copySwatch = (hex: string) => {
    void navigator.clipboard?.writeText(hex).catch(() => undefined)
    setCopiedHex(hex)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopiedHex(null), 1800)
  }

  return (
    <div data-testid="texture-inspector" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div
        data-testid="texture-inspector-bar"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
          <span style={{ opacity: 0.7, marginRight: 2 }}>Channel</span>
          {CHANNELS.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={channel === c.id}
              data-testid={`channel-${c.id}`}
              style={btnStyle(channel === c.id)}
              onClick={() => selectChannel(c.id)}
            >
              {c.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={tiled}
            data-testid="toggle-tile-2x2"
            style={{ ...btnStyle(tiled), marginLeft: 6 }}
            onClick={() => {
              if (!tiled && channel !== 'rgba') ensureRaster()
              setTiled((v) => !v)
            }}
          >
            Tile 2x2
          </button>
          <button
            type="button"
            aria-pressed={showPalette}
            data-testid="toggle-palette"
            style={btnStyle(showPalette)}
            onClick={() => {
              if (!showPalette) ensureRaster()
              setShowPalette((v) => !v)
            }}
          >
            Palette
          </button>
          <button
            type="button"
            aria-pressed={showSpriteSheet}
            data-testid="toggle-spritesheet"
            style={btnStyle(showSpriteSheet)}
            onClick={() => {
              setShowSpriteSheet((v) => {
                if (v) setSpritePlaying(false)
                return !v
              })
            }}
          >
            Sprite Sheet
          </button>
          <span style={{ opacity: 0.7, marginLeft: 6, marginRight: 2 }}>Bg</span>
          {BACKGROUNDS.map((b) => (
            <button
              key={b.id}
              type="button"
              aria-pressed={bg === b.id}
              data-testid={`texture-bg-${b.id}`}
              style={btnStyle(bg === b.id)}
              onClick={() => setBg(b.id)}
            >
              {b.label}
            </button>
          ))}
        </div>

        <div
          data-testid="texture-pixel-readout"
          style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, opacity: 0.85 }}
        >
          {dims
            ? `${dims.width}x${dims.height} · ${isPowerOfTwo(dims.width) && isPowerOfTwo(dims.height) ? 'POT' : 'NPOT'}`
            : null}
          {sample ? ` · ${sample.x},${sample.y} rgba(${sample.r},${sample.g},${sample.b},${sample.a}) ${sample.hex}` : null}
        </div>
      </div>

      {showPalette && (
        <div
          data-testid="texture-palette"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 12 }}
        >
          <span style={{ opacity: 0.7 }}>Palette</span>
          {activePalette.length === 0 ? (
            <span style={{ opacity: 0.7 }}>No opaque colors detected.</span>
          ) : (
            activePalette.map((sw) => (
              <button
                key={sw.hex}
                type="button"
                data-testid="palette-swatch"
                title={`Copy ${sw.hex} (${Math.round(sw.share * 100)}%)`}
                onClick={() => copySwatch(sw.hex)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '2px 7px',
                  fontSize: 11,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  borderRadius: 4,
                  border: '1px solid var(--mantine-color-default-border, #444)',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 14,
                    height: 14,
                    borderRadius: 2,
                    border: '1px solid rgba(128, 128, 128, 0.5)',
                    background: sw.hex,
                  }}
                />
                <span>{sw.hex}</span>
                <span style={{ opacity: 0.65 }}>{Math.round(sw.share * 100)}%</span>
              </button>
            ))
          )}
          {copiedHex ? (
            <span role="status" data-testid="palette-copied" style={{ opacity: 0.85 }}>
              Copied {copiedHex}
            </span>
          ) : null}
        </div>
      )}

      {showSpriteSheet && (
        <div
          data-testid="spritesheet-controls"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12 }}
        >
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span>Cols</span>
            <input
              type="number"
              aria-label="Sprite sheet columns"
              min={1}
              max={32}
              value={spriteCols}
              onChange={(e) => {
                setSpriteCols(Math.max(1, Math.min(32, Number(e.target.value) || 1)))
                setSpriteFrame(0)
              }}
              style={{ width: 52 }}
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span>Rows</span>
            <input
              type="number"
              aria-label="Sprite sheet rows"
              min={1}
              max={32}
              value={spriteRows}
              onChange={(e) => {
                setSpriteRows(Math.max(1, Math.min(32, Number(e.target.value) || 1)))
                setSpriteFrame(0)
              }}
              style={{ width: 52 }}
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span>FPS</span>
            <input
              type="number"
              aria-label="Sprite sheet FPS"
              min={1}
              max={30}
              value={spriteFps}
              onChange={(e) => setSpriteFps(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
              style={{ width: 52 }}
            />
          </label>
          <button
            type="button"
            data-testid="spritesheet-play"
            style={btnStyle(spritePlaying)}
            onClick={() => setSpritePlaying((p) => !p)}
          >
            {spritePlaying ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            data-testid="spritesheet-prev"
            style={btnStyle(false)}
            onClick={() => {
              setSpritePlaying(false)
              const total = Math.max(1, spriteCols * spriteRows)
              setSpriteFrame((f) => (f - 1 + total) % total)
            }}
          >
            Prev
          </button>
          <button
            type="button"
            data-testid="spritesheet-next"
            style={btnStyle(false)}
            onClick={() => {
              setSpritePlaying(false)
              const total = Math.max(1, spriteCols * spriteRows)
              setSpriteFrame((f) => (f + 1) % total)
            }}
          >
            Next
          </button>
          {spriteRect ? (
            <span data-testid="spritesheet-readout" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, opacity: 0.85 }}>
              Frame {spriteRect.frameIndex + 1}/{spriteRect.frameCount} · {spriteRect.sw}x{spriteRect.sh}px
            </span>
          ) : null}
        </div>
      )}

      <div
        className={bgProps.className}
        style={{
          ...bgProps.style,
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 8,
          position: 'relative',
        }}
        onMouseLeave={() => setSample(null)}
      >
        {/* Keep source <img> mounted (hidden only when channel canvas or tiled view replaces it) so decoding stays warm */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={imgRef}
          src={url}
          alt="Image preview"
          data-pixel-art={pixelArt ? 'true' : 'false'}
          onLoad={(e) => loaded(e.currentTarget)}
          onError={() => setFailed(true)}
          onMouseMove={(e) => handlePointerMove(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())}
          style={
            channel === 'rgba' && !tiled && !showSpriteSheet
              ? {
                  maxWidth: '100%',
                  maxHeight: 'min(72vh, 900px)',
                  minWidth: 192,
                  minHeight: 192,
                  objectFit: 'contain',
                  imageRendering: pixelArt ? 'pixelated' : 'auto',
                }
              : { display: 'none' }
          }
        />

        {showSpriteSheet && (
          <canvas
            ref={spriteCanvasRef}
            data-testid="spritesheet-canvas"
            aria-label="Sprite sheet animated frame preview"
            style={{
              maxWidth: '100%',
              maxHeight: 'min(72vh, 900px)',
              minWidth: 192,
              minHeight: 192,
              objectFit: 'contain',
              imageRendering: spriteRect && spriteRect.sw <= 256 && spriteRect.sh <= 256 ? 'pixelated' : 'auto',
            }}
          />
        )}

        {channel !== 'rgba' && !tiled && !showSpriteSheet && (
          <canvas
            ref={channelCanvasRef}
            data-testid="texture-channel-canvas"
            aria-label={`Channel ${channel.toUpperCase()} preview`}
            onMouseMove={(e) => handlePointerMove(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())}
            style={{
              maxWidth: '100%',
              maxHeight: 'min(72vh, 900px)',
              minWidth: 192,
              minHeight: 192,
              objectFit: 'contain',
              imageRendering: pixelArt ? 'pixelated' : 'auto',
            }}
          />
        )}

        {tiled && !showSpriteSheet && (
          <div
            data-testid="texture-tile-grid"
            onMouseMove={(e) => handlePointerMove(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 0,
              position: 'relative',
              maxWidth: 'min(100%, 72vh)',
              border: '1px solid rgba(128, 128, 128, 0.35)',
            }}
          >
            {[0, 1, 2, 3].map((idx) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={idx}
                src={tileSrc}
                alt={`Tile ${idx + 1}`}
                draggable={false}
                style={{
                  display: 'block',
                  width: '100%',
                  height: 'auto',
                  imageRendering: pixelArt ? 'pixelated' : 'auto',
                }}
              />
            ))}
            <div
              aria-hidden
              style={{
                position: 'absolute',
                left: '50%',
                top: 0,
                bottom: 0,
                width: 1,
                background: 'rgba(116, 192, 252, 0.45)',
                pointerEvents: 'none',
              }}
            />
            <div
              aria-hidden
              style={{
                position: 'absolute',
                top: '50%',
                left: 0,
                right: 0,
                height: 1,
                background: 'rgba(116, 192, 252, 0.45)',
                pointerEvents: 'none',
              }}
            />
          </div>
        )}
      </div>
    </div>
  )
}
