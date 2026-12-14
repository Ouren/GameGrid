/**
 * Pure browser-safe types and Markdown Ship Report formatter for `ProjectBuildGate`.
 * Imported by Client Components (`ProjectBuildGateCard`) without pulling Payload or SQLite into browser bundles.
 */
import type { LevelEngine } from './readiness'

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
