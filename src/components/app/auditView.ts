/** Pure helpers of the Audits page (naming contract §6). A plain module. Types only from the audit framework. */
import type { RunFinding, RunSummary } from '@/audits/types'
import { MAX_FILTER_CLAUSES, MAX_FILTER_VALUE } from '@/model/filterSchema'
import type { FilterGroup } from '@/prefs/filterState'
import { writeFilter } from '@/prefs/filterState'

/** File IO's audit API (the /audits path itself is the page). */
export const AUDIT_API = '/runtime/audits'

export const isRunning = (run: RunSummary | null | undefined): boolean => run?.status === 'queued' || run?.status === 'running'

export function countsText(c: RunSummary['counts']): string {
  const part = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : null)
  return [part(c.error, 'error', 'errors'), part(c.warning, 'warning', 'warnings'), part(c.info, 'note', 'notes')].filter(Boolean).join(', ') || 'nothing found'
}

export type GroupFindings = 'none' | 'folder' | 'code'

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '(top folder)')

/** The findings under headings, in the order the headings first appear. */
export function groupFindings(findings: RunFinding[], by: GroupFindings): { label: string | null; findings: RunFinding[] }[] {
  if (by === 'none') return findings.length ? [{ label: null, findings }] : []
  const groups = new Map<string, RunFinding[]>()
  for (const f of findings) {
    const key = by === 'folder' ? folderOf(f.path) : f.code
    const list = groups.get(key)
    if (list) list.push(f)
    else groups.set(key, [f])
  }
  return [...groups].map(([label, list]) => ({ label, findings: list }))
}

/** `total` is set when the filter names only the first files of a longer list. */
export type FindingsFilter = { ok: true; filter: FilterGroup; total?: number } | { ok: false; reason: string }

/**
 * A Files filter that shows the files behind these findings, for "Show in browser" and "Highlight
 * these". The naming audit has its own filter field. Other audits can only name files one by one, and
 * a filter holds at most 20 conditions, so only the first 20 are named, and the page says so.
 */
export function findingsFilter(auditId: string, findings: RunFinding[], severity: string, state = ''): FindingsFilter {
  if (auditId === 'naming') {
    // The naming filter means "fails now": it cannot express notes, or new / still there / fixed.
    if (severity === 'info') return { ok: false, reason: 'Notes are about folders without a rule, so there are no failing files to show.' }
    if (state) return { ok: false, reason: 'A filter cannot tell new findings from older ones. Choose "All found now".' }
    if (!findings.some((f) => f.fileId !== undefined)) return { ok: false, reason: 'None of these findings are about a failing file.' }
    return { ok: true, filter: { mode: 'all', clauses: [{ field: 'naming', op: 'is', value: severity === 'error' || severity === 'warning' ? severity : 'fail' }] } }
  }
  // A finding without a file is about a folder or the whole project.
  const all = [...new Set(findings.filter((f) => f.fileId !== undefined && f.state !== 'fixed').map((f) => f.path))]
  // A path too long for a filter cannot be named.
  const paths = all.filter((p) => p.length <= MAX_FILTER_VALUE).slice(0, MAX_FILTER_CLAUSES)
  if (!paths.length) return { ok: false, reason: all.length ? 'These paths are too long for a filter. Export the results instead.' : 'None of these findings are about a file that is still there.' }
  return { ok: true, filter: { mode: 'any', clauses: paths.map((value) => ({ field: 'path', op: 'is', value })) }, ...(paths.length < all.length ? { total: all.length } : {}) }
}

export function browserHref(filter: FilterGroup): string {
  const q = new URLSearchParams()
  writeFilter(q, filter)
  return `/files?${q.toString()}`
}

export const exportHref = (runId: number, format: 'md' | 'csv', absolute: boolean) => `${AUDIT_API}/runs/${runId}/export?format=${format}${absolute ? '&absolute=1' : ''}`
