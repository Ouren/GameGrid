/**
 * Scene Breakdown & Outdated Dependency Detector (Wave 4).
 *
 * Inspects indexed dependencies of any scene, prefab, material, level or model (`usesOf`) and
 * classifies each dependency against live project state: missing on disk, rejected review status,
 * older asset version superseded by a newer export, modified since last publish, or stale-export tag.
 */
import type { Payload } from 'payload'

import { STALE_TAG } from '@/indexer/exportLinks'

import { getPublishState, type PublishState } from './publish'
import { outgoingForMany, SIDECAR_KINDS, usesOf } from './references'
import { reviewStatusForFiles, type FileReview } from './review'
import { effectiveTagNamesFor, targetKeyOf } from './tags'
import { chunked } from './tx'

export type BreakdownStatus = 'missing' | 'needs-changes' | 'older-version' | 'changed-since-publish' | 'stale-export' | 'ok'

export interface BreakdownItem {
  targetPath: string
  fileId: number | null
  name: string
  relPath: string | null
  kind: string
  status: BreakdownStatus
  reason: string
  assetId?: number
  assetName?: string
  currentVersionNumber?: number
  latestVersionId?: number
  latestVersionNumber?: number
}

export interface SceneBreakdownResult {
  fileId: number
  total: number
  counts: Record<BreakdownStatus, number>
  issues: number
  items: BreakdownItem[]
}

const SEVERITY_ORDER: Record<BreakdownStatus, number> = {
  missing: 0,
  'needs-changes': 1,
  'older-version': 2,
  'changed-since-publish': 3,
  'stale-export': 4,
  ok: 5,
}

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number | string }).id : v)

interface BreakdownFileInfo {
  id: number
  name: string
  relPath: string
  status: string
  class: string
}

interface BreakdownVersionInfo {
  id: number
  assetId: number
  number: number
  fileIds: Set<number>
}

interface BreakdownUseEdge {
  targetId: number | null
  targetPath: string | null
  targetKey: string | null
  kind: string
}

export interface SceneBreakdownCache {
  staleLoaded: boolean
  staleMap: Map<string, string[]>
  checkedFiles: Set<number>
  fileMap: Map<number, BreakdownFileInfo>
  publishMap: Map<string, PublishState>
  reviewMap: Map<string, FileReview>
  versionsByFile: Map<number, BreakdownVersionInfo[]>
  checkedAssets: Set<number>
  latestByAsset: Map<number, BreakdownVersionInfo>
  assetNameById: Map<number, string>
}

/** Creates a reusable cache for batch scene-breakdown evaluation (e.g. across an entire audit run). */
export function createSceneBreakdownCache(): SceneBreakdownCache {
  return {
    staleLoaded: false,
    staleMap: new Map(),
    checkedFiles: new Set(),
    fileMap: new Map(),
    publishMap: new Map(),
    reviewMap: new Map(),
    versionsByFile: new Map(),
    checkedAssets: new Set(),
    latestByAsset: new Map(),
    assetNameById: new Map(),
  }
}

async function ensureTargetsLoaded(payload: Payload, rawTargetIds: readonly number[], cache: SceneBreakdownCache): Promise<void> {
  const newTargetIds = [...new Set(rawTargetIds.filter((n) => Number.isInteger(n) && n > 0 && !cache.checkedFiles.has(n)))]
  if (!newTargetIds.length && cache.staleLoaded) return

  for (const tid of newTargetIds) cache.checkedFiles.add(tid)

  for (const part of chunked(newTargetIds)) {
    const docs = (
      await payload.find({
        collection: 'files',
        where: { id: { in: part } },
        select: { name: true, relPath: true, status: true, class: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })
    ).docs
    for (const d of docs) {
      cache.fileMap.set(Number(d.id), {
        id: Number(d.id),
        name: String(d.name),
        relPath: String(d.relPath),
        status: String(d.status),
        class: String(d.class),
      })
    }
  }

  const nonCodeNewIds = newTargetIds.filter((tid) => cache.fileMap.get(tid)?.class !== 'code')
  const [publishMap, reviewMap, staleMap] = await Promise.all([
    nonCodeNewIds.length ? getPublishState(payload, nonCodeNewIds) : Promise.resolve(new Map<string, PublishState>()),
    nonCodeNewIds.length ? reviewStatusForFiles(payload, nonCodeNewIds) : Promise.resolve(new Map<string, FileReview>()),
    !cache.staleLoaded
      ? effectiveTagNamesFor(payload, [{ value: STALE_TAG, exact: true }])
      : Promise.resolve(null),
  ])
  for (const [k, v] of publishMap) cache.publishMap.set(k, v)
  for (const [k, v] of reviewMap) cache.reviewMap.set(k, v)
  if (staleMap) {
    cache.staleMap = staleMap
    cache.staleLoaded = true
  }

  const newAssetIds = new Set<number>()
  for (const part of chunked(nonCodeNewIds)) {
    const verDocs = (
      await payload.find({
        collection: 'versions',
        where: { files: { in: part } },
        select: { asset: true, number: true, files: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })
    ).docs
    const partSet = new Set(part)
    for (const v of verDocs) {
      const aId = idOf(v.asset)
      if (!Number.isInteger(aId) || aId <= 0) continue
      if (!cache.checkedAssets.has(aId)) newAssetIds.add(aId)
      const fSet = new Set((v.files ?? []).map(idOf))
      const info: BreakdownVersionInfo = { id: Number(v.id), assetId: aId, number: Number(v.number ?? 0), fileIds: fSet }
      for (const fid of fSet) {
        if (!partSet.has(fid)) continue
        const list = cache.versionsByFile.get(fid)
        if (list) list.push(info)
        else cache.versionsByFile.set(fid, [info])
      }
    }
  }

  const assetIds = [...newAssetIds]
  for (const aId of assetIds) cache.checkedAssets.add(aId)
  for (const part of chunked(assetIds)) {
    const [allAssetVersions, assetDocs] = await Promise.all([
      payload.find({
        collection: 'versions',
        where: { asset: { in: part } },
        select: { asset: true, number: true, files: true },
        sort: '-number',
        limit: 0,
        pagination: false,
        depth: 0,
      }),
      payload.find({
        collection: 'assets',
        where: { id: { in: part } },
        select: { name: true },
        limit: 0,
        pagination: false,
        depth: 0,
      }),
    ])
    for (const a of assetDocs.docs) cache.assetNameById.set(Number(a.id), String(a.name))
    for (const v of allAssetVersions.docs) {
      const aId = idOf(v.asset)
      const num = Number(v.number ?? 0)
      const prev = cache.latestByAsset.get(aId)
      if (!prev || num > prev.number || (num === prev.number && Number(v.id) > prev.id)) {
        cache.latestByAsset.set(aId, {
          id: Number(v.id),
          assetId: aId,
          number: num,
          fileIds: new Set((v.files ?? []).map(idOf)),
        })
      }
    }
  }
}

function classifyBreakdown(numId: number, rawUses: readonly BreakdownUseEdge[], cache: SceneBreakdownCache): SceneBreakdownResult {
  const items: BreakdownItem[] = []
  const counts: Record<BreakdownStatus, number> = {
    missing: 0,
    'needs-changes': 0,
    'older-version': 0,
    'changed-since-publish': 0,
    'stale-export': 0,
    ok: 0,
  }

  for (const row of rawUses) {
    const tid = row.targetId
    const fileRec = tid ? cache.fileMap.get(tid) : undefined
    if (fileRec?.class === 'code') continue

    const targetPath = row.targetPath ?? row.targetKey ?? fileRec?.relPath ?? 'unknown target'
    const name = fileRec?.name ?? targetPath.split('/').pop() ?? targetPath
    const relPath = fileRec?.relPath ?? null

    if (!tid || !fileRec || fileRec.status !== 'present') {
      counts.missing++
      items.push({
        targetPath,
        fileId: fileRec ? tid : null,
        name,
        relPath,
        kind: row.kind,
        status: 'missing',
        reason: 'Target file is missing or unindexed.',
      })
      continue
    }

    const rev = cache.reviewMap.get(String(tid))
    const pub = cache.publishMap.get(String(tid))
    const tags = cache.staleMap.get(targetKeyOf({ relationTo: 'files', value: tid })) ?? []
    const fVersions = cache.versionsByFile.get(tid) ?? []

    let outdatedMatch: {
      assetId: number
      assetName: string
      currentVersionNumber: number
      latestVersionId: number
      latestVersionNumber: number
    } | null = null
    let latestSameAsset: { assetId: number; assetName: string; currentVersionNumber: number } | null = null

    for (const fv of fVersions) {
      const latest = cache.latestByAsset.get(fv.assetId)
      const assetName = cache.assetNameById.get(fv.assetId) ?? `Asset #${fv.assetId}`
      if (!latestSameAsset || fv.number > latestSameAsset.currentVersionNumber) {
        latestSameAsset = { assetId: fv.assetId, assetName, currentVersionNumber: fv.number }
      }
      if (latest && latest.number > fv.number && !latest.fileIds.has(tid)) {
        if (!outdatedMatch || latest.number > outdatedMatch.latestVersionNumber) {
          outdatedMatch = {
            assetId: fv.assetId,
            assetName,
            currentVersionNumber: fv.number,
            latestVersionId: latest.id,
            latestVersionNumber: latest.number,
          }
        }
      }
    }

    let status: BreakdownStatus = 'ok'
    let reason = 'Up to date.'
    if (rev?.status === 'needs-changes') {
      status = 'needs-changes'
      reason = 'Latest version containing this file is marked Needs changes.'
    } else if (outdatedMatch) {
      status = 'older-version'
      reason = `References ${outdatedMatch.assetName} v${outdatedMatch.currentVersionNumber}; v${outdatedMatch.latestVersionNumber} is available.`
    } else if (pub?.published && pub.changedSincePublish) {
      status = 'changed-since-publish'
      reason = 'File bytes changed on disk after its current publish.'
    } else if (tags.includes(STALE_TAG)) {
      status = 'stale-export'
      reason = 'Export is older than its authoring source file.'
    }

    counts[status]++
    items.push({
      targetPath,
      fileId: tid,
      name,
      relPath,
      kind: row.kind,
      status,
      reason,
      assetId: outdatedMatch?.assetId ?? latestSameAsset?.assetId,
      assetName: outdatedMatch?.assetName ?? latestSameAsset?.assetName,
      currentVersionNumber: outdatedMatch?.currentVersionNumber ?? latestSameAsset?.currentVersionNumber,
      latestVersionId: outdatedMatch?.latestVersionId,
      latestVersionNumber: outdatedMatch?.latestVersionNumber,
    })
  }

  items.sort((a, b) => {
    const s = SEVERITY_ORDER[a.status] - SEVERITY_ORDER[b.status]
    if (s !== 0) return s
    return a.targetPath.localeCompare(b.targetPath)
  })

  const issues = counts.missing + counts['needs-changes'] + counts['older-version'] + counts['changed-since-publish'] + counts['stale-export']
  return { fileId: numId, total: items.length, counts, issues, items }
}

/** Evaluates all non-sidecar, non-code dependencies referenced by `fileId`. */
export async function evaluateSceneBreakdown(payload: Payload, fileId: number | string): Promise<SceneBreakdownResult> {
  const numId = Number(fileId)
  const rawUses: BreakdownUseEdge[] = (await usesOf(payload, String(fileId), { limit: 200 }))
    .filter((u) => !(SIDECAR_KINDS as readonly string[]).includes(u.kind))
    .map((u) => ({
      targetId: u.target?.id ? Number(u.target.id) : null,
      targetPath: u.targetPath ?? null,
      targetKey: u.targetKey ?? null,
      kind: u.kind,
    }))
  const cache = createSceneBreakdownCache()
  const targetIds = rawUses.map((u) => u.targetId ?? NaN)
  if (rawUses.length > 0) await ensureTargetsLoaded(payload, targetIds, cache)
  return classifyBreakdown(numId, rawUses, cache)
}

/** Batch-evaluates scene breakdowns for many files, sharing target/tag/version lookups across the chunk and cache. */
export async function evaluateSceneBreakdownsBatch(
  payload: Payload,
  fileIds: readonly (number | string)[],
  shared: SceneBreakdownCache = createSceneBreakdownCache(),
): Promise<Map<number, SceneBreakdownResult>> {
  const out = new Map<number, SceneBreakdownResult>()
  const uniqueStr = [...new Set(fileIds.map(String).filter(Boolean))]
  if (!uniqueStr.length) return out

  const edgesBySource = await outgoingForMany(payload, uniqueStr, { excludeKinds: SIDECAR_KINDS })
  const usesByFile = new Map<number, BreakdownUseEdge[]>()
  const allTargetIds: number[] = []
  for (const sid of uniqueStr) {
    const numId = Number(sid)
    const edges = (edgesBySource.get(sid) ?? []).slice(0, 200)
    const mapped: BreakdownUseEdge[] = edges.map((e) => {
      const tid = e.targetFileId ? Number(e.targetFileId) : null
      if (tid !== null && Number.isInteger(tid) && tid > 0) allTargetIds.push(tid)
      return {
        targetId: tid !== null && Number.isInteger(tid) && tid > 0 ? tid : null,
        targetPath: e.targetPath ?? null,
        targetKey: e.targetKey ?? null,
        kind: e.kind,
      }
    })
    usesByFile.set(numId, mapped)
  }

  if (allTargetIds.length > 0) {
    await ensureTargetsLoaded(payload, allTargetIds, shared)
  }
  for (const [numId, uses] of usesByFile) {
    out.set(numId, classifyBreakdown(numId, uses, shared))
  }
  return out
}
