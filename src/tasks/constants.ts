/**
 * Task values and limits (docs/contracts/tasks-t1.md §1, final clarifications). Pure: no Payload,
 * so the browser can import it too.
 */
export const TASK_STATUSES = ['backlog', 'todo', 'in-progress', 'in-review', 'blocked', 'done', 'cancelled'] as const
/** The statuses that mean the work is over. */
export const CLOSED_STATUSES: readonly string[] = ['done', 'cancelled']
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

export const MILESTONE_STATES = ['open', 'closed'] as const

export const TASK_LIMITS = {
  titleMax: 256,
  assignees: 20,
  labels: 30,
  files: 200,
  labelNameMax: 50,
  milestoneTitleMax: 120,
  milestoneDescriptionMax: 4000,
  /** The plain text kept for search: the first characters of the description. */
  descriptionTextMax: 20_000,
  /** A review note is at most this long (MAX_NOTE_LENGTH in src/collections/Review.ts). */
  reviewNoteMax: 4000,
} as const

/** "Due soon" and the this-week filter: today through today + 6, in the local calendar. */
export const DUE_SOON_DAYS = 6

export const MY_TASKS_PER_BUCKET = 20

/** Sort keys of /runtime/tasks/query (`sort=key` ascending, `sort=-key` descending; default `-updated`). */
export const TASK_SORTS = ['title', 'status', 'priority', 'due', 'milestone', 'project', 'updated', 'created', 'id'] as const
export type TaskSort = (typeof TASK_SORTS)[number]

/** Group keys of /runtime/tasks/query (`group=key`). */
export const TASK_GROUPS = ['status', 'assignee', 'milestone', 'label', 'priority', 'when', 'project'] as const
export type TaskGroupBy = (typeof TASK_GROUPS)[number]

/** "Next 7 days" (My tasks' When group and the `next-7-days` due filter): tomorrow through today + 7. */
export const NEXT_DAYS = 7

/**
 * The When groups, in order: each task falls in exactly one. Overdue is open work due before today;
 * closed work due before today is `earlier`. Today, next 7 days and later hold any status.
 */
export const TASK_WHEN_KEYS = ['overdue', 'today', 'next-7-days', 'later', 'none', 'earlier'] as const
export type TaskWhen = (typeof TASK_WHEN_KEYS)[number]

export const MAX_QUERY_LIMIT = 200

/**
 * Text search shorter than this (in characters, i.e. code points) looks at titles only; from this
 * length on it searches titles and descriptions through the trigram index (contract, speed fixes 2).
 */
export const TEXT_DESCRIPTION_MIN_CHARS = 3

/** Counts under an expensive (text) filter stop here; past it the reply says `capped: true` ("1,000+"). */
export const TASK_COUNT_CAP = 1000

export const isTaskStatus = (v: unknown): v is TaskStatus => typeof v === 'string' && (TASK_STATUSES as readonly string[]).includes(v)
export const isTaskPriority = (v: unknown): v is TaskPriority => typeof v === 'string' && (TASK_PRIORITIES as readonly string[]).includes(v)
