'use client'

import React, { useRef, useState } from 'react'

import {
  freehandPointsToSvgPath,
  MAX_ANNOTATION_STROKES,
  MAX_STROKE_POINTS,
  type AnnotationStroke,
} from '@/model/noteAnnotation'

export type AnnotationTool = 'freehand' | 'arrow' | 'rect' | 'ellipse'

/** A video/sprite position an annotation was pinned to (seconds and/or frame index). */
export interface MediaPin {
  timeS?: number | undefined
  frame?: number | undefined
}

/** Video/audio: marks show within this many seconds of the pinned time. */
export const PIN_TIME_TOLERANCE_S = 0.1
/** Sprites (and video without a usable time): marks show within this many frames of the pinned frame. */
export const PIN_FRAME_TOLERANCE = 1

/**
 * Whether draw-over marks pinned at `pin` should be visible while the media is at `live`.
 * Time wins when both sides know it (video); otherwise the frame index decides (sprites).
 * When the pin or the live position cannot be compared, the marks stay visible rather than vanish.
 */
export function mediaPinMatches(pin: MediaPin, live: MediaPin): boolean {
  if (pin.timeS !== undefined && live.timeS !== undefined) {
    return Math.abs(live.timeS - pin.timeS) <= PIN_TIME_TOLERANCE_S
  }
  if (pin.frame !== undefined && live.frame !== undefined) {
    return Math.abs(live.frame - pin.frame) <= PIN_FRAME_TOLERANCE
  }
  return true
}

const VIEWBOX = 1000
const DEFAULT_STROKE_SIZE = 0.008

const clamp01 = (n: number) => Math.max(0, Math.min(1, n))

function downsamplePoints(pts: [number, number][], maxPts: number): [number, number][] {
  if (pts.length <= maxPts) return pts
  const out: [number, number][] = []
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.min(pts.length - 1, Math.round((i / (maxPts - 1)) * (pts.length - 1)))
    out.push(pts[idx]!)
  }
  return out
}

function renderStroke(stroke: AnnotationStroke, key: number | string) {
  if (stroke.kind === 'freehand') {
    const d = freehandPointsToSvgPath(stroke.points, VIEWBOX, VIEWBOX, stroke.size)
    if (!d) return null
    return <path key={key} d={d} fill={stroke.color} />
  }
  const sw = Math.max(2, stroke.size * VIEWBOX)
  const x1 = stroke.x1 * VIEWBOX
  const y1 = stroke.y1 * VIEWBOX
  const x2 = stroke.x2 * VIEWBOX
  const y2 = stroke.y2 * VIEWBOX

  if (stroke.kind === 'rect') {
    return (
      <rect
        key={key}
        x={Math.min(x1, x2)}
        y={Math.min(y1, y2)}
        width={Math.max(1, Math.abs(x2 - x1))}
        height={Math.max(1, Math.abs(y2 - y1))}
        fill="none"
        stroke={stroke.color}
        strokeWidth={sw}
      />
    )
  }
  if (stroke.kind === 'ellipse') {
    return (
      <ellipse
        key={key}
        cx={(x1 + x2) / 2}
        cy={(y1 + y2) / 2}
        rx={Math.max(1, Math.abs(x2 - x1) / 2)}
        ry={Math.max(1, Math.abs(y2 - y1) / 2)}
        fill="none"
        stroke={stroke.color}
        strokeWidth={sw}
      />
    )
  }

  // Clean-room SVG arrow with triangular head
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const headLen = Math.max(18, sw * 3.5)
  const p1x = x2 - headLen * Math.cos(angle - Math.PI / 6)
  const p1y = y2 - headLen * Math.sin(angle - Math.PI / 6)
  const p2x = x2 - headLen * Math.cos(angle + Math.PI / 6)
  const p2y = y2 - headLen * Math.sin(angle + Math.PI / 6)
  return (
    <g key={key}>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={stroke.color} strokeWidth={sw} strokeLinecap="round" />
      <polygon points={`${x2.toFixed(1)},${y2.toFixed(1)} ${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)}`} fill={stroke.color} />
    </g>
  )
}

/**
 * Pure SVG 2D vector draw-over layer. Renders saved or in-progress strokes over any viewport,
 * capturing normalized `[0..1]` strokes when `drawing` is active and smoothly fading opacity when hidden.
 * It fills its nearest positioned ancestor, so mount it only inside the rendered media stage (see
 * `VersionPreview`), never around the player controls: it takes pointer events while `drawing`.
 */
export function AnnotationOverlay({
  strokes,
  drawing,
  visible,
  tool,
  color,
  onStrokeAdd,
}: {
  strokes: AnnotationStroke[]
  drawing: boolean
  visible: boolean
  tool: AnnotationTool
  color: string
  onStrokeAdd?: (stroke: AnnotationStroke) => void
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [draft, setDraft] = useState<AnnotationStroke | null>(null)
  const freehandRef = useRef<[number, number][]>([])
  const startRef = useRef<[number, number] | null>(null)

  const pointFromEvent = (e: React.PointerEvent<SVGSVGElement>): [number, number] | null => {
    const el = svgRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return [clamp01((e.clientX - rect.left) / rect.width), clamp01((e.clientY - rect.top) / rect.height)]
  }

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawing || strokes.length >= MAX_ANNOTATION_STROKES) return
    const pt = pointFromEvent(e)
    if (!pt) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    startRef.current = pt
    if (tool === 'freehand') {
      freehandRef.current = [pt]
      setDraft({ kind: 'freehand', color, size: DEFAULT_STROKE_SIZE, points: [pt, pt] })
    } else {
      setDraft({ kind: tool, color, size: DEFAULT_STROKE_SIZE, x1: pt[0], y1: pt[1], x2: pt[0], y2: pt[1] })
    }
  }

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawing || !startRef.current) return
    const pt = pointFromEvent(e)
    if (!pt) return
    if (tool === 'freehand') {
      const next = [...freehandRef.current, pt]
      freehandRef.current = next.length > MAX_STROKE_POINTS * 2 ? downsamplePoints(next, MAX_STROKE_POINTS) : next
      const previewPts = downsamplePoints(freehandRef.current, MAX_STROKE_POINTS)
      if (previewPts.length >= 2) {
        setDraft({ kind: 'freehand', color, size: DEFAULT_STROKE_SIZE, points: previewPts })
      }
    } else {
      const [x1, y1] = startRef.current
      setDraft({ kind: tool, color, size: DEFAULT_STROKE_SIZE, x1, y1, x2: pt[0], y2: pt[1] })
    }
  }

  const finishStroke = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawing || !startRef.current) return
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    const pt = pointFromEvent(e)
    const start = startRef.current
    startRef.current = null

    let finalized: AnnotationStroke | null = null
    if (tool === 'freehand') {
      const pts = downsamplePoints(
        freehandRef.current.length >= 2 ? freehandRef.current : pt ? [start, pt] : [],
        MAX_STROKE_POINTS,
      )
      freehandRef.current = []
      if (pts.length >= 2) {
        finalized = { kind: 'freehand', color, size: DEFAULT_STROKE_SIZE, points: pts }
      }
    } else if (pt && Math.hypot(pt[0] - start[0], pt[1] - start[1]) > 0.005) {
      finalized = { kind: tool, color, size: DEFAULT_STROKE_SIZE, x1: start[0], y1: start[1], x2: pt[0], y2: pt[1] }
    }
    setDraft(null)
    if (finalized && onStrokeAdd) onStrokeAdd(finalized)
  }

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`}
      preserveAspectRatio="none"
      data-testid="annotation-overlay"
      data-visible={visible ? 'true' : 'false'}
      data-drawing={drawing ? 'true' : 'false'}
      aria-label={drawing ? 'Draw annotation overlay' : undefined}
      aria-hidden={!drawing && !visible ? 'true' : undefined}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        zIndex: 4,
        pointerEvents: drawing ? 'auto' : 'none',
        cursor: drawing ? 'crosshair' : 'default',
        opacity: visible || drawing ? 1 : 0,
        transition: 'opacity 150ms ease',
        touchAction: drawing ? 'none' : 'auto',
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishStroke}
      onPointerCancel={finishStroke}
    >
      {strokes.map((s, idx) => renderStroke(s, idx))}
      {draft ? renderStroke(draft, 'draft') : null}
    </svg>
  )
}
