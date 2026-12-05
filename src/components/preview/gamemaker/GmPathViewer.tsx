'use client'

import { useEffect, useMemo, useRef, useState } from 'react'

import type { PreviewSource } from '@/preview/types'

type PathSource = Extract<PreviewSource, { kind: 'gm-path' }>

const W = 640
const H = 400
const PAD = 32

/** Subdivides a GameMaker smooth path using quadratic B-spline midpoints (matching GM's smooth path math). */
export function sampleGmPath(points: { x: number; y: number }[], closed: boolean, smooth: boolean, precision: number): { x: number; y: number }[] {
  if (points.length <= 1) return points
  if (!smooth || points.length === 2) return closed ? [...points, points[0]!] : points
  const steps = Math.max(1, Math.min(8, Math.round(precision)))
  const out: { x: number; y: number }[] = []
  const n = points.length
  const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 })
  const quad = (p0: { x: number; y: number }, p1: { x: number; y: number }, p2: { x: number; y: number }) => {
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const mt = 1 - t
      out.push({ x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x, y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y })
    }
  }
  if (closed) {
    for (let i = 0; i < n; i++) {
      const prev = points[(i - 1 + n) % n]!
      const cur = points[i]!
      const next = points[(i + 1) % n]!
      quad(mid(prev, cur), cur, mid(cur, next))
    }
  } else {
    out.push(points[0]!)
    for (let i = 1; i < n - 1; i++) {
      const p0 = i === 1 ? points[0]! : mid(points[i - 1]!, points[i]!)
      const p2 = i === n - 2 ? points[n - 1]! : mid(points[i]!, points[i + 1]!)
      quad(p0, points[i]!, p2)
    }
  }
  return out
}

/** Pure 2D canvas viewer for GameMaker GMPath resources. */
export function GmPathViewer({ source, onRendered }: { source: PathSource; onRendered: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [showPoints, setShowPoints] = useState(true)

  const sampled = useMemo(
    () => sampleGmPath(source.points, source.closed, source.pathKind === 1, source.precision),
    [source.points, source.closed, source.pathKind, source.precision],
  )

  useEffect(() => {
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

    const all = [...source.points, ...sampled]
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const p of all) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.y < minY) minY = p.y
      if (p.y > maxY) maxY = p.y
    }
    const spanX = Math.max(1, maxX - minX)
    const spanY = Math.max(1, maxY - minY)
    const scale = Math.min((W - PAD * 2) / spanX, (H - PAD * 2) / spanY)
    const ox = (W - spanX * scale) / 2 - minX * scale
    const oy = (H - spanY * scale) / 2 - minY * scale
    const tx = (x: number) => x * scale + ox
    const ty = (y: number) => y * scale + oy

    // Subtle grid
    ctx.strokeStyle = 'rgba(255,255,255,0.06)'
    ctx.lineWidth = 1
    for (let x = PAD; x <= W - PAD; x += 48) {
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, H)
      ctx.stroke()
    }
    for (let y = PAD; y <= H - PAD; y += 48) {
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(W, y)
      ctx.stroke()
    }

    // Curve
    if (sampled.length > 1) {
      ctx.strokeStyle = '#38bdf8'
      ctx.lineWidth = 2.2
      ctx.beginPath()
      ctx.moveTo(tx(sampled[0]!.x), ty(sampled[0]!.y))
      for (let i = 1; i < sampled.length; i++) ctx.lineTo(tx(sampled[i]!.x), ty(sampled[i]!.y))
      ctx.stroke()

      // Direction arrow near midpoint
      const mid = Math.floor(sampled.length / 2)
      const a = sampled[Math.max(0, mid - 1)]!
      const b = sampled[mid]!
      const ang = Math.atan2(ty(b.y) - ty(a.y), tx(b.x) - tx(a.x))
      const mx = tx(b.x)
      const my = ty(b.y)
      ctx.fillStyle = '#38bdf8'
      ctx.beginPath()
      ctx.moveTo(mx, my)
      ctx.lineTo(mx - 10 * Math.cos(ang - 0.4), my - 10 * Math.sin(ang - 0.4))
      ctx.lineTo(mx - 10 * Math.cos(ang + 0.4), my - 10 * Math.sin(ang + 0.4))
      ctx.closePath()
      ctx.fill()
    }

    // Control points
    if (showPoints) {
      source.points.forEach((p, idx) => {
        const px = tx(p.x)
        const py = ty(p.y)
        ctx.fillStyle = idx === 0 ? '#22c55e' : idx === source.points.length - 1 && !source.closed ? '#f97316' : '#f8fafc'
        ctx.beginPath()
        ctx.arc(px, py, idx === 0 ? 5 : 3.5, 0, Math.PI * 2)
        ctx.fill()
      })
    }

    // Bounds label
    ctx.fillStyle = 'rgba(255,255,255,0.78)'
    ctx.font = '11px system-ui, sans-serif'
    ctx.fillText(`Bounds: (${Math.round(minX)}, ${Math.round(minY)}) → (${Math.round(maxX)}, ${Math.round(maxY)})`, 10, H - 10)
    onRendered()
  }, [source, sampled, showPoints, onRendered])

  return (
    <div>
      <canvas ref={canvasRef} aria-label={`GameMaker path ${source.name}`} style={{ width: '100%', maxWidth: W, aspectRatio: `${W} / ${H}`, borderRadius: 4, display: 'block' }} />
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 8, fontSize: 13 }}>
        <label>
          <input type="checkbox" checked={showPoints} onChange={(e) => setShowPoints(e.target.checked)} /> Control points ({source.points.length})
        </label>
        <span>
          {source.pathKind === 1 ? 'Smooth' : 'Straight'} · {source.closed ? 'Closed' : 'Open'}
        </span>
      </div>
    </div>
  )
}
