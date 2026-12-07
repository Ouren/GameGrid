'use server'

/**
 * Server actions & item data loader for Review Queues (`/review` and `/review/[id]`).
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import { buildReviewSummary, ExportLimitError, versionFilterSchema } from '@/model'
import { evaluateFileBudget, type BudgetEvaluation, type BudgetViolation } from '@/model/budgets'
import { getActiveBudgets } from '@/model/budgetsActive'
import { diffFileSpecs, extractFileSpecs, type FileSpecs } from '@/model/fileSpecs'
import { createPlaylist, deletePlaylist, getPlaylist, resolvePlaylistVersions } from '@/model/playlists'
import { CHUNK } from '@/model/tx'
import { getFilePreviews } from '@/preview/filePage'
import { taskSettings } from '@/tasks/actions'

import { counterpart, previousVersion } from './compareTargets'
import type { NoteView } from './NoteThread'
import { currentProfileId, currentProjectId, loadNotes } from './serverHelpers'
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
        : await currentProjectId(payload)

    const fileIds = (version.files ?? []).map(idOf)
    const [files, notes, projectDoc, activeBudgets, siblingsRes] = await Promise.all([
      fileIds.length
        ? payload.find({ collection: 'files', where: { id: { in: fileIds } }, limit: 0, pagination: false, depth: 0 })
        : { docs: [] },
      loadNotes(payload, 'versions', id),
      payload.findByID({ collection: 'projects', id: assetProjectId, depth: 0 }).catch(() => null),
      getActiveBudgets(payload, assetProjectId).catch(() => null),
      payload.find({
        collection: 'versions',
        where: { and: [{ asset: { equals: assetId } }, { id: { not_equals: id } }] },
        sort: '-number',
        limit: 200,
        depth: 0,
        select: { number: true, files: true },
      }),
    ])

    const siblingFileIds = [...new Set(siblingsRes.docs.flatMap((s) => (s.files ?? []).map(idOf)))]
    const siblingNames = new Map(
      (siblingFileIds.length
        ? (
            await payload.find({
              collection: 'files',
              where: { id: { in: siblingFileIds } },
              limit: 0,
              pagination: false,
              depth: 0,
              select: { name: true, status: true, class: true },
            })
          ).docs
        : []
      )
        .filter((f) => f.status === 'present' && f.class !== 'code')
        .map((f) => [Number(f.id), String(f.name)]),
    )

    const versionNumber = Number(version.number ?? 0)
    const siblingVersions = siblingsRes.docs.map((s) => ({
      versionId: Number(s.id),
      number: Number(s.number ?? 0),
      files: (s.files ?? [])
        .map(idOf)
        .filter((f) => siblingNames.has(f))
        .map((f) => ({ id: f, name: siblingNames.get(f)! })),
    }))
    const prevCandidate = previousVersion(
      versionNumber,
      siblingVersions.filter((v) => v.files.length > 0),
    )
    const prevVersion = prevCandidate && prevCandidate.number < versionNumber ? prevCandidate : null

    const previewDocs = files.docs.slice(0, 50)
    const truncatedCount = Math.max(0, files.docs.length - previewDocs.length)
    const counterparts = new Map<number, { id: number; name: string }>()
    if (prevVersion) {
      for (const f of previewDocs) {
        if (f.status !== 'present' || f.class === 'code') continue
        const match = counterpart({ id: Number(f.id), name: f.name }, prevVersion.files)
        if (match) counterparts.set(Number(f.id), match)
      }
    }

    const currentPreviewIds = previewDocs.filter((f) => f.status === 'present' && f.class !== 'code').map((f) => Number(f.id))
    const prevPreviewIds = [...new Set([...counterparts.values()].map((c) => c.id))]
    const allMetaIds = [...new Set([...currentPreviewIds, ...prevPreviewIds])].map(String)

    const [currentPreviews, prevPreviews, metaRows] = await Promise.all([
      getFilePreviews(payload, currentPreviewIds),
      getFilePreviews(payload, prevPreviewIds, { inCompare: true }),
      (async () => {
        const rows: { fileRecordId: string; analyzer: string; data?: unknown; error?: string | null }[] = []
        for (let i = 0; i < allMetaIds.length; i += CHUNK) {
          const res = await payload.find({
            collection: 'file-metadata',
            where: { fileRecordId: { in: allMetaIds.slice(i, i + CHUNK) } },
            select: { fileRecordId: true, analyzer: true, data: true, error: true },
            limit: 0,
            pagination: false,
            depth: 0,
          })
          for (const m of res.docs) {
            rows.push({ fileRecordId: String(m.fileRecordId), analyzer: m.analyzer, data: m.data, error: m.error })
          }
        }
        return rows
      })(),
    ])

    const metaByFileId = new Map<number, { analyzer: string; data?: unknown; error?: string | null }[]>()
    for (const m of metaRows) {
      const fid = Number(m.fileRecordId)
      const list = metaByFileId.get(fid)
      if (list) list.push(m)
      else metaByFileId.set(fid, [m])
    }

    const prevFileById = new Map(siblingVersions.flatMap((v) => v.files.map((f) => [f.id, f] as const)))
    const specsById = new Map<number, FileSpecs>()
    for (const f of previewDocs) {
      specsById.set(Number(f.id), extractFileSpecs({ ext: f.ext, assetType: f.assetType, size: f.size }, metaByFileId.get(Number(f.id)) ?? []))
    }
    for (const prevId of prevPreviewIds) {
      const pf = prevFileById.get(prevId)
      const ext = pf?.name.split('.').pop() ?? ''
      specsById.set(prevId, extractFileSpecs({ ext }, metaByFileId.get(prevId) ?? []))
    }

    const previewItems: VersionPreviewItem[] = previewDocs.map((f) => {
      const fid = Number(f.id)
      const isCode = f.class === 'code'
      const source = isCode || f.status !== 'present' ? null : (currentPreviews.get(fid) ?? null)
      const match = prevVersion ? counterparts.get(fid) : undefined
      const prevSource = match ? prevPreviews.get(match.id) : undefined
      const currSpecs = specsById.get(fid)
      const itemRows = metaByFileId.get(fid) ?? []
      const isGmSprite = itemRows.some((r) => !r.error && r.analyzer === 'gamemaker' && (r.data as Record<string, unknown> | undefined)?.resourceType === 'sprite')
      const budget =
        activeBudgets && currSpecs && !isCode && f.status === 'present' && currSpecs.sourceScope !== 'composed' && currSpecs.category !== 'other' && currSpecs.category !== 'engine'
          ? evaluateFileBudget(currSpecs, activeBudgets.active, { assetType: f.assetType, isGameMakerSprite: isGmSprite })
          : null
      const prevSpecs = match ? (specsById.get(match.id) ?? null) : null
      const deltas = currSpecs && prevSpecs ? diffFileSpecs(prevSpecs, currSpecs) : undefined
      return {
        id: fid,
        name: f.name,
        relPath: f.relPath,
        status: f.status,
        isCode,
        source,
        budget,
        deltas,
        previous:
          prevVersion && match && prevSource
            ? {
                versionId: prevVersion.versionId,
                versionNumber: prevVersion.number,
                fileId: match.id,
                fileName: match.name,
                source: prevSource,
              }
            : null,
      }
    })

    const evaluatedBudgets = previewItems.filter((item): item is VersionPreviewItem & { budget: BudgetEvaluation } => Boolean(item.budget))
    const versionViolations: BudgetViolation[] = evaluatedBudgets.flatMap((item) =>
      item.budget.violations.map((v) => ({ ...v, message: `${item.name}: ${v.message}` })),
    )
    const anyNaniteExempt = evaluatedBudgets.some((item) => item.budget.naniteExempt)
    const budgetEvaluation: BudgetEvaluation | null = evaluatedBudgets.length
      ? {
          status: versionViolations.length > 0 ? 'warn' : anyNaniteExempt ? 'nanite-exempt' : 'within',
          naniteExempt: anyNaniteExempt,
          violations: versionViolations,
        }
      : null

    return {
      ok: true,
      item: {
        versionId: id,
        assetId,
        assetName,
        versionNumber,
        description: version.description ?? null,
        reviewStatus: version.reviewStatus ?? 'pending',
        previewItems,
        truncatedCount,
        budgetEvaluation,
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
    const [projectId, profileId] = await Promise.all([currentProjectId(payload), currentProfileId(payload)])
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
