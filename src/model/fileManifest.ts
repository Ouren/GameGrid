/**
 * CSV & JSON asset manifest builder for selected files in GameGrid.
 * Strictly DB-only: reads indexed files, metadata, tags, and version reviews without reading user disk files.
 */
import type { Payload } from 'payload'

import { extractFileSpecs } from './fileSpecs'
import { reviewStatusForFiles } from './review'
import { effectiveTagsMany } from './tags'

export const MAX_MANIFEST_FILES = 2000
const ID_CHUNK = 400

export interface FileManifestRow {
  id: number
  relPath: string
  name: string
  assetType: string
  ext: string
  sizeBytes: number
  status: string
  asset: string
  version: number | null
  reviewStatus: string
  category: string
  dimensions: string
  triangles: number | null
  durationS: number | null
  tags: string[]
}

/**
 * Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) and escapes CSV quotes.
 */
export function manifestCsvCell(value: unknown): string {
  let s = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

function chunked<T>(items: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Builds normalized manifest rows in the caller's deduplicated file ID order. */
export async function buildFileManifestRows(payload: Payload, fileIds: readonly number[]): Promise<FileManifestRow[]> {
  const orderedIds = [...new Set(fileIds.filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, MAX_MANIFEST_FILES)
  if (orderedIds.length === 0) return []

  const filesById = new Map<number, Record<string, unknown>>()
  const metaByFile = new Map<string, { analyzer: string; data?: unknown; error?: string | null }[]>()

  for (const part of chunked(orderedIds)) {
    const [filesRes, metaRes] = await Promise.all([
      payload.find({
        collection: 'files',
        where: { id: { in: part } },
        limit: 0,
        pagination: false,
        depth: 0,
      }),
      payload.find({
        collection: 'file-metadata',
        where: { fileRecordId: { in: part.map(String) } },
        limit: 0,
        pagination: false,
        depth: 0,
      }),
    ])
    for (const f of filesRes.docs) {
      filesById.set(Number(f.id), f as unknown as Record<string, unknown>)
    }
    for (const m of metaRes.docs) {
      const k = String(m.fileRecordId)
      const list = metaByFile.get(k) ?? []
      list.push({ analyzer: String(m.analyzer), data: m.data, error: m.error })
      metaByFile.set(k, list)
    }
  }

  const [tagMap, reviewMap] = await Promise.all([
    effectiveTagsMany(
      payload,
      orderedIds.map((id) => ({ relationTo: 'files' as const, value: id })),
    ),
    reviewStatusForFiles(payload, orderedIds),
  ])

  const versionIds = [...new Set([...reviewMap.values()].map((r) => Number(r.versionId)).filter((id) => Number.isSafeInteger(id) && id > 0))]
  const versionInfoById = new Map<number, { number: number | null; assetName: string }>()
  if (versionIds.length > 0) {
    const versionsList: { id: number; number: number | null; assetId: number | null }[] = []
    for (const part of chunked(versionIds)) {
      const vRes = await payload.find({
        collection: 'versions',
        where: { id: { in: part } },
        limit: 0,
        pagination: false,
        depth: 0,
        select: { number: true, asset: true },
      })
      for (const v of vRes.docs) {
        const assetRaw = v.asset
        const assetId =
          typeof assetRaw === 'object' && assetRaw !== null && 'id' in assetRaw
            ? Number((assetRaw as { id: unknown }).id)
            : Number(assetRaw)
        versionsList.push({
          id: Number(v.id),
          number: typeof v.number === 'number' ? v.number : null,
          assetId: Number.isSafeInteger(assetId) && assetId > 0 ? assetId : null,
        })
      }
    }
    const assetIds = [...new Set(versionsList.map((v) => v.assetId).filter((id): id is number => id !== null))]
    const assetNames = new Map<number, string>()
    for (const part of chunked(assetIds)) {
      const aRes = await payload.find({
        collection: 'assets',
        where: { id: { in: part } },
        limit: 0,
        pagination: false,
        depth: 0,
        select: { name: true },
      })
      for (const a of aRes.docs) assetNames.set(Number(a.id), String(a.name ?? ''))
    }
    for (const v of versionsList) {
      versionInfoById.set(v.id, {
        number: v.number,
        assetName: v.assetId !== null ? (assetNames.get(v.assetId) ?? '') : '',
      })
    }
  }

  const rows: FileManifestRow[] = []
  for (const id of orderedIds) {
    const doc = filesById.get(id)
    if (!doc) continue
    const ext = String(doc.ext ?? '')
    const assetType = String(doc.assetType ?? '')
    const sizeBytes = Number(doc.size ?? 0)
    const isCode = doc.class === 'code'
    const analysis = isCode ? [] : (metaByFile.get(String(id)) ?? [])
    const specs = extractFileSpecs({ ext, assetType, size: sizeBytes }, analysis)
    const dimensions =
      specs.width && specs.height
        ? specs.depth && specs.depth > 1
          ? `${specs.width}x${specs.height}x${specs.depth}`
          : `${specs.width}x${specs.height}`
        : ''
    const review = reviewMap.get(String(id))
    const vInfo = review ? versionInfoById.get(Number(review.versionId)) : undefined
    const tags = (tagMap.get(`files:${id}`) ?? []).map((t) => t.name)

    rows.push({
      id,
      relPath: String(doc.relPath ?? ''),
      name: String(doc.name ?? ''),
      assetType,
      ext,
      sizeBytes,
      status: String(doc.status ?? ''),
      asset: vInfo?.assetName ?? '',
      version: vInfo?.number ?? null,
      reviewStatus: review?.status ?? 'none',
      category: specs.category,
      dimensions,
      triangles: specs.triangles ?? null,
      durationS: specs.durationS !== undefined ? Number(specs.durationS.toFixed(2)) : null,
      tags,
    })
  }
  return rows
}

/** Formats manifest rows as RFC 4180 CSV with formula-injection protection. */
export function manifestToCsv(rows: readonly FileManifestRow[]): string {
  const header = ['id', 'relPath', 'name', 'assetType', 'ext', 'sizeBytes', 'status', 'asset', 'version', 'reviewStatus', 'category', 'dimensions', 'triangles', 'durationS', 'tags']
  const lines = [header.map(manifestCsvCell).join(',')]
  for (const r of rows) {
    lines.push(
      [
        r.id,
        r.relPath,
        r.name,
        r.assetType,
        r.ext,
        r.sizeBytes,
        r.status,
        r.asset,
        r.version ?? '',
        r.reviewStatus,
        r.category,
        r.dimensions,
        r.triangles ?? '',
        r.durationS ?? '',
        r.tags.join('; '),
      ]
        .map(manifestCsvCell)
        .join(','),
    )
  }
  return `${lines.join('\n')}\n`
}

/** Formats manifest rows as structured UTF-8 JSON. */
export function manifestToJson(rows: readonly FileManifestRow[]): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      count: rows.length,
      files: rows,
    },
    null,
    2,
  )
}
