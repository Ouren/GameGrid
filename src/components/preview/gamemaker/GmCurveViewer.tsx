'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { gmAbgrToCss } from '@/engine/gamemaker/helpers'
import type { PreviewSource } from '@/preview/types'

type CurveSource = Extract<PreviewSource, { kind: 'gm-curve' }>

const W = 640
const H = 340
const PAD = { left: 48, right: 20, top: 20, bottom: 32 }

/** Evaluates a GameMaker animation curve channel at t in [0, 1]. */
export function evalGmCurve(points: { x: number; y: number }[], t: number, curveFunction: number): number {
  if (!points.length) return 0
  const sorted = [...points].sort((a, b) => a.x - b.x)
  if (t <= sorted[0]!.x) return sorted[0]!.y
  const last = sorted[sorted.length - 1]!
  if (t >= last.x) return last.y
  let i = 0
  while (i < sorted.length - 2 && sorted[i + 1]!.x < t) i++
  const p1 = sorted[i]!
  const p2 = sorted[i + 1]!
  const span = p2.x - p1.x
  const u = span > 1e-9 ? (t - p1.x) / span : 0
  if (curveFunction === 1 && sorted.length >= 3) {
    // Catmull-Rom smooth interpolation
    const p0 = sorted[Math.max(0, i - 1)]!
    const p3 = sorted[Math.min(sorted.length - 1, i + 2)]!
    const u2 = u * u
    const u3 = u2 * u
    return (
      0.5 *
      (2 * p1.y +
        (-p0.y + p2.y) * u +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * u2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * u3)
    )
  }
  return p1.y + (p2.y - p1.y) * u
}

/** Interactive 2D graph viewer for GameMaker GMAnimCurve resources. */
export function GmCurveViewer({ source, onRendered }: { source: CurveSource; onRendered: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState<boolean[]>(() => source.channels.map(() => true))
  const [hoverT, setHoverT] = useState<number | null>(null)

  const yRange = useMemo(() => {
    let min = 0
    let max = 1
    for (const ch of source.channels) {
      for (const p of ch.points) {
        if (p.y < min) min = p.y
        if (p.y > max) max = p.y
      }
    }
    const pad = Math.max(0.1, (max - min) * 0.1)
    return { min: min - pad, max: max + pad }
  }, [source.channels])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = Math.min(3, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1)
    canvas.width = Math.round(W * dpr)
    canvas.height = Math.round(H * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    ctx.fillStyle = '#14161a'
    ctx.fillRect(0, 0, W, H)

    const plotW = W - PAD.left - PAD.right
    const plotH = H - PAD.top - PAD.bottom
    const tx = (t: number) => PAD.left + t * plotW
    const ty = (y: number) => PAD.top + (1 - (y - yRange.min) / (yRange.max - yRange.min || 1)) * plotH

    // Grid & axes
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'
    ctx.lineWidth = 1
    for (let i = 0; i <= 4; i++) {
      const gx = tx(i / 4)
      ctx.beginPath()
      ctx.moveTo(gx, PAD.top)
      ctx.lineTo(gx, H - PAD.bottom)
      ctx.stroke()
      const gy = PAD.top + (plotH * i) / 4
      ctx.beginPath()
      ctx.moveTo(PAD.left, gy)
      ctx.lineTo(W - PAD.right, gy)
      ctx.stroke()
    }
    // Zero line
    if (yRange.min <= 0 && yRange.max >= 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.28)'
      ctx.beginPath()
      ctx.moveTo(PAD.left, ty(0))
      ctx.lineTo(W - PAD.right, ty(0))
      ctx.stroke()
    }

    // Labels
    ctx.fillStyle = 'rgba(255,255,255,0.78)'
    ctx.font = '11px system-ui, sans-serif'
    ctx.fillText(yRange.max.toFixed(2), 6, PAD.top + 8)
    ctx.fillText(yRange.min.toFixed(2), 6, H - PAD.bottom)
    ctx.fillText('0.0', PAD.left - 4, H - 10)
    ctx.fillText('0.5', tx(0.5) - 8, H - 10)
    ctx.fillText('1.0', tx(1) - 12, H - 10)

    // Channels
    source.channels.forEach((ch, idx) => {
      if (!visible[idx]) return
      const css = gmAbgrToCss(ch.colour, false)
      ctx.strokeStyle = css
      ctx.lineWidth = 2
      ctx.beginPath()
      const samples = 160
      for (let s = 0; s <= samples; s++) {
        const t = s / samples
        const y = evalGmCurve(ch.points, t, source.curveFunction)
        if (s === 0) ctx.moveTo(tx(t), ty(y))
        else ctx.lineTo(tx(t), ty(y))
      }
      ctx.stroke()
      ctx.fillStyle = css
      for (const p of ch.points) {
        ctx.beginPath()
        ctx.arc(tx(p.x), ty(p.y), 3.5, 0, Math.PI * 2)
        ctx.fill()
      }
    })

    // Hover guide
    if (hoverT !== null) {
      const hx = tx(hoverT)
      ctx.strokeStyle = 'rgba(255,255,255,0.4)'
      ctx.setLineDash([4, 4])
      ctx.beginPath()
      ctx.moveTo(hx, PAD.top)
      ctx.lineTo(hx, H - PAD.bottom)
      ctx.stroke()
      ctx.setLineDash([])
    }
  }, [source.channels, source.curveFunction, visible, yRange, hoverT])

  useEffect(() => {
    draw()
    onRendered()
  }, [draw, onRendered])

  const onMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const scaleX = W / rect.width
    const x = (e.clientX - rect.left) * scaleX
    const t = (x - PAD.left) / (W - PAD.left - PAD.right)
    setHoverT(t >= 0 && t <= 1 ? t : null)
  }

  return (
    <div>
      <canvas
        ref={canvasRef}
        aria-label={`GameMaker animation curve ${source.name}`}
        style={{ width: '100%', maxWidth: W, aspectRatio: `${W} / ${H}`, borderRadius: 4, display: 'block', cursor: 'crosshair' }}
        onMouseMove={onMove}
        onMouseLeave={() => setHoverT(null)}
      />
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 8, fontSize: 13 }}>
        {source.channels.map((ch, idx) => (
          <label key={`${idx}-${ch.name}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              type="checkbox"
              checked={visible[idx] ?? true}
              onChange={(e) => setVisible((prev) => prev.map((v, i) => (i === idx ? e.target.checked : v)))}
            />
            <span
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: 2,
                background: gmAbgrToCss(ch.colour, false),
                border: '1px solid var(--mantine-color-default-border, rgba(128, 128, 128, 0.55))',
              }}
            />
            {ch.name}
            {hoverT !== null ? `: ${evalGmCurve(ch.points, hoverT, source.curveFunction).toFixed(3)}` : ''}
          </label>
        ))}
        {hoverT !== null && <span style={{ color: 'var(--mantine-color-dimmed)' }}>t = {hoverT.toFixed(3)}</span>}
      </div>
    </div>
  )
}
