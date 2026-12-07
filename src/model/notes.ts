/**
 * Rules for threaded notes: what a body may contain, who wrote a note, and what "deleted" means.
 *
 *  - the body is checked with validateNoteBody on the server too (the editor checks it first, but
 *    the server never trusts the client). A bad body is REJECTED with a message fit to show.
 *  - `profile` is the author: set when the note is created (from the caller, else the current
 *    profile cookie), and never changed afterwards.
 *  - `deleted` turns a note into a tombstone so replies keep their place in the thread: the body is
 *    blanked to an empty document and it cannot be restored. A note with replies is never removed
 *    from the database.
 *  - When a request carries the profile cookie (REST), only the author may change a note. Local API
 *    calls from server actions carry no cookie, so those callers must check the author themselves.
 *    Profiles are a convenience, not a security boundary (the OS account is).
 */
import type { CollectionBeforeDeleteHook, CollectionBeforeValidateHook } from 'payload'
import { ValidationError } from 'payload'

import { readProfileCookie } from '../profiles'
import { NoteAnnotationError, validateNoteAnnotation } from './noteAnnotation'
import { EMPTY_NOTE_DOC, NoteBodyError, validateNoteBody } from './noteBody'

export type NoteErrorCode = NoteBodyError['code'] | 'bad-annotation' | 'not-author' | 'author-fixed' | 'cannot-restore' | 'born-deleted' | 'has-replies' | 'needs-target'

/** A note was refused. `message` is written to be shown to the person who wrote it; `code` says why. */
export class NoteValidationError extends ValidationError {
  readonly code: NoteErrorCode
  constructor(code: NoteErrorCode, message: string, path = 'body') {
    super({ collection: 'notes', errors: [{ path, message }] })
    this.code = code
    this.message = message
  }
}

const idOf = (v: unknown): string | undefined => {
  const x = v && typeof v === 'object' ? (v as { id?: string | number }).id : (v as string | number | null | undefined)
  return x === undefined || x === null || x === '' ? undefined : String(x)
}

/** The profile id in the request's cookie, when the request has headers (REST); null for local API calls. */
function cookieProfile(req: { headers?: Headers } | undefined): string | null {
  return req?.headers && typeof req.headers.get === 'function' ? readProfileCookie(req as Pick<Request, 'headers'>) : null
}

export const notesBeforeValidate: CollectionBeforeValidateHook = async ({ data, originalDoc, operation, req }) => {
  if (!data) return data
  const cookie = cookieProfile(req)
  const author = idOf(originalDoc?.profile)

  if (operation === 'create') {
    if (data.deleted === true) throw new NoteValidationError('born-deleted', 'A note cannot be created as deleted.', 'deleted')
    // The author: whoever the caller says, else the current profile.
    if (idOf(data.profile) === undefined && cookie) data.profile = Number(cookie)
  } else {
    // Only the author may change a note (when we can tell who is asking). One exception: deleting
    // a task tombstones its comments, whoever wrote them. `req.context` is set by server code only
    // (nothing in a request's body or headers reaches it), and it permits a tombstone, no other change.
    const taskDeleted = req?.context?.ggTaskDelete === true && data.deleted === true
    if (!taskDeleted && cookie && author && cookie !== author) throw new NoteValidationError('not-author', 'Only the author can change this note.', 'profile')
    // The author never changes.
    if ('profile' in data && idOf(data.profile) !== author) throw new NoteValidationError('author-fixed', 'The author of a note cannot be changed.', 'profile')
    if (originalDoc?.deleted && data.deleted === false) throw new NoteValidationError('cannot-restore', 'A deleted note cannot be restored.', 'deleted')
  }

  const deleted = data.deleted === true || (operation !== 'create' && originalDoc?.deleted === true && data.deleted !== false)
  if (deleted) {
    // A tombstone: the replies stay, the words go.
    data.deleted = true
    data.body = EMPTY_NOTE_DOC
    data.annotation = null
  } else {
    if (operation === 'create' || 'body' in data) {
      try {
        validateNoteBody(data.body)
      } catch (e) {
        if (e instanceof NoteBodyError) throw new NoteValidationError(e.code, e.message)
        throw e
      }
    }
    if ('annotation' in data && data.annotation != null) {
      try {
        data.annotation = validateNoteAnnotation(data.annotation)
      } catch (e) {
        if (e instanceof NoteAnnotationError) throw new NoteValidationError('bad-annotation', e.message, 'annotation')
        throw e
      }
    }
  }

  // A reply is about whatever its thread is about.
  const parent = idOf(data.parent ?? originalDoc?.parent)
  if (parent !== undefined) {
    const p = await req.payload.findByID({ collection: 'notes', id: parent, depth: 0, req })
    data.target = p.target
  } else if (!(data.target ?? originalDoc?.target)) {
    throw new NoteValidationError('needs-target', 'A note that starts a thread needs a target (an asset, a version or a task).', 'target')
  }
  return data
}

/** A note with replies is never removed (mark it deleted instead); with a cookie, only the author may remove one. */
export const notesBeforeDelete: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const replies = await req.payload.count({ collection: 'notes', where: { parent: { equals: id } }, req })
  if (replies.totalDocs > 0) {
    throw new NoteValidationError('has-replies', 'This note has replies, so it cannot be removed. Mark it as deleted instead.', 'id')
  }
  const cookie = cookieProfile(req)
  if (cookie) {
    const note = await req.payload.findByID({ collection: 'notes', id, depth: 0, req }).catch(() => null)
    const author = idOf(note?.profile)
    if (author && author !== cookie) throw new NoteValidationError('not-author', 'Only the author can remove this note.', 'id')
  }
}
