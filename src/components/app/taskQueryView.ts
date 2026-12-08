/**
 * The task list and board as data: filter wording, the query URL, grouping rows under the server's
 * counts, and what a board move sends. A plain module (no 'use client'), so tests can read it.
 */
import type { TaskFilterClause, TaskFilterField, TaskFilterGroup } from '@/prefs/filterState'
import { TASK_FIELD_LABEL } from '@/prefs/filterState'

import type { Move } from './taskApi'
import type { Named, TaskOptions } from './taskDetailView'
import { PRIORITY_LABEL, TASK_PRIORITIES, TASK_STATUSES, localDay, statusWord } from './tasksView'
import type { PersonView } from '@/tasks/people'
import type { TrackerKind } from '@/tasks/providers/tracker'
import { taskWhen } from '@/tasks/taskFilter'

export type { PersonView, TrackerKind }

export type TaskSyncBadgeState = 'in-step' | 'unsent' | 'conflict' | 'remote-missing' | 'pending-create'

export interface TaskRowSync {
  kind: TrackerKind
  /** Display item ref (e.g. '#12' or 'PROJ-123'); empty string for 'pending-create' before an item exists. */
  ref: string
  state: TaskSyncBadgeState
  url: string
  /** True when an offline Send for this task is queued in pendingSends and will be offered when online. */
  queuedResend?: boolean
}

/** One row as /runtime/tasks/query sends it: people, labels and the milestone are ids. */
export interface QueryRow {
  id: number
  title: string
  status: string
  priority: string
  dueDate: string | null
  milestone: number | null
  asset: number | null
  version: number | null
  assignees: number[]
  /** The Assignees column as people: profiles, the linked item's assignees, and "me" as the tracker account (src/tasks/people.ts). */
  people?: PersonView[]
  labels: number[]
  fileCount: number
  updatedAt: string
  /** Tracker sync state for linked or pending-create tasks; null/undefined for purely local tasks. */
  sync?: TaskRowSync | null
  /** With every project searched (My tasks): which project the task is in. */
  project?: number
  projectName?: string
}
/** The My tasks chips: how many rows each quick filter would show. */
export interface QuickCounts {
  overdue: number
  today: number
  next7Days: number
  inProgress: number
  inReview: number
  blocked: number
}
export interface GroupCount {
  key: string | number | null
  count: number
}
export interface QueryPage {
  rows: QueryRow[]
  nextCursor: string | null
  /** The whole filtered set, over all pages. */
  total: number
  /** With a text filter the total and the group counts stop at 1,000: they are then "at least". */
  capped?: boolean
  /** A 1 or 2 character search looks at titles only. */
  titleOnly?: boolean
  groups?: GroupCount[]
  quick?: QuickCounts
}

export const WHEN_WORD: Record<string, string> = { overdue: 'Overdue', today: 'Today', 'next-7-days': 'Next 7 days', later: 'Later', none: 'No due date', earlier: 'Earlier (finished)' }

const opt = (list: Named[]) => list.map((x) => ({ value: String(x.id), label: x.name }))

/** The values a field offers, or null when it is typed. */
export function valueChoices(field: TaskFilterField, o: TaskOptions): { value: string; label: string }[] | null {
  switch (field) {
    case 'status':
      return TASK_STATUSES.map((s) => ({ value: s, label: statusWord(s) }))
    case 'priority':
      return TASK_PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p]! }))
    case 'assignee':
      return [{ value: 'me', label: 'Me' }, { value: 'none', label: 'Nobody' }, ...opt(o.profiles)]
    case 'label':
      return [{ value: 'none', label: 'No label' }, ...opt(o.labels)]
    case 'milestone':
      return [{ value: 'none', label: 'No milestone' }, ...opt(o.milestones)]
    case 'due':
      return [{ value: 'overdue', label: 'Overdue' }, { value: 'today', label: 'Today' }, { value: 'next-7-days', label: 'Next 7 days' }, { value: 'this-week', label: 'In the next 7 days' }, { value: 'none', label: 'No date' }, { value: 'day', label: 'On a day…' }]
    case 'linked':
      return [...o.assets.map((a) => ({ value: `asset:${a.id}`, label: `Asset: ${a.name}` })), ...o.versions.map((v) => ({ value: `version:${v.id}`, label: `Version: ${v.name}` }))]
    case 'sync':
      return [
        { value: 'unsent', label: 'Not sent' },
        { value: 'conflict', label: 'Needs a choice' },
        { value: 'in-step', label: 'In step' },
        { value: 'remote-missing', label: 'Gone on tracker' },
        { value: 'pending-create', label: 'Will create' },
        { value: 'local', label: 'Local' },
      ]
    default:
      return null
  }
}

/** Due values that links set but the value menu does not offer (it already has this-week, the same days). */
const LINK_ONLY_DUE: Record<string, string> = { soon: 'Soon (today to 6 days ahead)' }

export function describeTaskClause(c: TaskFilterClause, o: TaskOptions, opLabel: Record<string, string>): string {
  const said = c.op === 'contains' || c.op === 'not-contains' ? undefined : (valueChoices(c.field, o)?.find((x) => x.value === c.value)?.label ?? (c.field === 'due' ? LINK_ONLY_DUE[c.value] : undefined))
  return `${TASK_FIELD_LABEL[c.field]} ${opLabel[c.op] ?? c.op} ${said ?? c.value}`
}

export function queryUrl(project: number | 'all', filter: TaskFilterGroup, opts: { sort: string; dir: 'asc' | 'desc'; group?: string; cursor?: string | null; limit?: number; quick?: boolean }): string {
  const p = new URLSearchParams({ project: String(project), filter: JSON.stringify(filter), sort: (opts.dir === 'desc' ? '-' : '') + opts.sort, limit: String(opts.limit ?? 100) })
  if (opts.group) p.set('group', opts.group)
  if (opts.quick) p.set('quick', '1')
  if (opts.cursor) p.set('cursor', opts.cursor)
  return `/runtime/tasks/query?${p}`
}

/** The column or group heading of a key. */
export function groupLabel(by: string, key: string | number | null, o: TaskOptions): string {
  if (by === 'status') return statusWord(String(key))
  if (by === 'priority') return PRIORITY_LABEL[String(key ?? 'none')] ?? String(key)
  if (by === 'when') return WHEN_WORD[String(key)] ?? String(key)
  if (by === 'project') return o.projects.find((x) => x.id === Number(key))?.name ?? `Project ${key}`
  const list = by === 'assignee' ? o.profiles : by === 'milestone' ? o.milestones : o.labels
  if (key === null) return by === 'assignee' ? 'Unassigned' : by === 'milestone' ? 'No milestone' : 'No label'
  return list.find((x) => x.id === Number(key))?.name ?? `#${key}`
}

/** The keys a row sits under: a task with two assignees (or labels) is in both. */
export function rowKeys(by: string, r: QueryRow, today = localDay()): (string | number | null)[] {
  if (by === 'when') return [taskWhen({ dueDate: r.dueDate, status: r.status } as never, today)]
  if (by === 'project') return [r.project ?? null]
  if (by === 'status') return [r.status]
  if (by === 'priority') return [r.priority]
  if (by === 'milestone') return [r.milestone]
  const ids = by === 'assignee' ? r.assignees : r.labels
  return ids.length ? ids : [null]
}

/** A server count as words; a capped one is a lower bound. */
export const countText = (n: number, capped = false) => `${n.toLocaleString('en-US')}${capped ? '+' : ''}`

/** The count in a group or column heading, with how many are loaded when that is fewer. */
export function loadedText(loaded: number, count: number, capped = false): string {
  // Rows are exact, so a capped count is never shown below what is on screen.
  const n = Math.max(count, loaded)
  return loaded < n ? `${loaded} of ${countText(n, capped)} loaded` : countText(n, capped)
}

export interface Group {
  key: string | number | null
  label: string
  /** How many match on the server; the rows may be fewer until more are loaded. */
  count: number
  rows: QueryRow[]
}

/**
 * The loaded rows under their groups, with the server's counts. `always` lists keys that appear even
 * when empty, so a board keeps its columns as drop targets.
 */
export function groupRows(by: string, rows: QueryRow[], counts: GroupCount[], o: TaskOptions, always: (string | number | null)[] = []): Group[] {
  const keys: (string | number | null)[] = [...always]
  for (const g of counts) if (!keys.includes(g.key)) keys.push(g.key)
  for (const r of rows) for (const k of rowKeys(by, r)) if (!keys.includes(k)) keys.push(k)
  return keys.map((key) => {
    const mine = rows.filter((r) => rowKeys(by, r).includes(key))
    return { key, label: groupLabel(by, key, o), count: counts.find((g) => g.key === key)?.count ?? mine.length, rows: mine }
  })
}

export function boardKeys(by: string, o: TaskOptions): (string | number | null)[] {
  if (by === 'status') return [...TASK_STATUSES]
  if (by === 'when') return ['overdue', 'today', 'next-7-days', 'later', 'none']
  return [...(by === 'assignee' ? o.profiles : o.milestones).map((x) => x.id), null]
}

/** What moving a card from one column to another sends. */
export function moveBody(by: 'status' | 'assignee' | 'milestone', row: QueryRow, from: string | number | null, to: string | number | null): Move {
  return { field: by, ...(by === 'assignee' ? { from } : {}), value: to, expectedUpdatedAt: row.updatedAt }
}

/** The row and the counts as they are after a move. */
export function applyMove(by: 'status' | 'assignee' | 'milestone', row: QueryRow, from: string | number | null, to: string | number | null, updatedAt: string): QueryRow {
  if (by === 'status') return { ...row, status: String(to), updatedAt }
  if (by === 'milestone') return { ...row, milestone: to === null ? null : Number(to), updatedAt }
  const kept = row.assignees.filter((a) => a !== from)
  return { ...row, assignees: to === null || kept.includes(Number(to)) ? kept : [...kept, Number(to)], updatedAt }
}
