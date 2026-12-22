/**
 * A run as Markdown or CSV, for sharing outside the app. The server writes no file. Paths stay
 * relative to their folder source; full paths appear only when asked for.
 */
import type { Payload } from 'payload'

import { escapeMarkdown } from '../model/export'
import { loadRun } from './list'
import { findAudit } from './registry'
import { sourcesFor } from './run'
import type { AuditSource, RunFinding } from './types'

/**
 * A spreadsheet runs a cell that starts with = + - or @ as a formula (a tab or return in front
 * does not stop it), and file names are untrusted. Such a cell gets a leading apostrophe.
 */
export function csvCell(value: unknown): string {
  let s = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

function pathText(f: RunFinding, sources: Map<string, AuditSource>, absolute: boolean): string {
  const root = absolute ? sources.get(f.sourceId ?? '')?.rootPath : ''
  if (!root) return f.path
  const base = root.replace(/[\\/]+$/, '')
  if (f.path === '.') return base || root
  const sep = root.includes('\\') ? '\\' : '/'
  return `${base}${sep}${f.path.split('/').join(sep)}`
}

export interface ExportedRun {
  filename: string
  contentType: string
  body: string
}

export async function exportRun(payload: Payload, runId: string | number, format: 'md' | 'csv', absolute = false): Promise<ExportedRun> {
  const { run, project, findings, fixed, waived } = await loadRun(payload, runId)
  const sources = new Map((await sourcesFor(payload, project)).map((s) => [s.id, s]))
  const sourceName = (f: RunFinding) => sources.get(f.sourceId ?? '')?.name ?? ''
  const filename = `audit-${run.auditId}-${run.id}.${format}`

  if (format === 'csv') {
    const header = ['state', 'severity', 'code', 'source', 'path', 'message', 'suggestion']
    const rows = [...findings, ...fixed].map((f) => [f.state, f.severity, f.code, sourceName(f), pathText(f, sources, absolute), f.message, f.suggestion ?? ''])
    return { filename, contentType: 'text/csv; charset=utf-8', body: [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n' }
  }

  const audit = findAudit(run.auditId)
  const lines = [
    `# Audit: ${audit?.title ?? run.auditId}`,
    '',
    audit ? audit.question : '',
    '',
    `Run ${run.id}, ${run.startedAt.slice(0, 16).replace('T', ' ')} UTC, ${run.status}.`,
    `${run.counts.error} errors, ${run.counts.warning} warnings, ${run.counts.info} notes.${waived ? ` ${waived} accepted findings are left out.` : ''}`,
    ...(run.truncated ? ['', 'This run found more than is listed here: only the first 10,000 findings were kept.'] : []),
  ]
  const table = (title: string, list: RunFinding[]) => {
    if (!list.length) return
    lines.push('', `## ${title}`, '', '| Severity | File | Problem | Suggestion | State |', '| --- | --- | --- | --- | --- |')
    for (const f of list) {
      const name = sources.size > 1 && sourceName(f) ? `${sourceName(f)}: ` : ''
      lines.push(`| ${f.severity} | ${escapeMarkdown(name + pathText(f, sources, absolute))} | ${escapeMarkdown(f.message)} | ${escapeMarkdown(f.suggestion ?? '')} | ${f.state} |`)
    }
  }
  table('Findings', findings)
  table('Fixed since the run before', fixed)
  if (!findings.length && !fixed.length) lines.push('', 'Nothing was found.')
  return { filename, contentType: 'text/markdown; charset=utf-8', body: `${lines.join('\n')}\n` }
}
