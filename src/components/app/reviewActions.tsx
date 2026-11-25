'use server'

/**
 * Server actions for review status and publishing (contract §1, §4). They only call File IO's model
 * (`setReviewStatus`, `publishFile`), which owns the rules, the transactions and the history.
 * Next.js checks the request origin for server actions, which is the same-origin guard.
 */
import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { getPayload } from 'payload'
import type { Where } from 'payload'

import { ExportLimitError, MAX_EXPORT_VERSIONS, PublishError, ReviewError, buildReviewSummary, isReviewStatus, publishFile, setReviewStatus } from '@/model'
import config from '@/payload.config'

import { currentProjectId } from './serverHelpers'
import { PROFILE_COOKIE, getCurrentProfile } from '@/profiles'

/** `taskId`: the task this review created. `openLinkedTasks`: on approval, the unfinished tasks linked to the version. */
export type ActionResult = { ok: true; changed: boolean; taskId?: number; openLinkedTasks?: number[] } | { ok: false; error: string }

async function currentProfileId(payload: Awaited<ReturnType<typeof getPayload>>): Promise<number | string | null> {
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
    const payload = await getPayload({ config: await config })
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
    const payload = await getPayload({ config: await config })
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
    const payload = await getPayload({ config: await config })
    const and: Where[] = [{ 'asset.project': { equals: await currentProjectId(payload) } }]
    if (opts.review) {
      if (!isReviewStatus(opts.review)) return { ok: false, error: 'Unknown review status.' }
      and.push({ reviewStatus: { equals: opts.review } })
    }
    const q = String(opts.q ?? '').trim()
    if (q) {
      const assets = await payload.find({ collection: 'assets', where: { name: { contains: q } }, limit: 0, pagination: false, depth: 0, select: { name: true } })
      if (assets.docs.length === 0) return { ok: false, error: 'No versions match this view.' }
      and.push({ asset: { in: assets.docs.map((a) => a.id) } })
    }
    // One more than the limit, so "too many" is detected and refused instead of silently cut.
    const found = await payload.find({ collection: 'versions', where: and.length ? { and } : {}, sort: '-id', limit: MAX_EXPORT_VERSIONS + 1, pagination: false, depth: 0, select: { number: true } })
    if (found.docs.length === 0) return { ok: false, error: 'No versions match this view.' }
    const markdown = await buildReviewSummary(payload, found.docs.map((v) => v.id), { includeHistory: Boolean(opts.includeHistory), includeNotes: Boolean(opts.includeNotes) })
    const day = new Date().toISOString().slice(0, 10)
    return { ok: true, markdown, filename: `review-summary-${day}.md`, count: found.docs.length }
  } catch (e) {
    return { ok: false, error: e instanceof ExportLimitError ? e.message : 'Could not build the summary.' }
  }
}
