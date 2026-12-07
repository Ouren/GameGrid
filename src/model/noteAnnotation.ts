/**
 * Spatial & timecode note annotations (Wave 3B): pure, browser-safe Zod validation,
 * 3D camera-pose comparison (`cameraPoseClose`), timecode formatting, and SVG freehand
 * stroke path generation via `perfect-freehand`. Zero raster screenshots are stored.
 */
import { getStroke } from 'perfect-freehand'
import { z } from 'zod'

export const MAX_ANNOTATION_STROKES = 32
export const MAX_STROKE_POINTS = 128

const finiteNum = z.number().finite()
const unit01 = z.number().finite().min(0).max(1)
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const finiteVec3 = z.tuple([finiteNum, finiteNum, finiteNum])

export const freehandStrokeSchema = z.strictObject({
  kind: z.literal('freehand'),
  color: hexColor,
  size: z.number().finite().min(0.001).max(0.1),
  points: z.array(z.tuple([unit01, unit01])).min(2).max(MAX_STROKE_POINTS),
})

export const shapeStrokeSchema = z.strictObject({
  kind: z.enum(['arrow', 'rect', 'ellipse']),
  color: hexColor,
  size: z.number().finite().min(0.001).max(0.1),
  x1: unit01,
  y1: unit01,
  x2: unit01,
  y2: unit01,
})

export const annotationStrokeSchema = z.discriminatedUnion('kind', [freehandStrokeSchema, shapeStrokeSchema])

export const camera3dSchema = z.strictObject({
  position: finiteVec3,
  target: finiteVec3,
})

export const noteAnnotationSchema = z.strictObject({
  schema: z.literal(1).optional().default(1),
  fileId: z.number().int().positive().optional(),
  timeS: z.number().finite().min(0).max(86_400).optional(),
  frame: z.number().int().min(0).max(10_000_000).optional(),
  camera3d: camera3dSchema.optional(),
  strokes: z.array(annotationStrokeSchema).max(MAX_ANNOTATION_STROKES).optional(),
})

export type AnnotationStroke = z.infer<typeof annotationStrokeSchema>
export type Camera3DPose = z.infer<typeof camera3dSchema>
export type NoteAnnotation = z.infer<typeof noteAnnotationSchema>

export class NoteAnnotationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NoteAnnotationError'
  }
}

/** Validates an untrusted annotation object; throws `NoteAnnotationError` on invalid input. */
export function validateNoteAnnotation(raw: unknown): NoteAnnotation {
  const parsed = noteAnnotationSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path?.length ? `${issue.path.join('.')}: ` : ''
    throw new NoteAnnotationError(`Invalid annotation (${where}${issue?.message ?? 'invalid format'}).`)
  }
  return parsed.data
}

/** Safe tolerant parser for reading stored DB JSON (`null` if absent or malformed). */
export function parseNoteAnnotation(raw: unknown): NoteAnnotation | null {
  if (raw == null) return null
  const parsed = noteAnnotationSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

function vecDist(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const dx = a[0] - b[0]
  const dy = a[1] - b[1]
  const dz = a[2] - b[2]
  return Math.hypot(dx, dy, dz)
}

/** True when both 3D camera `position` and `target` are within `eps` of each other. */
export function cameraPoseClose(a: Camera3DPose, b: Camera3DPose, eps = 0.04): boolean {
  return vecDist(a.position, b.position) <= eps && vecDist(a.target, b.target) <= eps
}

/** Renders normalized `[0..1]` freehand points into a closed SVG path string via `perfect-freehand`. */
export function freehandPointsToSvgPath(
  points: readonly [number, number][],
  width: number,
  height: number,
  size: number,
): string {
  if (points.length < 2) return ''
  const scaled: [number, number][] = points.map(([x, y]) => [x * width, y * height])
  const outline = getStroke(scaled, {
    size: Math.max(2, size * Math.max(width, height)),
    thinning: 0.45,
    smoothing: 0.5,
    streamline: 0.4,
  })
  if (!outline.length) return ''
  const parts: string[] = []
  const first = outline[0]!
  parts.push(`M ${first[0]!.toFixed(1)} ${first[1]!.toFixed(1)} Q`)
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i]!
    const [x1, y1] = outline[(i + 1) % outline.length]!
    const mx = ((x0 + x1) / 2).toFixed(1)
    const my = ((y0 + y1) / 2).toFixed(1)
    parts.push(`${x0.toFixed(1)} ${y0.toFixed(1)} ${mx} ${my}`)
  }
  parts.push('Z')
  return parts.join(' ')
}

/** Formats `timeS` (and optional integer `frame`) into a concise MM:SS.s pin label. */
export function formatTimecode(timeS: number, frame?: number): string {
  const safe = Math.max(0, Number.isFinite(timeS) ? timeS : 0)
  const mins = Math.floor(safe / 60)
  const secs = (safe % 60).toFixed(1).padStart(4, '0')
  const base = `${String(mins).padStart(2, '0')}:${secs}`
  return frame !== undefined ? `${base} (f${frame})` : base
}
