/**
 * The task filter language (contract §2, decision F): the same group and clause shape, operators
 * and limits as the file filter (src/model/filterSchema.ts), with task fields. Pure: Zod only, so
 * the browser's filter bar and saved views can use it. The database evaluator is src/tasks/query.ts;
 * `matchesTask` here is the reference it must agree with.
 *
 * Fields:
 *  - status, priority: is / is-not an exact value; contains / not-contains any text.
 *  - assignee: a profile id, `me` or `none`. label, milestone: an id or `none`. is / is-not only.
 *  - due: `overdue` (before today, not done), `today`, `this-week` (today to today + 6),
 *    `soon` (today to today + 6: the home page's "due soon" count, `myTasks().dueSoon`),
 *    `next-7-days` (tomorrow to today + 7, My tasks' group), `none`, or a YYYY-MM-DD day.
 *    is / is-not only.
 *  - linked: `asset:<id>` (the asset itself or any of its versions), `version:<id>` (exact) or
 *    `file:<id>`. is / is-not only.
 *  - text: contains / not-contains search the title and the description (1-2 characters: the
 *    title only); is / is-not compare the title.
 * Text comparison is case-insensitive for A-Z only, exactly as SQLite's lower() is, so the two
 * evaluators can never disagree on accented text.
 */
import { z } from 'zod'

import { FILTER_OPS, MAX_FILTER_CLAUSES, MAX_FILTER_VALUE } from '../model/filterSchema'
import { DUE_SOON_DAYS, NEXT_DAYS, TASK_PRIORITIES, TASK_STATUSES, TEXT_DESCRIPTION_MIN_CHARS, type TaskWhen } from './constants'
import { addDays, isYmd } from './dates'

export const TASK_FILTER_FIELDS = ['status', 'assignee', 'priority', 'label', 'milestone', 'due', 'linked', 'text', 'sync'] as const
export type TaskFilterField = (typeof TASK_FILTER_FIELDS)[number]
export const TASK_DUE_VALUES = ['overdue', 'today', 'this-week', 'soon', 'next-7-days', 'none'] as const
export const TASK_SYNC_VALUES = ['local', 'in-step', 'unsent', 'conflict', 'remote-missing', 'pending-create'] as const
export type TaskSyncValue = (typeof TASK_SYNC_VALUES)[number]

const EXACT_ONLY: readonly TaskFilterField[] = ['assignee', 'label', 'milestone', 'due', 'linked', 'sync']
const ID = /^[1-9]\d{0,14}$/
const LINKED = /^(asset|version|file):([1-9]\d{0,14})$/
/** Half of a surrogate pair: not text. JS and SQLite would compare it differently, so it is refused. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const clauseSchema = z
  .strictObject({
    field: z.enum(TASK_FILTER_FIELDS),
    op: z.enum(FILTER_OPS),
    value: z.string().min(1, 'a value is required').max(MAX_FILTER_VALUE),
  })
  .superRefine((c, ctx) => {
    const exact = c.op === 'is' || c.op === 'is-not'
    const bad = (message: string) => ctx.addIssue({ code: 'custom', path: ['value'], message })
    if (LONE_SURROGATE.test(c.value)) {
      bad('the value is not well-formed text')
      return
    }
    // A NUL would end SQLite's LIKE pattern early, so the database and the reference would disagree.
    if (c.value.includes('\u0000')) {
      bad('the value contains a NUL character')
      return
    }
    if (!exact && EXACT_ONLY.includes(c.field)) {
      ctx.addIssue({ code: 'custom', path: ['op'], message: `${c.field} takes is or is-not` })
      return
    }
    if (c.field === 'status' && exact && !(TASK_STATUSES as readonly string[]).includes(c.value)) bad(`use ${TASK_STATUSES.join(', ')}`)
    if (c.field === 'priority' && exact && !(TASK_PRIORITIES as readonly string[]).includes(c.value)) bad(`use ${TASK_PRIORITIES.join(', ')}`)
    if (c.field === 'assignee' && !(ID.test(c.value) || c.value === 'me' || c.value === 'none')) bad('use a profile id, me or none')
    if ((c.field === 'label' || c.field === 'milestone') && !(ID.test(c.value) || c.value === 'none')) bad('use an id or none')
    if (c.field === 'due' && !((TASK_DUE_VALUES as readonly string[]).includes(c.value) || isYmd(c.value))) bad('use overdue, today, this-week, soon, next-7-days, none or a YYYY-MM-DD day')
    if (c.field === 'linked' && !LINKED.test(c.value)) bad('use asset:<id>, version:<id> or file:<id>')
    if (c.field === 'sync' && !(TASK_SYNC_VALUES as readonly string[]).includes(c.value)) bad(`use ${TASK_SYNC_VALUES.join(', ')}`)
  })

/** Validated search box text: optional top-level AND predicate so `mode: 'any'` narrows rather than widens. */
const searchSchema = z
  .string()
  .min(1, 'a value is required')
  .max(MAX_FILTER_VALUE)
  .superRefine((v, ctx) => {
    if (!v.trim()) ctx.addIssue({ code: 'custom', message: 'a value is required' })
    else if (LONE_SURROGATE.test(v)) ctx.addIssue({ code: 'custom', message: 'the value is not well-formed text' })
    else if (v.includes('\u0000')) ctx.addIssue({ code: 'custom', message: 'the value contains a NUL character' })
  })

export const taskFilterGroupSchema = z.strictObject({
  mode: z.enum(['all', 'any']),
  clauses: z.array(clauseSchema).max(MAX_FILTER_CLAUSES),
  search: searchSchema.optional(),
})

export type TaskFilterClause = z.infer<typeof clauseSchema>
export type TaskFilterGroup = z.infer<typeof taskFilterGroupSchema>

/** What My tasks shows until a filter is chosen: the tasks assigned to me that are not finished. */
export const MINE_DEFAULT_FILTER: TaskFilterGroup = {
  mode: 'all',
  clauses: [
    { field: 'assignee', op: 'is', value: 'me' },
    { field: 'status', op: 'is-not', value: 'done' },
    { field: 'status', op: 'is-not', value: 'cancelled' },
  ],
}

export class TaskFilterLimitError extends Error {
  readonly code = 'too-many-clauses'
  constructor(readonly count: number) {
    super(`A filter can have at most ${MAX_FILTER_CLAUSES} conditions (this one has ${count}).`)
    this.name = 'TaskFilterLimitError'
  }
}

/** Validates an untrusted task filter: throws TaskFilterLimitError over the clause limit, ZodError for anything else. */
export function parseTaskFilter(input: unknown): TaskFilterGroup {
  const clauses = (input as { clauses?: unknown } | null)?.clauses
  if (Array.isArray(clauses) && clauses.length > MAX_FILTER_CLAUSES) throw new TaskFilterLimitError(clauses.length)
  return taskFilterGroupSchema.parse(input)
}

/** What a filter is evaluated against: today's local calendar day, and the current profile for `me`. */
export interface TaskFilterContext {
  today: string
  me: number | null
}

/** The facts of one task that the filter reads. */
export interface TaskFacts {
  id: number
  title: string
  descriptionText: string
  status: string
  priority: string
  dueDate: string | null
  milestone: number | null
  asset: number | null
  version: number | null
  /** The asset of the task's version, if it has one: `linked asset:<id>` covers it too. */
  versionAsset: number | null
  assignees: number[]
  labels: number[]
  files: number[]
  /** Tracker sync state for `sync` filter clauses; absent defaults to 'local'. */
  syncState?: TaskSyncValue
}

/** Whether a text "contains" value is too short to search descriptions (it searches titles only). */
export const isTitleOnlyText = (value: string): boolean => [...value].length < TEXT_DESCRIPTION_MIN_CHARS

/** True when a group has a text search or text contains / not-contains clause that searches titles only. */
export const filterIsTitleOnly = (group: TaskFilterGroup): boolean =>
  Boolean(
    (group.search && isTitleOnlyText(group.search)) ||
      group.clauses.some((c) => c.field === 'text' && (c.op === 'contains' || c.op === 'not-contains') && isTitleOnlyText(c.value)),
  )

/** True when a group has a text search or text contains / not-contains clause: the costly kind, whose counts are capped. */
export const filterHasTextScan = (group: TaskFilterGroup): boolean =>
  Boolean(group.search || group.clauses.some((c) => c.field === 'text' && (c.op === 'contains' || c.op === 'not-contains')))

/** True when a group has a tracker sync-state clause (evaluated via `assess` over linked/pending candidates). */
export const filterHasSyncClause = (group: TaskFilterGroup): boolean => group.clauses.some((c) => c.field === 'sync')

/** Lower-cases A-Z only: SQLite's lower() without ICU. */
export const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase())
const has = (hay: string, needle: string) => asciiLower(hay).includes(asciiLower(needle))

/** Whether one clause holds, before is-not / not-contains negation. */
function positive(c: TaskFilterClause, t: TaskFacts, ctx: TaskFilterContext): boolean {
  const exact = c.op === 'is' || c.op === 'is-not'
  switch (c.field) {
    case 'status':
      return exact ? t.status === c.value : has(t.status, c.value)
    case 'priority':
      return exact ? (t.priority || 'none') === c.value : has(t.priority || 'none', c.value)
    case 'assignee':
      if (c.value === 'none') return t.assignees.length === 0
      if (c.value === 'me') return ctx.me !== null && t.assignees.includes(ctx.me)
      return t.assignees.includes(Number(c.value))
    case 'label':
      return c.value === 'none' ? t.labels.length === 0 : t.labels.includes(Number(c.value))
    case 'milestone':
      return c.value === 'none' ? t.milestone === null : t.milestone === Number(c.value)
    case 'due':
      if (c.value === 'none') return t.dueDate === null
      if (t.dueDate === null) return false
      if (c.value === 'overdue') return t.dueDate < ctx.today && t.status !== 'done' && t.status !== 'cancelled'
      if (c.value === 'today') return t.dueDate === ctx.today
      // soon and this-week are the same days: soon names the home page's "due soon" count.
      if (c.value === 'this-week' || c.value === 'soon') return t.dueDate >= ctx.today && t.dueDate <= addDays(ctx.today, DUE_SOON_DAYS)
      if (c.value === 'next-7-days') return t.dueDate > ctx.today && t.dueDate <= addDays(ctx.today, NEXT_DAYS)
      return t.dueDate === c.value
    case 'linked': {
      const [kind, id] = c.value.split(':')
      const n = Number(id)
      // asset: linked to the asset itself or to any of its versions (lead decision). version: exact.
      return kind === 'asset' ? t.asset === n || t.versionAsset === n : kind === 'version' ? t.version === n : t.files.includes(n)
    }
    case 'text':
      if (exact) return asciiLower(t.title) === asciiLower(c.value)
      // 1-2 characters: titles only (contract, speed fixes 2).
      return has(t.title, c.value) || (!isTitleOnlyText(c.value) && has(t.descriptionText, c.value))
    case 'sync':
      return (t.syncState ?? 'local') === c.value
  }
}

/** The reference for My tasks' When group (TASK_WHEN_KEYS): exactly one per task. */
export function taskWhen(t: Pick<TaskFacts, 'dueDate' | 'status'>, today: string): TaskWhen {
  if (t.dueDate === null) return 'none'
  if (t.dueDate < today) return t.status === 'done' || t.status === 'cancelled' ? 'earlier' : 'overdue'
  if (t.dueDate === today) return 'today'
  return t.dueDate <= addDays(today, NEXT_DAYS) ? 'next-7-days' : 'later'
}

/** The reference evaluator: whether a task matches a parsed filter group. An empty group matches everything. */
export function matchesTask(group: TaskFilterGroup, t: TaskFacts, ctx: TaskFilterContext): boolean {
  if (group.clauses.length) {
    const results = group.clauses.map((c) => {
      const p = positive(c, t, ctx)
      return c.op === 'is-not' || c.op === 'not-contains' ? !p : p
    })
    const ok = group.mode === 'all' ? results.every(Boolean) : results.some(Boolean)
    if (!ok) return false
  }
  if (group.search) return positive({ field: 'text', op: 'contains', value: group.search }, t, ctx)
  return true
}
