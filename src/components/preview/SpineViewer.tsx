'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { parseSpineJson, type SpineAnimation, type SpineBone, type SpineKeyframe, type SpineParsed } from '@/engine/spine/parse'
import type { PreviewSource } from '@/preview/types'

import { fitBoundsToCamera, useCanvas2dViewport } from './useCanvas2dViewport'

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
    const ba = anim ? anim.bones[b.name] : undefined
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
      angle: len < 0 ? wa + Math.PI : wa,
      length: Math.abs(len),
      color: b.color && /^#?[0-9a-f]{6}/i.test(b.color) ? (b.color.startsWith('#') ? b.color.slice(0, 7) : `#${b.color.slice(0, 6)}`) : '#74c0fc',
    })
  }
  return out
}

function spineBounds(bones: SpineBone[]) {
  const world = computeWorldBones(bones, null, 0)
  if (world.length === 0) return { minX: -16, minY: -16, maxX: 16, maxY: 16 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const b of world) {
    minX = Math.min(minX, b.x, b.ex)
    maxX = Math.max(maxX, b.x, b.ex)
    // Negate Y because Spine is Y-up while canvas camera space is Y-down.
    minY = Math.min(minY, -b.y, -b.ey)
    maxY = Math.max(maxY, -b.y, -b.ey)
  }
  return { minX, minY, maxX, maxY }
}

/**
 * Pure 2D canvas skeletal rig viewer for Spine JSON exports.
 * Reuses `useCanvas2dViewport` for non-passive cursor-anchored zoom and `rAF`-coalesced pan.
 * Stops `rAF` immediately when paused (zero idle draw calls).
 */
export function SpineViewer({ source, onRendered }: { source: SpineSource; onRendered: () => void }) {
  return <SpineBody key={source.url} source={source} onRendered={onRendered} />
}

function SpineBody({ source, onRendered }: { source: SpineSource; onRendered: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const renderedRef = useRef(false)
  const frameCountRef = useRef(0)
  const timeRef = useRef(0)
  const sizeRef = useRef({ w: 640, h: 420 })

  const [parsed, setParsed] = useState<SpineParsed | null>(null)
  const [animName, setAnimName] = useState<string>('')
  const [playing, setPlaying] = useState(false)
  const [showNames, setShowNames] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [size, setSize] = useState({ w: 640, h: 420 })

  const activeAnim = useMemo(() => {
    if (!parsed || !animName) return null
    return parsed.animations.find((a) => a.name === animName) ?? null
  }, [parsed, animName])

  const fitCameraFn = useCallback(
    () => fitBoundsToCamera(parsed ? spineBounds(parsed.bones) : { minX: -16, minY: -16, maxX: 16, maxY: 16 }, sizeRef.current.w, sizeRef.current.h, 32, 8),
    [parsed],
  )

  const vp = useCanvas2dViewport({
    canvasRef,
    viewW: size.w,
    viewH: size.h,
    initialCamera: { zoom: 1, x: -320, y: -210 },
    fitCameraFn,
    minZoom: 0.1,
    maxZoom: 16,
  })
  const { setCam, cam, dpr } = vp

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      const w = Math.max(160, Math.round(r.width))
      const h = Math.max(200, Math.round(r.height))
      if (sizeRef.current.w !== w || sizeRef.current.h !== h) {
        sizeRef.current = { w, h }
        setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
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
        const rect = containerRef.current?.getBoundingClientRect()
        const vw = rect ? Math.max(160, Math.round(rect.width)) : sizeRef.current.w
        const vh = rect ? Math.max(200, Math.round(rect.height)) : sizeRef.current.h
        sizeRef.current = { w: vw, h: vh }
        setParsed(doc)
        setAnimName(doc.animations[0]?.name ?? '')
        setCam(fitBoundsToCamera(spineBounds(doc.bones), vw, vh, 32, 8))
      })
      .catch((err) => {
        if (!active || abort.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Could not load Spine skeleton')
      })

    return () => {
      active = false
      abort.abort()
    }
  }, [source.url, setCam])

  const draw = useCallback(
    (t: number) => {
      const canvas = canvasRef.current
      if (!canvas || !parsed) return
      const nextW = Math.round(size.w * dpr)
      const nextH = Math.round(size.h * dpr)
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW
        canvas.height = nextH
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#1b1d21'
      ctx.fillRect(0, 0, size.w, size.h)

      ctx.save()
      ctx.scale(cam.zoom, cam.zoom)
      ctx.translate(-cam.x, -cam.y)
      ctx.scale(1, -1)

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
    [parsed, activeAnim, cam, dpr, size, showNames, onRendered],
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
      const dt = Math.max(0, Math.min(0.1, (now - last) / 1000))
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
        <button type="button" onClick={vp.fitView}>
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
          tabIndex={0}
          style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab', outline: 'none' }}
          onPointerDown={vp.onPointerDown}
          onPointerMove={vp.onPointerMove}
          onPointerUp={vp.onPointerUp}
          onPointerCancel={vp.onPointerCancel}
          onKeyDown={vp.onKeyDown}
        />
      </div>
    </div>
  )
}
