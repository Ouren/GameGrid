/**
 * How a stacked filter is kept in the URL, plus the saved-view shape. The filter language itself
 * (fields, operators, the Zod schema) is File IO's pure module `src/model/filterSchema.ts`; the
 * evaluator that uses it on the server is `src/model/filters.ts`.
 */
import { z } from 'zod'

import {
  FILTER_FIELDS,
  FILTER_OPS,
  MAX_FILTER_CLAUSES,
  NAMING_FILTER_VALUES,
  PUBLISHED_FILTER_VALUES,
  REVIEW_FILTER_VALUES,
  VERSION_REVIEW_VALUES,
  filterGroupSchema,
  versionFilterSchema,
} from '@/model/filterSchema'
import type { FilterClause, FilterField, FilterGroup, FilterOp, VersionFilter, VersionReviewValue } from '@/model/filterSchema'
import { MINE_DEFAULT_FILTER, TASK_FILTER_FIELDS, taskFilterGroupSchema } from '@/tasks/taskFilter'
import type { TaskFilterClause, TaskFilterField, TaskFilterGroup } from '@/tasks/taskFilter'
import { TASK_GROUPS, TASK_SORTS } from '@/tasks/constants'

export { FILTER_FIELDS, FILTER_OPS, NAMING_FILTER_VALUES, PUBLISHED_FILTER_VALUES, REVIEW_FILTER_VALUES, VERSION_REVIEW_VALUES, filterGroupSchema, versionFilterSchema }
export type { FilterClause, FilterField, FilterGroup, FilterOp, VersionFilter, VersionReviewValue }

/** How the file list can be grouped (contract §5). */
export const GROUP_BYS = ['none', 'type', 'class', 'status', 'review', 'published', 'source', 'folder'] as const
export type GroupBy = (typeof GROUP_BYS)[number]
export const GROUP_LABEL: Record<GroupBy, string> = { none: 'No grouping', type: 'Type', class: 'Class', status: 'File status', review: 'Review', published: 'Published', source: 'Source', folder: 'Folder' }

/** `group=type` in the URL; anything unknown means no grouping. */
export const readGroupBy = (params: URLSearchParams): GroupBy => {
  const g = params.get('group')
  return (GROUP_BYS as readonly string[]).includes(g ?? '') ? (g as GroupBy) : 'none'
}

export const EMPTY_FILTER: FilterGroup = { mode: 'all', clauses: [] }

/** The ops a field can use (review, published and naming only know is / is-not). */
export function opsFor(field: FilterField): readonly FilterOp[] {
  return field === 'review' || field === 'published' || field === 'naming' ? ['is', 'is-not'] : FILTER_OPS
}

/** `is`/`contains` and their negations: the "not" toggle flips between them. */
export const negate = (op: FilterOp): FilterOp => (op === 'is' ? 'is-not' : op === 'is-not' ? 'is' : op === 'contains' ? 'not-contains' : 'contains')
export const isNegated = (op: FilterOp): boolean => op === 'is-not' || op === 'not-contains'

export interface ScopedFilterClause {
  field: string
  op: string
  value: string
}

export interface ScopedFilterGroup<C extends ScopedFilterClause = ScopedFilterClause> {
  mode: 'all' | 'any'
  clauses: C[]
}

/** Generic URL-param codec (`mode=any&c=field:op:value`, split on first two colons). Invalid clauses are dropped. */
export function readScopedFilter<C extends ScopedFilterClause>(
  params: URLSearchParams,
  schema: z.ZodType<ScopedFilterGroup<C>>,
  opts: { param?: string; modeParam?: string; maxClauses?: number } = {},
): ScopedFilterGroup<C> {
  const param = opts.param ?? 'c'
  const modeParam = opts.modeParam ?? 'mode'
  const maxClauses = opts.maxClauses ?? MAX_FILTER_CLAUSES
  const clauses: C[] = []
  for (const raw of params.getAll(param)) {
    const i = raw.indexOf(':')
    const j = raw.indexOf(':', i + 1)
    if (i < 0 || j < 0) continue
    const parsed = schema.safeParse({
      mode: 'all',
      clauses: [{ field: raw.slice(0, i), op: raw.slice(i + 1, j), value: raw.slice(j + 1) }],
    })
    if (parsed.success && parsed.data.clauses[0] && clauses.length < maxClauses) {
      clauses.push(parsed.data.clauses[0])
    }
  }
  return { mode: params.get(modeParam) === 'any' ? 'any' : 'all', clauses }
}

/** Generic URL-param writer for stacked filters. */
export function writeScopedFilter<C extends ScopedFilterClause>(
  params: URLSearchParams,
  group: ScopedFilterGroup<C>,
  opts: { param?: string; modeParam?: string } = {},
): void {
  const param = opts.param ?? 'c'
  const modeParam = opts.modeParam ?? 'mode'
  params.delete(param)
  params.delete(modeParam)
  for (const c of group.clauses) params.append(param, `${c.field}:${c.op}:${c.value}`)
  if (group.clauses.length > 0 && group.mode === 'any') params.set(modeParam, 'any')
}

/**
 * Updates URL search params: defaults to `window.history.replaceState` for client-queried views
 * (instant updates with no server round-trip), or `router.replace` when `mode === 'router'`.
 */
export function updateUrlParams(
  pathname: string,
  params: URLSearchParams,
  opts: { mode?: 'replaceState' | 'router'; router?: { replace: (href: string, o?: { scroll?: boolean }) => void } } = {},
): void {
  const qs = params.toString()
  const href = qs ? `${pathname}?${qs}` : pathname
  if (opts.mode === 'router' && opts.router) {
    opts.router.replace(href, { scroll: false })
  } else if (typeof window !== 'undefined') {
    window.history.replaceState(null, '', href)
  }
}

/** `mode=any&c=tag:is:wip&c=path:contains:enemies` (repeatable `c`, split on the first two colons). */
export function writeFilter(params: URLSearchParams, group: FilterGroup): void {
  writeScopedFilter(params, group)
}

/** Reads the filter from the URL. Anything invalid is dropped, never thrown. */
export function readFilter(params: URLSearchParams): FilterGroup {
  return readScopedFilter(params, filterGroupSchema)
}

export const sameFilter = (a: FilterGroup, b: FilterGroup): boolean => JSON.stringify(a) === JSON.stringify(b)

export const FIELD_LABEL: Record<FilterField, string> = {
  name: 'Name',
  path: 'Path',
  type: 'Type',
  class: 'Class',
  tag: 'Tag',
  status: 'File status',
  review: 'Review',
  published: 'Published',
  source: 'Source',
  naming: 'Naming',
}
export const OP_LABEL: Record<FilterOp, string> = { is: 'is', 'is-not': 'is not', contains: 'contains', 'not-contains': 'does not contain' }

/** Saved views (profile preferences): the browser's layout, sort, filter and folder under a name. */
export const MAX_VIEWS = 50
export const savedViewSchema = z.strictObject({
  /** Views saved before tasks had their own have none: they are file views. */
  scope: z.literal('files').optional(),
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(60),
  layout: z.enum(['grid', 'list']),
  sort: z.strictObject({ key: z.enum(['name', 'relPath', 'size', 'assetType', 'mtimeMs']), dir: z.enum(['asc', 'desc']) }),
  filters: filterGroupSchema,
  folder: z.string().max(500).optional(),
  /** The folder is in GameMaker's IDE tree (true) or on disk (absent or false: views saved before the IDE tree were all on disk). */
  gmIde: z.boolean().optional(),
  groupBy: z.enum(GROUP_BYS).optional(),
})
export type SavedView = z.infer<typeof savedViewSchema>

/* ---------------------------------------------------------------- task views and the task filter */

export { TASK_FILTER_FIELDS, taskFilterGroupSchema }
export type { TaskFilterClause, TaskFilterField, TaskFilterGroup }

export const TASK_FIELD_LABEL: Record<TaskFilterField, string> = { status: 'Status', assignee: 'Assignee', priority: 'Priority', label: 'Label', milestone: 'Milestone', due: 'Due', linked: 'Linked to', text: 'Text', sync: 'Tracker' }

/** The server's own sort and group keys. */
export const TASK_SORT_KEYS = TASK_SORTS
/** The browser's group menu. The server also groups by `when` and `project` (My tasks); UX/UI adds them here with their labels. */
export const TASK_GROUP_BYS = ['status', 'assignee', 'milestone', 'label', 'priority', 'when', 'project'] as const satisfies readonly (typeof TASK_GROUPS)[number][]
/** Board columns. `when` (the due-date groups of My tasks) is read-only: a card does not move between them. */
export const TASK_BOARD_BYS = ['status', 'assignee', 'milestone', 'when'] as const
/** The columns each page offers. */
export const PROJECT_BOARD_BYS = ['status', 'assignee', 'milestone'] as const
export const MINE_BOARD_BYS = ['status', 'when'] as const

export const taskViewSchema = z.strictObject({
  scope: z.literal('tasks'),
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(60),
  layout: z.enum(['list', 'board']),
  sort: z.strictObject({ key: z.enum(TASK_SORT_KEYS), dir: z.enum(['asc', 'desc']) }),
  filters: taskFilterGroupSchema,
  groupBy: z.enum(TASK_GROUP_BYS).optional(),
  boardBy: z.enum(TASK_BOARD_BYS).optional(),
  /** Every project (My tasks) rather than the current one. */
  allProjects: z.literal(true).optional(),
})
export type TaskView = z.infer<typeof taskViewSchema>
/** Both kinds are kept in one list: 50 in all, names unique within a kind. */
export type AnyView = SavedView | TaskView
export const isTaskView = (v: AnyView): v is TaskView => v.scope === 'tasks'
export const fileViews = (all: readonly AnyView[]): SavedView[] => all.filter((v): v is SavedView => !isTaskView(v))
export const taskViews = (all: readonly AnyView[]): TaskView[] => all.filter(isTaskView)

/** The task filter in the URL, in the same grammar as the file filter. Anything invalid is dropped. */
export function readTaskFilter(params: URLSearchParams): TaskFilterGroup {
  return readScopedFilter(params, taskFilterGroupSchema)
}

export function writeTaskFilter(params: URLSearchParams, group: TaskFilterGroup): void {
  writeScopedFilter(params, group)
}

/**
 * A link into My tasks with `extra` clauses on top of its default filter. It always says `v=1` and
 * `assignee:is:me`: without `v` the page shows its defaults, and without the assignee clause it would
 * list everyone's tasks in every project. A `status:is` clause in `extra` replaces the default
 * not-done / not-cancelled clauses (they would add nothing). Grouped by when, as the page's default.
 */
export function mineHref(extra: readonly TaskFilterClause[] = []): string {
  const ownStatus = extra.some((c) => c.field === 'status' && c.op === 'is')
  const clauses: TaskFilterClause[] = []
  for (const c of [...MINE_DEFAULT_FILTER.clauses.filter((d) => !(ownStatus && d.field === 'status')), ...extra]) {
    if (!clauses.some((k) => k.field === c.field && k.op === c.op && k.value === c.value)) clauses.push(c)
  }
  const p = new URLSearchParams({ v: '1' })
  writeTaskFilter(p, { mode: 'all', clauses })
  p.set('group', 'when')
  return `/tasks/mine?${p}`
}

/** Keeps the valid views, drops duplicate names within a kind (case-insensitive, first wins) and caps the list at 50. */
export function cleanViews(raw: unknown): AnyView[] {
  if (!Array.isArray(raw)) return []
  const seenName = new Set<string>()
  const seenId = new Set<string>()
  const out: AnyView[] = []
  for (const item of raw) {
    const p = (item as { scope?: unknown } | null)?.scope === 'tasks' ? taskViewSchema.safeParse(item) : savedViewSchema.safeParse(item)
    if (!p.success) continue
    const key = `${p.data.scope ?? 'files'}:${p.data.name.toLowerCase()}`
    if (seenName.has(key) || seenId.has(p.data.id)) continue
    seenName.add(key)
    seenId.add(p.data.id)
    out.push(p.data)
    if (out.length >= MAX_VIEWS) break
  }
  return out
}
