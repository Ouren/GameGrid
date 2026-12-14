/**
 * Project-wide Build Ship-Gate & Executive Release Report (Wave 4).
 *
 * Aggregates transitive readiness across every level in the project (`listProjectLevels` +
 * `evaluateLevelReadiness`), open/blocked/overdue tasks, worst-offender levels, and exports a
 * concise Markdown or JSON Ship Report without reading raw user files on disk.
 */
import type { Payload } from 'payload'

import { AUDIT_META } from '../audits/meta'
import { evaluateLevelReadiness, listProjectLevels, type LevelEngine } from './readiness'

export type ShipVerdict = 'ready' | 'warn' | 'blocked'

export interface AuditGateAlert {
  auditId: string
  title: string
  errors: number
  warnings: number
  stale: boolean
  finishedAt: string | null
}

export interface LevelShipSummary {
  id: number
  name: string
  relPath: string
  engine: LevelEngine
  label: string
  approvalPct: number
  totalDependencies: number
  approved: number
  pending: number
  needsChanges: number
  untracked: number
  missingCount: number
  staleCount: number
  budgetViolationCount: number
  totalTriangles: number
  totalEstimatedVramBytes: number
  verdict: ShipVerdict
  missingPaths: string[]
}

export interface ProjectBuildGate {
  projectId: number
  evaluatedLevels: number
  totalLevels: number
  truncatedLevels: boolean
  verdict: ShipVerdict
  totalMissing: number
  totalStale: number
  totalNeedsChanges: number
  totalPending: number
  totalUntracked: number
  totalBudgetViolations: number
  openTasks: number
  blockedTasks: number
  overdueTasks: number
  allUnapprovedVersionIds: number[]
  levels: LevelShipSummary[]
  heaviestLevels: LevelShipSummary[]
  latestAuditAlerts: AuditGateAlert[]
}

const DEFAULT_MAX_LEVELS = 25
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
  opts: { maxLevels?: number; todayIso?: string } = {},
): Promise<ProjectBuildGate> {
  const maxLevels = opts.maxLevels ?? DEFAULT_MAX_LEVELS
  const todayIso = opts.todayIso ?? new Date().toISOString().slice(0, 10)

  const [allLevels, openTaskDocs, auditRunDocs] = await Promise.all([
    listProjectLevels(payload, projectId),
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
  const reports = await Promise.all(slice.map((lvl) => evaluateLevelReadiness(payload, projectId, lvl.id)))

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

const VERDICT_TEXT: Record<ShipVerdict, string> = {
  ready: 'READY TO SHIP',
  warn: 'WARNINGS',
  blocked: 'BLOCKED',
}

function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

/** Formats a `ProjectBuildGate` summary into a readable Markdown ship report. */
export function formatBuildGateMarkdown(gate: ProjectBuildGate, projectName: string): string {
  const lines: string[] = [
    `# Ship Gate Report — ${projectName}`,
    '',
    `**Verdict:** ${VERDICT_TEXT[gate.verdict]}`,
    `**Levels evaluated:** ${gate.evaluatedLevels} of ${gate.totalLevels}${gate.truncatedLevels ? ' (truncated)' : ''}`,
    '',
    '## Summary',
    '',
    '| Metric | Count |',
    '| --- | ---: |',
    `| Missing references | ${gate.totalMissing} |`,
    `| Needs changes | ${gate.totalNeedsChanges} |`,
    `| Stale exports | ${gate.totalStale} |`,
    `| Budget violations | ${gate.totalBudgetViolations} |`,
    `| Pending approval | ${gate.totalPending} |`,
    `| Untracked dependencies | ${gate.totalUntracked} |`,
    `| Open tasks | ${gate.openTasks} |`,
    `| Blocked tasks | ${gate.blockedTasks} |`,
    `| Overdue tasks | ${gate.overdueTasks} |`,
    '',
  ]

  if (gate.levels.length > 0) {
    lines.push('## Levels', '', '| Level | Engine | Status | Approval | Missing | Stale | Budgets | Triangles | VRAM |')
    lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |')
    for (const l of gate.levels) {
      lines.push(
        `| ${l.relPath} | ${l.label} | ${VERDICT_TEXT[l.verdict]} | ${l.approvalPct}% (${l.approved}/${l.totalDependencies}) | ${l.missingCount} | ${l.staleCount} | ${l.budgetViolationCount} | ${l.totalTriangles.toLocaleString('en-US')} | ${mb(l.totalEstimatedVramBytes)} |`,
      )
    }
    lines.push('')
  }

  const missingEntries = gate.levels.flatMap((l) => l.missingPaths.map((p) => `- \`${l.relPath}\` -> \`${p}\``))
  if (missingEntries.length > 0) {
    lines.push('## Missing References', '', ...missingEntries, '')
  }

  if (gate.heaviestLevels.length > 0) {
    lines.push('## Heaviest Levels by Geometry & VRAM', '')
    for (const l of gate.heaviestLevels) {
      lines.push(`- **${l.relPath}** — ${l.totalTriangles.toLocaleString('en-US')} tris, ${mb(l.totalEstimatedVramBytes)} est. VRAM`)
    }
    lines.push('')
  }

  if (gate.latestAuditAlerts.length > 0) {
    lines.push('## Latest Audit Findings', '', '| Audit | Errors | Warnings | State |', '| --- | ---: | ---: | --- |')
    for (const a of gate.latestAuditAlerts) {
      lines.push(`| ${a.title} | ${a.errors} | ${a.warnings} | ${a.stale ? 'Stale' : 'Current'} |`)
    }
    lines.push('')
  }

  return lines.join('\n')
}
