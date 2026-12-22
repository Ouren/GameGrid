/**
 * Historical project telemetry module: disk footprint, estimated VRAM, triangle budget,
 * version approval %, and stale-export counts tracked across snapshots and Git tags.
 * Zero `node:fs` imports; persists through `src/storage/telemetryStore.ts`.
 */
import type { Payload } from 'payload'

import { STALE_TAG } from '../indexer/exportLinks'
import {
  appendTelemetryPoint,
  readTelemetryHistory,
  type TelemetryPoint,
} from '../storage/telemetryStore'
import { extractFileSpecs } from './fileSpecs'
import { effectiveTagNamesFor, targetKeyOf } from './tags'
import { chunked } from './tx'

export type { TelemetryPoint }

export interface TelemetryDeltas {
  hasBaseline: boolean
  baselineLabel: string | null
  diskDeltaBytes: number
  vramDeltaBytes: number
  trianglesDelta: number
  approvalDeltaPct: number
  staleDelta: number
}

export interface ProjectTelemetrySummary {
  live: Omit<TelemetryPoint, 'id' | 'capturedAt'>
  history: TelemetryPoint[]
  deltas: TelemetryDeltas
}

/** Pure delta computation comparing live metrics against the most recent recorded snapshot. */
export function computeTelemetryDeltas(
  history: readonly TelemetryPoint[],
  live: Omit<TelemetryPoint, 'id' | 'capturedAt'>,
): TelemetryDeltas {
  const prev = history.length > 0 ? history[history.length - 1] : null
  if (!prev) {
    return {
      hasBaseline: false,
      baselineLabel: null,
      diskDeltaBytes: 0,
      vramDeltaBytes: 0,
      trianglesDelta: 0,
      approvalDeltaPct: 0,
      staleDelta: 0,
    }
  }
  return {
    hasBaseline: true,
    baselineLabel: prev.label ?? prev.gitTag ?? prev.capturedAt.slice(0, 10),
    diskDeltaBytes: live.diskBytes - prev.diskBytes,
    vramDeltaBytes: live.estimatedVramBytes - prev.estimatedVramBytes,
    trianglesDelta: live.totalTriangles - prev.totalTriangles,
    approvalDeltaPct: Number((live.approvalPct - prev.approvalPct).toFixed(1)),
    staleDelta: live.staleExportCount - prev.staleExportCount,
  }
}

const METADATA_ANALYZERS = ['image', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae', 'unreal', 'gamemaker']

/** Computes live project-wide telemetry metrics in batched queries. */
export async function computeLiveTelemetry(
  payload: Payload,
  projectId: number | string,
): Promise<Omit<TelemetryPoint, 'id' | 'capturedAt'>> {
  const pid = Number(projectId)
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return {
      totalFiles: 0,
      diskBytes: 0,
      estimatedVramBytes: 0,
      totalTriangles: 0,
      versionsTotal: 0,
      versionsApproved: 0,
      approvalPct: 0,
      staleExportCount: 0,
    }
  }

  const sourcesRes = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: pid } },
    select: { name: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const sourceIds = sourcesRes.docs.map((s) => String(s.id))

  let totalFiles = 0
  let diskBytes = 0
  let estimatedVramBytes = 0
  let totalTriangles = 0
  let staleExportCount = 0
  let gitTag: string | undefined
  let gitOid: string | undefined

  if (sourceIds.length > 0) {
    const [filesRes, staleMap, reposRes] = await Promise.all([
      payload.find({
        collection: 'files',
        where: {
          and: [
            { sourceId: { in: sourceIds } },
            { status: { equals: 'present' } },
            { class: { not_equals: 'code' } },
          ],
        },
        select: { ext: true, assetType: true, size: true },
        limit: 0,
        pagination: false,
        depth: 0,
      }),
      effectiveTagNamesFor(payload, [{ value: STALE_TAG, exact: true }]).catch(() => new Map<string, string[]>()),
      payload.find({
        collection: 'git-repos',
        where: { sourceId: { in: sourceIds } },
        select: { headOid: true, tags: true },
        limit: 5,
        depth: 0,
      }),
    ])

    const fileMap = new Map<string, { ext?: string | null; assetType?: string | null; size?: number | null }>()
    for (const f of filesRes.docs) {
      totalFiles++
      diskBytes += Number(f.size ?? 0)
      fileMap.set(String(f.id), { ext: f.ext, assetType: f.assetType, size: f.size })
      const tags = staleMap.get(targetKeyOf({ relationTo: 'files', value: f.id }))
      if (tags?.includes(STALE_TAG)) staleExportCount++
    }

    const metaByFile = new Map<string, { analyzer: string; data: unknown; error?: string | null }[]>()
    const client = (payload.db as unknown as { client?: { execute?: (q: { sql: string; args: unknown[] }) => Promise<{ rows: Record<string, unknown>[] }> } })?.client
    let usedSql = false
    if (client && typeof client.execute === 'function' && sourceIds.length > 0) {
      try {
        const srcPlaceholders = sourceIds.map(() => '?').join(',')
        const anPlaceholders = METADATA_ANALYZERS.map(() => '?').join(',')
        const qr = await client.execute({
          sql:
            `SELECT m.file_record_id AS fid, m.analyzer, m.data, m.error ` +
            `FROM file_metadata m INNER JOIN files f ON CAST(f.id AS TEXT) = m.file_record_id ` +
            `WHERE f.source_id IN (${srcPlaceholders}) AND f.status = 'present' AND f.class != 'code' ` +
            `AND m.analyzer IN (${anPlaceholders})`,
          args: [...sourceIds, ...METADATA_ANALYZERS],
        })
        for (const row of qr.rows) {
          const fid = String(row.fid)
          let list = metaByFile.get(fid)
          if (!list) {
            list = []
            metaByFile.set(fid, list)
          }
          let parsed: unknown = row.data
          if (typeof parsed === 'string') {
            try { parsed = JSON.parse(parsed) } catch { parsed = null }
          }
          list.push({
            analyzer: String(row.analyzer),
            data: parsed,
            error: typeof row.error === 'string' ? row.error : null,
          })
        }
        usedSql = true
      } catch {
        metaByFile.clear()
      }
    }
    if (!usedSql) {
      const fileIds = [...fileMap.keys()]
      for (const part of chunked(fileIds, 400)) {
        const metaRes = await payload.find({
          collection: 'file-metadata',
          where: { and: [{ fileRecordId: { in: part } }, { analyzer: { in: METADATA_ANALYZERS } }] },
          select: { fileRecordId: true, analyzer: true, data: true, error: true },
          limit: 0,
          pagination: false,
          depth: 0,
        })
        for (const m of metaRes.docs) {
          const fid = String(m.fileRecordId)
          let list = metaByFile.get(fid)
          if (!list) {
            list = []
            metaByFile.set(fid, list)
          }
          list.push({ analyzer: m.analyzer, data: m.data, error: m.error })
        }
      }
    }

    for (const [fid, rows] of metaByFile) {
      const f = fileMap.get(fid)
      if (!f) continue
      const specs = extractFileSpecs(f, rows)
      if (specs.estimatedVramBytes) estimatedVramBytes += specs.estimatedVramBytes
      if (specs.triangles) totalTriangles += specs.triangles
    }

    const repo = reposRes.docs[0]
    if (repo) {
      if (typeof repo.headOid === 'string' && repo.headOid) gitOid = repo.headOid.slice(0, 12)
      const tags = Array.isArray(repo.tags) ? repo.tags : []
      const latestTag = tags[tags.length - 1] as { name?: unknown } | string | undefined
      const tagName = typeof latestTag === 'string' ? latestTag : typeof latestTag?.name === 'string' ? latestTag.name : ''
      if (tagName) gitTag = tagName.slice(0, 64)
    }
  }

  const versionsRes = await payload.find({
    collection: 'versions',
    where: { 'asset.project': { equals: pid } },
    select: { reviewStatus: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const versionsTotal = versionsRes.docs.length
  const versionsApproved = versionsRes.docs.filter((v) => v.reviewStatus === 'approved').length
  const approvalPct = versionsTotal > 0 ? Number(((versionsApproved / versionsTotal) * 100).toFixed(1)) : 0

  return {
    ...(gitTag ? { gitTag } : {}),
    ...(gitOid ? { gitOid } : {}),
    totalFiles,
    diskBytes,
    estimatedVramBytes,
    totalTriangles,
    versionsTotal,
    versionsApproved,
    approvalPct,
    staleExportCount,
  }
}

export async function getProjectTelemetry(
  payload: Payload,
  projectId: number | string,
  userDataDir?: string,
): Promise<ProjectTelemetrySummary> {
  const live = await computeLiveTelemetry(payload, projectId)
  const history = readTelemetryHistory(projectId, userDataDir)
  return {
    live,
    history,
    deltas: computeTelemetryDeltas(history, live),
  }
}

export async function captureProjectTelemetry(
  payload: Payload,
  projectId: number | string,
  opts?: { label?: string; userDataDir?: string },
): Promise<{ snapshot: TelemetryPoint; summary: ProjectTelemetrySummary }> {
  const live = await computeLiveTelemetry(payload, projectId)
  const snapshot = appendTelemetryPoint(
    projectId,
    { ...live, ...(opts?.label ? { label: opts.label } : {}) },
    { userDataDir: opts?.userDataDir },
  )
  const history = readTelemetryHistory(projectId, opts?.userDataDir)
  return {
    snapshot,
    summary: {
      live,
      history,
      deltas: computeTelemetryDeltas(history.slice(0, -1), live),
    },
  }
}
