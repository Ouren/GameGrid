/**
 * Read-only, shaped query layer behind `/agent/v1/*`.
 * Never exposes absolute OS paths, `folder-sources.mappings`, code file contents, or tokens.
 * User- and repository-authored strings are normalized and placed under `untrusted`.
 */
import type { Payload } from 'payload'

import { listAudits } from '@/audits/list'
import { loadRun } from '@/audits/run'
import { loadDependencyGraph, type GraphDirection } from '@/model/dependencyGraph'
import { extractFileSpecs } from '@/model/fileSpecs'
import { evaluateLevelReadiness, listProjectLevels } from '@/model/readiness'
import { reviewStatusForFiles } from '@/model/review'
import { effectiveTags } from '@/model/tags'
import { getRuntimeStatus } from '@/runtime/state'
import { isAgentWritesEnabled } from '@/storage/agentEndpoint'

import { cleanUntrustedText, extractRichTextPlain, wrapUntrusted } from './sanitize'

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const relId = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isSafeInteger(v)) return v
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v)
  if (isObj(v) && (typeof v.id === 'number' || (typeof v.id === 'string' && /^\d+$/.test(v.id)))) return Number(v.id)
  return null
}

async function resolveProjectSourceIds(payload: Payload, projectId: number): Promise<string[]> {
  const res = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: projectId } },
    select: { name: true },
    limit: 500,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  return res.docs.map((d) => String(d.id))
}

async function resolveDefaultProjectId(payload: Payload, projectId?: number | null): Promise<number | null> {
  if (projectId !== null && projectId !== undefined) {
    const found = await payload.findByID({ collection: 'projects', id: projectId, depth: 0, disableErrors: true, overrideAccess: true })
    return found ? Number(found.id) : null
  }
  const first = await payload.find({ collection: 'projects', sort: 'id', limit: 1, depth: 0, overrideAccess: true })
  return first.docs[0] ? Number(first.docs[0].id) : null
}

export async function agentStatus(payload: Payload) {
  const [projects, sources] = await Promise.all([
    payload.count({ collection: 'projects', overrideAccess: true }),
    payload.count({ collection: 'folder-sources', overrideAccess: true }),
  ])
  const runtime = getRuntimeStatus()
  const activeIndexing = runtime.sources.filter((s) => s.phase === 'scanning' || s.phase === 'analyzing').length
  const writesEnabled = isAgentWritesEnabled()
  return {
    ok: true,
    readOnly: !writesEnabled,
    writesEnabled,
    apiVersion: 'v1',
    projectsCount: projects.totalDocs,
    sourcesCount: sources.totalDocs,
    activeIndexing,
  }
}

export async function agentProjects(payload: Payload) {
  const [projectsRes, sourcesRes] = await Promise.all([
    payload.find({
      collection: 'projects',
      select: { name: true, description: true },
      sort: 'id',
      limit: 200,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'folder-sources',
      select: { project: true },
      limit: 1000,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    }),
  ])
  const sourceCounts = new Map<number, number>()
  for (const s of sourcesRes.docs) {
    const pid = relId(s.project)
    if (pid !== null) sourceCounts.set(pid, (sourceCounts.get(pid) ?? 0) + 1)
  }
  return {
    items: projectsRes.docs.map((p) => {
      const id = Number(p.id)
      return {
        id,
        sourceCount: sourceCounts.get(id) ?? 0,
        untrusted: wrapUntrusted({
          name: p.name,
          description: (p as { description?: string | null }).description ?? '',
        }),
      }
    }),
  }
}

export async function agentSearchFiles(
  payload: Payload,
  opts: { q?: string; projectId?: number | null; ext?: string; assetType?: string; limit: number },
) {
  const clauses: Record<string, unknown>[] = [
    { status: { equals: 'present' } },
    { class: { not_equals: 'code' } },
  ]
  if (opts.projectId) {
    const sourceIds = await resolveProjectSourceIds(payload, opts.projectId)
    if (sourceIds.length === 0) return { total: 0, items: [] }
    clauses.push({ sourceId: { in: sourceIds } })
  }
  if (opts.ext) {
    clauses.push({ ext: { equals: opts.ext.toLowerCase().replace(/^\./, '') } })
  }
  if (opts.assetType) {
    clauses.push({ assetType: { equals: opts.assetType } })
  }
  const q = (opts.q ?? '').trim()
  if (q) {
    clauses.push({ or: [{ name: { like: q } }, { relPath: { like: q } }] })
  }
  const res = await payload.find({
    collection: 'files',
    where: { and: clauses } as never,
    select: { name: true, relPath: true, sourceId: true, ext: true, assetType: true, size: true, mtimeMs: true },
    sort: 'relPath',
    limit: opts.limit,
    depth: 0,
    overrideAccess: true,
  })
  return {
    total: res.totalDocs,
    items: res.docs.map((d) => ({
      id: Number(d.id),
      sourceId: String(d.sourceId ?? ''),
      ext: String(d.ext ?? ''),
      assetType: String(d.assetType ?? ''),
      size: Number(d.size ?? 0),
      mtimeMs: Number(d.mtimeMs ?? 0),
      untrusted: wrapUntrusted({
        name: d.name ?? '',
        relPath: d.relPath ?? '',
      }),
    })),
  }
}

export async function agentGetFile(payload: Payload, fileId: number) {
  const doc = await payload.findByID({
    collection: 'files',
    id: fileId,
    depth: 0,
    disableErrors: true,
    overrideAccess: true,
  })
  if (!doc || doc.status !== 'present' || doc.class === 'code') return null

  const idStr = String(doc.id)
  const [metaRes, reviewMap, fileTags] = await Promise.all([
    payload.find({
      collection: 'file-metadata',
      where: { fileRecordId: { equals: idStr } },
      select: { analyzer: true, data: true, error: true },
      limit: 50,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    }),
    reviewStatusForFiles(payload, [idStr]),
    effectiveTags(payload, { relationTo: 'files', value: Number(doc.id) }),
  ])
  const relPath = String(doc.relPath ?? '')
  const ext = String(doc.ext ?? relPath.split('.').pop() ?? '').toLowerCase().replace(/^\./, '')
  const specs = extractFileSpecs(
    { ext, assetType: doc.assetType, size: doc.size },
    metaRes.docs as { analyzer: string; data?: unknown; error?: string | null }[],
  )
  const rev = reviewMap.get(idStr)
  const tags = fileTags.map((t) => cleanUntrustedText(t.name, 80))

  return {
    id: Number(doc.id),
    sourceId: String(doc.sourceId ?? ''),
    ext,
    assetType: String(doc.assetType ?? ''),
    size: Number(doc.size ?? 0),
    mtimeMs: Number(doc.mtimeMs ?? 0),
    reviewStatus: rev?.status ?? 'untracked',
    latestVersionId: rev ? Number(rev.versionId) : null,
    tags,
    specs,
    untrusted: wrapUntrusted({
      name: doc.name ?? '',
      relPath,
    }),
  }
}

export async function agentDependencyGraph(
  payload: Payload,
  fileId: number,
  direction: GraphDirection,
  maxDepth: number,
) {
  const file = await payload.findByID({
    collection: 'files',
    id: fileId,
    select: { class: true, status: true },
    depth: 0,
    disableErrors: true,
    overrideAccess: true,
  })
  if (!file || file.status !== 'present' || file.class === 'code') return null
  const graph = await loadDependencyGraph(payload, String(fileId), { direction, maxDepth })
  if (!graph) return null
  return {
    rootId: graph.rootId,
    direction: graph.direction,
    maxDepth: graph.maxDepth,
    upstreamCount: graph.upstreamCount,
    downstreamCount: graph.downstreamCount,
    missingCount: graph.missingCount,
    truncated: graph.truncated,
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      fileId: n.fileId,
      assetType: n.assetType,
      kind: n.kind,
      depth: n.depth,
      missing: n.missing,
      ambiguous: n.ambiguous,
      untrusted: wrapUntrusted({ name: n.name, relPath: n.relPath }),
    })),
    edges: graph.edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      kind: e.kind,
      kindLabel: e.kindLabel,
      ambiguous: e.ambiguous,
      untrusted: wrapUntrusted({ via: e.via }, 240),
    })),
  }
}

export async function agentListAssets(
  payload: Payload,
  opts: { projectId?: number | null; status?: string; limit: number },
) {
  const clauses: Record<string, unknown>[] = []
  if (opts.projectId) clauses.push({ project: { equals: opts.projectId } })
  if (opts.status) clauses.push({ status: { equals: opts.status } })
  const res = await payload.find({
    collection: 'assets',
    ...(clauses.length ? { where: { and: clauses } as never } : {}),
    sort: '-updatedAt',
    limit: opts.limit,
    depth: 0,
    overrideAccess: true,
  })
  return {
    total: res.totalDocs,
    items: res.docs.map((a) => ({
      id: Number(a.id),
      projectId: relId(a.project),
      assetType: String(a.assetType ?? 'other'),
      status: String(a.status ?? 'todo'),
      lastVersionNumber: Number(a.lastVersionNumber ?? 0),
      fileIds: Array.isArray(a.files) ? a.files.map(relId).filter((x): x is number => x !== null) : [],
      untrusted: wrapUntrusted({ name: a.name ?? '' }),
    })),
  }
}

export async function agentListVersions(
  payload: Payload,
  opts: { assetId?: number | null; projectId?: number | null; reviewStatus?: string; limit: number },
) {
  const clauses: Record<string, unknown>[] = []
  if (opts.assetId) {
    if (opts.projectId) {
      const asset = await payload
        .findByID({ collection: 'assets', id: opts.assetId, depth: 0, overrideAccess: true })
        .catch(() => null)
      if (!asset || relId(asset.project) !== opts.projectId) return { total: 0, items: [] }
    }
    clauses.push({ asset: { equals: opts.assetId } })
  } else if (opts.projectId) {
    const assets = await payload.find({
      collection: 'assets',
      where: { project: { equals: opts.projectId } },
      select: { name: true },
      limit: 1000,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const ids = assets.docs.map((a) => Number(a.id))
    if (ids.length === 0) return { total: 0, items: [] }
    clauses.push({ asset: { in: ids } })
  }
  if (opts.reviewStatus) clauses.push({ reviewStatus: { equals: opts.reviewStatus } })
  const res = await payload.find({
    collection: 'versions',
    ...(clauses.length ? { where: { and: clauses } as never } : {}),
    sort: '-id',
    limit: opts.limit,
    depth: 0,
    overrideAccess: true,
  })
  return {
    total: res.totalDocs,
    items: res.docs.map((v) => ({
      id: Number(v.id),
      assetId: relId(v.asset),
      number: Number(v.number ?? 0),
      reviewStatus: String(v.reviewStatus ?? 'pending'),
      step: typeof v.step === 'string' ? cleanUntrustedText(v.step, 40) : null,
      fileIds: Array.isArray(v.files) ? v.files.map(relId).filter((x): x is number => x !== null) : [],
      untrusted: wrapUntrusted({ description: v.description ?? '' }),
    })),
  }
}

export async function agentReviewSummary(payload: Payload, projectIdParam?: number | null) {
  const projectId = await resolveDefaultProjectId(payload, projectIdParam)
  if (projectId === null) return null
  const assets = await payload.find({
    collection: 'assets',
    where: { project: { equals: projectId } },
    select: { name: true },
    limit: 2000,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const assetName = new Map<number, string>()
  for (const a of assets.docs) assetName.set(Number(a.id), String(a.name ?? ''))
  const assetIds = [...assetName.keys()]
  if (assetIds.length === 0) {
    return { projectId, counts: { approved: 0, pending: 0, 'needs-changes': 0 }, queue: [] }
  }
  const versionDocs: { id: number | string; asset?: unknown; number?: unknown; reviewStatus?: unknown; description?: unknown }[] = []
  for (let i = 0; i < assetIds.length; i += 400) {
    const chunk = assetIds.slice(i, i + 400)
    const page = await payload.find({
      collection: 'versions',
      where: { asset: { in: chunk } },
      select: { asset: true, number: true, reviewStatus: true, description: true },
      sort: '-id',
      limit: 500,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    versionDocs.push(...page.docs)
  }
  versionDocs.sort((a, b) => Number(b.id) - Number(a.id))
  const versions = { docs: versionDocs.slice(0, 500) }
  const counts = { approved: 0, pending: 0, 'needs-changes': 0 }
  const queue: { id: number; assetId: number | null; number: number; reviewStatus: string; untrusted: { assetName: string; description: string } }[] = []
  for (const v of versions.docs) {
    const st = (v.reviewStatus ?? 'pending') as keyof typeof counts
    if (st in counts) counts[st]++
    if (st !== 'approved' && queue.length < 50) {
      const aid = relId(v.asset)
      queue.push({
        id: Number(v.id),
        assetId: aid,
        number: Number(v.number ?? 0),
        reviewStatus: st,
        untrusted: wrapUntrusted({
          assetName: aid !== null ? (assetName.get(aid) ?? '') : '',
          description: v.description ?? '',
        }),
      })
    }
  }
  return { projectId, counts, queue }
}

export async function agentLevelReadiness(
  payload: Payload,
  projectIdParam?: number | null,
  levelFileIdParam?: number | null,
) {
  const projectId = await resolveDefaultProjectId(payload, projectIdParam)
  if (projectId === null) return null
  const levels = await listProjectLevels(payload, projectId)
  const sanitizedLevels = levels.map((l) => ({
    id: l.id,
    ext: l.ext,
    engine: l.engine,
    label: l.label,
    untrusted: wrapUntrusted({ name: l.name, relPath: l.relPath }),
  }))
  const targetId = levelFileIdParam ?? levels[0]?.id ?? null
  if (targetId === null) {
    return { projectId, levels: sanitizedLevels, report: null }
  }
  const report = await evaluateLevelReadiness(payload, projectId, targetId)
  if (!report) {
    return { projectId, levels: sanitizedLevels, report: null }
  }
  return {
    projectId,
    levels: sanitizedLevels,
    report: {
      level: {
        id: report.level.id,
        ext: report.level.ext,
        engine: report.level.engine,
        label: report.level.label,
        untrusted: wrapUntrusted({ name: report.level.name, relPath: report.level.relPath }),
      },
      totalDependencies: report.totalDependencies,
      approved: report.approved,
      pending: report.pending,
      needsChanges: report.needsChanges,
      untracked: report.untracked,
      approvalPct: report.approvalPct,
      staleCount: report.staleCount,
      missingCount: report.missingCount,
      excludedCodeCount: report.excludedCodeCount,
      truncated: report.truncated,
      perfRollup: report.perfRollup,
      missingPaths: report.missingPaths.slice(0, 50).map((p) => cleanUntrustedText(p, 260)),
      warnings: report.warnings.slice(0, 50).map((w) => ({
        code: w.code,
        fileId: w.fileId ?? null,
        untrusted: wrapUntrusted({ message: w.message, relPath: w.relPath ?? '' }),
      })),
    },
  }
}

export async function agentListAudits(
  payload: Payload,
  projectIdParam?: number | null,
  auditId?: string | null,
) {
  const projectId = await resolveDefaultProjectId(payload, projectIdParam)
  if (projectId === null) return null
  const audits = await listAudits(payload, projectId)
  const items = audits.map((a) => ({
    id: a.id,
    title: a.title,
    cheap: a.cheap,
    afterScan: a.afterScan,
    lastRun: a.lastRun
      ? {
          id: a.lastRun.id,
          status: a.lastRun.status,
          counts: a.lastRun.counts,
          stale: a.lastRun.stale,
          truncated: a.lastRun.truncated,
          finishedAt: a.lastRun.finishedAt,
        }
      : null,
  }))
  if (!auditId) return { projectId, audits: items, findings: null }
  const match = audits.find((a) => a.id === auditId)
  if (!match || !match.lastRun || match.lastRun.status !== 'done') {
    return { projectId, audits: items, findings: [] }
  }
  const loaded = await loadRun(payload, match.lastRun.id)
  return {
    projectId,
    audits: items,
    findings: loaded.findings.slice(0, 100).map((f) => ({
      code: f.code,
      severity: f.severity,
      state: f.state,
      fileId: f.fileId ?? null,
      untrusted: wrapUntrusted({ path: f.path, message: f.message }),
    })),
  }
}

export async function agentListNotes(
  payload: Payload,
  opts: { targetType?: string | null; targetId?: number | null; limit: number },
) {
  const clauses: Record<string, unknown>[] = [{ deleted: { not_equals: true } }]
  if (opts.targetType) clauses.push({ 'target.relationTo': { equals: opts.targetType } })
  if (opts.targetId !== null && opts.targetId !== undefined) clauses.push({ 'target.value': { equals: opts.targetId } })
  const where = clauses.length === 1 ? clauses[0]! : { and: clauses }
  const res = await payload.find({
    collection: 'notes',
    where: where as never,
    sort: '-id',
    limit: opts.limit,
    depth: 0,
    overrideAccess: true,
  })
  const filtered = res.docs
  return {
    total: filtered.length,
    items: filtered.map((n) => {
      const t = n.target as { relationTo?: string; value?: unknown } | null | undefined
      return {
        id: Number(n.id),
        parentId: relId(n.parent),
        targetType: t?.relationTo ?? null,
        targetId: relId(t?.value),
        createdAt: String(n.createdAt ?? ''),
        untrusted: {
          body: extractRichTextPlain(n.body, 800),
        },
      }
    }),
  }
}
