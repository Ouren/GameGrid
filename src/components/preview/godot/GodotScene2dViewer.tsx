'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { GodotScene2dSource, Scene2dResolvedNode } from '@/preview/types'

import { SceneOutliner } from '../SceneOutliner'
import { fitBoundsToCamera, loadImageBitmaps, useCanvas2dViewport } from '../useCanvas2dViewport'
import { ViewerBar, type ViewerShortcut } from '../ViewerBar'

const VIEW_W = 840
const VIEW_H = 520
const UI_ROOT_W = 1152
const UI_ROOT_H = 648

const SHORTCUTS: readonly ViewerShortcut[] = [
  { keys: 'Drag', action: 'Pan scene' },
  { keys: 'Scroll', action: 'Zoom at cursor' },
  { keys: 'Arrow keys', action: 'Pan scene (when canvas has focus)' },
  { keys: '+ / −', action: 'Zoom in or out' },
  { keys: '0', action: 'Fit scene to view' },
  { keys: 'Esc', action: 'Clear selection or close tree' },
]

interface LayoutNode {
  idx: number
  node: Scene2dResolvedNode
  depth: number
  layer: number
  zIndex: number
  /** Local-to-world 2D affine matrix `[a, b, c, d, tx, ty]`. */
  world: [number, number, number, number, number, number]
  /** Resolved Control box in world space (for UI controls). */
  rect?: { x: number; y: number; w: number; h: number }
}

type Affine = [number, number, number, number, number, number]

const ID_MAT: Affine = [1, 0, 0, 1, 0, 0]

function mulAffine(p: Affine, c: Affine): Affine {
  return [
    p[0] * c[0] + p[2] * c[1],
    p[1] * c[0] + p[3] * c[1],
    p[0] * c[2] + p[2] * c[3],
    p[1] * c[2] + p[3] * c[3],
    p[0] * c[4] + p[2] * c[5] + p[4],
    p[1] * c[4] + p[3] * c[5] + p[5],
  ]
}

function localAffine(node: Scene2dResolvedNode): Affine {
  const t = node.transform
  if (!t) return ID_MAT
  if (t.matrix && t.matrix.length >= 6) return t.matrix
  const [px, py] = t.position ?? [0, 0]
  const [sx, sy] = t.scale ?? [1, 1]
  const rot = t.rotation ?? 0
  const cos = Math.cos(rot)
  const sin = Math.sin(rot)
  return [cos * sx, sin * sx, -sin * sy, cos * sy, px, py]
}

function colorCss(c: [number, number, number, number] | undefined, fallback: string): string {
  if (!c) return fallback
  const r = Math.round(Math.min(1, Math.max(0, c[0])) * 255)
  const g = Math.round(Math.min(1, Math.max(0, c[1])) * 255)
  const b = Math.round(Math.min(1, Math.max(0, c[2])) * 255)
  const a = Math.min(1, Math.max(0, c[3]))
  return `rgba(${r}, ${g}, ${b}, ${a})`
}

function computeLayouts(source: GodotScene2dSource): { layouts: LayoutNode[]; bounds: { minX: number; minY: number; maxX: number; maxY: number } } {
  const layouts: LayoutNode[] = []
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const includePt = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }

  const includeWorldRect = (m: Affine, x0: number, y0: number, x1: number, y1: number) => {
    includePt(m[0] * x0 + m[2] * y0 + m[4], m[1] * x0 + m[3] * y0 + m[5])
    includePt(m[0] * x1 + m[2] * y0 + m[4], m[1] * x1 + m[3] * y0 + m[5])
    includePt(m[0] * x0 + m[2] * y1 + m[4], m[1] * x0 + m[3] * y1 + m[5])
    includePt(m[0] * x1 + m[2] * y1 + m[4], m[1] * x1 + m[3] * y1 + m[5])
  }

  for (let i = 0; i < source.nodes.length; i++) {
    const node = source.nodes[i]!
    const pIdx = node.parent >= 0 && node.parent < i ? node.parent : -1
    const parent = pIdx >= 0 ? layouts[pIdx] : undefined
    const depth = parent ? parent.depth + 1 : 0
    const layer = node.layer ?? parent?.layer ?? 0
    const zIndex = (parent?.zIndex ?? 0) + (node.zIndex ?? 0)
    let world = mulAffine(parent ? parent.world : ID_MAT, localAffine(node))

    let rect: LayoutNode['rect']
    if (node.control) {
      const parentW = parent?.rect ? parent.rect.w : UI_ROOT_W
      const parentH = parent?.rect ? parent.rect.h : UI_ROOT_H
      const parentX = parent?.rect ? parent.rect.x : 0
      const parentY = parent?.rect ? parent.rect.y : 0
      const r = node.rect ?? {}
      const al = r.anchorLeft ?? 0
      const at = r.anchorTop ?? 0
      const ar = r.anchorRight ?? (i === 0 ? 1 : 0)
      const ab = r.anchorBottom ?? (i === 0 ? 1 : 0)
      const ol = r.offsetLeft ?? 0
      const ot = r.offsetTop ?? 0
      const hasRight = r.offsetRight !== undefined
      const hasBottom = r.offsetBottom !== undefined
      let x = parentX + al * parentW + ol
      let y = parentY + at * parentH + ot
      let w = hasRight ? parentX + ar * parentW + r.offsetRight! - x : Math.max(r.minSize?.[0] ?? 0, (ar - al) * parentW || (node.control.kind === 'label' || node.control.kind === 'button' ? 96 : 64))
      let h = hasBottom ? parentY + ab * parentH + r.offsetBottom! - y : Math.max(r.minSize?.[1] ?? 0, (ab - at) * parentH || (node.control.kind === 'label' || node.control.kind === 'button' ? 28 : 40))
      if (i === 0 && !node.rect) {
        x = 0
        y = 0
        w = UI_ROOT_W
        h = UI_ROOT_H
      }
      if (node.transform?.position) {
        x = parentX + node.transform.position[0]
        y = parentY + node.transform.position[1]
        const rot = node.transform.rotation ?? 0
        const [sx, sy] = node.transform.scale ?? [1, 1]
        const cos = Math.cos(rot)
        const sin = Math.sin(rot)
        world = mulAffine(parent ? parent.world : ID_MAT, [cos * sx, sin * sx, -sin * sy, cos * sy, 0, 0])
      }
      rect = { x, y, w: Math.max(1, w), h: Math.max(1, h) }
      includeWorldRect(world, rect.x, rect.y, rect.x + rect.w, rect.y + rect.h)
    } else if (node.tileMap && node.tileMap.cells.length > 0) {
      const [tw, th] = node.tileMap.tileSize
      for (const [cx, cy] of node.tileMap.cells) {
        includeWorldRect(world, cx * tw, cy * th, cx * tw + tw, cy * th + th)
      }
    } else if (node.sprite) {
      const [ox, oy] = node.sprite.offset ?? [0, 0]
      const regW = node.sprite.tex?.region?.w ?? 64
      const regH = node.sprite.tex?.region?.h ?? 64
      if (node.sprite.centered) {
        includeWorldRect(world, ox - regW / 2, oy - regH / 2, ox + regW / 2, oy + regH / 2)
      } else {
        includeWorldRect(world, ox, oy, ox + regW, oy + regH)
      }
    } else if (node.polygon) {
      for (const [px, py] of node.polygon.points) {
        includePt(world[0] * px + world[2] * py + world[4], world[1] * px + world[3] * py + world[5])
      }
    } else if (node.line) {
      for (const [px, py] of node.line.points) {
        includePt(world[0] * px + world[2] * py + world[4], world[1] * px + world[3] * py + world[5])
      }
    } else if (node.collider) {
      const c = node.collider
      if (c.kind === 'rect') {
        includeWorldRect(world, -c.size[0] / 2, -c.size[1] / 2, c.size[0] / 2, c.size[1] / 2)
      } else if (c.kind === 'circle') {
        includeWorldRect(world, -c.radius, -c.radius, c.radius, c.radius)
      } else if (c.kind === 'capsule') {
        includeWorldRect(world, -c.radius, -c.height / 2, c.radius, c.height / 2)
      } else if (c.kind === 'segment') {
        includePt(world[0] * c.a[0] + world[2] * c.a[1] + world[4], world[1] * c.a[0] + world[3] * c.a[1] + world[5])
        includePt(world[0] * c.b[0] + world[2] * c.b[1] + world[4], world[1] * c.b[0] + world[3] * c.b[1] + world[5])
      } else {
        for (const [px, py] of c.points) {
          includePt(world[0] * px + world[2] * py + world[4], world[1] * px + world[3] * py + world[5])
        }
      }
    } else if (node.camera) {
      const w = UI_ROOT_W / node.camera.zoom[0]
      const h = UI_ROOT_H / node.camera.zoom[1]
      includePt(world[4] - w / 2, world[5] - h / 2)
      includePt(world[4] + w / 2, world[5] + h / 2)
    }

    layouts.push({ idx: i, node, depth, layer, zIndex, world, rect })
  }

  if (!Number.isFinite(minX)) {
    return { layouts, bounds: { minX: -160, minY: -120, maxX: 160, maxY: 120 } }
  }
  return { layouts, bounds: { minX, minY, maxX, maxY } }
}

function collectTexUrls(source: GodotScene2dSource): string[] {
  const urls = new Set<string>()
  for (const n of source.nodes) {
    if (n.sprite?.tex?.url) urls.add(n.sprite.tex.url)
    if (n.control?.tex?.url) urls.add(n.control.tex.url)
    if (n.tileMap?.sources) {
      for (const s of Object.values(n.tileMap.sources)) {
        if (s.url) urls.add(s.url)
      }
    }
  }
  return [...urls]
}

/** Interactive pan/zoom 2D canvas viewer for Godot 2D, UI Control, and TileMapLayer scenes. */
export function GodotScene2dViewer({
  source,
  onRendered,
  onEmpty,
}: {
  source: GodotScene2dSource
  onRendered: () => void
  onEmpty?: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bitmapsRef = useRef<Map<string, ImageBitmap>>(new Map())
  const renderedOnceRef = useRef(false)
  const outlinerToggleRef = useRef<HTMLButtonElement>(null)

  const { layouts, bounds } = useMemo(() => computeLayouts(source), [source])
  const drawOrder = useMemo(
    () => [...layouts].sort((a, b) => a.layer - b.layer || a.zIndex - b.zIndex || a.idx - b.idx),
    [layouts],
  )
  const outlinerItems = useMemo(
    () => layouts.map((item) => ({ idx: item.idx, name: item.node.name, type: item.node.type, depth: item.depth })),
    [layouts],
  )
  const hasVisualNodes = source.stats.spriteCount > 0 || source.stats.controlCount > 0 || source.stats.tileCount > 0 || source.stats.shapeCount > 0

  const [imagesTick, setImagesTick] = useState(0)
  const [showGrid, setShowGrid] = useState(true)
  const [showGuides, setShowGuides] = useState(() => !hasVisualNodes)
  const [showLabels, setShowLabels] = useState(false)
  const [outlinerOpen, setOutlinerOpen] = useState(false)
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null)
  const [hiddenNodes, setHiddenNodes] = useState<Record<number, boolean>>(() => {
    const out: Record<number, boolean> = {}
    source.nodes.forEach((n, idx) => {
      if (n.visible === false) out[idx] = true
    })
    return out
  })

  // Precompute visibility flags whenever hiddenNodes changes (zero per-frame Set allocations).
  const visibleFlags = useMemo(() => {
    const flags = new Array<boolean>(source.nodes.length).fill(true)
    for (let i = 0; i < source.nodes.length; i++) {
      if (hiddenNodes[i]) {
        flags[i] = false
        continue
      }
      const p = source.nodes[i]!.parent
      if (p >= 0 && p < i && !flags[p]) flags[i] = false
    }
    return flags
  }, [source.nodes, hiddenNodes])

  const closeOutliner = useCallback((returnFocus: boolean) => {
    setOutlinerOpen(false)
    if (returnFocus) outlinerToggleRef.current?.focus()
  }, [])

  const fitBounds = useCallback(() => fitBoundsToCamera(bounds, VIEW_W, VIEW_H), [bounds])
  const handleEscape = useCallback(() => {
    if (!outlinerOpen && selectedIdx !== null) setSelectedIdx(null)
  }, [outlinerOpen, selectedIdx])

  const { cam, setCam, dpr, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown, zoomIn, zoomOut, fitView } =
    useCanvas2dViewport({
      canvasRef,
      viewW: VIEW_W,
      viewH: VIEW_H,
      initialCamera: () => fitBoundsToCamera(bounds, VIEW_W, VIEW_H),
      fitCameraFn: fitBounds,
      onEscape: handleEscape,
    })

  const [seenSource, setSeenSource] = useState(source)
  if (source !== seenSource) {
    setSeenSource(source)
    setSelectedIdx(null)
    setShowGuides(!hasVisualNodes)
    const nextHidden: Record<number, boolean> = {}
    source.nodes.forEach((n, idx) => {
      if (n.visible === false) nextHidden[idx] = true
    })
    setHiddenNodes(nextHidden)
    setCam(fitBoundsToCamera(bounds, VIEW_W, VIEW_H))
  }

  useEffect(() => {
    if (source.nodes.length === 0) onEmpty?.()
  }, [source, onEmpty])

  useEffect(() => {
    const abort = new AbortController()
    const entries = collectTexUrls(source).map((u) => [u, u] as const)
    if (entries.length === 0) return
    loadImageBitmaps(entries, abort.signal, {
      onLoaded: (loaded) => {
        bitmapsRef.current = loaded
        setImagesTick((t) => t + 1)
      },
    })
    return () => {
      abort.abort()
      for (const bmp of bitmapsRef.current.values()) bmp.close()
      bitmapsRef.current = new Map()
    }
  }, [source])

  // Paint scene (HiDPI DPR capped at 2x + TileMapLayer frustum culling)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const bitmaps = bitmapsRef.current

    const viewMinX = cam.x
    const viewMinY = cam.y
    const viewMaxX = cam.x + VIEW_W / cam.zoom
    const viewMaxY = cam.y + VIEW_H / cam.zoom

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#181c22'
    ctx.fillRect(0, 0, VIEW_W, VIEW_H)

    ctx.scale(cam.zoom, cam.zoom)
    ctx.translate(-cam.x, -cam.y)

    if (showGrid) {
      const step = cam.zoom < 0.35 ? 128 : cam.zoom < 1 ? 64 : 32
      const x0 = Math.floor(cam.x / step) * step
      const y0 = Math.floor(cam.y / step) * step
      const x1 = cam.x + VIEW_W / cam.zoom + step
      const y1 = cam.y + VIEW_H / cam.zoom + step
      ctx.strokeStyle = 'rgba(255,255,255,0.06)'
      ctx.lineWidth = 1 / cam.zoom
      ctx.beginPath()
      for (let x = x0; x <= x1; x += step) {
        ctx.moveTo(x, y0)
        ctx.lineTo(x, y1)
      }
      for (let y = y0; y <= y1; y += step) {
        ctx.moveTo(x0, y)
        ctx.lineTo(x1, y)
      }
      ctx.stroke()

      // Origin axes
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.45)'
      ctx.beginPath()
      ctx.moveTo(x0, 0)
      ctx.lineTo(x1, 0)
      ctx.stroke()
      ctx.strokeStyle = 'rgba(96, 165, 250, 0.45)'
      ctx.beginPath()
      ctx.moveTo(0, y0)
      ctx.lineTo(0, y1)
      ctx.stroke()
    }

    if (source.sceneKind === 'ui') {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)'
      ctx.setLineDash([6 / cam.zoom, 4 / cam.zoom])
      ctx.lineWidth = 1.5 / cam.zoom
      ctx.strokeRect(0, 0, UI_ROOT_W, UI_ROOT_H)
      ctx.setLineDash([])
    }

    for (const item of drawOrder) {
      if (!visibleFlags[item.idx]) continue
      const { node, world, rect } = item
      const isSelected = selectedIdx === item.idx

      ctx.save()
      ctx.transform(world[0], world[1], world[2], world[3], world[4], world[5])
      if (node.modulate) {
        ctx.globalAlpha = Math.min(1, Math.max(0, node.modulate[3]))
      }

      if (node.tileMap) {
        const [tw, th] = node.tileMap.tileSize
        const isIdentity = world[0] === 1 && world[1] === 0 && world[2] === 0 && world[3] === 1
        for (const [cx, cy, sid, ax, ay] of node.tileMap.cells) {
          if (isIdentity) {
            const wx = cx * tw + world[4]
            const wy = cy * th + world[5]
            if (wx + tw < viewMinX || wx > viewMaxX || wy + th < viewMinY || wy > viewMaxY) continue
          }
          const src = node.tileMap.sources[sid]
          const bmp = src?.url ? bitmaps.get(src.url) : undefined
          if (bmp && src) {
            const [rw, rh] = src.regionSize
            ctx.drawImage(bmp, ax * rw, ay * rh, rw, rh, cx * tw, cy * th, tw, th)
          } else {
            ctx.fillStyle = `hsla(${(sid * 67 + 200) % 360}, 40%, 48%, 0.72)`
            ctx.fillRect(cx * tw, cy * th, tw, th)
            ctx.strokeStyle = 'rgba(255,255,255,0.2)'
            ctx.lineWidth = 1 / cam.zoom
            ctx.strokeRect(cx * tw, cy * th, tw, th)
          }
        }
      }

      if (node.sprite) {
        const sp = node.sprite
        const bmp = sp.tex?.url ? bitmaps.get(sp.tex.url) : undefined
        const [ox, oy] = sp.offset ?? [0, 0]
        if (bmp) {
          let sx = 0
          let sy = 0
          let sw = bmp.width
          let sh = bmp.height
          if (sp.tex?.region) {
            sx = sp.tex.region.x
            sy = sp.tex.region.y
            sw = sp.tex.region.w
            sh = sp.tex.region.h
          } else if ((sp.hframes && sp.hframes > 1) || (sp.vframes && sp.vframes > 1)) {
            const hf = Math.max(1, sp.hframes ?? 1)
            const vf = Math.max(1, sp.vframes ?? 1)
            const fr = Math.max(0, Math.min(hf * vf - 1, sp.frame ?? 0))
            sw = Math.floor(bmp.width / hf)
            sh = Math.floor(bmp.height / vf)
            sx = (fr % hf) * sw
            sy = Math.floor(fr / hf) * sh
          }
          ctx.save()
          ctx.translate(ox, oy)
          ctx.scale(sp.flipH ? -1 : 1, sp.flipV ? -1 : 1)
          const dx = sp.centered ? -sw / 2 : 0
          const dy = sp.centered ? -sh / 2 : 0
          ctx.drawImage(bmp, sx, sy, sw, sh, dx, dy, sw, sh)
          ctx.restore()
        } else {
          const rw = sp.tex?.region?.w ?? 48
          const rh = sp.tex?.region?.h ?? 48
          const dx = ox + (sp.centered ? -rw / 2 : 0)
          const dy = oy + (sp.centered ? -rh / 2 : 0)
          ctx.fillStyle = 'rgba(100, 116, 139, 0.5)'
          ctx.fillRect(dx, dy, rw, rh)
          ctx.strokeStyle = '#94a3b8'
          ctx.lineWidth = 1.5 / cam.zoom
          ctx.strokeRect(dx, dy, rw, rh)
        }
      }

      if (node.control && rect) {
        const ctrl = node.control
        const bmp = ctrl.tex?.url ? bitmaps.get(ctrl.tex.url) : undefined
        if (bmp) {
          if (ctrl.tex?.region) {
            const reg = ctrl.tex.region
            ctx.drawImage(bmp, reg.x, reg.y, reg.w, reg.h, rect.x, rect.y, rect.w, rect.h)
          } else {
            ctx.drawImage(bmp, rect.x, rect.y, rect.w, rect.h)
          }
        } else if (ctrl.kind === 'color-rect') {
          ctx.fillStyle = colorCss(ctrl.color, '#94a3b8')
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
        } else if (ctrl.kind === 'panel') {
          ctx.fillStyle = colorCss(ctrl.color, 'rgba(30, 41, 59, 0.85)')
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)'
          ctx.lineWidth = 1 / cam.zoom
          ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
        } else if (ctrl.kind === 'button') {
          ctx.fillStyle = colorCss(ctrl.color, '#334155')
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
          ctx.strokeStyle = '#94a3b8'
          ctx.lineWidth = 1 / cam.zoom
          ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
        } else if (ctrl.kind === 'input') {
          ctx.fillStyle = '#0f172a'
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
          ctx.strokeStyle = '#64748b'
          ctx.lineWidth = 1 / cam.zoom
          ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
        } else if (ctrl.kind === 'progress') {
          ctx.fillStyle = '#1e293b'
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
          ctx.fillStyle = '#38bdf8'
          ctx.fillRect(rect.x, rect.y, rect.w * 0.55, rect.h)
          ctx.strokeStyle = '#64748b'
          ctx.lineWidth = 1 / cam.zoom
          ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
        } else if (ctrl.kind === 'container' || ctrl.kind === 'generic') {
          if (showGuides || isSelected) {
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)'
            ctx.setLineDash([4 / cam.zoom, 3 / cam.zoom])
            ctx.lineWidth = 1 / cam.zoom
            ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
            ctx.setLineDash([])
          }
        }
        if (ctrl.text) {
          ctx.fillStyle = '#f1f5f9'
          ctx.font = `14px sans-serif`
          ctx.textBaseline = 'middle'
          ctx.textAlign = ctrl.kind === 'button' ? 'center' : 'left'
          const tx = ctrl.kind === 'button' ? rect.x + rect.w / 2 : rect.x + 6
          ctx.fillText(ctrl.text, tx, rect.y + rect.h / 2, Math.max(8, rect.w - 12))
        }
      }

      if (node.polygon && node.polygon.points.length >= 3) {
        ctx.beginPath()
        node.polygon.points.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
        ctx.closePath()
        ctx.fillStyle = colorCss(node.polygon.color, 'rgba(203, 213, 225, 0.72)')
        ctx.fill()
      }

      if (node.line && node.line.points.length >= 2) {
        ctx.beginPath()
        node.line.points.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
        if (node.line.closed) ctx.closePath()
        ctx.strokeStyle = colorCss(node.line.color, '#cbd5e1')
        ctx.lineWidth = node.line.width
        ctx.lineJoin = 'round'
        ctx.lineCap = 'round'
        ctx.stroke()
      }

      if (showGuides && node.collider) {
        const c = node.collider
        ctx.strokeStyle = '#38bdf8'
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)'
        ctx.lineWidth = 1.5 / cam.zoom
        if (c.kind === 'rect') {
          ctx.fillRect(-c.size[0] / 2, -c.size[1] / 2, c.size[0], c.size[1])
          ctx.strokeRect(-c.size[0] / 2, -c.size[1] / 2, c.size[0], c.size[1])
        } else if (c.kind === 'circle') {
          ctx.beginPath()
          ctx.arc(0, 0, c.radius, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()
        } else if (c.kind === 'capsule') {
          const half = Math.max(0, c.height / 2 - c.radius)
          ctx.beginPath()
          ctx.arc(0, -half, c.radius, Math.PI, 0)
          ctx.arc(0, half, c.radius, 0, Math.PI)
          ctx.closePath()
          ctx.fill()
          ctx.stroke()
        } else if (c.kind === 'segment') {
          ctx.beginPath()
          ctx.moveTo(c.a[0], c.a[1])
          ctx.lineTo(c.b[0], c.b[1])
          ctx.stroke()
        } else if (c.points.length >= 3) {
          ctx.beginPath()
          c.points.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
          ctx.closePath()
          ctx.fill()
          ctx.stroke()
        }
      }

      if (showGuides && node.camera) {
        const w = UI_ROOT_W / node.camera.zoom[0]
        const h = UI_ROOT_H / node.camera.zoom[1]
        const [ox, oy] = node.camera.offset ?? [0, 0]
        ctx.strokeStyle = '#fbbf24'
        ctx.setLineDash([8 / cam.zoom, 5 / cam.zoom])
        ctx.lineWidth = 1.5 / cam.zoom
        ctx.strokeRect(ox - w / 2, oy - h / 2, w, h)
        ctx.setLineDash([])
      }

      if (isSelected) {
        ctx.strokeStyle = '#facc15'
        ctx.lineWidth = 2.5 / cam.zoom
        if (rect) ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
        else {
          ctx.beginPath()
          ctx.arc(0, 0, 12 / cam.zoom, 0, Math.PI * 2)
          ctx.stroke()
        }
      }

      if (showLabels) {
        const lx = rect ? rect.x + 2 : 0
        const ly = rect ? rect.y - 4 / cam.zoom : -8 / cam.zoom
        ctx.fillStyle = 'rgba(241, 245, 249, 0.92)'
        ctx.font = `${Math.max(9, Math.round(11 / cam.zoom))}px sans-serif`
        ctx.textAlign = 'left'
        ctx.textBaseline = 'bottom'
        ctx.fillText(node.name, lx, ly)
      }

      ctx.restore()
    }

    ctx.restore()
    if (!renderedOnceRef.current) {
      renderedOnceRef.current = true
      onRendered()
    }
  }, [cam, dpr, drawOrder, imagesTick, onRendered, selectedIdx, showGrid, showGuides, showLabels, source.sceneKind, visibleFlags])

  const { stats } = source
  const kindLabel = source.sceneKind === 'ui' ? 'UI layout' : source.sceneKind === 'tilemap' ? 'TileMap scene' : '2D scene'
  const parts: string[] = [`${stats.nodeCount} ${stats.nodeCount === 1 ? 'node' : 'nodes'}`]
  if (stats.spriteCount > 0) parts.push(`${stats.spriteCount} ${stats.spriteCount === 1 ? 'sprite' : 'sprites'}`)
  if (stats.controlCount > 0) parts.push(`${stats.controlCount} ${stats.controlCount === 1 ? 'control' : 'controls'}`)
  if (stats.tileCount > 0) parts.push(`${stats.tileCount} ${stats.tileCount === 1 ? 'tile' : 'tiles'}`)
  if (stats.shapeCount > 0) parts.push(`${stats.shapeCount} ${stats.shapeCount === 1 ? 'shape' : 'shapes'}`)
  if (stats.colliderCount > 0) parts.push(`${stats.colliderCount} ${stats.colliderCount === 1 ? 'collider' : 'colliders'}`)
  if (stats.subSceneCount > 0) parts.push(`${stats.subSceneCount} instanced ${stats.subSceneCount === 1 ? 'scene' : 'scenes'}`)

  const selectedLayout = selectedIdx !== null ? layouts[selectedIdx] : undefined

  return (
    <div data-testid="godot-scene2d-viewer">
      <ViewerBar ariaLabel="Godot 2D scene controls" shortcuts={SHORTCUTS}>
        <button
          ref={outlinerToggleRef}
          type="button"
          aria-pressed={outlinerOpen}
          data-testid="godot-scene2d-outliner-toggle"
          onClick={() => setOutlinerOpen((v) => !v)}
        >
          Tree ({source.nodes.length})
        </button>
        <button type="button" aria-pressed={showGrid} onClick={() => setShowGrid((v) => !v)}>
          Grid
        </button>
        <button type="button" aria-pressed={showGuides} onClick={() => setShowGuides((v) => !v)}>
          Guides
        </button>
        <button type="button" aria-pressed={showLabels} onClick={() => setShowLabels((v) => !v)}>
          Labels
        </button>
        <button type="button" onClick={() => zoomOut(1.25)} aria-label="Zoom out">
          −
        </button>
        <span style={{ minWidth: 44, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{Math.round(cam.zoom * 100)}%</span>
        <button type="button" onClick={() => zoomIn(1.25)} aria-label="Zoom in">
          +
        </button>
        <button type="button" onClick={fitView}>
          Fit
        </button>
      </ViewerBar>

      <div style={{ position: 'relative', width: '100%', borderRadius: 6, overflow: 'hidden', border: '1px solid var(--mantine-color-default-border)' }}>
        <canvas
          ref={canvasRef}
          width={Math.round(VIEW_W * dpr)}
          height={Math.round(VIEW_H * dpr)}
          tabIndex={0}
          aria-label={`Godot ${kindLabel} canvas`}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          style={{ display: 'block', width: '100%', height: 'auto', cursor: 'grab', outline: 'none', touchAction: 'none' }}
        />

        <SceneOutliner
          open={outlinerOpen}
          onClose={closeOutliner}
          toggleRef={outlinerToggleRef}
          testId="godot-scene2d-outliner"
          ariaLabel="Godot 2D scene tree outliner"
          items={outlinerItems}
          hiddenNodes={hiddenNodes}
          onToggleVisible={(idx, vis) => setHiddenNodes((prev) => ({ ...prev, [idx]: !vis }))}
          selectedIdx={selectedIdx}
          onSelect={(idx) => setSelectedIdx((cur) => (cur === idx ? null : idx))}
        />
      </div>

      {selectedLayout ? (
        <div
          style={{
            marginTop: 6,
            padding: '4px 8px',
            fontSize: 12,
            borderRadius: 4,
            background: 'var(--mantine-color-body)',
            border: '1px solid var(--mantine-color-default-border)',
          }}
        >
          <strong>{selectedLayout.node.name}</strong>
          {selectedLayout.node.type ? ` (${selectedLayout.node.type})` : ''}
          {selectedLayout.rect
            ? ` · ${Math.round(selectedLayout.rect.w)} × ${Math.round(selectedLayout.rect.h)} at (${Math.round(selectedLayout.rect.x)}, ${Math.round(selectedLayout.rect.y)})`
            : ` · (${Math.round(selectedLayout.world[4])}, ${Math.round(selectedLayout.world[5])})`}
          {selectedLayout.node.transform?.rotation ? ` · ${((selectedLayout.node.transform.rotation * 180) / Math.PI).toFixed(1)}°` : ''}
        </div>
      ) : null}

      <div style={{ marginTop: 6, fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>
        <p style={{ margin: '2px 0' }} data-testid="godot-scene2d-summary">
          Godot {kindLabel}: {parts.join(' · ')}.{source.truncated ? ' (Capped at scene node/nesting limit.)' : ''}
        </p>
        {source.missingAssets.length > 0 && (
          <p style={{ margin: '2px 0', color: 'var(--gg-warn)', overflowWrap: 'anywhere' }} data-testid="godot-scene2d-notices">
            <span aria-hidden="true">▲ </span>Unresolved assets: {source.missingAssets.map((m) => `${m.path} (${m.reason})`).join('; ')}.
          </p>
        )}
      </div>
    </div>
  )
}
