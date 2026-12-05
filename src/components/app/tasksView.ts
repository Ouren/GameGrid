/**
 * What the task screens share: row shapes, status and priority words, and due-date wording. A plain
 * module (no 'use client'), so server pages and client components both read it.
 */
import { statusWord } from './taskStatus'

export const TASK_STATUSES = ['backlog', 'todo', 'in-progress', 'in-review', 'blocked', 'done', 'cancelled'] as const
export const TASK_PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

/** Shape + word, so neither status nor priority depends on colour. */
export const STATUS_GLYPH: Record<string, string> = { backlog: '◌', todo: '○', 'in-progress': '◑', 'in-review': '◕', blocked: '■', done: '✓', cancelled: '⊘' }
export const STATUS_COLOR: Record<string, string> = { backlog: 'gray', todo: 'gray', 'in-progress': 'blue', 'in-review': 'violet', blocked: 'red', done: 'green', cancelled: 'gray' }
export const PRIORITY_LABEL: Record<string, string> = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' }
export const PRIORITY_GLYPH: Record<string, string> = { none: '', low: '▽', medium: '◇', high: '△', urgent: '▲' }

export { statusWord }

/** The reference a commit can name later (T2). Takes the task's `ref`, not its id. */
export const taskRef = (ref: number) => `GGT-${ref}`

/** Today in the machine's own calendar, as YYYY-MM-DD. */
export function localDay(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

/** Adds whole days to a YYYY-MM-DD, without ever passing through a local time. */
export function addDays(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`)
  return Number.isFinite(t) ? new Date(t + n * 86_400_000).toISOString().slice(0, 10) : day
}

export type DueState = 'none' | 'overdue' | 'soon' | 'later'

/** "Soon" is today through today plus 6, the same window as the "this week" filter. A done task is never overdue. */
export function dueState(due: string | null | undefined, status: string, today = localDay()): DueState {
  if (!due) return 'none'
  if (status === 'done') return 'later'
  if (due < today) return 'overdue'
  return due <= addDays(today, 6) ? 'soon' : 'later'
}

export function dueText(due: string | null | undefined, status: string, today = localDay()): string {
  if (!due) return ''
  const s = dueState(due, status, today)
  if (s === 'overdue') return `Overdue: ${due}`
  if (s === 'soon') return due === today ? `Due today: ${due}` : `Due soon: ${due}`
  return due
}

/** A colour that is safe to put in a style, or null. */
export const safeColor = (c: unknown): string | null => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : null)

/** Target option for creating a task on a connected tracker at the same time it is saved locally. */
export interface CreateTargetOption {
  connectionId: number
  kind: string
  repo: string
}

/** A project's connected tracker state needed by the Tasks list and New task card. */
export interface ProjectTrackerInfo {
  hasConnection: boolean
  createTarget: CreateTargetOption | null
  availableTargets: CreateTargetOption[]
}
