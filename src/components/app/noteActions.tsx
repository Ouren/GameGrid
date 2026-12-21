'use server'

/**
 * Threaded notes: create (a thread or a reply), edit and delete. The body is Tiptap's ProseMirror JSON,
 * checked here and again by the collection (`validateNoteBody`: a short allowlist of nodes and marks,
 * http(s) and mailto links only, size caps). Optional spatial/timecode annotations are checked with
 * `validateNoteAnnotation`.
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import { NoteAnnotationError, validateNoteAnnotation } from '@/model/noteAnnotation'
import { NoteBodyError, validateNoteBody } from '@/model/noteBody'

import { getRequestProfileId } from '@/runtime/workspaceContext'

export type NoteResult = { ok: true; id: number } | { ok: false; error: string }

const asId = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)
const authorOf = (n: { profile?: unknown }): number | null => {
  const p = n.profile
  const v = p && typeof p === 'object' ? (p as { id?: unknown }).id : p
  return v === null || v === undefined ? null : Number(v)
}

function whyBad(e: unknown, fallback: string): string {
  if (e instanceof NoteBodyError || e instanceof NoteAnnotationError) return e.message
  const m = (e as { message?: string } | null)?.message
  return typeof m === 'string' && /note|author|reply|replies|link|body|deleted|annotation/i.test(m) && m.length < 300 ? m : fallback
}

export async function createNote(input: {
  targetType: 'assets' | 'versions' | 'tasks'
  targetId: number
  parentId?: number | null
  body: unknown
  annotation?: unknown
}): Promise<NoteResult> {
  const tid = asId(input.targetId)
  const parent = input.parentId == null ? null : asId(input.parentId)
  if (input.parentId != null && parent === null) return { ok: false, error: 'That note does not exist.' }
  if (!['assets', 'versions', 'tasks'].includes(input.targetType) || tid === null) return { ok: false, error: 'That page does not exist.' }
  try {
    validateNoteBody(input.body)
    const annotation = input.annotation != null ? validateNoteAnnotation(input.annotation) : undefined
    const payload = await getAppPayload()
    const profile = await getRequestProfileId(payload)
    const note = await payload.create({
      collection: 'notes',
      data: {
        body: input.body as Record<string, unknown>,
        ...(annotation ? { annotation: annotation as unknown as Record<string, unknown> } : {}),
        ...(parent ? { parent } : { target: { relationTo: input.targetType, value: tid } }),
        ...(profile ? { profile: Number(profile) } : {}),
      },
      depth: 0,
    })
    revalidatePath(`/${input.targetType}/${tid}`)
    if (input.targetType === 'versions') revalidatePath('/review')
    return { ok: true, id: Number(note.id) }
  } catch (e) {
    return { ok: false, error: whyBad(e, 'Could not save the note.') }
  }
}

export async function editNote(id: number, body: unknown): Promise<NoteResult> {
  const nid = asId(id)
  if (nid === null) return { ok: false, error: 'That note does not exist.' }
  try {
    validateNoteBody(body)
    const payload = await getAppPayload()
    const note = await payload.findByID({ collection: 'notes', id: nid, depth: 0 }).catch(() => null)
    if (!note) return { ok: false, error: 'That note does not exist.' }
    if (note.deleted) return { ok: false, error: 'A deleted note cannot be changed.' }
    const me = await getRequestProfileId(payload)
    const author = authorOf(note)
    if (author !== null && String(author) !== String(me)) return { ok: false, error: 'Only the author can change this note.' }
    await payload.update({ collection: 'notes', id: nid, data: { body: body as Record<string, unknown> }, depth: 0 })
    revalidatePathFor(note)
    return { ok: true, id: nid }
  } catch (e) {
    return { ok: false, error: whyBad(e, 'Could not save the note.') }
  }
}

/** Removes a note with no replies; turns one with replies into "note deleted". Author only. */
export async function deleteNote(id: number): Promise<NoteResult> {
  const nid = asId(id)
  if (nid === null) return { ok: false, error: 'That note does not exist.' }
  try {
    const payload = await getAppPayload()
    const note = await payload.findByID({ collection: 'notes', id: nid, depth: 0 }).catch(() => null)
    if (!note) return { ok: false, error: 'That note does not exist.' }
    const me = await getRequestProfileId(payload)
    const author = authorOf(note)
    if (author !== null && String(author) !== String(me)) return { ok: false, error: 'Only the author can delete this note.' }
    const replies = await payload.count({ collection: 'notes', where: { parent: { equals: nid } } })
    if (replies.totalDocs > 0) await payload.update({ collection: 'notes', id: nid, data: { deleted: true }, depth: 0 })
    else await payload.delete({ collection: 'notes', id: nid })
    revalidatePathFor(note)
    return { ok: true, id: nid }
  } catch (e) {
    return { ok: false, error: whyBad(e, 'Could not delete the note.') }
  }
}

function revalidatePathFor(note: { target?: unknown }) {
  const t = note.target as { relationTo?: string; value?: unknown } | null | undefined
  if (t?.relationTo) revalidatePath(`/${t.relationTo}/${t.value && typeof t.value === 'object' ? (t.value as { id: number }).id : t.value}`)
}
