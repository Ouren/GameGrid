/**
 * Deep domain loader for Version Previews (`src/model/versionPreview.ts`).
 * Centralizes sibling version lookup, `v(n-1)` counterpart matching, dual `getFilePreviews()`,
 * chunked `file-metadata` loading, `FileSpecs` extraction & deltas, budget eligibility, and
 * version-level budget rollups for both `/versions/[id]` and the Review Queue screening room.
 */
import type { Payload } from 'payload'

import type { PreviewSource } from '@/preview'
import { getFilePreviews } from '@/preview/filePage'

import { evaluateFileBudget, type BudgetEvaluation, type BudgetViolation } from './budgets'
import { getActiveBudgets } from './budgetsActive'
import { counterpart, previousVersion, type CompareFile, type CompareVersion } from './compareTargets'
import { diffFileSpecs, extractFileSpecs, type FileSpecs, type SpecDelta } from './fileSpecs'
import { CHUNK } from './tx'

export const MAX_VERSION_PREVIEW_FILES = 50

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)

export interface VersionPreviewCounterpartData {
  versionId: number
  versionNumber: number
  fileId: number
  fileName: string
  source: PreviewSource
}

export interface VersionPreviewItemData {
  id: number
  name: string
  relPath: string
  status: string
  isCode: boolean
  source: PreviewSource | null
  budget: BudgetEvaluation | null
  deltas?: SpecDelta[]
  previous: VersionPreviewCounterpartData | null
}

export interface VersionPreviewFileDoc {
  id: number | string
  name: string
  relPath: string
  ext?: string | null
  assetType?: string | null
  class?: string | null
  status: string
  size?: number | null
}

export interface LoadedVersionPreview {
  versionNumber: number
  previewItems: VersionPreviewItemData[]
  truncatedCount: number
  siblingVersions: CompareVersion[]
  budgetEvaluation: BudgetEvaluation | null
}

export interface LoadVersionPreviewOptions {
  /** Preloaded version file documents (avoids double-fetching when caller also renders the file table). */
  files?: VersionPreviewFileDoc[]
  /** Override max preview files (defaults to `MAX_VERSION_PREVIEW_FILES = 50`). */
  maxFiles?: number
  /** Project ID used to resolve active Game Budgets. */
  projectId: number
}

/**
 * Resolves preview items, `v(n-1)` counterpart deltas, sibling compare targets, and rolled-up
 * budget evaluation for a version.
 */
export async function loadVersionPreview(
  payload: Payload,
  version: { id: number | string; asset: unknown; number?: number | null; files?: unknown[] | null },
  opts: LoadVersionPreviewOptions,
): Promise<LoadedVersionPreview> {
  const versionId = Number(version.id)
  const assetId = idOf(version.asset)
  const versionNumber = Number(version.number ?? 0)
  const fileIds = (version.files ?? []).map(idOf)
  const maxFiles = opts.maxFiles ?? MAX_VERSION_PREVIEW_FILES

  const [filesDocs, activeBudgets, siblingsRes] = await Promise.all([
    opts.files
      ? Promise.resolve(opts.files)
      : fileIds.length
        ? payload
            .find({ collection: 'files', where: { id: { in: fileIds } }, limit: 0, pagination: false, depth: 0 })
            .then((r) => r.docs as VersionPreviewFileDoc[])
        : Promise.resolve([] as VersionPreviewFileDoc[]),
    getActiveBudgets(payload, opts.projectId).catch(() => null),
    payload.find({
      collection: 'versions',
      where: { and: [{ asset: { equals: assetId } }, { id: { not_equals: versionId } }] },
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

  const siblingVersions: CompareVersion[] = siblingsRes.docs.map((s) => ({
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

  const previewDocs = filesDocs.slice(0, maxFiles)
  const truncatedCount = Math.max(0, filesDocs.length - previewDocs.length)
  const counterparts = new Map<number, CompareFile>()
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
    specsById.set(
      Number(f.id),
      extractFileSpecs(
        { ext: String(f.ext ?? ''), assetType: String(f.assetType ?? ''), size: Number(f.size ?? 0) },
        metaByFileId.get(Number(f.id)) ?? [],
      ),
    )
  }
  for (const prevId of prevPreviewIds) {
    const pf = prevFileById.get(prevId)
    const ext = pf?.name.split('.').pop() ?? ''
    specsById.set(prevId, extractFileSpecs({ ext }, metaByFileId.get(prevId) ?? []))
  }

  const previewItems: VersionPreviewItemData[] = previewDocs.map((f) => {
    const fid = Number(f.id)
    const isCode = f.class === 'code'
    const source = isCode || f.status !== 'present' ? null : (currentPreviews.get(fid) ?? null)
    const match = prevVersion ? counterparts.get(fid) : undefined
    const prevSource = match ? prevPreviews.get(match.id) : undefined
    const currSpecs = specsById.get(fid)
    const itemRows = metaByFileId.get(fid) ?? []
    const isGmSprite = itemRows.some(
      (r) => !r.error && r.analyzer === 'gamemaker' && (r.data as Record<string, unknown> | undefined)?.resourceType === 'sprite',
    )
    const budget =
      activeBudgets &&
      currSpecs &&
      !isCode &&
      f.status === 'present' &&
      currSpecs.sourceScope !== 'composed' &&
      currSpecs.category !== 'other' &&
      currSpecs.category !== 'engine'
        ? evaluateFileBudget(currSpecs, activeBudgets.active, {
            assetType: String(f.assetType ?? ''),
            isGameMakerSprite: isGmSprite,
          })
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

  const evaluatedBudgets = previewItems.filter(
    (item): item is VersionPreviewItemData & { budget: BudgetEvaluation } => Boolean(item.budget),
  )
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
    versionNumber,
    previewItems,
    truncatedCount,
    siblingVersions,
    budgetEvaluation,
  }
}
