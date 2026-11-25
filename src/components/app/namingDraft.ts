/**
 * The naming editor's form state and its way to and from a schema rule (naming contract §1). A plain
 * module: no 'use client', so tests and server code can use it.
 */
import { NamingError, compilePattern } from '@/naming/compile'
import { namingRuleSchema, schemaIssues } from '@/naming/schema'
import type { CharSet, NamingRule, ScopeClass, Severity } from '@/naming/schema'

export interface RuleDraft {
  id: string
  description: string
  /** One folder pattern per line. */
  folders: string
  classes: ScopeClass[]
  /** Comma or space separated. */
  extensions: string
  pattern: string
  chars: CharSet
  maxLength: string
  severity: Severity
}

/** The first free "rule-N". */
export function nextRuleId(rules: readonly { id: string }[]): string {
  const used = new Set(rules.map((r) => r.id))
  let n = rules.length + 1
  while (used.has(`rule-${n}`)) n++
  return `rule-${n}`
}

export const blankDraft = (rules: readonly { id: string }[]): RuleDraft => ({ id: nextRuleId(rules), description: '', folders: '', classes: [], extensions: '', pattern: '', chars: 'ascii-safe', maxLength: '', severity: 'warning' })

export const draftOf = (r: NamingRule): RuleDraft => ({
  id: r.id,
  description: r.description ?? '',
  folders: r.scope.folders.join('\n'),
  classes: [...r.scope.classes],
  extensions: r.scope.extensions.join(', '),
  pattern: r.pattern,
  chars: r.chars,
  maxLength: r.maxLength ? String(r.maxLength) : '',
  severity: r.severity,
})

export type RuleFromDraft = { ok: true; rule: NamingRule } | { ok: false; errors: Record<string, string> }

/** The rule the draft stands for, or a message per form field. */
export function ruleOf(d: RuleDraft): RuleFromDraft {
  const length = d.maxLength.trim()
  const parsed = namingRuleSchema.safeParse({
    id: d.id.trim(),
    ...(d.description.trim() ? { description: d.description.trim() } : {}),
    scope: {
      folders: d.folders.split('\n').map((s) => s.trim()).filter(Boolean),
      classes: d.classes,
      extensions: d.extensions.split(/[\s,]+/).filter(Boolean),
    },
    pattern: d.pattern,
    chars: d.chars,
    ...(length ? { maxLength: /^\d+$/.test(length) ? Number(length) : Number.NaN } : {}),
    severity: d.severity,
  })
  if (parsed.success) return { ok: true, rule: parsed.data }
  const errors: Record<string, string> = {}
  for (const issue of schemaIssues(parsed.error)) {
    // "scope.folders.2" belongs under the folders box.
    const parts = issue.path.split('.')
    const field = parts[0] === 'scope' ? (parts[1] ?? 'folders') : (parts[0] ?? 'pattern')
    errors[field] ??= field === 'maxLength' ? 'Use a whole number from 1 to 255, or leave it empty.' : issue.message
  }
  if (!d.pattern) errors.pattern = 'Write a pattern, such as {name:snake}.{ext:png}.'
  return { ok: false, errors }
}

/** What is wrong with a pattern and where (column from 1), without asking the server. */
export function patternError(pattern: string): { message: string; column: number } | null {
  if (!pattern) return null
  try {
    compilePattern(pattern)
    return null
  } catch (e) {
    if (e instanceof NamingError) return { message: e.message, column: e.column }
    throw e
  }
}
