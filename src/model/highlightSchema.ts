/**
 * The highlight rule language (contract §8): icons, colours, limits, the Zod schema for a rule, and
 * the built-in suggestions. Pure on purpose: Zod and ./filterSchema only, no Payload, no database,
 * so client code and the preferences schema can import it. The evaluator lives in highlights.ts,
 * which re-exports all of this.
 */
import { z } from 'zod'

import { filterGroupSchema } from './filterSchema'

export const HIGHLIGHT_ICONS = ['alert', 'warn', 'info', 'check', 'star'] as const
export const HIGHLIGHT_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'gray'] as const
export const MAX_HIGHLIGHT_RULES = 20
export const MAX_HIGHLIGHT_WORD = 24

export const highlightRuleSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(60),
  when: filterGroupSchema,
  style: z.strictObject({
    icon: z.enum(HIGHLIGHT_ICONS),
    word: z.string().trim().min(1).max(MAX_HIGHLIGHT_WORD),
    color: z.enum(HIGHLIGHT_COLORS),
  }),
})
export const highlightRulesSchema = z.array(highlightRuleSchema).max(MAX_HIGHLIGHT_RULES)

export type HighlightRule = z.infer<typeof highlightRuleSchema>

/** What the browser shows on a row or card: an icon, a word and a colour (never colour alone). */
export interface Highlight {
  ruleId: string
  name: string
  icon: HighlightRule['style']['icon']
  word: string
  color: HighlightRule['style']['color']
}

/** A set of rules was refused because it is over the limit. Nothing is truncated or dropped silently. */
export class HighlightLimitError extends Error {
  readonly code = 'too-many-rules'
  constructor(readonly count: number) {
    super(`A profile can have at most ${MAX_HIGHLIGHT_RULES} highlight rules (this one has ${count}).`)
    this.name = 'HighlightLimitError'
  }
}

/** Validates untrusted rules: HighlightLimitError over 20, ZodError for anything else wrong. */
export function parseHighlightRules(input: unknown): HighlightRule[] {
  if (Array.isArray(input) && input.length > MAX_HIGHLIGHT_RULES) throw new HighlightLimitError(input.length)
  return highlightRulesSchema.parse(input)
}

/** Offered in the settings, never enabled by default. */
export const BUILT_IN_HIGHLIGHT_SUGGESTIONS: readonly HighlightRule[] = [
  {
    id: 'builtin-missing',
    name: 'Missing on disk',
    when: { mode: 'all', clauses: [{ field: 'status', op: 'is', value: 'missing' }] },
    style: { icon: 'alert', word: 'Missing', color: 'red' },
  },
  {
    id: 'builtin-changed-since-publish',
    name: 'Changed since publish',
    when: { mode: 'all', clauses: [{ field: 'published', op: 'is', value: 'changed' }] },
    style: { icon: 'warn', word: 'Changed since publish', color: 'orange' },
  },
  {
    id: 'builtin-needs-changes',
    name: 'Needs changes',
    when: { mode: 'all', clauses: [{ field: 'review', op: 'is', value: 'needs-changes' }] },
    style: { icon: 'warn', word: 'Needs changes', color: 'yellow' },
  },
  {
    id: 'builtin-oversize-texture',
    name: 'Oversize texture',
    when: { mode: 'all', clauses: [{ field: 'tag', op: 'is', value: 'oversize' }] },
    style: { icon: 'info', word: 'Oversize', color: 'blue' },
  },
]
