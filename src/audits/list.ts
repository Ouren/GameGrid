/**
 * Lightweight audit list reader for Overview SSR and `/runtime/audits` (imports no audit runners,
 * `naming/`, `node-ignore`, or `drizzle-orm`).
 */
import type { Payload } from 'payload'

import { pause } from '../lib/pagedRows'
import { afterScanIdsFromMeta, AuditError, AuditProjectNotFoundError, AUDIT_META, liveAuditRuns, RUN_META, startingAudits } from './meta'
import type { AuditListEntry, Counts, FindingState, RunFinding, RunPage, RunStatus, RunSummary } from './types'

export const PAGE_SIZE = 200

export interface RunFilter {
  /** 'new', 'still' or 'fixed'. Without it: everything the run found (not the fixed ones). */
  state?: FindingState
  severity?: string
  code?: string
}

export interface RunDoc {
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

export type StoredFinding = RunFinding & { fp?: string }

const zeroCounts = (): Counts => ({ error: 0, warning: 0, info: 0 })

export const isFindingWaived = (waivers: Map<string, string>, f: StoredFinding): boolean =>
  f.fileId !== undefined && f.fp !== undefined && waivers.get(`${f.code}\0${f.fileId}`) === f.fp

export function summarizeRun(doc: RunDoc, findings: StoredFinding[], waivers: Map<string, string>): { run: RunSummary; shown: StoredFinding[]; waived: number } {
  const counts = { ...zeroCounts(), ...(doc.counts as Partial<Counts> | null) }
  const shown: StoredFinding[] = []
  let waived = 0
  for (const f of findings) {
    if (!isFindingWaived(waivers, f)) shown.push(f)
    else {
      waived++
      counts[f.severity]--
    }
  }
  const unfinished = doc.status === 'queued' || doc.status === 'running'
  const orphaned = unfinished && !liveAuditRuns().has(Number(doc.id)) && !startingAudits().has(doc.auditId)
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

type DbClient = {
  execute?: (q: { sql: string; args: unknown[] }) => Promise<{ rows?: Record<string, unknown>[] }>
}

type StoredListKind = 'findings' | 'fixed' | 'keys'

/** Reads a chunked list for an audit run with cooperative yielding and legacy-column fallback. */
export async function readStoredList<T>(payload: Payload, runId: number, kind: StoredListKind): Promise<T[]> {
  const client = (payload.db as unknown as { client?: DbClient }).client
  if (client?.execute && Number.isSafeInteger(runId)) {
    const chunkRes = await client.execute({
      sql: 'SELECT id, items FROM audit_run_chunks WHERE run_id = ? AND kind = ? ORDER BY seq',
      args: [runId, kind],
    })
    const rows = chunkRes.rows ?? []
    const out: T[] = []
    if (rows.length > 0) {
      for (const r of rows) {
        await pause()
        if (typeof r.items === 'string' && r.items) {
          for (const item of JSON.parse(r.items) as T[]) out.push(item)
        }
      }
      return out
    }
    await pause()
    const legacyRes = await client.execute({
      sql: `SELECT ${kind} AS value FROM audit_runs WHERE id = ?`,
      args: [runId],
    })
    const raw = legacyRes.rows?.[0]?.value
    if (typeof raw === 'string' && raw) {
      for (const item of (JSON.parse(raw) as T[] | null) ?? []) out.push(item)
    }
    return out
  }
  // Fallback for fake/mock Payloads without direct libSQL client access.
  if (typeof payload.find === 'function') {
    const chunks = await payload
      .find({
        collection: 'audit-run-chunks',
        where: { and: [{ runId: { equals: runId } }, { kind: { equals: kind } }] },
        sort: 'seq',
        limit: 0,
        pagination: false,
        depth: 0,
      })
      .catch(() => null)
    if (chunks?.docs?.length) {
      const out: T[] = []
      for (const doc of chunks.docs) {
        const items = (doc as { items?: unknown }).items
        const list = typeof items === 'string' ? JSON.parse(items) : items
        if (Array.isArray(list)) for (const item of list as T[]) out.push(item)
      }
      return out
    }
    const row = (await payload.find({ collection: 'audit-runs', where: { id: { equals: runId } }, limit: 1, depth: 0 }).catch(() => null))?.docs[0]
    const raw = row ? (row as unknown as Record<string, unknown>)[kind] : undefined
    if (typeof raw === 'string' && raw) return (JSON.parse(raw) as T[] | null) ?? []
    if (Array.isArray(raw)) return raw as T[]
  }
  return []
}

async function readFindingsForSummary(payload: Payload, runId: number): Promise<StoredFinding[]> {
  return readStoredList<StoredFinding>(payload, runId, 'findings')
}

async function waiversMapForAudit(payload: Payload, auditId: string): Promise<Map<string, string>> {
  const res = await payload.find({
    collection: 'audit-waivers',
    where: { auditId: { equals: auditId } },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  return new Map(res.docs.map((w) => [`${w.code}\0${w.fileId}`, w.checksum]))
}

/** One run with its findings after waivers, filtered. Lightweight: imports no audit runners or `naming/`. */
export async function loadRun(payload: Payload, runId: string | number, filter: RunFilter = {}) {
  if (!/^\d{1,15}$/.test(String(runId))) throw new AuditError('no such run', 404)
  const doc = (await payload.find({ collection: 'audit-runs', where: { id: { equals: Number(runId) } }, select: RUN_META, limit: 1, depth: 0 })).docs[0]
  if (!doc) throw new AuditError('no such run', 404)
  const waivers = await waiversMapForAudit(payload, doc.auditId)
  const { run, shown, waived } = summarizeRun(doc as unknown as RunDoc, await readStoredList<StoredFinding>(payload, Number(doc.id), 'findings'), waivers)
  const fixed = (await readStoredList<StoredFinding>(payload, Number(doc.id), 'fixed')).filter((f) => !isFindingWaived(waivers, f))
  const pool = filter.state === 'fixed' ? fixed : shown
  const findings = pool
    .filter(
      (f) =>
        (!filter.state || filter.state === 'fixed' || f.state === filter.state) &&
        (!filter.severity || f.severity === filter.severity) &&
        (!filter.code || f.code === filter.code),
    )
    .map(({ fp: _fp, ...f }) => f)
  return { run, project: Number(doc.project), findings, fixed: fixed.map(({ fp: _fp, ...f }) => f), waived }
}

/** One paginated slice of a stored audit run after waivers. */
export async function runPage(payload: Payload, runId: string | number, filter: RunFilter, cursor = 0): Promise<RunPage> {
  const { run, findings, waived } = await loadRun(payload, runId, filter)
  const next = cursor + PAGE_SIZE
  return { run, findings: findings.slice(cursor, next), nextCursor: next < findings.length ? String(next) : null, waived }
}

export async function listAudits(payload: Payload, projectId: string | number): Promise<AuditListEntry[]> {
  if (!/^\d{1,15}$/.test(String(projectId))) throw new AuditProjectNotFoundError()
  const project = await payload.findByID({ collection: 'projects', id: Number(projectId), depth: 0, disableErrors: true })
  if (!project) throw new AuditProjectNotFoundError()
  const on = afterScanIdsFromMeta(project.settings)
  const auditIds = AUDIT_META.map((a) => a.id)

  const [runsRes, waiversRes] = await Promise.all([
    payload.find({
      collection: 'audit-runs',
      where: { and: [{ project: { equals: String(project.id) } }, { auditId: { in: auditIds } }] },
      select: RUN_META,
      sort: '-id',
      limit: 0,
      pagination: false,
      depth: 0,
    }),
    payload.find({
      collection: 'audit-waivers',
      where: { auditId: { in: auditIds } },
      limit: 0,
      pagination: false,
      depth: 0,
    }),
  ])

  const latestByAudit = new Map<string, (typeof runsRes.docs)[number]>()
  for (const doc of runsRes.docs) {
    const aid = String(doc.auditId)
    if (!latestByAudit.has(aid)) latestByAudit.set(aid, doc)
  }

  const waiversByAudit = new Map<string, Map<string, string>>()
  for (const w of waiversRes.docs) {
    const aid = String(w.auditId)
    let m = waiversByAudit.get(aid)
    if (!m) {
      m = new Map()
      waiversByAudit.set(aid, m)
    }
    m.set(`${w.code}\0${w.fileId}`, w.checksum)
  }

  return Promise.all(
    AUDIT_META.map(async (audit) => {
      const doc = latestByAudit.get(audit.id)
      let lastRun: RunSummary | null = null
      if (doc) {
        const waivers = waiversByAudit.get(audit.id) ?? new Map<string, string>()
        const findings = waivers.size ? await readFindingsForSummary(payload, Number(doc.id)) : []
        lastRun = summarizeRun(doc as unknown as RunDoc, findings, waivers).run
      }
      return { id: audit.id, title: audit.title, question: audit.question, cheap: audit.cheap, afterScan: on.includes(audit.id), lastRun }
    }),
  )
}
