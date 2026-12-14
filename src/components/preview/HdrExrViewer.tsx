'use client'

import { useEffect, useRef, useState } from 'react'

import { HDR_HEADER_MAX_BYTES, readHdrExrInfo } from '@/engine/image/hdrExr'
import type { PreviewSource } from '@/preview/types'

import { HDR_VIEWER_MAX_PIXELS, tonemapHdrToRgba, type HdrToneMode } from './hdrTonemap'
import { ViewerBar, type ViewerShortcut } from './ViewerBar'

type HdrImageSource = Extract<PreviewSource, { kind: 'hdr-image' }>

interface DecodedHdr {
  width: number
  height: number
  channels: number
  hasAlpha: boolean
  flipY: boolean
  data: Float32Array | Uint16Array
}

const TONE_MODES: { id: Exclude<HdrToneMode, 'alpha'>; label: string }[] = [
  { id: 'aces', label: 'ACES' },
  { id: 'reinhard', label: 'Reinhard' },
  { id: 'linear', label: 'Linear' },
]

const SHORTCUTS: readonly ViewerShortcut[] = [
  { keys: '[ / ]', action: 'Adjust exposure (-/+0.5 EV)' },
  { keys: '0', action: 'Reset exposure to 0.0 EV' },
  { keys: '1 / 2 / 3', action: 'ACES / Reinhard / Linear' },
]

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT') return (target as HTMLInputElement).type !== 'range'
  return tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function formatEv(ev: number): string {
  const rounded = Math.round(ev * 10) / 10
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)} EV`
}

/** Interactive exposure & tone-mapping viewer for Radiance `.hdr` and OpenEXR `.exr` files. */
export function HdrExrViewer({ source, onRendered }: { source: HdrImageSource; onRendered: () => void }) {
  return <HdrExrCanvas key={`${source.format}:${source.url}`} source={source} onRendered={onRendered} />
}

function HdrExrCanvas({ source, onRendered }: { source: HdrImageSource; onRendered: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const renderedOnceRef = useRef(false)
  const onRenderedRef = useRef(onRendered)

  const [decoded, setDecoded] = useState<DecodedHdr | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [exposureEv, setExposureEv] = useState(0)
  const [mode, setMode] = useState<HdrToneMode>('aces')

  useEffect(() => {
    onRenderedRef.current = onRendered
  }, [onRendered])

  useEffect(() => {
    const abort = new AbortController()
    let active = true

    async function load() {
      const res = await fetch(source.url, { signal: abort.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buffer = await res.arrayBuffer()
      if (!active || abort.signal.aborted) return

      const headerSlice = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, HDR_HEADER_MAX_BYTES))
      const header = readHdrExrInfo(headerSlice, source.format)
      if (header.width * header.height > HDR_VIEWER_MAX_PIXELS) {
        throw new Error(`Image is too large to preview in the browser (${header.width}x${header.height}).`)
      }

      const { FloatType } = await import('three')
      let tex: { width: number; height: number; data: Float32Array | Uint16Array; flipY?: boolean }
      if (source.format === 'exr') {
        const { EXRLoader } = await import('three/examples/jsm/loaders/EXRLoader.js')
        const loader = new EXRLoader()
        loader.setDataType(FloatType)
        tex = loader.parse(buffer) as unknown as typeof tex
      } else {
        const { HDRLoader } = await import('three/examples/jsm/loaders/HDRLoader.js')
        const loader = new HDRLoader()
        loader.setDataType(FloatType)
        tex = loader.parse(buffer) as unknown as typeof tex
      }
      if (!active || abort.signal.aborted) return

      const channels = Math.max(1, Math.round(tex.data.length / (tex.width * tex.height)))
      setDecoded({
        width: tex.width,
        height: tex.height,
        channels,
        hasAlpha: header.hasAlpha && channels >= 4,
        flipY: tex.flipY === false,
        data: tex.data,
      })
    }

    load().catch((err) => {
      if (!active || abort.signal.aborted) return
      setError(err instanceof Error && err.message ? err.message : 'This HDR image could not be previewed.')
    })

    return () => {
      active = false
      abort.abort()
    }
  }, [source.format, source.url])

  useEffect(() => {
    if (!decoded) return
    const canvas = canvasRef.current
    if (!canvas) return
    if (canvas.width !== decoded.width) canvas.width = decoded.width
    if (canvas.height !== decoded.height) canvas.height = decoded.height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      setError('2D canvas is unavailable in this browser.')
      return
    }
    const rgba = tonemapHdrToRgba(decoded.data, decoded.width, decoded.height, decoded.channels, {
      exposureEv,
      mode,
      flipY: decoded.flipY,
    })
    const imageData = ctx.createImageData(decoded.width, decoded.height)
    imageData.data.set(rgba)
    ctx.putImageData(imageData, 0, 0)
    if (!renderedOnceRef.current) {
      renderedOnceRef.current = true
      onRenderedRef.current()
    }
  }, [decoded, exposureEv, mode])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(e.target) && e.key !== '[' && e.key !== ']') return
    if (e.key === '[') {
      e.preventDefault()
      setExposureEv((v) => Math.max(-6, Math.round((v - 0.5) * 10) / 10))
    } else if (e.key === ']') {
      e.preventDefault()
      setExposureEv((v) => Math.min(6, Math.round((v + 0.5) * 10) / 10))
    } else if (e.key === '0') {
      e.preventDefault()
      setExposureEv(0)
    } else if (e.key === '1') {
      setMode('aces')
    } else if (e.key === '2') {
      setMode('reinhard')
    } else if (e.key === '3') {
      setMode('linear')
    }
  }

  if (error) return <p role="alert">{error}</p>

  return (
    <div ref={rootRef} tabIndex={0} onKeyDown={handleKeyDown} data-testid="hdr-exr-viewer" style={{ outline: 'none' }}>
      <div className="gg-checker" style={{ display: 'flex', justifyContent: 'center', padding: 8, minHeight: 192 }}>
        <canvas
          ref={canvasRef}
          aria-label={`${source.format.toUpperCase()} preview`}
          style={{ maxWidth: '100%', maxHeight: 'min(72vh, 900px)', width: 'auto', height: 'auto', objectFit: 'contain' }}
        />
      </div>

      <div style={{ marginTop: 8 }}>
        <ViewerBar ariaLabel="HDR image controls" testId="hdr-viewer-bar" shortcuts={SHORTCUTS}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            Exposure
            <input
              type="range"
              min={-6}
              max={6}
              step={0.1}
              value={exposureEv}
              onChange={(e) => setExposureEv(Number(e.target.value))}
              aria-label="Exposure in stops"
              aria-valuetext={formatEv(exposureEv)}
              data-testid="hdr-exposure-slider"
              style={{ width: 120 }}
            />
            <span data-testid="hdr-exposure-value" style={{ minWidth: 56, fontVariantNumeric: 'tabular-nums' }}>
              {formatEv(exposureEv)}
            </span>
          </label>

          {exposureEv !== 0 && (
            <button type="button" onClick={() => setExposureEv(0)} aria-label="Reset exposure">
              Reset
            </button>
          )}

          <div role="group" aria-label="Tone mapping" style={{ display: 'inline-flex', gap: 4 }}>
            {TONE_MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={mode === item.id}
                onClick={() => setMode(item.id)}
                data-testid={`hdr-mode-${item.id}`}
                style={{ fontWeight: mode === item.id ? 600 : 400 }}
              >
                {item.label}
              </button>
            ))}
            {decoded?.hasAlpha && (
              <button
                type="button"
                aria-pressed={mode === 'alpha'}
                onClick={() => setMode('alpha')}
                data-testid="hdr-mode-alpha"
                style={{ fontWeight: mode === 'alpha' ? 600 : 400 }}
              >
                Alpha
              </button>
            )}
          </div>

          {decoded && (
            <span style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>
              {decoded.width}×{decoded.height} · {source.format.toUpperCase()}
            </span>
          )}
        </ViewerBar>
      </div>
    </div>
  )
}
