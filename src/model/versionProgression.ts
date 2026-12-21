/**
 * Asset version spec progression & performance delta tracker (Wave 7).
 * Strictly DB-only: aggregates file sizes, triangle counts, and estimated VRAM across
 * versions of an asset (`v1` -> `v2` -> `v3`) without reading disk bytes.
 */
import type { Payload } from 'payload'

import { extractFileSpecs } from './fileSpecs'

export interface VersionSpecInput {
  versionId: number
  number: number
  reviewStatus: string
  fileCount: number
  totalBytes: number
  totalTriangles: number
  totalVramBytes: number
  createdAt: string | null
}

export interface VersionSpecPoint extends VersionSpecInput {
  deltaBytes: number | null
  deltaTriangles: number | null
  deltaVramBytes: number | null
  deltaFiles: number | null
}

/**
 * Pure helper: given versions sorted oldest-first (`number` ascending), computes deltas
 * against the preceding version and returns points newest-first for UI inspection.
 */
export function computeVersionProgression(versionsAsc: readonly VersionSpecInput[]): VersionSpecPoint[] {
  const ordered = [...versionsAsc].sort((a, b) => a.number - b.number || a.versionId - b.versionId)
  const out: VersionSpecPoint[] = []

  for (let i = 0; i < ordered.length; i++) {
    const curr = ordered[i]!
    const prev = i > 0 ? ordered[i - 1]! : null
    out.push({
      ...curr,
      deltaBytes: prev ? curr.totalBytes - prev.totalBytes : null,
      deltaTriangles: prev ? curr.totalTriangles - prev.totalTriangles : null,
      deltaVramBytes: prev ? curr.totalVramBytes - prev.totalVramBytes : null,
      deltaFiles: prev ? curr.fileCount - prev.fileCount : null,
    })
  }

  return out.reverse()
}

function idOf(v: unknown): number | null {
  const n = typeof v === 'object' && v !== null && 'id' in v ? Number((v as { id: unknown }).id) : Number(v)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/** Loads up to 50 versions of an asset and rolls up size, triangle count, and est. VRAM deltas. */
export async function loadAssetVersionProgression(payload: Payload, assetId: number): Promise<VersionSpecPoint[]> {
  if (!Number.isSafeInteger(assetId) || assetId < 1) return []

  const versionsRes = await payload.find({
    collection: 'versions',
    where: { asset: { equals: assetId } },
    sort: 'number',
    limit: 50,
    pagination: false,
    depth: 0,
  })
  if (versionsRes.docs.length === 0) return []

  const allFileIds = new Set<number>()
  for (const v of versionsRes.docs) {
    for (const raw of v.files ?? []) {
      const fid = idOf(raw)
      if (fid !== null) allFileIds.add(fid)
    }
  }

  const fileIds = [...allFileIds]
  const filesById = new Map<number, { ext: string; assetType: string; size: number; isCode: boolean }>()
  const metaByFile = new Map<string, { analyzer: string; data?: unknown; error?: string | null }[]>()

  if (fileIds.length > 0) {
    const CHUNK = 400
    for (let i = 0; i < fileIds.length; i += CHUNK) {
      const part = fileIds.slice(i, i + CHUNK)
      const [filesRes, metaRes] = await Promise.all([
        payload.find({
          collection: 'files',
          where: { id: { in: part } },
          select: { ext: true, assetType: true, size: true, class: true },
          limit: part.length,
          pagination: false,
          depth: 0,
        }),
        payload.find({
          collection: 'file-metadata',
          where: { fileRecordId: { in: part.map(String) } },
          select: { fileRecordId: true, analyzer: true, data: true, error: true },
          limit: 0,
          pagination: false,
          depth: 0,
        }),
      ])
      for (const f of filesRes.docs) {
        filesById.set(Number(f.id), {
          ext: String(f.ext ?? ''),
          assetType: String(f.assetType ?? ''),
          size: Number(f.size ?? 0),
          isCode: f.class === 'code',
        })
      }
      for (const m of metaRes.docs) {
        const k = String(m.fileRecordId)
        const list = metaByFile.get(k) ?? []
        list.push({ analyzer: String(m.analyzer), data: m.data, error: m.error })
        metaByFile.set(k, list)
      }
    }
  }

  const specsCache = new Map<number, ReturnType<typeof extractFileSpecs>>()
  const inputs: VersionSpecInput[] = versionsRes.docs.map((v) => {
    const fids = [...new Set((v.files ?? []).map(idOf).filter((id): id is number => id !== null))]
    let totalBytes = 0
    let totalTriangles = 0
    let totalVramBytes = 0

    for (const fid of fids) {
      const f = filesById.get(fid)
      if (!f) continue
      totalBytes += f.size
      if (f.isCode) continue
      let specs = specsCache.get(fid)
      if (!specs) {
        specs = extractFileSpecs({ ext: f.ext, assetType: f.assetType, size: f.size }, metaByFile.get(String(fid)) ?? [])
        specsCache.set(fid, specs)
      }
      if (specs.triangles) totalTriangles += specs.triangles
      if (specs.estimatedVramBytes) totalVramBytes += specs.estimatedVramBytes
    }

    return {
      versionId: Number(v.id),
      number: Number(v.number ?? 0),
      reviewStatus: String(v.reviewStatus ?? 'pending'),
      fileCount: fids.length,
      totalBytes,
      totalTriangles,
      totalVramBytes,
      createdAt: typeof v.createdAt === 'string' ? v.createdAt : null,
    }
  })

  return computeVersionProgression(inputs)
}
