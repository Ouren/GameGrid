'use server'

/**
 * Server actions for review status and publishing (contract §1, §4). They only call File IO's model
 * (`setReviewStatus`, `publishFile`), which owns the rules, the transactions and the history.
 * Next.js checks the request origin for server actions, which is the same-origin guard.
 */
import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'

import { getAppPayload } from '@/lib/getAppPayload'
import { ExportLimitError, MAX_EXPORT_VERSIONS, PublishError, ReviewError, buildReviewSummary, isReviewStatus, publishFile, reviewStatusForFiles, setReviewStatus } from '@/model'
import { buildVersionsWhere } from '@/model/versionQuery'

import { currentProjectId } from './serverHelpers'
import { PROFILE_COOKIE, getCurrentProfile } from '@/profiles'

/** `taskId`: the task this review created. `openLinkedTasks`: on approval, the unfinished tasks linked to the version. */
export type ActionResult = { ok: true; changed: boolean; taskId?: number; openLinkedTasks?: number[] } | { ok: false; error: string }

async function currentProfileId(payload: Awaited<ReturnType<typeof getAppPayload>>): Promise<number | string | null> {
  try {
    const jar = await cookies()
    const wanted = jar.get(PROFILE_COOKIE)?.value
    const profile = await getCurrentProfile({ headers: new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {}) }, payload)
    return profile.id
  } catch {
    return null
  }
}

const asId = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)

export async function changeReview(versionId: number, status: string, note: string, createTask = false): Promise<ActionResult> {
  const id = asId(versionId)
  if (id === null) return { ok: false, error: 'That version does not exist.' }
  if (!isReviewStatus(status)) return { ok: false, error: 'Choose pending, needs changes or approved.' }
  try {
    const payload = await getAppPayload()
    const r = await setReviewStatus(payload, id, status, { note: String(note ?? ''), profileId: await currentProfileId(payload), createTask: createTask === true && status === 'needs-changes' })
    revalidatePath(`/versions/${id}`)
    revalidatePath('/tasks')
    revalidatePath('/versions')
    revalidatePath('/files')
    return { ok: true, changed: r.changed, taskId: r.taskId === undefined ? undefined : Number(r.taskId), openLinkedTasks: r.openLinkedTasks?.map(Number) }
  } catch (e) {
    return { ok: false, error: e instanceof ReviewError ? e.message : 'Could not save the review.' }
  }
}

export async function markPublished(versionId: number, fileId: number, note: string): Promise<ActionResult> {
  const v = asId(versionId)
  const f = asId(fileId)
  if (v === null || f === null) return { ok: false, error: 'Pick a file from this version.' }
  try {
    const payload = await getAppPayload()
    await publishFile(payload, { versionId: v, fileId: f, note: String(note ?? ''), profileId: await currentProfileId(payload) })
    revalidatePath(`/versions/${v}`)
    revalidatePath('/files')
    return { ok: true, changed: true }
  } catch (e) {
    return { ok: false, error: e instanceof PublishError ? e.message : 'Could not publish the file.' }
  }
}

export type SummaryResult = { ok: true; markdown: string; filename: string; count: number } | { ok: false; error: string }

/**
 * The review summary (Markdown) for the versions in the current list view: the same review status and
 * asset-name filter as the page. Nothing is written on the server; the page downloads the text.
 */
export async function exportSummary(opts: { review?: string; q?: string; includeHistory?: boolean; includeNotes?: boolean }): Promise<SummaryResult> {
  try {
    const payload = await getAppPayload()
    const projectId = await currentProjectId(payload)
    const built = await buildVersionsWhere(payload, { projectId, review: opts.review, q: opts.q })
    if (built.error) return { ok: false, error: built.error }
    if (built.empty || !built.where) return { ok: false, error: 'No versions match this view.' }
    // One more than the limit, so "too many" is detected and refused instead of silently cut.
    const found = await payload.find({ collection: 'versions', where: built.where, sort: '-id', limit: MAX_EXPORT_VERSIONS + 1, pagination: false, depth: 0, select: { number: true } })
    if (found.docs.length === 0) return { ok: false, error: 'No versions match this view.' }
    const markdown = await buildReviewSummary(payload, found.docs.map((v) => v.id), { includeHistory: Boolean(opts.includeHistory), includeNotes: Boolean(opts.includeNotes) })
    const day = new Date().toISOString().slice(0, 10)
    return { ok: true, markdown, filename: `review-summary-${day}.md`, count: found.docs.length }
  } catch (e) {
    return { ok: false, error: e instanceof ExportLimitError ? e.message : 'Could not build the summary.' }
  }
}

const MAX_BULK_REVIEW_FILES = 500

export type BulkReviewResult =
  | { ok: true; updated: number; skippedUnversioned: number; status: string }
  | { ok: false; error: string }

/** Apply a review decision to the latest version of every selected file (up to 500 files). */
export async function bulkReviewFiles(fileIds: number[], status: string, note: string): Promise<BulkReviewResult> {
  const uniqueIds = [...new Set(fileIds.filter((id) => Number.isInteger(id) && id > 0))]
  if (uniqueIds.length === 0) return { ok: false, error: 'Select at least one file.' }
  if (uniqueIds.length > MAX_BULK_REVIEW_FILES) {
    return { ok: false, error: `Select at most ${MAX_BULK_REVIEW_FILES} files at once.` }
  }
  if (!isReviewStatus(status)) return { ok: false, error: 'Choose pending, needs changes or approved.' }

  try {
    const payload = await getAppPayload()
    const profileId = await currentProfileId(payload)
    const reviews = await reviewStatusForFiles(payload, uniqueIds)
    const versionIds = new Set<number>()
    let skippedUnversioned = 0
    for (const fid of uniqueIds) {
      const hit = reviews.get(String(fid))
      if (!hit) {
        skippedUnversioned++
        continue
      }
      const vId = Number(hit.versionId)
      if (Number.isSafeInteger(vId) && vId > 0) versionIds.add(vId)
    }
    if (versionIds.size === 0) {
      return { ok: false, error: 'None of the selected files belong to an asset version yet.' }
    }
    let updated = 0
    for (const vId of versionIds) {
      await setReviewStatus(payload, vId, status, { note: String(note ?? ''), profileId, createTask: false })
      revalidatePath(`/versions/${vId}`)
      updated++
    }
    revalidatePath('/versions')
    revalidatePath('/files')
    return { ok: true, updated, skippedUnversioned, status }
  } catch (e) {
    return { ok: false, error: e instanceof ReviewError ? e.message : 'Could not save bulk review.' }
  }
}
