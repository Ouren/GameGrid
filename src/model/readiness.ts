/**
 * Transitive level readiness & performance rollup engine (Wave 2C).
 *
 * Inspects indexed levels (`.tscn`, `.umap` + OFPA World Partition actors, `.map`, GM `room`/`.yyp`),
 * walks `file-references` with cycle-safe BFS (`traverseReferences`), deduplicates shared assets,
 * excludes `code` files, flags UE `ObjectRedirector` hops and stale `source-import` provenance
 * without double-counting source tris/VRAM, and aggregates approval & soft-warn game budgets.
 */
import type { Payload } from 'payload'

import { STALE_TAG } from '@/indexer/exportLinks'
import { projectSources } from '@/naming/active'

import { evaluateFileBudget, type BudgetEvaluation } from './budgets'
import { getActiveBudgets } from './budgetsActive'
import { extractFileSpecs, type FileSpecs } from './fileSpecs'
import { SIDECAR_KINDS, traverseReferences } from './references'
import { reviewStatusForFiles, type FileReview, type ReviewStatus } from './review'
import { effectiveTagNamesFor, targetKeyOf } from './tags'
import { chunked } from './tx'

export type LevelEngine = 'godot' | 'unreal' | 'gamemaker' | 'quake' | 'unity'

export interface LevelCandidate {
  id: number
  name: string
  relPath: string
  sourceId: string
  ext: string
  engine: LevelEngine
  label: string
}

export type ReadinessReviewStatus = ReviewStatus | 'untracked'

export interface ReadinessWarning {
  code: 'ue-redirector' | 'stale-source-import' | 'graph-truncated' | 'ofpa-truncated'
  message: string
  fileId?: number
  relPath?: string
}

export interface ReadinessDependency {
  fileId: number
  name: string
  relPath: string
  ext: string
  depth: number
  category: FileSpecs['category']
  reviewStatus: ReadinessReviewStatus
  versionId?: number
  stale: boolean
  staleReason?: string
  specs: FileSpecs
  budget: BudgetEvaluation
}

export interface LevelPerfRollup {
  totalTriangles: number
  totalEstimatedVramBytes: number
  totalSizeBytes: number
  meshCount: number
  textureCount: number
  audioCount: number
  sceneCount: number
  otherCount: number
  budgetWarningFiles: number
  budgetViolationCount: number
}

export interface LevelReadinessReport {
  level: LevelCandidate
  totalDependencies: number
  approved: number
  pending: number
  needsChanges: number
  untracked: number
  approvalPct: number
  staleCount: number
  missingCount: number
  excludedCodeCount: number
  redirectorCount: number
  ofpaActorCount: number
  truncated: boolean
  perfRollup: LevelPerfRollup
  unapprovedVersionIds: number[]
  missingPaths: string[]
  warnings: ReadinessWarning[]
  dependencies: ReadinessDependency[]
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const extOf = (ext: unknown, relPath: string): string =>
  String(typeof ext === 'string' && ext ? ext : relPath.split('.').pop() ?? '')
    .toLowerCase()
    .replace(/^\./, '')

const LEVEL_EXTS = ['tscn', 'umap', 'map', 'yy', 'yyp', 'unity'] as const

const REVIEW_PRIORITY: Record<ReadinessReviewStatus, number> = {
  'needs-changes': 0,
  pending: 1,
  untracked: 2,
  approved: 3,
}

function candidateForExt(ext: string, gmResourceType?: string): { engine: LevelEngine; label: string } | null {
  if (ext === 'tscn') return { engine: 'godot', label: 'Godot scene' }
  if (ext === 'umap') return { engine: 'unreal', label: 'Unreal map' }
  if (ext === 'unity') return { engine: 'unity', label: 'Unity scene' }
  if (ext === 'map') return { engine: 'quake', label: 'Quake map' }
  if (ext === 'yyp') return { engine: 'gamemaker', label: 'GameMaker project' }
  if (ext === 'yy' && gmResourceType === 'room') return { engine: 'gamemaker', label: 'GameMaker room' }
  return null
}

/**
 * Computes Unreal Engine 5 World Partition OFPA prefixes (`__ExternalActors__` and
 * `__ExternalObjects__`) for a `.umap` `relPath`.
 */
export function worldPartitionActorPrefixes(relPath: string): string[] {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.umap$/i, '')
  const lower = norm.toLowerCase()
  let contentPrefix = ''
  let mapSubPath = norm
  const midIdx = lower.lastIndexOf('/content/')
  if (midIdx >= 0) {
    contentPrefix = norm.slice(0, midIdx + '/content/'.length)
    mapSubPath = norm.slice(midIdx + '/content/'.length)
  } else if (lower.startsWith('content/')) {
    contentPrefix = norm.slice(0, 'content/'.length)
    mapSubPath = norm.slice('content/'.length)
  }
  return [`${contentPrefix}__ExternalActors__/${mapSubPath}/`, `${contentPrefix}__ExternalObjects__/${mapSubPath}/`]
}

/** Discovers indexed World Partition OFPA actor/object files belonging to `levelFile`. */
export async function findWorldPartitionActors(
  payload: Payload,
  levelFile: { sourceId: string; relPath: string },
  cap = 1000,
): Promise<{ actorFileIds: string[]; truncated: boolean }> {
  const prefixes = worldPartitionActorPrefixes(levelFile.relPath)
  const res = await payload.find({
    collection: 'files',
    where: {
      and: [
        { sourceId: { equals: levelFile.sourceId } },
        { status: { equals: 'present' } },
        { class: { not_equals: 'code' } },
        { or: prefixes.map((p) => ({ relPath: { like: p } })) },
      ],
    },
    select: { relPath: true },
    sort: 'relPath',
    limit: cap + 1,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const lowerPrefixes = prefixes.map((p) => p.toLowerCase())
  const filtered = res.docs.filter((d) => {
    const rp = String(d.relPath ?? '').replace(/\\/g, '/').toLowerCase()
    return lowerPrefixes.some((p) => rp.startsWith(p))
  })
  return {
    actorFileIds: filtered.slice(0, cap).map((d) => String(d.id)),
    truncated: filtered.length > cap,
  }
}

/** Lists all present, non-code level candidates indexed under `projectId`. */
export async function listProjectLevels(payload: Payload, projectId: string | number): Promise<LevelCandidate[]> {
  const sources = await projectSources(payload, projectId)
  const sourceIds = sources.map((s) => String(s.id))
  if (!sourceIds.length) return []

  const res = await payload.find({
    collection: 'files',
    where: {
      and: [
        { sourceId: { in: sourceIds } },
        { status: { equals: 'present' } },
        { class: { not_equals: 'code' } },
        { ext: { in: [...LEVEL_EXTS] } },
      ],
    },
    select: { name: true, relPath: true, sourceId: true, ext: true },
    sort: 'relPath',
    limit: 2000,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })

  const yyIds = res.docs
    .filter((d) => extOf(d.ext, String(d.relPath ?? '')) === 'yy')
    .map((d) => String(d.id))

  const gmResourceByFileId = new Map<string, string>()
  for (const part of chunked(yyIds)) {
    const meta = await payload.find({
      collection: 'file-metadata',
      where: { and: [{ fileRecordId: { in: part } }, { analyzer: { equals: 'gamemaker' } }] },
      select: { fileRecordId: true, data: true, error: true },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const m of meta.docs as { fileRecordId?: unknown; data?: unknown; error?: string | null }[]) {
      if (m.error || !isObj(m.data)) continue
      if (typeof m.data.resourceType === 'string') {
        gmResourceByFileId.set(String(m.fileRecordId ?? ''), m.data.resourceType)
      }
    }
  }

  const levels: LevelCandidate[] = []
  for (const d of res.docs) {
    const relPath = String(d.relPath ?? '')
    const ext = extOf(d.ext, relPath)
    const meta = candidateForExt(ext, gmResourceByFileId.get(String(d.id)))
    if (!meta) continue
    levels.push({
      id: Number(d.id),
      name: String(d.name ?? relPath),
      relPath,
      sourceId: String(d.sourceId ?? ''),
      ext,
      engine: meta.engine,
      label: meta.label,
    })
  }
  return levels.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
}

interface RawFileDoc {
  id: number | string
  name?: string | null
  relPath?: string | null
  sourceId?: string | null
  ext?: string | null
  class?: string | null
  assetType?: string | null
  size?: number | null
  mtimeMs?: number | null
  status?: string | null
}

interface RawMetaRow {
  fileRecordId?: unknown
  analyzer: string
  data?: unknown
  error?: string | null
}

async function loadFilesByIds(payload: Payload, ids: readonly string[]): Promise<Map<string, RawFileDoc>> {
  const out = new Map<string, RawFileDoc>()
  const unique = [...new Set(ids.filter((id) => /^\d+$/.test(id)))]
  for (const part of chunked(unique)) {
    const res = await payload.find({
      collection: 'files',
      where: { id: { in: part.map(Number) } },
      select: {
        name: true,
        relPath: true,
        sourceId: true,
        ext: true,
        class: true,
        assetType: true,
        size: true,
        mtimeMs: true,
        status: true,
      },
      limit: part.length,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const d of res.docs as RawFileDoc[]) out.set(String(d.id), d)
  }
  return out
}

async function loadMetaByFileIds(payload: Payload, ids: readonly string[]): Promise<Map<string, RawMetaRow[]>> {
  const out = new Map<string, RawMetaRow[]>()
  const unique = [...new Set(ids.filter(Boolean))]
  for (const part of chunked(unique)) {
    const res = await payload.find({
      collection: 'file-metadata',
      where: { fileRecordId: { in: part } },
      select: { fileRecordId: true, analyzer: true, data: true, error: true },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const row of res.docs as RawMetaRow[]) {
      const fid = String(row.fileRecordId ?? '')
      if (!fid) continue
      const list = out.get(fid)
      if (list) list.push(row)
      else out.set(fid, [row])
    }
  }
  return out
}

export interface LevelReadinessSharedContext {
  sources: Awaited<ReturnType<typeof projectSources>>
  staleTagMap: Awaited<ReturnType<typeof effectiveTagNamesFor>>
  activeBudgets: Awaited<ReturnType<typeof getActiveBudgets>>
  fileCache: Map<string, RawFileDoc>
  metaCache: Map<string, RawMetaRow[]>
  reviewCache: Map<string, FileReview>
}

/** Preloads project-wide context once for multi-level callers such as `evaluateProjectBuildGate`. */
export async function createLevelReadinessContext(
  payload: Payload,
  projectId: string | number,
): Promise<LevelReadinessSharedContext> {
  const [sources, staleTagMap, activeBudgets] = await Promise.all([
    projectSources(payload, projectId),
    effectiveTagNamesFor(payload, [{ value: STALE_TAG, exact: true }]),
    getActiveBudgets(payload, projectId),
  ])
  return {
    sources,
    staleTagMap,
    activeBudgets,
    fileCache: new Map(),
    metaCache: new Map(),
    reviewCache: new Map(),
  }
}

/** Computes transitive dependency approval progress and performance budget rollups for one level. */
export async function evaluateLevelReadiness(
  payload: Payload,
  projectId: string | number,
  levelFileId: string | number,
  shared?: LevelReadinessSharedContext,
): Promise<LevelReadinessReport | null> {
  const sources = shared ? shared.sources : await projectSources(payload, projectId)
  const sourceIds = new Set(sources.map((s) => String(s.id)))
  if (!sourceIds.size) return null

  const levelIdStr = String(levelFileId)
  if (!/^\d+$/.test(levelIdStr)) return null

  const levelDoc = await payload
    .findByID({
      collection: 'files',
      id: Number(levelIdStr),
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (!levelDoc || levelDoc.status !== 'present' || !sourceIds.has(String(levelDoc.sourceId ?? ''))) return null

  const levelMetaMap = await loadMetaByFileIds(payload, [levelIdStr])
  const levelMeta = levelMetaMap.get(levelIdStr) ?? []
  const unrealRootMeta = levelMeta.find((m) => !m.error && m.analyzer === 'unreal' && isObj(m.data))?.data as
    | Record<string, unknown>
    | undefined
  const gmRootMeta = levelMeta.find((m) => !m.error && m.analyzer === 'gamemaker' && isObj(m.data))?.data as
    | Record<string, unknown>
    | undefined

  const levelRelPath = String(levelDoc.relPath ?? '')
  const levelExt = extOf(levelDoc.ext, levelRelPath)
  const candidateMeta = candidateForExt(levelExt, typeof gmRootMeta?.resourceType === 'string' ? gmRootMeta.resourceType : undefined) ?? {
    engine: levelExt === 'umap' ? ('unreal' as const) : levelExt === 'map' ? ('quake' as const) : levelExt === 'yy' || levelExt === 'yyp' ? ('gamemaker' as const) : ('godot' as const),
    label: 'Level',
  }

  const level: LevelCandidate = {
    id: Number(levelDoc.id),
    name: String(levelDoc.name ?? levelRelPath),
    relPath: levelRelPath,
    sourceId: String(levelDoc.sourceId ?? ''),
    ext: levelExt,
    engine: candidateMeta.engine,
    label: candidateMeta.label,
  }

  const warnings: ReadinessWarning[] = []
  let ofpaActorIds: string[] = []
  if (unrealRootMeta?.hasWorldPartition === true) {
    const ofpa = await findWorldPartitionActors(payload, { sourceId: level.sourceId, relPath: level.relPath })
    ofpaActorIds = ofpa.actorFileIds
    if (ofpa.truncated) {
      warnings.push({
        code: 'ofpa-truncated',
        message: 'World Partition actor discovery reached the 1,000-file cap; counts are lower bounds.',
        fileId: level.id,
        relPath: level.relPath,
      })
    }
  }

  const graph = await traverseReferences(payload, [levelIdStr, ...ofpaActorIds], {
    maxDepth: 8,
    maxNodes: 2000,
    excludeKinds: SIDECAR_KINDS,
    stopOnKinds: ['source-import'],
  })

  if (graph.truncated) {
    warnings.push({
      code: 'graph-truncated',
      message: 'Reference graph reached traversal limits (maxDepth 8 / maxNodes 2,000); totals are lower bounds.',
    })
  }

  const sourceImportsBySource = new Map<string, string[]>()
  const sourceImportTargetIds: string[] = []
  for (const edge of graph.edges) {
    if (edge.kind !== 'source-import' || !edge.targetFileId) continue
    sourceImportTargetIds.push(edge.targetFileId)
    const list = sourceImportsBySource.get(edge.sourceFileId)
    if (list) list.push(edge.targetFileId)
    else sourceImportsBySource.set(edge.sourceFileId, [edge.targetFileId])
  }

  const needFileIds = [...new Set([...graph.nodeIds, ...sourceImportTargetIds])]
  const missingFiles = shared ? needFileIds.filter((id) => !shared.fileCache.has(id)) : needFileIds
  const missingMeta = shared ? graph.nodeIds.filter((id) => !shared.metaCache.has(id)) : graph.nodeIds
  const missingReviews = shared ? graph.nodeIds.filter((id) => !shared.reviewCache.has(id)) : graph.nodeIds

  const [fetchedFiles, fetchedMeta, fetchedReviews, staleTagMap, activeBudgets] = await Promise.all([
    missingFiles.length > 0 ? loadFilesByIds(payload, missingFiles) : Promise.resolve(new Map<string, RawFileDoc>()),
    missingMeta.length > 0 ? loadMetaByFileIds(payload, missingMeta) : Promise.resolve(new Map<string, RawMetaRow[]>()),
    missingReviews.length > 0
      ? reviewStatusForFiles(payload, missingReviews)
      : Promise.resolve(new Map<string, FileReview>()),
    shared ? Promise.resolve(shared.staleTagMap) : effectiveTagNamesFor(payload, [{ value: STALE_TAG, exact: true }]),
    shared ? Promise.resolve(shared.activeBudgets) : getActiveBudgets(payload, projectId),
  ])

  let filesById = fetchedFiles
  let metaByFileId = fetchedMeta
  let reviewMap = fetchedReviews
  if (shared) {
    for (const [k, v] of fetchedFiles) shared.fileCache.set(k, v)
    for (const [k, v] of fetchedMeta) shared.metaCache.set(k, v)
    for (const [k, v] of fetchedReviews) shared.reviewCache.set(k, v)
    filesById = shared.fileCache
    metaByFileId = shared.metaCache
    reviewMap = shared.reviewCache
  }

  const missingPathSet = new Set<string>()
  for (const edge of graph.missingEdges) {
    missingPathSet.add(edge.targetPath ?? '(unresolved key)')
  }

  const dependencies: ReadinessDependency[] = []
  const unapprovedVersions = new Set<number>()
  let approved = 0
  let pending = 0
  let needsChanges = 0
  let untracked = 0
  let staleCount = 0
  let excludedCodeCount = 0
  let redirectorCount = 0

  const perfRollup: LevelPerfRollup = {
    totalTriangles: 0,
    totalEstimatedVramBytes: 0,
    totalSizeBytes: 0,
    meshCount: 0,
    textureCount: 0,
    audioCount: 0,
    sceneCount: 0,
    otherCount: 0,
    budgetWarningFiles: 0,
    budgetViolationCount: 0,
  }

  for (const nodeId of graph.nodeIds) {
    const file = filesById.get(nodeId)
    if (!file || file.status !== 'present') {
      if (file?.relPath) missingPathSet.add(String(file.relPath))
      continue
    }
    if (file.class === 'code') {
      excludedCodeCount++
      continue
    }

    const rows = metaByFileId.get(nodeId) ?? []
    const ueData = rows.find((r) => !r.error && r.analyzer === 'unreal' && isObj(r.data))?.data as Record<string, unknown> | undefined
    const gmData = rows.find((r) => !r.error && r.analyzer === 'gamemaker' && isObj(r.data))?.data as Record<string, unknown> | undefined
    const relPath = String(file.relPath ?? '')

    if (ueData?.assetClass === 'ObjectRedirector') {
      redirectorCount++
      warnings.push({
        code: 'ue-redirector',
        message: `Unreal ObjectRedirector encountered: ${relPath}`,
        fileId: Number(file.id),
        relPath,
      })
      continue
    }

    const ext = extOf(file.ext, relPath)
    const specs = extractFileSpecs({ ext, assetType: file.assetType, size: file.size }, rows)
    const budget = evaluateFileBudget(specs, activeBudgets.active, {
      assetType: file.assetType,
      isGameMakerSprite: gmData?.resourceType === 'sprite',
    })

    const rev = reviewMap.get(nodeId)
    const reviewStatus: ReadinessReviewStatus = rev ? rev.status : 'untracked'
    const versionId = rev ? Number(rev.versionId) : undefined

    if (reviewStatus === 'approved') approved++
    else if (reviewStatus === 'pending') {
      pending++
      if (versionId !== undefined) unapprovedVersions.add(versionId)
    } else if (reviewStatus === 'needs-changes') {
      needsChanges++
      if (versionId !== undefined) unapprovedVersions.add(versionId)
    } else {
      untracked++
    }

    let stale = Boolean(staleTagMap.get(targetKeyOf({ relationTo: 'files', value: Number(file.id) }))?.includes(STALE_TAG))
    let staleReason: string | undefined = stale ? 'Authoring export file is newer than this export.' : undefined

    for (const srcImportId of sourceImportsBySource.get(nodeId) ?? []) {
      const target = filesById.get(srcImportId)
      if (!target || target.status !== 'present') continue
      if (typeof target.mtimeMs === 'number' && typeof file.mtimeMs === 'number' && target.mtimeMs > file.mtimeMs) {
        stale = true
        const msg = `Source file newer than uasset: ${String(target.relPath ?? srcImportId)}`
        staleReason = staleReason ?? msg
        warnings.push({
          code: 'stale-source-import',
          message: `${relPath} — ${msg}`,
          fileId: Number(file.id),
          relPath,
        })
      }
    }
    if (stale) staleCount++

    perfRollup.totalSizeBytes += specs.sizeBytes ?? 0
    if (specs.category === 'mesh') {
      perfRollup.meshCount++
      perfRollup.totalTriangles += specs.triangles ?? 0
    } else if (specs.category === 'texture') {
      perfRollup.textureCount++
      perfRollup.totalEstimatedVramBytes += specs.estimatedVramBytes ?? 0
    } else if (specs.category === 'audio') {
      perfRollup.audioCount++
    } else if (specs.category === 'scene') {
      perfRollup.sceneCount++
    } else {
      perfRollup.otherCount++
    }
    if (budget.violations.length > 0) {
      perfRollup.budgetWarningFiles++
      perfRollup.budgetViolationCount += budget.violations.length
    }

    dependencies.push({
      fileId: Number(file.id),
      name: String(file.name ?? relPath),
      relPath,
      ext,
      depth: graph.depthByNode.get(nodeId) ?? 0,
      category: specs.category,
      reviewStatus,
      ...(versionId !== undefined ? { versionId } : {}),
      stale,
      ...(staleReason ? { staleReason } : {}),
      specs,
      budget,
    })
  }

  dependencies.sort((a, b) => {
    const rp = REVIEW_PRIORITY[a.reviewStatus] - REVIEW_PRIORITY[b.reviewStatus]
    if (rp !== 0) return rp
    if (a.stale !== b.stale) return a.stale ? -1 : 1
    const bp = b.budget.violations.length - a.budget.violations.length
    if (bp !== 0) return bp
    return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0
  })

  const totalDependencies = dependencies.length
  const approvalPct = totalDependencies === 0 ? 100 : Math.round((approved / totalDependencies) * 100)
  const missingPaths = [...missingPathSet].sort()

  return {
    level,
    totalDependencies,
    approved,
    pending,
    needsChanges,
    untracked,
    approvalPct,
    staleCount,
    missingCount: missingPaths.length,
    excludedCodeCount,
    redirectorCount,
    ofpaActorCount: ofpaActorIds.length,
    truncated: graph.truncated || warnings.some((w) => w.code === 'ofpa-truncated'),
    perfRollup,
    unapprovedVersionIds: [...unapprovedVersions],
    missingPaths,
    warnings,
    dependencies,
  }
}
