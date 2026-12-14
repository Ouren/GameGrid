'use client'

import { useEffect, useId, useRef, useState } from 'react'

import type { PreviewSource } from '@/preview/types'

import { ViewerBar } from './ViewerBar'

type FontSource = Extract<PreviewSource, { kind: 'font' }>

const DEFAULT_SAMPLE = 'The quick brown fox jumps over 1234567890 · HP 1,240 / 2,000 (+45%)'
const WATERFALL_SIZES = [48, 24, 16, 12] as const
const GLYPH_ROWS = [
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  'abcdefghijklmnopqrstuvwxyz',
  '0123456789 !@#$%^&*()[]{}<>+-=/:;,.?',
] as const

/** Live typography specimen preview loaded into `document.fonts` via browser `FontFace`. */
export function FontViewer({ source, onRendered }: { source: FontSource; onRendered: () => void }) {
  return <FontSpecimen key={source.url} source={source} onRendered={onRendered} />
}

function FontSpecimen({ source, onRendered }: { source: FontSource; onRendered: () => void }) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const faceName = `gg-font-${reactId}`
  const onRenderedRef = useRef(onRendered)

  const [readyFamily, setReadyFamily] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fontSize, setFontSize] = useState(32)
  const [trackingEm, setTrackingEm] = useState(0)
  const [sample, setSample] = useState(DEFAULT_SAMPLE)

  useEffect(() => {
    onRenderedRef.current = onRendered
  }, [onRendered])

  useEffect(() => {
    if (typeof FontFace === 'undefined' || typeof document === 'undefined') return
    let cancelled = false
    const face = new FontFace(faceName, `url("${source.url}")`)
    face
      .load()
      .then((loaded) => {
        if (cancelled) return
        document.fonts.add(loaded)
        setReadyFamily(faceName)
        onRenderedRef.current()
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error && err.message ? err.message : 'This font could not be loaded.')
      })

    return () => {
      cancelled = true
      document.fonts.delete(face)
    }
  }, [faceName, source.url])

  if (error) return <p role="alert">{error}</p>

  const activeFamily = readyFamily ? `"${readyFamily}", sans-serif` : 'sans-serif'
  const modified = fontSize !== 32 || trackingEm !== 0 || sample !== DEFAULT_SAMPLE
  const metaParts: string[] = []
  if (source.family) metaParts.push(source.family)
  if (source.subfamily) metaParts.push(source.subfamily)
  if (source.weightClass) metaParts.push(`w${source.weightClass}`)
  if (source.glyphs !== undefined) metaParts.push(`${source.glyphs} glyphs`)
  if (source.variable) metaParts.push('Variable')
  metaParts.push(source.format.toUpperCase())

  return (
    <div data-testid="font-viewer" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <ViewerBar ariaLabel="Font preview controls" testId="font-viewer-bar">
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          Size
          <input
            type="range"
            min={10}
            max={96}
            step={1}
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))}
            aria-label="Sample font size"
            aria-valuetext={`${fontSize} px`}
            data-testid="font-size-slider"
            style={{ width: 110 }}
          />
          <span style={{ minWidth: 40, fontVariantNumeric: 'tabular-nums' }}>{fontSize} px</span>
        </label>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          Tracking
          <input
            type="range"
            min={-0.05}
            max={0.2}
            step={0.01}
            value={trackingEm}
            onChange={(e) => setTrackingEm(Number(e.target.value))}
            aria-label="Letter spacing in em"
            aria-valuetext={`${trackingEm.toFixed(2)} em`}
            data-testid="font-tracking-slider"
            style={{ width: 90 }}
          />
          <span style={{ minWidth: 50, fontVariantNumeric: 'tabular-nums' }}>{trackingEm.toFixed(2)} em</span>
        </label>

        {modified && (
          <button
            type="button"
            onClick={() => {
              setFontSize(32)
              setTrackingEm(0)
              setSample(DEFAULT_SAMPLE)
            }}
            aria-label="Reset font preview"
          >
            Reset
          </button>
        )}

        <span style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>{metaParts.join(' · ')}</span>
      </ViewerBar>

      <input
        type="text"
        value={sample}
        onChange={(e) => setSample(e.target.value)}
        aria-label="Sample text"
        placeholder={DEFAULT_SAMPLE}
        data-testid="font-sample-input"
        style={{ width: '100%', padding: '6px 10px', fontSize: 14, borderRadius: 4, border: '1px solid var(--mantine-color-default-border, #555)', background: 'transparent', color: 'inherit' }}
      />

      <div
        data-testid="font-specimen"
        style={{
          padding: 16,
          borderRadius: 6,
          border: '1px solid var(--mantine-color-default-border, #555)',
          fontFamily: activeFamily,
          fontSize,
          letterSpacing: `${trackingEm}em`,
          lineHeight: 1.25,
          overflowWrap: 'anywhere',
        }}
      >
        {sample || DEFAULT_SAMPLE}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingInline: 4 }}>
        {WATERFALL_SIZES.map((sz) => (
          <div key={sz} style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
            <span style={{ width: 38, flexShrink: 0, fontSize: 11, color: 'var(--mantine-color-dimmed)', fontVariantNumeric: 'tabular-nums' }}>{sz}px</span>
            <span style={{ fontFamily: activeFamily, fontSize: sz, letterSpacing: `${trackingEm}em`, lineHeight: 1.25, overflowWrap: 'anywhere' }}>
              {sample || DEFAULT_SAMPLE}
            </span>
          </div>
        ))}
      </div>

      <div
        style={{
          padding: 12,
          borderRadius: 6,
          border: '1px solid var(--mantine-color-default-border, #555)',
          fontFamily: activeFamily,
          fontSize: 18,
          letterSpacing: '0.04em',
          lineHeight: 1.5,
          overflowWrap: 'anywhere',
        }}
      >
        {GLYPH_ROWS.map((row) => (
          <div key={row}>{row}</div>
        ))}
      </div>
    </div>
  )
}
