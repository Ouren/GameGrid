'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { parseSpineJson, type SpineAnimation, type SpineBone, type SpineKeyframe, type SpineParsed } from '@/engine/spine/parse'
import type { PreviewSource } from '@/preview/types'

type SpineSource = Extract<PreviewSource, { kind: 'spine' }>

interface WorldBone {
  name: string
  x: number
  y: number
  ex: number
  ey: number
  angle: number
  length: number
  color: string
}

function sampleTrack(kfs: SpineKeyframe[] | undefined, t: number, fallbackX: number, fallbackY = 0): [number, number] {
  if (!kfs || kfs.length === 0) return [fallbackX, fallbackY]
  if (t <= kfs[0]!.time || kfs.length === 1) return [kfs[0]!.value, kfs[0]!.y ?? fallbackY]
  const last = kfs[kfs.length - 1]!
  if (t >= last.time) return [last.value, last.y ?? fallbackY]
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i]!
    const b = kfs[i + 1]!
    if (t >= a.time && t <= b.time) {
      const span = b.time - a.time
      const f = span > 0 ? (t - a.time) / span : 0
      const x = a.value + (b.value - a.value) * f
      const y = (a.y ?? fallbackY) + ((b.y ?? fallbackY) - (a.y ?? fallbackY)) * f
      return [x, y]
    }
  }
  return [last.value, last.y ?? fallbackY]
}

function computeWorldBones(bones: SpineBone[], anim: SpineAnimation | null, timeS: number): WorldBone[] {
  const byName = new Map<string, { x: number; y: number; a: number; sx: number; sy: number }>()
  const out: WorldBone[] = []

  for (const b of bones) {
    const ba = anim?.bones[b.name]
    const [dRot] = sampleTrack(ba?.rotate, timeS, 0)
    const [dx, dy] = sampleTrack(ba?.translate, timeS, 0, 0)
    const [msx, msy] = sampleTrack(ba?.scale, timeS, 1, 1)

    const lx = b.x + dx
    const ly = b.y + dy
    const lRot = ((b.rotation + dRot) * Math.PI) / 180
    const lsx = b.scaleX * msx
    const lsy = b.scaleY * msy

    const parent = b.parent ? byName.get(b.parent) : undefined
    let wx: number
    let wy: number
    let wa: number
    let wsx: number
    let wsy: number
    if (parent) {
      const cos = Math.cos(parent.a)
      const sin = Math.sin(parent.a)
      const px = lx * parent.sx
      const py = ly * parent.sy
      wx = parent.x + px * cos - py * sin
      wy = parent.y + px * sin + py * cos
      wa = parent.a + lRot
      wsx = parent.sx * lsx
      wsy = parent.sy * lsy
    } else {
      wx = lx
      wy = ly
      wa = lRot
      wsx = lsx
      wsy = lsy
    }
    byName.set(b.name, { x: wx, y: wy, a: wa, sx: wsx, sy: wsy })
    const len = b.length * wsx
    out.push({
      name: b.name,
      x: wx,
      y: wy,
      ex: wx + Math.cos(wa) * len,
      ey: wy + Math.sin(wa) * len,
      angle: wa,
      length: Math.abs(len),
      color: b.color && /^#?[0-9a-f]{6}/i.test(b.color) ? (b.color.startsWith('#') ? b.color.slice(0, 7) : `#${b.color.slice(0, 6)}`) : '#74c0fc',
    })
  }
  return out
}

/**
 * Pure 2D canvas skeletal rig viewer for Spine JSON exports.
 * Renders hierarchical rest pose or animated bone keyframes; stops `rAF` immediately when paused (zero idle draw calls).
 */
export function SpineViewer({ source, onRendered }: { source: SpineSource; onRendered: () => void }) {
  return <SpineBody key={source.url} source={source} onRendered={onRendered} />
}

function SpineBody({ source, onRendered }: { source: SpineSource; onRendered: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const renderedRef = useRef(false)
  const frameCountRef = useRef(0)
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const timeRef = useRef(0)

  const [parsed, setParsed] = useState<SpineParsed | null>(null)
  const [animName, setAnimName] = useState<string>('')
  const [playing, setPlaying] = useState(false)
  const [showNames, setShowNames] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cam, setCam] = useState({ x: 320, y: 300, zoom: 1 })
  const [size, setSize] = useState({ w: 640, h: 420 })

  const activeAnim = useMemo(() => {
    if (!parsed || !animName) return null
    return parsed.animations.find((a) => a.name === animName) ?? null
  }, [parsed, animName])

  const fitBones = useCallback((vw: number, vh: number, bones: SpineBone[]) => {
    const world = computeWorldBones(bones, null, 0)
    if (world.length === 0) {
      setCam({ x: vw / 2, y: vh / 2, zoom: 1 })
      return
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const b of world) {
      minX = Math.min(minX, b.x, b.ex)
      maxX = Math.max(maxX, b.x, b.ex)
      minY = Math.min(minY, b.y, b.ey)
      maxY = Math.max(maxY, b.y, b.ey)
    }
    const bw = Math.max(32, maxX - minX)
    const bh = Math.max(32, maxY - minY)
    const z = Math.max(0.1, Math.min(8, Math.min((vw - 64) / bw, (vh - 64) / bh)))
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    // Spine Y axis points up; canvas Y points down.
    setCam({ x: vw / 2 - cx * z, y: vh / 2 + cy * z, zoom: z })
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect
      if (!r) return
      setSize({ w: Math.max(160, Math.round(r.width)), h: Math.max(200, Math.round(r.height)) })
    })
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
      .then((buf) => {
        if (!active || abort.signal.aborted) return
        const doc = parseSpineJson(new Uint8Array(buf))
        if (!doc) throw new Error('File is not a valid Spine JSON skeleton')
        setParsed(doc)
        setAnimName(doc.animations[0]?.name ?? '')
        fitBones(size.w, size.h, doc.bones)
      })
      .catch((err) => {
        if (!active || abort.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Could not load Spine skeleton')
      })

    return () => {
      active = false
      abort.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.url])

  const draw = useCallback(
    (t: number) => {
      const canvas = canvasRef.current
      if (!canvas || !parsed) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      if (canvas.width !== Math.round(size.w * dpr) || canvas.height !== Math.round(size.h * dpr)) {
        canvas.width = Math.round(size.w * dpr)
        canvas.height = Math.round(size.h * dpr)
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#1b1d21'
      ctx.fillRect(0, 0, size.w, size.h)

      ctx.save()
      ctx.translate(cam.x, cam.y)
      ctx.scale(cam.zoom, -cam.zoom)

      // Root crosshair
      const cross = 16 / cam.zoom
      ctx.strokeStyle = 'rgba(255,255,255,0.22)'
      ctx.lineWidth = 1 / cam.zoom
      ctx.beginPath()
      ctx.moveTo(-cross, 0)
      ctx.lineTo(cross, 0)
      ctx.moveTo(0, -cross)
      ctx.lineTo(0, cross)
      ctx.stroke()

      const world = computeWorldBones(parsed.bones, activeAnim, t)
      const jr = Math.max(2.5 / cam.zoom, 1.5)

      for (const b of world) {
        if (b.length > 0.5) {
          const hw = Math.min(b.length * 0.14, 10 / cam.zoom)
          const nx = -Math.sin(b.angle) * hw
          const ny = Math.cos(b.angle) * hw
          const mx = b.x + Math.cos(b.angle) * b.length * 0.18
          const my = b.y + Math.sin(b.angle) * b.length * 0.18

          ctx.beginPath()
          ctx.moveTo(b.x, b.y)
          ctx.lineTo(mx + nx, my + ny)
          ctx.lineTo(b.ex, b.ey)
          ctx.lineTo(mx - nx, my - ny)
          ctx.closePath()
          ctx.fillStyle = b.color
          ctx.globalAlpha = 0.5
          ctx.fill()
          ctx.globalAlpha = 1
          ctx.strokeStyle = b.color
          ctx.lineWidth = 1.2 / cam.zoom
          ctx.stroke()
        }
        ctx.beginPath()
        ctx.arc(b.x, b.y, jr, 0, Math.PI * 2)
        ctx.fillStyle = '#f8f9fa'
        ctx.fill()
      }

      if (showNames) {
        ctx.scale(1, -1)
        ctx.font = `${Math.max(9, Math.round(11 / cam.zoom))}px sans-serif`
        ctx.fillStyle = '#e9ecef'
        for (const b of world) {
          ctx.fillText(b.name, b.x + 4 / cam.zoom, -b.y - 4 / cam.zoom)
        }
      }

      ctx.restore()
      frameCountRef.current += 1
      canvas.setAttribute('data-frames', String(frameCountRef.current))
      if (!renderedRef.current) {
        renderedRef.current = true
        onRendered()
      }
    },
    [parsed, activeAnim, cam, size, showNames, onRendered],
  )

  // Draw static frame whenever state changes.
  useEffect(() => {
    draw(timeRef.current)
  }, [draw])

  // Drive rAF only while playing.
  useEffect(() => {
    if (!playing || !activeAnim || activeAnim.duration <= 0) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      timeRef.current = (timeRef.current + dt) % activeAnim.duration
      draw(timeRef.current)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, activeAnim, draw])

  if (error) {
    return (
      <p role="alert" style={{ padding: 12 }}>
        Could not load Spine skeleton: {error}
      </p>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12 }}>
        {parsed && parsed.animations.length > 0 && (
          <>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              Animation
              <select
                value={animName}
                onChange={(e) => {
                  timeRef.current = 0
                  setAnimName(e.target.value)
                }}
              >
                <option value="">Rest pose</option>
                {parsed.animations.map((a) => (
                  <option key={a.name} value={a.name}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={!activeAnim || activeAnim.duration <= 0}
              onClick={() => setPlaying((p) => !p)}
            >
              {playing ? 'Pause' : 'Play'}
            </button>
          </>
        )}
        <button type="button" onClick={() => parsed && fitBones(size.w, size.h, parsed.bones)}>
          Fit
        </button>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
          <input type="checkbox" checked={showNames} onChange={(e) => setShowNames(e.target.checked)} />
          Bone names
        </label>
      </div>
      <div
        ref={containerRef}
        style={{ width: '100%', height: 420, overflow: 'hidden', borderRadius: 4, border: '1px solid rgba(255,255,255,0.1)' }}
      >
        <canvas
          ref={canvasRef}
          style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab' }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            dragRef.current = { x: e.clientX, y: e.clientY, px: cam.x, py: cam.y }
          }}
          onPointerMove={(e) => {
            const d = dragRef.current
            if (!d) return
            setCam((prev) => ({ ...prev, x: d.px + (e.clientX - d.x), y: d.py + (e.clientY - d.y) }))
          }}
          onPointerUp={() => {
            dragRef.current = null
          }}
          onPointerCancel={() => {
            dragRef.current = null
          }}
          onWheel={(e) => {
            e.preventDefault()
            const rect = e.currentTarget.getBoundingClientRect()
            const mx = e.clientX - rect.left
            const my = e.clientY - rect.top
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
            setCam((prev) => {
              const nextZoom = Math.max(0.1, Math.min(16, prev.zoom * factor))
              const wx = (mx - prev.x) / prev.zoom
              const wy = (my - prev.y) / prev.zoom
              return { zoom: nextZoom, x: mx - wx * nextZoom, y: my - wy * nextZoom }
            })
          }}
        />
      </div>
    </div>
  )
}
