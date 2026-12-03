/**
 * GitHub Issue Fields (docs/integrations/github-two-way-sync.md): the owner's field definitions, an
 * issue's values, and the plan of one write. Pure: no network, no files. Main reads the definitions
 * and the current values itself (src/desktop/githubWrites.ts) and uses this to check what the person
 * asked for and to build the calls. UNVERIFIED against the real API until the owner's real run: the
 * parsers are lenient about names and strict about types, and anything unreadable is refused.
 */

/** The API version the issue-field routes need; every other route stays on 2022-11-28. */
export const ISSUE_FIELDS_API_VERSION = '2026-03-10'

export type FieldType = 'text' | 'single_select' | 'number' | 'date'
export type FieldScalar = string | number

export interface FieldDef {
  id: number
  name: string
  type: FieldType
  /** A single-select's option names. */
  options: string[]
}

const TYPES: Record<string, FieldType> = { text: 'text', single_select: 'single_select', number: 'number', date: 'date' }
const record = (x: unknown): Record<string, unknown> | undefined => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined)
const positiveInt = (x: unknown): number | undefined => (typeof x === 'number' && Number.isInteger(x) && x > 0 ? x : undefined)

/** The definitions as an id → definition map; a definition of a kind GameGrid doesn't know is left out. undefined: not a list. */
export function parseDefs(json: unknown): Map<number, FieldDef> | undefined {
  if (!Array.isArray(json)) return undefined
  const out = new Map<number, FieldDef>()
  for (const item of json.slice(0, 200)) {
    const o = record(item)
    const id = positiveInt(o?.id)
    const type = TYPES[String(o?.data_type ?? o?.type)]
    if (!o || id === undefined || !type || typeof o.name !== 'string' || o.name === '') continue
    const options = Array.isArray(o.options) ? o.options.flatMap((x) => (typeof record(x)?.name === 'string' ? [String(record(x)!.name)] : [])) : []
    out.set(id, { id, name: o.name, type, options })
  }
  return out
}

/** The date a value holds, as YYYY-MM-DD (GitHub may answer with a time as well). */
function dayOf(x: string): string {
  return /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(x) ? x.slice(0, 10) : x
}

/**
 * An issue's values by field id (as a string): text, a number, a date or an option name; and how many
 * values the issue holds that this could not read (a multi-select, an array, a value of an unknown kind).
 * undefined: not a list. A PUT replaces the whole set, so `unread` above 0 means main must not PUT.
 */
export function parseValuesDetailed(json: unknown): { values: Record<string, FieldScalar>; unread: number } | undefined {
  if (!Array.isArray(json)) return undefined
  const values: Record<string, FieldScalar> = {}
  let unread = 0
  // More values than main looks at: whatever is past the cap is unread.
  if (json.length > 200) unread += json.length - 200
  for (const item of json.slice(0, 200)) {
    const o = record(item)
    const id = positiveInt(o?.issue_field_id ?? o?.field_id ?? o?.id)
    const option = record(o?.single_select_option)?.name
    const value = typeof option === 'string' ? option : o?.value
    const holds = value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)
    const multi = Array.isArray(o?.multi_select_options) && o.multi_select_options.length > 0
    if (!o || id === undefined) {
      if (o && (holds || multi)) unread++
    } else if (typeof value === 'string') values[String(id)] = o.data_type === 'date' ? dayOf(value) : value
    else if (typeof value === 'number' && Number.isFinite(value)) values[String(id)] = value
    else if (holds || multi) unread++
  }
  return { values, unread }
}

export function parseValues(json: unknown): Record<string, FieldScalar> | undefined {
  return parseValuesDetailed(json)?.values
}

export interface FieldSet {
  fieldId: number
  value: FieldScalar | null
}

export interface FieldChange {
  fieldId: number
  name: string
  from: FieldScalar | null
  to: FieldScalar | null
}

export interface FieldPlan {
  /** What the window shows, one line per field the person set. */
  changes: FieldChange[]
  /** The COMPLETE set of values after the write, one PUT (never a part of it); null when no value is set. */
  put: { field_id: number; value: FieldScalar }[] | null
  /** Fields to clear, each by its own DELETE. */
  clears: number[]
  /** The current values of the fields the person set, by id: what main read just before. */
  before: Record<string, FieldScalar | null>
}

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

function allowed(def: FieldDef, value: FieldScalar): boolean {
  switch (def.type) {
    case 'text':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'date':
      return typeof value === 'string' && validDate(value)
    case 'single_select':
      return typeof value === 'string' && def.options.includes(value)
  }
}

/**
 * Checks each value against the owner's definitions and builds the calls' content. undefined: a field
 * or option that isn't there, or a value of the wrong kind: nothing is sent.
 * A write never sends part of the set: `put` holds every value the issue will have.
 */
export function planFields(defs: Map<number, FieldDef>, current: Record<string, FieldScalar>, sets: FieldSet[], unread = 0): FieldPlan | undefined {
  const merged: Record<string, FieldScalar> = {}
  for (const [k, v] of Object.entries(current)) if (defs.has(Number(k))) merged[k] = v
  const changes: FieldChange[] = []
  const clears: number[] = []
  const before: Record<string, FieldScalar | null> = {}
  let setsAny = false
  for (const { fieldId, value } of sets) {
    const def = defs.get(fieldId)
    if (!def) return undefined
    if (value !== null && !allowed(def, value)) return undefined
    const k = String(fieldId)
    const from = current[k] ?? null
    before[k] = from
    changes.push({ fieldId, name: def.name, from, to: value })
    if (value === null) {
      if (from !== null) clears.push(fieldId)
      delete merged[k]
    } else if (from !== value) {
      merged[k] = value
      setsAny = true
    }
  }
  // A PUT replaces every value. If the issue holds one main can't read or carry (another owner's field, a multi-select),
  // the PUT would clear it without the window showing it: refuse. (A clear by DELETE touches only its own field.)
  if (setsAny && (unread > 0 || Object.keys(current).some((k) => !defs.has(Number(k))))) return undefined
  const put = setsAny ? Object.entries(merged).map(([k, value]) => ({ field_id: Number(k), value })) : null
  return { changes, put, clears, before }
}
