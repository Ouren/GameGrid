/**
 * The filter language (contract §2): fields, operators, and the Zod schema that validates a group.
 * Pure on purpose: Zod only, no Payload, no database. The browser and the saved-views schema import
 * it directly; the evaluator in filters.ts re-exports it.
 */
import { z } from 'zod'

export const REVIEW_STATUS_VALUES = ['pending', 'needs-changes', 'approved'] as const
export const VERSION_REVIEW_VALUES = REVIEW_STATUS_VALUES
export type VersionReviewValue = (typeof VERSION_REVIEW_VALUES)[number]

export const versionFilterSchema = z.strictObject({
  review: z.enum(VERSION_REVIEW_VALUES).optional(),
  q: z.string().trim().max(100).optional(),
  assetType: z.string().trim().min(1).max(64).optional(),
})
export type VersionFilter = z.infer<typeof versionFilterSchema>

export const FILTER_FIELDS = ['name', 'path', 'type', 'class', 'tag', 'status', 'review', 'published', 'source', 'naming'] as const
export const FILTER_OPS = ['is', 'is-not', 'contains', 'not-contains'] as const
export type FilterField = (typeof FILTER_FIELDS)[number]
export type FilterOp = (typeof FILTER_OPS)[number]

export const MAX_FILTER_CLAUSES = 20
export const MAX_FILTER_VALUE = 200

export const REVIEW_FILTER_VALUES = [...REVIEW_STATUS_VALUES, 'none'] as const
export const PUBLISHED_FILTER_VALUES = ['yes', 'changed'] as const
/** Naming check result per file (naming contract §3); files never evaluated count as 'not-covered'. */
export const NAMING_FILTER_VALUES = ['pass', 'fail', 'error', 'warning', 'not-covered'] as const

const clauseSchema = z
  .strictObject({
    field: z.enum(FILTER_FIELDS),
    op: z.enum(FILTER_OPS),
    value: z.string().min(1, 'a value is required').max(MAX_FILTER_VALUE),
  })
  .superRefine((c, ctx) => {
    // is / is-not compare against the fixed values; contains / not-contains take any text.
    const exact = c.op === 'is' || c.op === 'is-not'
    if (c.field === 'published' && exact && !(PUBLISHED_FILTER_VALUES as readonly string[]).includes(c.value)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'use yes or changed' })
    }
    if (c.field === 'naming' && exact && !(NAMING_FILTER_VALUES as readonly string[]).includes(c.value)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: `use ${NAMING_FILTER_VALUES.join(', ')}` })
    }
    if (c.field === 'review' && exact && !(REVIEW_FILTER_VALUES as readonly string[]).includes(c.value)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: `use ${REVIEW_FILTER_VALUES.join(', ')}` })
    }
  })

export const filterGroupSchema = z.strictObject({
  mode: z.enum(['all', 'any']),
  clauses: z.array(clauseSchema).max(MAX_FILTER_CLAUSES),
})

export type FilterClause = z.infer<typeof clauseSchema>
export type FilterGroup = z.infer<typeof filterGroupSchema>

/** A filter group was refused because it is over a limit. Nothing is truncated or dropped silently. */
export class FilterLimitError extends Error {
  readonly code = 'too-many-clauses'
  constructor(readonly count: number) {
    super(`A filter can have at most ${MAX_FILTER_CLAUSES} conditions (this one has ${count}).`)
    this.name = 'FilterLimitError'
  }
}

/** Validates an untrusted filter group: throws FilterLimitError over the clause limit, ZodError for anything else wrong. */
export function parseFilterGroup(input: unknown): FilterGroup {
  const clauses = (input as { clauses?: unknown } | null)?.clauses
  if (Array.isArray(clauses) && clauses.length > MAX_FILTER_CLAUSES) throw new FilterLimitError(clauses.length)
  return filterGroupSchema.parse(input)
}
