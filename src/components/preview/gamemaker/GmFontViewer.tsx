'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { PreviewSource } from '@/preview/types'

type FontSource = Extract<PreviewSource, { kind: 'gm-font' }>
type BgMode = 'checker' | 'dark' | 'light'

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

/** Renders a GameMaker font atlas with optional glyph bounding boxes and live sample text preview. */
export function GmFontViewer({ source, onRendered }: { source: FontSource; onRendered: () => void }) {
  const atlasRef = useRef<HTMLCanvasElement>(null)
  const sampleRef = useRef<HTMLCanvasElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showBoxes, setShowBoxes] = useState(false)
  const [bg, setBg] = useState<BgMode>('dark')
  const [sampleText, setSampleText] = useState('The quick brown fox 0123456789')

  const glyphMap = useMemo(() => new Map(source.glyphs.map((g) => [g.ch, g])), [source.glyphs])

  const drawAtlas = useCallback(() => {
    const canvas = atlasRef.current
    const img = imgRef.current
    if (!canvas || !img) return
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0)
    if (showBoxes && source.glyphs.length) {
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.75)'
      ctx.lineWidth = 1
      for (const g of source.glyphs) {
        if (g.w > 0 && g.h > 0) ctx.strokeRect(g.x + 0.5, g.y + 0.5, g.w, g.h)
      }
    }
  }, [showBoxes, source.glyphs])

  const drawSample = useCallback(() => {
    const canvas = sampleRef.current
    const img = imgRef.current
    if (!canvas || !img || !glyphMap.size) return
    const maxH = Math.max(24, ...source.glyphs.map((g) => g.h))
    let totalW = 16
    for (const ch of sampleText) {
      const g = glyphMap.get(ch.codePointAt(0) ?? -1)
      totalW += g ? Math.max(0, g.shift || g.w) : Math.round(maxH * 0.45)
    }
    canvas.width = Math.min(2048, Math.max(240, totalW))
    canvas.height = Math.min(256, maxH + 16)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    let x = 8
    for (const ch of sampleText) {
      const g = glyphMap.get(ch.codePointAt(0) ?? -1)
      if (!g) {
        x += Math.round(maxH * 0.45)
        continue
      }
      if (g.w > 0 && g.h > 0) ctx.drawImage(img, g.x, g.y, g.w, g.h, x + g.offset, 8, g.w, g.h)
      x += Math.max(0, g.shift || g.w)
      if (x > canvas.width) break
    }
  }, [glyphMap, sampleText, source.glyphs])

  useEffect(() => {
    let live = true
    const img = new Image()
    img.onload = () => {
      if (!live) return
      imgRef.current = img
      setLoaded(true)
      onRendered()
    }
    img.onerror = () => {
      if (live) setError('Font atlas image could not be loaded.')
    }
    img.src = source.atlasUrl
    return () => {
      live = false
    }
  }, [source.atlasUrl, onRendered])

  useEffect(() => {
    if (!loaded) return
    drawAtlas()
    drawSample()
  }, [loaded, drawAtlas, drawSample])

  if (error) return <p role="alert">{error}</p>
  const bgStyle: React.CSSProperties =
    bg === 'dark' ? { background: '#14161a' } : bg === 'light' ? { background: '#f2f3f5' } : {}

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {source.glyphs.length > 0 && (
        <div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, marginBottom: 6 }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', flex: '1 1 240px', maxWidth: 420 }}>
              Sample text
              <input type="text" value={sampleText} onChange={(e) => setSampleText(e.target.value)} style={{ flex: 1, minWidth: 120 }} />
            </label>
            <span role="group" aria-label="Sample backdrop" style={{ display: 'inline-flex', gap: 4 }}>
              {(['checker', 'dark', 'light'] as const).map((m) => (
                <button key={m} type="button" onClick={() => setBg(m)} aria-pressed={bg === m} style={activeBtnStyle(bg === m)}>
                  {m[0]!.toUpperCase() + m.slice(1)}
                </button>
              ))}
            </span>
          </div>
          <div className={bg === 'checker' ? 'gg-checker' : undefined} style={{ ...bgStyle, padding: 8, borderRadius: 4, overflowX: 'auto' }}>
            <canvas ref={sampleRef} aria-label="Rendered font sample" style={{ imageRendering: 'pixelated', display: 'block' }} />
          </div>
        </div>
      )}
      <div>
        <div className="gg-checker" style={{ overflow: 'auto', maxHeight: 'min(58vh, 520px)', padding: 8, display: 'grid', placeItems: 'center' }}>
          <canvas ref={atlasRef} aria-label={`Font atlas ${source.name}`} style={{ imageRendering: 'pixelated', maxWidth: '100%', display: 'block', margin: 'auto' }} />
        </div>
        {source.glyphs.length > 0 && (
          <div style={{ marginTop: 6, fontSize: 13 }}>
            <label>
              <input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} /> Show glyph boxes ({source.glyphs.length})
            </label>
          </div>
        )}
      </div>
    </div>
  )
}
