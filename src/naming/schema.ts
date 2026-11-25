/**
 * The naming schema format (docs/contracts/naming-and-audits.md §1). One JSON shape for the app's
 * database, the repo file .gamegrid/naming.json and presets. Versioned. Browser-safe.
 *
 * Everything parsed here is untrusted: it is checked, and nothing in it is ever run.
 */
import { z } from 'zod'

import { compilePattern, MAX_PATTERN_LENGTH, NamingError } from './compile'

export const NAMING_SCHEMA_VERSION = 1
export const MAX_RULES = 200
export const MAX_SCOPE_ENTRIES = 50
export const SEVERITIES = ['error', 'warning', 'info'] as const
export const CHAR_SETS = ['ascii-safe', 'ascii', 'any'] as const
export const SCOPE_CLASSES = ['image', 'texture', 'mesh', 'video', 'audio', 'other', 'asset', 'engine-binary', 'code'] as const
export type Severity = (typeof SEVERITIES)[number]
export type CharSet = (typeof CHAR_SETS)[number]
export type ScopeClass = (typeof SCOPE_CLASSES)[number]

const scopeSchema = z.strictObject({
  folders: z.array(z.string().min(1).max(256).refine((g) => !/[\r\n]/.test(g), 'one pattern per entry')).max(MAX_SCOPE_ENTRIES).default([]),
  classes: z.array(z.enum(SCOPE_CLASSES)).max(MAX_SCOPE_ENTRIES).default([]),
  extensions: z
    .array(z.string().regex(/^\.?[A-Za-z0-9_-]{1,32}$/, 'an extension such as png').transform((e) => e.replace(/^\./, '').toLowerCase()))
    .max(MAX_SCOPE_ENTRIES)
    .default([]),
})

export const namingRuleSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'letters, digits, - and _, at most 64'),
  description: z.string().max(500).optional(),
  scope: scopeSchema.default({ folders: [], classes: [], extensions: [] }),
  pattern: z
    .string()
    .min(1)
    .max(MAX_PATTERN_LENGTH)
    .superRefine((p, ctx) => {
      try {
        compilePattern(p)
      } catch (e) {
        if (!(e instanceof NamingError)) throw e
        ctx.addIssue({ code: 'custom', message: e.message, params: { column: e.column } })
      }
    }),
  chars: z.enum(CHAR_SETS).default('ascii-safe'),
  maxLength: z.number().int().min(1).max(255).optional(),
  severity: z.enum(SEVERITIES).default('warning'),
})

export const namingSchema = z.strictObject({
  schema: z.literal(NAMING_SCHEMA_VERSION),
  rules: z
    .array(namingRuleSchema)
    .max(MAX_RULES)
    .superRefine((rules, ctx) => {
      const seen = new Set<string>()
      rules.forEach((r, i) => {
        if (seen.has(r.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `the rule id "${r.id}" is used twice` })
        seen.add(r.id)
      })
    }),
})

export type NamingRule = z.infer<typeof namingRuleSchema>
export type NamingSchema = z.infer<typeof namingSchema>

export interface SchemaIssue {
  /** Where, such as "rules.2.pattern". */
  path: string
  message: string
  /** For pattern errors: counted from 1. */
  column?: number
}

export const emptySchema = (): NamingSchema => ({ schema: NAMING_SCHEMA_VERSION, rules: [] })

export function schemaIssues(error: z.ZodError): SchemaIssue[] {
  return error.issues.slice(0, 20).map((i) => {
    const column = (i as { params?: { column?: number } }).params?.column
    return { path: i.path.join('.'), message: i.message.slice(0, 300), ...(column ? { column } : {}) }
  })
}

export type ParsedSchema = { ok: true; schema: NamingSchema } | { ok: false; issues: SchemaIssue[] }

export function parseNamingSchema(input: unknown): ParsedSchema {
  // Refused before Zod walks it: a list far over the limit must not cost a check per entry.
  const rules = (input as { rules?: unknown } | null)?.rules
  if (Array.isArray(rules) && rules.length > MAX_RULES) {
    return { ok: false, issues: [{ path: 'rules', message: `a schema can have at most ${MAX_RULES} rules` }] }
  }
  const r = namingSchema.safeParse(input)
  return r.success ? { ok: true, schema: r.data } : { ok: false, issues: schemaIssues(r.error) }
}
