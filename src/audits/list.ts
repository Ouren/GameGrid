/**
 * Lightweight audit list reader for Overview SSR and `/runtime/audits` (imports no audit runners,
 * `naming/`, `node-ignore`, or `drizzle-orm`).
 */
import type { Payload } from 'payload'

import { afterScanIdsFromMeta, AuditProjectNotFoundError, AUDIT_META, liveAuditRuns, RUN_META, startingAudits } from './meta'
import type { AuditListEntry, Counts, RunFinding, RunStatus, RunSummary } from './types'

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

async function readFindingsForSummary(payload: Payload, runId: number): Promise<StoredFinding[]> {
  const client = (payload.db as unknown as { client?: DbClient }).client
  if (!client?.execute || !Number.isSafeInteger(runId)) return []
  const chunkRes = await client.execute({
    sql: "SELECT items FROM audit_run_chunks WHERE run_id = ? AND kind = 'findings' ORDER BY seq",
    args: [runId],
  })
  const rows = chunkRes.rows ?? []
  const out: StoredFinding[] = []
  if (rows.length > 0) {
    for (const r of rows) {
      if (typeof r.items === 'string' && r.items) {
        for (const item of JSON.parse(r.items) as StoredFinding[]) out.push(item)
      }
    }
    return out
  }
  const legacyRes = await client.execute({
    sql: 'SELECT findings AS value FROM audit_runs WHERE id = ?',
    args: [runId],
  })
  const raw = legacyRes.rows?.[0]?.value
  if (typeof raw === 'string' && raw) {
    for (const item of (JSON.parse(raw) as StoredFinding[] | null) ?? []) out.push(item)
  }
  return out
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
