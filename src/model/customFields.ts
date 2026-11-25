/**
 * Runtime custom fields (docs/context.md §2: "runtime JSONB field definitions with Zod
 * validation, not generated Payload collections"). Definitions live in the `field-definitions`
 * collection; values live in each entity's `customFields` JSON column and are checked against
 * the definitions on every save.
 */
import type { CollectionBeforeValidateHook, Payload } from 'payload'
import { ValidationError } from 'payload'
import { z } from 'zod'

export const CUSTOM_FIELD_ENTITIES = ['projects', 'assets', 'versions', 'tasks'] as const
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number]
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'boolean', 'select', 'date', 'url'] as const
export const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/

export interface CustomFieldIssue {
  path: string
  message: string
}

/** Thrown when custom field values (or a definition) are invalid. Lists every issue. */
export class CustomFieldsError extends ValidationError {
  readonly issues: CustomFieldIssue[]
  constructor(issues: CustomFieldIssue[], collection?: string) {
    super({
      collection,
      errors: issues.map((i) => ({ path: i.path ? `customFields.${i.path}` : 'customFields', message: i.message })),
    })
    this.issues = issues
    this.message = `Invalid custom fields: ${issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ')}`
  }
}

export const fieldDefinitionSchema = z
  .strictObject({
    entity: z.enum(CUSTOM_FIELD_ENTITIES),
    key: z.string().regex(FIELD_KEY_PATTERN, 'must match /^[a-z][a-z0-9_]{0,39}$/'),
    label: z.string().trim().min(1, 'is required').max(120),
    type: z.enum(CUSTOM_FIELD_TYPES),
    options: z.array(z.string().trim().min(1)).max(200).nullish(),
    required: z.boolean().nullish(),
    /** Position in the forms for this entity (0, 1, 2 ...). Optional: rows without one count as 0. */
    order: z.number().int().min(0).nullish(),
  })
  .superRefine((d, ctx) => {
    if (d.type === 'select') {
      if (!d.options?.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'a select field needs at least one option' })
      else if (new Set(d.options).size !== d.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'options must be unique' })
    } else if (d.options?.length) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'options are only allowed on select fields' })
    }
  })

export type FieldDefinition = z.infer<typeof fieldDefinitionSchema>
type DefinitionLike = Pick<FieldDefinition, 'key' | 'type'> & Partial<Pick<FieldDefinition, 'options' | 'required'>>

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/

const isoDate = z.string().refine((v) => {
  if (!ISO_DATE.test(v) || Number.isNaN(Date.parse(v))) return false
  const [y, m, d] = v.slice(0, 10).split('-').map(Number)
  const day = new Date(Date.UTC(y, m - 1, d)) // rejects 2026-02-31
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d
}, 'must be an ISO 8601 date or date-time')

const httpUrl = z.string().refine((v) => {
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}, 'must be an http(s) URL')

function typeSchema(d: DefinitionLike): z.ZodType {
  switch (d.type) {
    case 'text':
      return z.string()
    case 'number':
      return z.number().finite()
    case 'boolean':
      return z.boolean()
    case 'date':
      return isoDate
    case 'url':
      return httpUrl
    case 'select': {
      const opts = d.options ?? []
      return opts.length ? z.enum(opts as [string, ...string[]]) : z.never({ error: 'select field has no options' })
    }
  }
}

/** A strict object schema for one entity's definitions: unknown keys rejected, required enforced. */
export function buildCustomFieldsSchema(defs: readonly DefinitionLike[]) {
  const shape: Record<string, z.ZodType> = {}
  for (const d of defs) {
    if (Object.hasOwn(shape, d.key)) throw new Error(`Duplicate custom field key: ${d.key}`)
    const base = typeSchema(d)
    // Optional fields may be absent or null (an editor clearing a value).
    shape[d.key] = d.required ? base : base.nullish()
  }
  return z.strictObject(shape)
}

export async function loadDefinitions(payload: Payload, entity: CustomFieldEntity): Promise<FieldDefinition[]> {
  const res = await payload.find({
    collection: 'field-definitions',
    where: { entity: { equals: entity } },
    sort: ['order', 'id'], // the order the user arranged them in; ties (and old rows) by creation
    limit: 0,
    pagination: false,
    depth: 0,
  })
  return res.docs.map((d) => ({
    entity,
    key: d.key,
    label: d.label,
    type: d.type,
    options: (d.options as string[] | null | undefined) ?? undefined,
    required: d.required ?? false,
    order: d.order ?? 0,
  }))
}

const EXPECTED_WORD: Record<string, string> = { string: 'text', number: 'a number', boolean: 'yes or no' }

/** A sentence a person can read next to the field, instead of the validator's own wording. */
function friendlyMessage(i: z.core.$ZodIssue): string {
  if (i.code === 'unrecognized_keys') return 'This field is not defined for this kind of item.'
  if (i.code === 'invalid_type') {
    if (/received (undefined|null)$/.test(i.message)) return 'This field is required.'
    return `Must be ${EXPECTED_WORD[i.expected] ?? i.expected}.`
  }
  if (i.code === 'invalid_value') return 'Pick one of the listed options.'
  if (i.code === 'custom' && i.message === 'select field has no options') return 'This field has no options to choose from.'
  return i.message.charAt(0).toUpperCase() + i.message.slice(1)
}

/** Validates values against the entity's stored definitions. Returns the parsed values or throws CustomFieldsError. */
export async function validateCustomFields(
  payload: Payload,
  entity: CustomFieldEntity,
  values: unknown,
): Promise<Record<string, unknown>> {
  return validateWithDefinitions(await loadDefinitions(payload, entity), entity, values)
}

/** The same check against definitions you already have (so a caller that loaded them does not load them twice). */
export function validateWithDefinitions(defs: readonly FieldDefinition[], entity: CustomFieldEntity, values: unknown): Record<string, unknown> {
  const input = values ?? {}
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new CustomFieldsError([{ path: '', message: 'must be an object' }], entity)
  }
  const schema = buildCustomFieldsSchema(defs)
  const result = schema.safeParse(input)
  if (result.success) return result.data as Record<string, unknown>
  throw new CustomFieldsError(
    result.error.issues.map((i) => ({
      path: i.code === 'unrecognized_keys' ? i.keys.join(', ') : i.path.join('.'),
      message: friendlyMessage(i),
    })),
    entity,
  )
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The values an update would leave stored: the record's current customFields with the incoming ones on top. */
export function mergeCustomFields(original: unknown, incoming: unknown): unknown {
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  if (!isObj(incoming)) return incoming // let validation report a non-object
  return { ...(isObj(original) ? original : {}), ...incoming }
}

/**
 * beforeValidate hook: a bad customFields blocks the save.
 *
 * Why updates are lenient: a required definition added after records exist must not lock them. If
 * every save re-checked required fields, even changing an asset's status would fail on the new
 * key. So a create always enforces required fields; an update checks only when it sends
 * customFields, and then the merged values (stored + incoming) must satisfy every definition.
 * An update that does not send customFields skips custom-field validation entirely.
 */
export const customFieldsHook =
  (entity: CustomFieldEntity): CollectionBeforeValidateHook =>
  async ({ data, operation, originalDoc, req }) => {
    if (!data) return data
    if (operation === 'create') {
      await validateCustomFields(req.payload, entity, data.customFields)
    } else if ('customFields' in data && !sameJson(data.customFields, originalDoc?.customFields)) {
      // (Payload can echo the stored customFields back in `data`; unchanged means "not sent".)
      const defs = await loadDefinitions(req.payload, entity)
      const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
      const stored = isObj(originalDoc?.customFields) ? originalDoc.customFields : {}
      const known = new Set(defs.map((d) => d.key))
      // A stored key whose definition was deleted is left exactly as it is: not validated, not dropped,
      // so the value comes back if the field is defined again. Only keys that are SENT must be defined.
      const stale = Object.fromEntries(Object.entries(stored).filter(([k]) => !known.has(k)))
      const defined = Object.fromEntries(Object.entries(stored).filter(([k]) => known.has(k)))
      const checked = validateWithDefinitions(defs, entity, mergeCustomFields(defined, data.customFields))
      data.customFields = { ...stale, ...checked } // Payload replaces the JSON wholesale, so store everything
    }
    return data
  }

/** beforeValidate hook for field-definitions: the merged record must satisfy fieldDefinitionSchema. */
export const fieldDefinitionHook: CollectionBeforeValidateHook = async ({ data, originalDoc, operation, req }) => {
  const merged = { ...(originalDoc ?? {}), ...(data ?? {}) } as Record<string, unknown>
  const result = fieldDefinitionSchema.safeParse({
    entity: merged.entity,
    key: merged.key,
    label: merged.label,
    type: merged.type,
    options: merged.options,
    required: merged.required,
    order: merged.order,
  })
  if (!result.success) {
    throw new ValidationError({
      collection: 'field-definitions',
      errors: result.error.issues.map((i) => ({ path: i.path.join('.') || 'key', message: i.message })),
    })
  }
  // A new definition goes at the end of its entity's list unless the caller says where.
  if (data && operation === 'create' && (data.order === undefined || data.order === null)) {
    const last = await req.payload.find({
      collection: 'field-definitions',
      where: { entity: { equals: result.data.entity } },
      sort: '-order',
      limit: 1,
      depth: 0,
      req,
    })
    data.order = last.docs.length ? (last.docs[0].order ?? 0) + 1 : 0
  }
  return data
}
