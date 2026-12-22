/**
 * Project-wide Build Ship-Gate & Executive Release Report (Wave 4).
 *
 * Aggregates transitive readiness across every level in the project (`listProjectLevels` +
 * `evaluateLevelReadiness`), open/blocked/overdue tasks, worst-offender levels, and exports a
 * concise Markdown or JSON Ship Report without reading raw user files on disk.
 */
import type { Payload } from 'payload'

import { AUDIT_META } from '../audits/meta'
import type { AuditGateAlert, LevelShipSummary, ProjectBuildGate, ShipVerdict } from './buildGateView'
import { createLevelReadinessContext, evaluateLevelReadiness, listProjectLevels, type LevelReadinessReport } from './readiness'

type LevelOption = Awaited<ReturnType<typeof listProjectLevels>>[number]
type LevelReadinessContext = Awaited<ReturnType<typeof createLevelReadinessContext>>

export { formatBuildGateMarkdown } from './buildGateView'
export type { AuditGateAlert, LevelShipSummary, ProjectBuildGate, ShipVerdict } from './buildGateView'

const DEFAULT_MAX_LEVELS = 25
const LEVEL_EVAL_BATCH_SIZE = 4
const VERDICT_RANK: Record<ShipVerdict, number> = { blocked: 0, warn: 1, ready: 2 }

function levelVerdict(summary: {
  missingCount: number
  needsChanges: number
  staleCount: number
  budgetViolationCount: number
  pending: number
  untracked: number
}): ShipVerdict {
  if (summary.missingCount > 0 || summary.needsChanges > 0) return 'blocked'
  if (summary.staleCount > 0 || summary.budgetViolationCount > 0 || summary.pending > 0 || summary.untracked > 0) return 'warn'
  return 'ready'
}

/** Evaluates project-wide ship readiness across levels and open tasks. */
export async function evaluateProjectBuildGate(
  payload: Payload,
  projectId: number,
  opts: {
    maxLevels?: number
    todayIso?: string
    levels?: LevelOption[]
    sharedReadiness?: LevelReadinessContext
    reportsByLevelId?: Map<number, LevelReadinessReport | null>
  } = {},
): Promise<ProjectBuildGate> {
  const maxLevels = opts.maxLevels ?? DEFAULT_MAX_LEVELS
  const todayIso = opts.todayIso ?? new Date().toISOString().slice(0, 10)

  const [allLevels, openTaskDocs, auditRunDocs] = await Promise.all([
    opts.levels ? Promise.resolve(opts.levels) : listProjectLevels(payload, projectId),
    payload.find({
      collection: 'tasks',
      where: { and: [{ project: { equals: projectId } }, { status: { not_equals: 'done' } }] },
      limit: 0,
      pagination: false,
      depth: 0,
      select: { status: true, dueDate: true },
    }),
    payload.find({
      collection: 'audit-runs',
      where: { and: [{ project: { equals: String(projectId) } }, { status: { equals: 'done' } }] },
      sort: '-finishedAt',
      limit: 50,
      pagination: false,
      depth: 0,
      select: { auditId: true, counts: true, stale: true, finishedAt: true },
    }),
  ])

  const slice = allLevels.slice(0, maxLevels)
  const truncatedLevels = allLevels.length > slice.length
  const sharedReadiness = opts.sharedReadiness ?? (slice.length > 0 ? await createLevelReadinessContext(payload, projectId) : undefined)
  // Evaluate levels in bounded batches so sharedReadiness caches warm up and hit across levels.
  const reports: (LevelReadinessReport | null)[] = []
  for (let i = 0; i < slice.length; i += LEVEL_EVAL_BATCH_SIZE) {
    const batch = slice.slice(i, i + LEVEL_EVAL_BATCH_SIZE)
    const batchReports = await Promise.all(
      batch.map((lvl) => evaluateLevelReadiness(payload, projectId, lvl.id, sharedReadiness)),
    )
    for (let j = 0; j < batch.length; j++) {
      const r = batchReports[j] ?? null
      reports.push(r)
      opts.reportsByLevelId?.set(batch[j]!.id, r)
    }
  }

  const unapprovedSet = new Set<number>()
  let totalMissing = 0
  let totalStale = 0
  let totalNeedsChanges = 0
  let totalPending = 0
  let totalUntracked = 0
  let totalBudgetViolations = 0
  const levels: LevelShipSummary[] = []

  for (const r of reports) {
    if (!r) continue
    totalMissing += r.missingCount
    totalStale += r.staleCount
    totalNeedsChanges += r.needsChanges
    totalPending += r.pending
    totalUntracked += r.untracked
    totalBudgetViolations += r.perfRollup.budgetViolationCount
    for (const vid of r.unapprovedVersionIds) unapprovedSet.add(vid)
    levels.push({
      id: r.level.id,
      name: r.level.name,
      relPath: r.level.relPath,
      engine: r.level.engine,
      label: r.level.label,
      approvalPct: r.approvalPct,
      totalDependencies: r.totalDependencies,
      approved: r.approved,
      pending: r.pending,
      needsChanges: r.needsChanges,
      untracked: r.untracked,
      missingCount: r.missingCount,
      staleCount: r.staleCount,
      budgetViolationCount: r.perfRollup.budgetViolationCount,
      totalTriangles: r.perfRollup.totalTriangles,
      totalEstimatedVramBytes: r.perfRollup.totalEstimatedVramBytes,
      verdict: levelVerdict({
        missingCount: r.missingCount,
        needsChanges: r.needsChanges,
        staleCount: r.staleCount,
        budgetViolationCount: r.perfRollup.budgetViolationCount,
        pending: r.pending,
        untracked: r.untracked,
      }),
      missingPaths: r.missingPaths,
    })
  }

  levels.sort((a, b) => {
    const rank = VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict]
    if (rank !== 0) return rank
    return b.totalTriangles - a.totalTriangles || a.relPath.localeCompare(b.relPath)
  })

  const heaviestLevels = levels
    .slice()
    .sort((a, b) => b.totalTriangles + b.totalEstimatedVramBytes / 1000 - (a.totalTriangles + a.totalEstimatedVramBytes / 1000))
    .slice(0, 5)

  let openTasks = 0
  let blockedTasks = 0
  let overdueTasks = 0
  for (const t of openTaskDocs.docs) {
    openTasks++
    if (t.status === 'blocked') blockedTasks++
    if (typeof t.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(t.dueDate) && t.dueDate.slice(0, 10) < todayIso) {
      overdueTasks++
    }
  }

  const verdict: ShipVerdict =
    totalMissing > 0 || totalNeedsChanges > 0 || blockedTasks > 0 || overdueTasks > 0
      ? 'blocked'
      : totalStale > 0 || totalBudgetViolations > 0 || totalPending > 0 || totalUntracked > 0
        ? 'warn'
        : 'ready'

  const titleByAuditId = new Map(AUDIT_META.map((a) => [a.id, a.title]))
  const latestAuditAlerts: AuditGateAlert[] = []
  const seenAudits = new Set<string>()
  for (const run of auditRunDocs.docs) {
    const auditId = String(run.auditId ?? '')
    if (!auditId || seenAudits.has(auditId)) continue
    seenAudits.add(auditId)
    const c = (run.counts && typeof run.counts === 'object' && !Array.isArray(run.counts) ? run.counts : {}) as Record<string, unknown>
    const errors = typeof c.error === 'number' && Number.isFinite(c.error) ? c.error : 0
    const warnings = typeof c.warning === 'number' && Number.isFinite(c.warning) ? c.warning : 0
    if (errors <= 0 && warnings <= 0) continue
    latestAuditAlerts.push({
      auditId,
      title: titleByAuditId.get(auditId) ?? auditId,
      errors,
      warnings,
      stale: run.stale === true,
      finishedAt: typeof run.finishedAt === 'string' ? run.finishedAt : null,
    })
  }
  latestAuditAlerts.sort((a, b) => b.errors - a.errors || b.warnings - a.warnings || a.title.localeCompare(b.title))

  return {
    projectId,
    evaluatedLevels: levels.length,
    totalLevels: allLevels.length,
    truncatedLevels,
    verdict,
    totalMissing,
    totalStale,
    totalNeedsChanges,
    totalPending,
    totalUntracked,
    totalBudgetViolations,
    openTasks,
    blockedTasks,
    overdueTasks,
    allUnapprovedVersionIds: [...unapprovedSet],
    levels,
    heaviestLevels,
    latestAuditAlerts,
  }
}
