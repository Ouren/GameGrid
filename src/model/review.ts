/**
 * Review status per version (contract §1). `versions.reviewStatus` is the current status; every
 * change also appends a `version-reviews` row, in the same transaction, so the history can never
 * disagree with the status. Files get the status of the newest version that includes them.
 */
import type { Payload, PayloadRequest } from 'payload'

import { MAX_NOTE_LENGTH, REVIEW_STATUSES } from '../collections/Review'
import type { ReviewStatus } from '../collections/Review'
import { createReviewTask, openTasksForVersion } from '../tasks/actions'
import { chunked, inTransaction } from './tx'

export { MAX_NOTE_LENGTH, REVIEW_STATUSES }
export type { ReviewStatus }

export class ReviewError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReviewError'
  }
}

export const isReviewStatus = (v: unknown): v is ReviewStatus => typeof v === 'string' && (REVIEW_STATUSES as readonly string[]).includes(v)

export interface SetReviewResult {
  /** False when nothing was written because the status and note were unchanged. */
  changed: boolean
  status: ReviewStatus
  /** The history row id, when one was written. */
  reviewId?: number | string
  /** The task created for a needs-changes review with `createTask` (docs/contracts/tasks-t1.md, A). */
  taskId?: number
  /** On a change to approved: open tasks linked to the version, for the "Mark done?" prompt. Never closed here. */
  openLinkedTasks?: number[]
}

/**
 * Sets a version's review status and appends a history row, atomically. A no-op (no row, nothing
 * touched) when the status is unchanged and no new note is given, or the note equals the last one.
 */
export async function setReviewStatus(
  payload: Payload,
  versionId: string | number,
  status: ReviewStatus,
  /** `createTask`: also create a task when this writes a new needs-changes row. Never passed by the agent path. */
  opts: { note?: string | null; profileId?: string | number | null; createTask?: boolean; req?: PayloadRequest } = {},
): Promise<SetReviewResult> {
  if (!isReviewStatus(status)) throw new ReviewError(`status must be one of ${REVIEW_STATUSES.join(', ')}`)
  const note = (opts.note ?? '').trim()
  if (note.length > MAX_NOTE_LENGTH) throw new ReviewError(`a note can be at most ${MAX_NOTE_LENGTH} characters`)

  const run = async (req: PayloadRequest): Promise<SetReviewResult> => {
    let version
    try {
      version = await payload.findByID({ collection: 'versions', id: versionId, depth: 0, req })
    } catch {
      throw new ReviewError('no such version')
    }
    const current = (version.reviewStatus ?? 'pending') as ReviewStatus
    const latest = (
      await payload.find({ collection: 'version-reviews', where: { version: { equals: version.id } }, sort: '-id', limit: 1, depth: 0, req })
    ).docs[0]
    const lastNote = (latest?.note ?? '').trim()
    // Same status and nothing new to say: no row.
    if (current === status && (note === '' || note === lastNote)) return { changed: false, status }

    const row = await payload.create({
      collection: 'version-reviews',
      data: { version: version.id, status, note: note || undefined, profile: opts.profileId != null ? Number(opts.profileId) : undefined, at: new Date().toISOString() },
      req,
      depth: 0,
    })
    if (current !== status) {
      await payload.update({ collection: 'versions', id: version.id, data: { reviewStatus: status }, req, depth: 0 })
    }
    const out: SetReviewResult = { changed: true, status, reviewId: row.id }
    // Same transaction: a failed task creation rolls the review back too.
    if (status === 'needs-changes' && opts.createTask === true) {
      out.taskId = await createReviewTask(payload, req, { version: version as never, note, profileId: opts.profileId })
    }
    if (status === 'approved' && current !== status) out.openLinkedTasks = await openTasksForVersion(payload, Number(version.id), req)
    return out
  }

  return opts.req?.transactionID != null ? run(opts.req) : inTransaction(payload, run)
}

/** History for a version, newest first. */
export async function reviewHistory(payload: Payload, versionId: string | number) {
  return (
    await payload.find({ collection: 'version-reviews', where: { version: { equals: versionId } }, sort: '-id', limit: 0, pagination: false, depth: 0 })
  ).docs
}

/** "Newest" version: the most recently created, ties broken by the higher version number, then id. */
interface Rank {
  createdAt: string
  number: number
  id: number
}
const rankOf = (v: { createdAt?: string | null; number?: number | null; id: number | string }): Rank => ({
  createdAt: String(v.createdAt ?? ''),
  number: Number(v.number ?? 0),
  id: Number(v.id),
})
const isNewer = (a: Rank, b: Rank): boolean =>
  a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.number !== b.number ? a.number > b.number : a.id > b.id

export interface FileReview {
  status: ReviewStatus
  versionId: number | string
}

/**
 * Review status of many files at once: each file takes the status of the NEWEST version that includes
 * it (latest `createdAt`; ties go to the higher version number, then the higher id). Files in no version are absent from the Map. Keyed by String(fileId).
 * Queries per call: one per chunk of 400 files, however many versions there are.
 */
export async function reviewStatusForFiles(payload: Payload, fileIds: readonly (string | number)[]): Promise<Map<string, FileReview>> {
  const wanted = new Set(fileIds.map(String))
  const best = new Map<string, FileReview & { rank: Rank }>()
  for (const part of chunked([...wanted])) {
    const found = await payload.find({
      collection: 'versions',
      where: { files: { in: part } },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const v of found.docs) {
      const rank = rankOf(v)
      for (const f of v.files ?? []) {
        const key = String(typeof f === 'object' && f ? (f as { id: string | number }).id : f)
        if (!wanted.has(key)) continue
        const prev = best.get(key)
        if (!prev || isNewer(rank, prev.rank)) best.set(key, { status: (v.reviewStatus ?? 'pending') as ReviewStatus, versionId: v.id, rank })
      }
    }
  }
  return new Map([...best].map(([k, { status, versionId }]) => [k, { status, versionId }]))
}

/** Versions that include this file, newest first. (versions.files is hasMany: the query is `in`, not `contains`.) */
export async function versionsForFile(payload: Payload, fileId: string | number) {
  return (await payload.find({ collection: 'versions', where: { files: { in: [fileId] } }, sort: '-id', limit: 0, pagination: false, depth: 0 })).docs
}

/**
 * Review status of EVERY file that is in some version, in one pass over the versions table (no
 * per-file or per-chunk queries). The same rule as reviewStatusForFiles: the newest version wins.
 * Use it when asking about most of the library; use reviewStatusForFiles for a small window.
 */
export async function reviewStatusAll(payload: Payload): Promise<Map<string, FileReview>> {
  const best = new Map<string, FileReview & { rank: Rank }>()
  const versions = await payload.find({
    collection: 'versions',
    select: { reviewStatus: true, files: true, number: true, createdAt: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  for (const v of versions.docs) {
    const rank = rankOf(v)
    for (const f of v.files ?? []) {
      const key = String(typeof f === 'object' && f ? (f as { id: string | number }).id : f)
      const prev = best.get(key)
      if (!prev || isNewer(rank, prev.rank)) best.set(key, { status: (v.reviewStatus ?? 'pending') as ReviewStatus, versionId: v.id, rank })
    }
  }
  return new Map([...best].map(([k, { status, versionId }]) => [k, { status, versionId }]))
}
