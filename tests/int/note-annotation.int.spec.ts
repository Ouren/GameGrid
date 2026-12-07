/**
 * Tests Wave 3B Spatial & Timecode Note Annotations (`noteAnnotationSchema`,
 * `cameraPoseClose`, `freehandPointsToSvgPath`, and `notes.annotation` Payload hooks).
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  MAX_ANNOTATION_STROKES,
  MAX_STROKE_POINTS,
  cameraPoseClose,
  formatTimecode,
  freehandPointsToSvgPath,
  parseNoteAnnotation,
  validateNoteAnnotation,
} from '@/model/noteAnnotation'
import { EMPTY_NOTE_DOC } from '@/model/noteBody'

import { boot, mkAsset, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

describe('noteAnnotation validation and geometry helpers', () => {
  it('validates schema, rejects non-finite camera poses, out-of-range coords, and >32 strokes / >128 pts', () => {
    const valid = validateNoteAnnotation({
      fileId: 12,
      timeS: 4.5,
      frame: 108,
      camera3d: { position: [1, 2, 3], target: [0, 0, 0] },
      strokes: [
        { kind: 'freehand', color: '#e03131', size: 0.01, points: [[0.1, 0.2], [0.4, 0.5]] },
        { kind: 'arrow', color: '#ffffff', size: 0.008, x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.7 },
        { kind: 'rect', color: '#2f9e44', size: 0.008, x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 },
        { kind: 'ellipse', color: '#1971c2', size: 0.008, x1: 0.3, y1: 0.3, x2: 0.7, y2: 0.7 },
      ],
    })
    expect(valid.schema).toBe(1)
    expect(valid.strokes).toHaveLength(4)

    expect(() => validateNoteAnnotation({ camera3d: { position: [NaN, 0, 0], target: [0, 0, 0] } })).toThrow()
    expect(() => validateNoteAnnotation({ camera3d: { position: [Infinity, 0, 0], target: [0, 0, 0] } })).toThrow()
    expect(() =>
      validateNoteAnnotation({
        strokes: [{ kind: 'rect', color: '#e03131', size: 0.01, x1: -0.1, y1: 0, x2: 0.5, y2: 0.5 }],
      }),
    ).toThrow()

    const tooManyStrokes = Array.from({ length: MAX_ANNOTATION_STROKES + 1 }, () => ({
      kind: 'rect',
      color: '#e03131',
      size: 0.01,
      x1: 0.1,
      y1: 0.1,
      x2: 0.2,
      y2: 0.2,
    }))
    expect(() => validateNoteAnnotation({ strokes: tooManyStrokes })).toThrow()

    const tooManyPoints = Array.from({ length: MAX_STROKE_POINTS + 1 }, () => [0.5, 0.5])
    expect(() =>
      validateNoteAnnotation({
        strokes: [{ kind: 'freehand', color: '#e03131', size: 0.01, points: tooManyPoints }],
      }),
    ).toThrow()
  })

  it('checks cameraPoseClose, renders SVG path via perfect-freehand, and formats timecode', () => {
    expect(
      cameraPoseClose(
        { position: [1, 2, 3], target: [0, 0, 0] },
        { position: [1.01, 2.01, 3.0], target: [0, 0, 0] },
      ),
    ).toBe(true)
    expect(
      cameraPoseClose(
        { position: [1, 2, 3], target: [0, 0, 0] },
        { position: [1.5, 2, 3], target: [0, 0, 0] },
      ),
    ).toBe(false)

    const d = freehandPointsToSvgPath(
      [
        [0.1, 0.2],
        [0.3, 0.4],
        [0.6, 0.3],
      ],
      1000,
      1000,
      0.01,
    )
    expect(d.startsWith('M ')).toBe(true)
    expect(d.endsWith('Z')).toBe(true)
    expect(formatTimecode(65.2, 1956)).toBe('01:05.2 (f1956)')
  })
})

tempDb('gg-note-ann-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('Notes annotation persistence and tombstone clearing', () => {
  it('persists valid annotations, rejects malformed ones, and clears annotation on delete tombstone', async () => {
    const asset = await mkAsset(payload, 'AnnHero')
    const f = await mkFile(payload)
    const ver = await mkVersion(payload, asset.id, [f.id])

    const ann = {
      schema: 1,
      camera3d: { position: [0, 1, 2], target: [0, 0, 0] },
      strokes: [{ kind: 'arrow', color: '#e03131', size: 0.008, x1: 0.2, y1: 0.2, x2: 0.6, y2: 0.6 }],
    }

    const parent = await payload.create({
      collection: 'notes',
      data: {
        target: { relationTo: 'versions', value: ver.id },
        body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fix shoulder seam' }] }] },
        annotation: ann,
      } as never,
    })

    const parsed = parseNoteAnnotation((parent as { annotation?: unknown }).annotation)
    expect(parsed?.camera3d?.position).toEqual([0, 1, 2])
    expect(parsed?.strokes).toHaveLength(1)

    await expect(
      payload.create({
        collection: 'notes',
        data: {
          target: { relationTo: 'versions', value: ver.id },
          body: EMPTY_NOTE_DOC,
          annotation: { strokes: [{ kind: 'rect', color: 'not-hex', size: 0.01, x1: 0, y1: 0, x2: 1, y2: 1 }] },
        } as never,
      }),
    ).rejects.toThrow(/annotation/i)

    // Add a reply so tombstone is used, then mark deleted and verify annotation is wiped
    await payload.create({
      collection: 'notes',
      data: { parent: parent.id, body: EMPTY_NOTE_DOC } as never,
    })
    const tombstoned = await payload.update({
      collection: 'notes',
      id: parent.id,
      data: { deleted: true } as never,
    })
    expect((tombstoned as { annotation?: unknown }).annotation).toBeNull()
  })
})
