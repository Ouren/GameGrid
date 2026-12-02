/**
 * Runs audits as background jobs and reads their results (docs/contracts/naming-and-audits.md §6).
 * A finding is the same one from run to run when its audit, code, source and path match.
 */
import { sql } from '@payloadcms/db-sqlite'
import { createHash } from 'node:crypto'
import type { Payload } from 'payload'

import { getJobQueue } from '../jobs'
import { createEngineClassifier } from '../lib/engineFiles'
import { pagedRows, pause } from '../lib/pagedRows'
import { engineHiddenIds } from '../model/engineFiles'
import { mappingsSchema } from '../model/folderSources'
import { findProject, projectSources } from '../naming/active'
import { debugLog } from '../runtime/logs'
import { currentOs } from '../storage'
import { AUDITS, findAudit } from './registry'
import { deleteRuns, readRunList, RUN_META, saveResult, setRunsStale } from './store'
import type { AuditContext, AuditFile, AuditListEntry, AuditSource, Counts, Finding, FindingState, RunFinding, RunPage, RunStatus, RunSummary } from './types'
import { fingerprint, waiversFor } from './waivers'

export const MAX_FINDINGS = 10_000
export const PAGE_SIZE = 200
/** Older runs of one audit in one project are deleted: after-scan runs would pile up for ever. */
export const KEEP_RUNS = 20

export class AuditError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'AuditError'
  }
}

/** A stored finding also remembers what its file looked like, for waivers. Never sent out. */
type Stored = RunFinding & { fp?: string }

export const findingKey = (auditId: string, f: Pick<Finding, 'code' | 'sourceId' | 'path'>): string =>
  createHash('sha1').update(`${auditId}\0${f.code}\0${f.sourceId ?? ''}\0${f.path}`).digest('base64')

const zero = (): Counts => ({ error: 0, warning: 0, info: 0 })
const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const

/** Runs this process is working on. A run marked unfinished that is not here died with an earlier one. */
const G = globalThis as unknown as { __ggAuditRuns?: Map<number, Promise<void>>; __ggAuditStarting?: Map<string, number> }
const live = () => (G.__ggAuditRuns ??= new Map())
/** How many runs of each audit are being created right now. */
const starting = () => (G.__ggAuditStarting ??= new Map())

export async function sourcesFor(payload: Payload, projectId: number): Promise<AuditSource[]> {
  return (await projectSources(payload, projectId)).map((s) => {
    const mappings = mappingsSchema.safeParse(s.mappings)
    return { id: String(s.id), name: s.name, rootPath: (mappings.success && mappings.data[currentOs()]) || '' }
  })
}

type LoadedFile = AuditFile & { fp: string }

async function loadFiles(payload: Payload, sourceIds: string[], signal: AbortSignal): Promise<LoadedFile[]> {
  if (!sourceIds.length) return []
  type Row = { id: number; source_id: string; rel_path: string; class: string; size: number; mtime_ms: number; checksum: string | null }
  const wanted = sql.join(sourceIds.map((s) => sql`${s}`), sql`, `)
  const pages = pagedRows<Row>(
    payload,
    (after, limit) =>
      sql`SELECT id, source_id, rel_path, class, size, mtime_ms, checksum FROM files WHERE id > ${after} AND +source_id IN (${wanted}) AND +status = 'present' ORDER BY id LIMIT ${limit}`,
    signal,
  )
  const out: LoadedFile[] = []
  for await (const rows of pages) {
    for (const r of rows) {
      out.push({
        id: r.id,
        sourceId: r.source_id,
        relPath: r.rel_path,
        class: r.class,
        size: r.size,
        mtimeMs: r.mtime_ms,
        checksum: r.checksum,
        fp: fingerprint({ checksum: r.checksum, size: r.size, mtimeMs: r.mtime_ms }),
      })
    }
  }
  await pause()
  // Files an engine writes by itself (.import, .uid, Unity .meta ...) are not content to audit; they stay
  // indexed. A file with a task, asset, version or manual tag on it is kept (src/model/engineFiles.ts).
  const hidden = await engineHiddenIds(payload, out, { classifier: createEngineClassifier(out) })
  const audited = hidden.size ? out.filter((f) => !hidden.has(String(f.id))) : out
  // Audits report in path order.
  return audited.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : a.id - b.id))
}

async function execute(payload: Payload, runId: number, auditId: string, projectId: number, params: unknown, signal: AbortSignal): Promise<void> {
  const startedAt = Date.now()
  signal.throwIfAborted()
  await payload.update({ collection: 'audit-runs', id: runId, data: { status: 'running' }, depth: 0 })
  const audit = findAudit(auditId)!
  const project = await findProject(payload, projectId)
  const sources = await sourcesFor(payload, projectId)
  let loaded: Promise<LoadedFile[]> | undefined
  const files = () => (loaded ??= loadFiles(payload, sources.map((s) => s.id), signal))
  const ctx = {
    payload,
    projectId,
    settings: (project.settings as Record<string, unknown> | null) ?? {},
    sources,
    files,
    params,
    signal,
  } as unknown as AuditContext<never>

  const previous = (
    await payload.find({
      collection: 'audit-runs',
      where: { and: [{ project: { equals: String(projectId) } }, { auditId: { equals: auditId } }, { status: { equals: 'done' } }, { id: { less_than: runId } }] },
      select: { status: true },
      sort: '-id',
      limit: 1,
      depth: 0,
    })
  ).docs[0]
  const before = new Set(previous ? await readRunList<string>(payload, Number(previous.id), 'keys') : [])

  const counts = zero()
  const keys: string[] = []
  const all: Stored[] = []
  for await (const found of audit.run(ctx)) {
    // Findings arrive without ever letting a request in: a for-await over them only yields to promises.
    if (all.length % 1000 === 999) await pause()
    signal.throwIfAborted()
    const key = findingKey(auditId, found)
    keys.push(key)
    counts[found.severity]++
    all.push({ ...found, state: before.has(key) ? 'still' : 'new' })
  }
  await pause()
  // The worst first, so that what a capped run drops is the least important. The sort is stable.
  all.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
  const kept = all.slice(0, MAX_FINDINGS)
  const prints = new Map((loaded ? await loaded : []).map((f) => [f.id, f.fp]))
  for (const f of kept) if (f.fileId !== undefined) f.fp = prints.get(f.fileId)

  const earlier = previous ? await readRunList<Stored>(payload, Number(previous.id), 'findings') : []
  const current = new Set(keys)
  const fixed: Stored[] = earlier
    .filter((f) => !current.has(findingKey(auditId, f)))
    .slice(0, MAX_FINDINGS)
    .map((f) => ({ ...f, state: 'fixed' as FindingState }))

  signal.throwIfAborted()
  await saveResult(payload, runId, { counts, findings: kept, fixed, keys, truncated: all.length > kept.length })
  debugLog('audits', `${auditId} for project ${projectId}: ${all.length} findings in ${Date.now() - startedAt} ms`)
  await prune(payload, auditId, projectId)
}

async function prune(payload: Payload, auditId: string, projectId: number): Promise<void> {
  const runs = await payload.find({
    collection: 'audit-runs',
    where: { and: [{ project: { equals: String(projectId) } }, { auditId: { equals: auditId } }, { status: { not_in: ['queued', 'running'] } }] },
    select: { status: true },
    sort: '-id',
    limit: 0,
    pagination: false,
    depth: 0,
  })
  await deleteRuns(payload, runs.docs.slice(KEEP_RUNS).map((r) => Number(r.id)))
}

export interface StartedRun {
  runId: number
  /** Settles when the run has finished, however it ended. */
  done: Promise<void>
}

/** Queues a run. While one with the same settings is still waiting to start, that one is returned. */
export async function startAudit(payload: Payload, auditId: string, projectId: string | number, params?: unknown): Promise<StartedRun> {
  const audit = findAudit(auditId)
  if (!audit) throw new AuditError('unknown audit', 404)
  const project = await findProject(payload, projectId)
  const parsed = audit.params.safeParse(params ?? {})
  if (!parsed.success) throw new AuditError(`invalid settings for this audit: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`.slice(0, 300))
  const id = Number(project.id)

  const waiting = await payload.find({
    collection: 'audit-runs',
    where: { and: [{ project: { equals: String(id) } }, { auditId: { equals: auditId } }, { status: { equals: 'queued' } }] },
    select: { params: true },
    sort: '-id',
    limit: 1,
    depth: 0,
  })
  const same = waiting.docs[0]
  if (same && live().has(Number(same.id)) && JSON.stringify(same.params) === JSON.stringify(parsed.data)) {
    return { runId: Number(same.id), done: live().get(Number(same.id))! }
  }

  // The new row can be read as soon as it is committed, which may be before create() resolves and
  // the run is in live(). Until then, say that a run of this audit is being started.
  const pending = starting()
  pending.set(auditId, (pending.get(auditId) ?? 0) + 1)
  const started = () => {
    const left = pending.get(auditId)! - 1
    if (left) pending.set(auditId, left)
    else pending.delete(auditId)
  }
  const doc = await payload
    .create({
      collection: 'audit-runs',
      data: { auditId, project: String(id), params: parsed.data as Record<string, unknown>, startedAt: new Date().toISOString(), status: 'queued', counts: zero() },
      depth: 0,
    })
    .catch((e: unknown) => {
      started()
      throw e
    })
  const runId = Number(doc.id)
  const handle = getJobQueue().enqueue('audit', { key: `run:${runId}`, priority: 2 }, ({ signal }) => execute(payload, runId, auditId, id, parsed.data, signal))
  const done = handle.promise
    .catch(async (e: unknown) => {
      const cancelled = e instanceof Error && (e.name === 'JobCancelledError' || e.name === 'AbortError')
      if (!cancelled) console.error(`[audits] ${auditId} failed:`, e instanceof Error ? e.name : 'unknown error')
      await payload.update({
        collection: 'audit-runs',
        id: runId,
        data: { status: cancelled ? 'cancelled' : 'failed', finishedAt: new Date().toISOString(), ...(cancelled ? {} : { error: 'the audit could not finish' }) },
        depth: 0,
      })
    })
    .catch(() => undefined) // shutting down: nothing left to write to
    .then(() => void live().delete(runId))
  live().set(runId, done)
  started()
  return { runId, done }
}

type RunDoc = {
  id: number | string
  auditId: string
  status: string
  startedAt: string
  finishedAt?: string | null
  counts?: unknown
  truncated?: boolean | null
  stale?: boolean | null
  error?: string | null
}

const isWaived = (waivers: Map<string, string>, f: Stored) => f.fileId !== undefined && f.fp !== undefined && waivers.get(`${f.code}\0${f.fileId}`) === f.fp

function summarize(doc: RunDoc, findings: Stored[], waivers: Map<string, string>): { run: RunSummary; shown: Stored[]; waived: number } {
  const counts = { ...zero(), ...(doc.counts as Partial<Counts> | null) }
  const shown: Stored[] = []
  let waived = 0
  for (const f of findings) {
    if (!isWaived(waivers, f)) shown.push(f)
    else {
      waived++
      counts[f.severity]--
    }
  }
  const unfinished = doc.status === 'queued' || doc.status === 'running'
  const orphaned = unfinished && !live().has(Number(doc.id)) && !starting().has(doc.auditId)
  const run: RunSummary = {
    id: Number(doc.id),
    auditId: doc.auditId,
    status: (orphaned ? 'failed' : doc.status) as RunStatus,
    startedAt: doc.startedAt,
    finishedAt: doc.finishedAt ?? null,
    counts,
    truncated: !!doc.truncated,
    stale: !!doc.stale,
    error: orphaned ? 'GameGrid stopped before the audit finished' : (doc.error ?? null),
  }
  return { run, shown, waived }
}

export interface RunFilter {
  /** 'new', 'still' or 'fixed'. Without it: everything the run found (not the fixed ones). */
  state?: FindingState
  severity?: string
  code?: string
}

/** One run with its findings after waivers, filtered. Used by the page route and the exports. */
export async function loadRun(payload: Payload, runId: string | number, filter: RunFilter = {}) {
  if (!/^\d{1,15}$/.test(String(runId))) throw new AuditError('no such run', 404)
  const doc = (await payload.find({ collection: 'audit-runs', where: { id: { equals: Number(runId) } }, select: RUN_META, limit: 1, depth: 0 })).docs[0]
  if (!doc) throw new AuditError('no such run', 404)
  const waivers = await waiversFor(payload, doc.auditId)
  const { run, shown, waived } = summarize(doc as unknown as RunDoc, await readRunList<Stored>(payload, Number(doc.id), 'findings'), waivers)
  const fixed = (await readRunList<Stored>(payload, Number(doc.id), 'fixed')).filter((f) => !isWaived(waivers, f))
  const pool = filter.state === 'fixed' ? fixed : shown
  const findings: RunFinding[] = pool
    .filter(
      (f) =>
        (!filter.state || filter.state === 'fixed' || f.state === filter.state) &&
        (!filter.severity || f.severity === filter.severity) &&
        (!filter.code || f.code === filter.code),
    )
    .map(({ fp: _fp, ...f }) => f)
  return { run, project: Number(doc.project), findings, fixed: fixed.map(({ fp: _fp, ...f }) => f as RunFinding), waived }
}

export async function runPage(payload: Payload, runId: string | number, filter: RunFilter, cursor = 0): Promise<RunPage> {
  const { run, findings, waived } = await loadRun(payload, runId, filter)
  const next = cursor + PAGE_SIZE
  return { run, findings: findings.slice(cursor, next), nextCursor: next < findings.length ? String(next) : null, waived }
}

export const afterScanIds = (settings: unknown): string[] => {
  const list = (settings as { audits?: { afterScan?: unknown } } | null | undefined)?.audits?.afterScan
  return Array.isArray(list) ? AUDITS.filter((a) => a.cheap && list.includes(a.id)).map((a) => a.id) : []
}

export async function listAudits(payload: Payload, projectId: string | number): Promise<AuditListEntry[]> {
  const project = await findProject(payload, projectId)
  const on = afterScanIds(project.settings)
  const out: AuditListEntry[] = []
  for (const audit of AUDITS) {
    const doc = (
      await payload.find({
        collection: 'audit-runs',
        where: { and: [{ project: { equals: String(project.id) } }, { auditId: { equals: audit.id } }] },
        select: RUN_META,
        sort: '-id',
        limit: 1,
        depth: 0,
      })
    ).docs[0]
    let lastRun: RunSummary | null = null
    if (doc) {
      const waivers = await waiversFor(payload, audit.id)
      const findings = waivers.size ? await readRunList<Stored>(payload, Number(doc.id), 'findings') : []
      lastRun = summarize(doc as unknown as RunDoc, findings, waivers).run
    }
    out.push({ id: audit.id, title: audit.title, question: audit.question, cheap: audit.cheap, afterScan: on.includes(audit.id), lastRun })
  }
  return out
}

/**
 * Marks every run that has started as out of date. One still waiting to start is left alone: it
 * will read the folders as they are by then.
 */
export async function markRunsStale(payload: Payload, projectId: string | number): Promise<void> {
  await setRunsStale(payload, String(projectId))
}

/** After a scan that changed something: the cheap audits the project asked for. */
export async function runAfterScan(payload: Payload, sourceId: string): Promise<StartedRun[]> {
  if (!/^\d{1,15}$/.test(sourceId)) return []
  const source = await payload.findByID({ collection: 'folder-sources', id: Number(sourceId), depth: 0, disableErrors: true })
  if (!source?.project) return []
  return startAfterScanAudits(payload, typeof source.project === 'object' ? source.project.id : source.project)
}

export async function startAfterScanAudits(payload: Payload, projectId: string | number): Promise<StartedRun[]> {
  const project = await findProject(payload, projectId)
  const out: StartedRun[] = []
  for (const id of afterScanIds(project.settings)) out.push(await startAudit(payload, id, project.id))
  return out
}
