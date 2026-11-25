/** The file page's naming data. A plain module: the server loader uses it, so it must not be 'use client'. */
export interface NamingView {
  /** null: no rule covers the file. */
  result: { rule: string; status: 'pass' | 'fail'; severity: string; problems: { code: string; message: string }[]; suggestion?: string } | null
  rule: { pattern: string; description?: string } | null
}

/** The stored result of a file's naming check, read defensively (it is a JSON column). */
export function namingResultOf(data: unknown): NamingView['result'] {
  const d = data as Partial<NonNullable<NamingView['result']>> | null | undefined
  if (!d || typeof d.rule !== 'string' || (d.status !== 'pass' && d.status !== 'fail')) return null
  const problems = Array.isArray(d.problems) ? d.problems.filter((p) => p && typeof p.message === 'string').slice(0, 20) : []
  return { rule: d.rule, status: d.status, severity: typeof d.severity === 'string' ? d.severity : 'warning', problems, ...(typeof d.suggestion === 'string' ? { suggestion: d.suggestion } : {}) }
}
