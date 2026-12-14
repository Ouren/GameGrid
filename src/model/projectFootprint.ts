/**
 * Read-only project asset storage footprint aggregator for /audits.
 * Uses SQL aggregates when backed by SQLite Drizzle, falling back to Payload `find` in unit tests.
 */
import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'

import { rowReader } from '@/lib/pagedRows'
import { loadEngineClassifier } from '@/model/engineFiles'

export type FootprintBucket = 'images' | 'models' | 'audio' | 'video' | 'engine' | 'other'

export interface FootprintCategory {
  category: FootprintBucket
  label: string
  files: number
  bytes: number
  sharePct: number
}

export interface FootprintHeavyFile {
  id: number
  name: string
  relPath: string
  assetType: string
  size: number
}

export interface ProjectFootprint {
  totalFiles: number
  totalBytes: number
  byCategory: FootprintCategory[]
  duplicateGroups: number
  duplicateReclaimableBytes: number
  largestFiles: FootprintHeavyFile[]
}

const BUCKET_LABELS: Readonly<Record<FootprintBucket, string>> = {
  images: 'Images & Textures',
  models: '3D Models',
  audio: 'Audio',
  video: 'Video',
  engine: 'Engine Assets',
  other: 'Other',
}

export function bucketForAssetType(assetType: string): FootprintBucket {
  const t = assetType.toLowerCase()
  if (t === 'image' || t === 'texture') return 'images'
  if (t === 'mesh' || t === '3d') return 'models'
  if (t === 'audio') return 'audio'
  if (t === 'video') return 'video'
  if (t === 'scene' || t === 'prefab' || t === 'material' || t === 'animation' || t === 'engine' || t === 'font') return 'engine'
  return 'other'
}

const EMPTY_FOOTPRINT: ProjectFootprint = {
  totalFiles: 0,
  totalBytes: 0,
  byCategory: [],
  duplicateGroups: 0,
  duplicateReclaimableBytes: 0,
  largestFiles: [],
}

function finalizeCategories(bucketMap: Map<FootprintBucket, { files: number; bytes: number }>, totalBytes: number): FootprintCategory[] {
  return [...bucketMap.entries()]
    .filter(([, v]) => v.files > 0)
    .map(([category, v]) => ({
      category,
      label: BUCKET_LABELS[category],
      files: v.files,
      bytes: v.bytes,
      sharePct: totalBytes > 0 ? Math.round((v.bytes / totalBytes) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.bytes - a.bytes || b.files - a.files)
}

export async function loadProjectFootprint(payload: Payload, projectId: number | string): Promise<ProjectFootprint> {
  const pid = Number(projectId)
  if (!Number.isSafeInteger(pid) || pid <= 0) return EMPTY_FOOTPRINT

  const sourcesRes = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: pid } },
    select: {},
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const sourceIds = sourcesRes.docs.map((d) => String(d.id))
  if (!sourceIds.length) return EMPTY_FOOTPRINT

  const classifier = await loadEngineClassifier(payload).catch(() => null)
  const dbObj = payload.db as unknown as { drizzle?: unknown }
  const bucketMap = new Map<FootprintBucket, { files: number; bytes: number }>()

  const addBucket = (assetType: string, files: number, bytes: number) => {
    const b = bucketForAssetType(assetType)
    const prev = bucketMap.get(b)
    if (prev) {
      prev.files += files
      prev.bytes += bytes
    } else {
      bucketMap.set(b, { files, bytes })
    }
  }

  if (dbObj.drizzle) {
    const db = rowReader(payload)
    const idSql = sql.join(sourceIds.map((id) => sql`${id}`), sql`, `)

    const [catRows, dupRows, topRows] = await Promise.all([
      db.all<{ asset_type: string | null; cnt: number | string; bytes: number | string }>(sql`
        SELECT asset_type, COUNT(*) AS cnt, COALESCE(SUM(size), 0) AS bytes
        FROM files
        WHERE source_id IN (${idSql}) AND status = 'present' AND class != 'code'
        GROUP BY asset_type
      `),
      db.all<{ grp: number | string; reclaim: number | string }>(sql`
        SELECT COUNT(*) AS grp, COALESCE(SUM(total_bytes - max_bytes), 0) AS reclaim
        FROM (
          SELECT checksum, SUM(size) AS total_bytes, MAX(size) AS max_bytes
          FROM files
          WHERE source_id IN (${idSql}) AND status = 'present' AND class != 'code' AND checksum IS NOT NULL AND checksum != ''
          GROUP BY checksum
          HAVING COUNT(*) > 1
        )
      `),
      db.all<{ id: number; source_id: string; name: string; rel_path: string; asset_type: string | null; size: number }>(sql`
        SELECT id, source_id, name, rel_path, asset_type, size
        FROM files
        WHERE source_id IN (${idSql}) AND status = 'present' AND class != 'code'
        ORDER BY size DESC, id ASC
        LIMIT 40
      `),
    ])

    let totalFiles = 0
    let totalBytes = 0
    for (const r of catRows) {
      const files = Number(r.cnt ?? 0)
      const bytes = Number(r.bytes ?? 0)
      totalFiles += files
      totalBytes += bytes
      addBucket(String(r.asset_type ?? 'other'), files, bytes)
    }

    const dupRow = dupRows[0]
    const visibleTopRows = topRows
      .filter((f) => !classifier?.any || !classifier.reasonFor(String(f.source_id), String(f.rel_path ?? '')))
      .slice(0, 8)
    return {
      totalFiles,
      totalBytes,
      byCategory: finalizeCategories(bucketMap, totalBytes),
      duplicateGroups: Number(dupRow?.grp ?? 0),
      duplicateReclaimableBytes: Number(dupRow?.reclaim ?? 0),
      largestFiles: visibleTopRows.map((f) => ({
        id: Number(f.id),
        name: String(f.name ?? ''),
        relPath: String(f.rel_path ?? ''),
        assetType: String(f.asset_type ?? 'other'),
        size: Number(f.size ?? 0),
      })),
    }
  }

  // Fallback path for non-SQLite unit test Payload mocks.
  const filesRes = await payload.find({
    collection: 'files',
    where: {
      and: [
        { sourceId: { in: sourceIds } },
        { status: { equals: 'present' } },
        { class: { not_equals: 'code' } },
      ],
    },
    select: { sourceId: true, name: true, relPath: true, assetType: true, size: true, checksum: true },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })

  type Doc = { id: number | string; sourceId?: string | null; name?: string | null; relPath?: string | null; assetType?: string | null; size?: number | null; checksum?: string | null }
  const docs = filesRes.docs as Doc[]
  let totalFiles = 0
  let totalBytes = 0
  const byChecksum = new Map<string, { count: number; total: number; max: number }>()

  for (const d of docs) {
    const size = Number(d.size ?? 0)
    totalFiles++
    totalBytes += size
    addBucket(String(d.assetType ?? 'other'), 1, size)
    if (d.checksum) {
      const prev = byChecksum.get(d.checksum)
      if (prev) {
        prev.count++
        prev.total += size
        prev.max = Math.max(prev.max, size)
      } else {
        byChecksum.set(d.checksum, { count: 1, total: size, max: size })
      }
    }
  }

  let duplicateGroups = 0
  let duplicateReclaimableBytes = 0
  for (const g of byChecksum.values()) {
    if (g.count > 1) {
      duplicateGroups++
      duplicateReclaimableBytes += g.total - g.max
    }
  }

  const largestFiles = [...docs]
    .filter((d) => !classifier?.any || !classifier.reasonFor(String(d.sourceId ?? ''), String(d.relPath ?? '')))
    .sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0) || Number(a.id) - Number(b.id))
    .slice(0, 8)
    .map((d) => ({
      id: Number(d.id),
      name: String(d.name ?? ''),
      relPath: String(d.relPath ?? ''),
      assetType: String(d.assetType ?? 'other'),
      size: Number(d.size ?? 0),
    }))

  return {
    totalFiles,
    totalBytes,
    byCategory: finalizeCategories(bucketMap, totalBytes),
    duplicateGroups,
    duplicateReclaimableBytes,
    largestFiles,
  }
}
