/**
 * Scene Breakdown & Outdated Dependency Detector (Wave 4).
 *
 * Inspects indexed dependencies of any scene, prefab, material, level or model (`usesOf`) and
 * classifies each dependency against live project state: missing on disk, rejected review status,
 * older asset version superseded by a newer export, modified since last publish, or stale-export tag.
 */
import type { Payload } from 'payload'

import { STALE_TAG } from '@/indexer/exportLinks'

import { getPublishState } from './publish'
import { SIDECAR_KINDS, usesOf } from './references'
import { reviewStatusForFiles } from './review'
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

/** Evaluates all non-sidecar, non-code dependencies referenced by `fileId`. */
export async function evaluateSceneBreakdown(payload: Payload, fileId: number | string): Promise<SceneBreakdownResult> {
  const numId = Number(fileId)
  const rawUses = (await usesOf(payload, String(fileId), { limit: 200 })).filter(
    (u) => !(SIDECAR_KINDS as readonly string[]).includes(u.kind),
  )

  const targetIds = [
    ...new Set(
      rawUses
        .map((u) => (u.target?.id ? Number(u.target.id) : NaN))
        .filter((n) => Number.isInteger(n) && n > 0),
    ),
  ]

  const fileMap = new Map<number, { id: number; name: string; relPath: string; status: string; class: string }>()
  for (const part of chunked(targetIds)) {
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
      fileMap.set(Number(d.id), {
        id: Number(d.id),
        name: String(d.name),
        relPath: String(d.relPath),
        status: String(d.status),
        class: String(d.class),
      })
    }
  }

  const nonCodeTargetIds = targetIds.filter((tid) => fileMap.get(tid)?.class !== 'code')

  const [publishMap, reviewMap, tagMap] = await Promise.all([
    nonCodeTargetIds.length ? getPublishState(payload, nonCodeTargetIds) : Promise.resolve(new Map()),
    nonCodeTargetIds.length ? reviewStatusForFiles(payload, nonCodeTargetIds) : Promise.resolve(new Map()),
    nonCodeTargetIds.length
      ? effectiveTagNamesFor(payload, [{ value: STALE_TAG, exact: true }])
      : Promise.resolve(new Map<string, string[]>()),
  ])

  // Check asset version currency for each referenced file.
  interface VersionInfo {
    id: number
    assetId: number
    number: number
    fileIds: Set<number>
  }
  const versionsByFile = new Map<number, VersionInfo[]>()
  const assetIdSet = new Set<number>()

  for (const part of chunked(nonCodeTargetIds)) {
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
      assetIdSet.add(aId)
      const fSet = new Set((v.files ?? []).map(idOf))
      const info: VersionInfo = { id: Number(v.id), assetId: aId, number: Number(v.number ?? 0), fileIds: fSet }
      for (const fid of fSet) {
        if (!partSet.has(fid)) continue
        const list = versionsByFile.get(fid)
        if (list) list.push(info)
        else versionsByFile.set(fid, [info])
      }
    }
  }

  const assetIds = [...assetIdSet]
  const latestByAsset = new Map<number, VersionInfo>()
  const assetNameById = new Map<number, string>()

  if (assetIds.length > 0) {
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
      for (const a of assetDocs.docs) assetNameById.set(Number(a.id), String(a.name))
      for (const v of allAssetVersions.docs) {
        const aId = idOf(v.asset)
        const num = Number(v.number ?? 0)
        const prev = latestByAsset.get(aId)
        if (!prev || num > prev.number || (num === prev.number && Number(v.id) > prev.id)) {
          latestByAsset.set(aId, {
            id: Number(v.id),
            assetId: aId,
            number: num,
            fileIds: new Set((v.files ?? []).map(idOf)),
          })
        }
      }
    }
  }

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
    const tid = row.target?.id ? Number(row.target.id) : null
    const fileRec = tid ? fileMap.get(tid) : undefined
    if (fileRec?.class === 'code') continue

    const targetPath = row.targetPath ?? row.targetKey ?? fileRec?.relPath ?? 'unknown target'
    const name = fileRec?.name ?? targetPath.split('/').pop() ?? targetPath
    const relPath = fileRec?.relPath ?? null

    if (!tid || !fileRec || fileRec.status !== 'present') {
      counts.missing++
      items.push({
        targetPath,
        fileId: tid,
        name,
        relPath,
        kind: row.kind,
        status: 'missing',
        reason: 'Target file is missing or unindexed.',
      })
      continue
    }

    const rev = reviewMap.get(String(tid))
    const pub = publishMap.get(String(tid))
    const tags = tagMap.get(targetKeyOf({ relationTo: 'files', value: tid })) ?? []
    const fVersions = versionsByFile.get(tid) ?? []

    let outdatedMatch: {
      assetId: number
      assetName: string
      currentVersionNumber: number
      latestVersionId: number
      latestVersionNumber: number
    } | null = null
    let latestSameAsset: { assetId: number; assetName: string; currentVersionNumber: number } | null = null

    for (const fv of fVersions) {
      const latest = latestByAsset.get(fv.assetId)
      const assetName = assetNameById.get(fv.assetId) ?? `Asset #${fv.assetId}`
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
