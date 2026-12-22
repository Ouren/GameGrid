'use server'

/**
 * Server actions & item data loader for Review Queues (`/review` and `/review/[id]`).
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import { buildReviewSummary, ExportLimitError, versionFilterSchema } from '@/model'
import type { BudgetEvaluation } from '@/model/budgets'
import { createPlaylist, deletePlaylist, getPlaylist, resolvePlaylistVersions } from '@/model/playlists'
import { loadVersionPreview } from '@/model/versionPreview'
import { taskSettings } from '@/tasks/actions'

import { getRequestProfileId, getRequestProjectId } from '@/runtime/workspaceContext'

import type { NoteView } from './NoteThread'
import { loadNotes } from '@/model/pageHelpers'
import type { VersionPreviewItem } from './VersionPreview'

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)

export interface ReviewItemData {
  versionId: number
  assetId: number
  assetName: string
  versionNumber: number
  description: string | null
  reviewStatus: string
  previewItems: VersionPreviewItem[]
  truncatedCount: number
  budgetEvaluation: BudgetEvaluation | null
  notes: NoteView[]
  me: number | null
  createTaskDefault: boolean
}

export async function loadReviewItemAction(versionId: number): Promise<{ ok: true; item: ReviewItemData } | { ok: false; error: string }> {
  const id = Number(versionId)
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, error: 'Invalid version ID.' }

  try {
    const payload = await getAppPayload()
    const version = await payload.findByID({ collection: 'versions', id, depth: 1 }).catch(() => null)
    if (!version) return { ok: false, error: 'Version not found.' }

    const assetId = idOf(version.asset)
    const assetName =
      typeof version.asset === 'object' && version.asset ? String((version.asset as { name?: unknown }).name ?? `Asset ${assetId}`) : `Asset ${assetId}`
    const assetProjectId =
      typeof version.asset === 'object' && version.asset
        ? idOf((version.asset as { project?: unknown }).project)
        : await getRequestProjectId(payload)

    const [notes, projectDoc, preview] = await Promise.all([
      loadNotes(payload, 'versions', id),
      payload.findByID({ collection: 'projects', id: assetProjectId, depth: 0 }).catch(() => null),
      loadVersionPreview(payload, version, { projectId: assetProjectId }),
    ])

    return {
      ok: true,
      item: {
        versionId: id,
        assetId,
        assetName,
        versionNumber: preview.versionNumber,
        description: version.description ?? null,
        reviewStatus: version.reviewStatus ?? 'pending',
        previewItems: preview.previewItems,
        truncatedCount: preview.truncatedCount,
        budgetEvaluation: preview.budgetEvaluation,
        notes: notes.notes,
        me: notes.me,
        createTaskDefault: taskSettings(projectDoc).reviewToTask,
      },
    }
  } catch {
    return { ok: false, error: 'Could not load version details.' }
  }
}

export async function createReviewPlaylistAction(input: {
  name: string
  description?: string
  kind: 'manual' | 'dynamic'
  versionIds?: number[]
  filter?: unknown
}): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const name = String(input.name ?? '').trim()
  if (!name) return { ok: false, error: 'Give the review queue a name.' }
  if (name.length > 120) return { ok: false, error: 'Use at most 120 characters for the name.' }
  if (input.kind !== 'manual' && input.kind !== 'dynamic') return { ok: false, error: 'Choose manual or dynamic queue.' }

  try {
    const payload = await getAppPayload()
    const [projectId, profileId] = await Promise.all([getRequestProjectId(payload), getRequestProfileId(payload)])
    let cleanFilter = null
    if (input.kind === 'dynamic') {
      const parsed = versionFilterSchema.safeParse(input.filter ?? {})
      if (!parsed.success) return { ok: false, error: 'Invalid queue filter settings.' }
      cleanFilter = parsed.data
    }
    const created = await createPlaylist(payload, {
      projectId,
      name,
      description: input.description,
      kind: input.kind,
      versionIds: input.kind === 'manual' ? input.versionIds ?? [] : [],
      filter: cleanFilter,
      createdById: profileId,
    })
    revalidatePath('/review')
    return { ok: true, id: created.id }
  } catch {
    return { ok: false, error: 'Could not create the review queue.' }
  }
}

export async function deleteReviewPlaylistAction(id: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const pid = Number(id)
  if (!Number.isSafeInteger(pid) || pid <= 0) return { ok: false, error: 'Invalid queue ID.' }
  try {
    const payload = await getAppPayload()
    const ok = await deletePlaylist(payload, pid)
    if (!ok) return { ok: false, error: 'Review queue not found.' }
    revalidatePath('/review')
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not delete the review queue.' }
  }
}

export async function exportPlaylistSummaryAction(
  playlistId: number,
  opts: { includeHistory?: boolean; includeNotes?: boolean } = {},
): Promise<{ ok: true; markdown: string; filename: string; count: number } | { ok: false; error: string }> {
  const pid = Number(playlistId)
  if (!Number.isSafeInteger(pid) || pid <= 0) return { ok: false, error: 'Invalid queue ID.' }
  try {
    const payload = await getAppPayload()
    const pl = await getPlaylist(payload, pid)
    if (!pl) return { ok: false, error: 'Review queue not found.' }
    const ids = await resolvePlaylistVersions(payload, pl)
    if (!ids.length) return { ok: false, error: 'This review queue has no versions to export.' }
    const markdown = await buildReviewSummary(payload, ids, {
      includeHistory: opts.includeHistory !== false,
      includeNotes: opts.includeNotes !== false,
    })
    const safeName = pl.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'queue'
    return {
      ok: true,
      markdown,
      filename: `review-queue-${safeName}.md`,
      count: ids.length,
    }
  } catch (e) {
    return { ok: false, error: e instanceof ExportLimitError ? e.message : 'Could not export the review queue.' }
  }
}
