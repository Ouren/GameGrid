'use client'

import { useEffect, useRef, useState } from 'react'

import { loadHdrExrBuffer } from './threeMedia'
import type { PreviewSource } from '@/preview/types'

import { tonemapHdrToRgba, type HdrToneMode } from './hdrTonemap'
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
      const res = await loadHdrExrBuffer(source.url, source.format, abort.signal)
      if (!active || abort.signal.aborted) return
      if (!res.ok) {
        if (res.reason !== 'aborted') setError(res.message)
        return
      }
      setDecoded({
        width: res.data.width,
        height: res.data.height,
        channels: res.data.channels,
        hasAlpha: res.data.hasAlpha,
        flipY: !res.data.flipY,
        data: res.data.data,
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

  const imageDataRef = useRef<{ w: number; h: number; data: ImageData } | null>(null)

  useEffect(() => {
    if (!decoded) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      setError('2D canvas is unavailable in this browser.')
      return
    }
    const draw = () => {
      if (canvas.width !== decoded.width) canvas.width = decoded.width
      if (canvas.height !== decoded.height) canvas.height = decoded.height
      let cached = imageDataRef.current
      if (!cached || cached.w !== decoded.width || cached.h !== decoded.height) {
        cached = { w: decoded.width, h: decoded.height, data: ctx.createImageData(decoded.width, decoded.height) }
        imageDataRef.current = cached
      }
      tonemapHdrToRgba(decoded.data, decoded.width, decoded.height, decoded.channels, {
        exposureEv,
        mode,
        flipY: decoded.flipY,
        out: cached.data.data,
      })
      ctx.putImageData(cached.data, 0, 0)
      if (!renderedOnceRef.current) {
        renderedOnceRef.current = true
        onRenderedRef.current()
      }
    }
    if (!renderedOnceRef.current) {
      draw()
      return
    }
    const raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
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
