/**
 * The task change log, `task-events` (contract §2, decisions 2-3, D). One row per changed field on
 * update, one `create` row on create, one `delete` row on delete. Written through the local API
 * in the caller's request, so it commits or rolls back with the change it records. Server only.
 */
import type { Payload, PayloadRequest } from 'payload'

import { readProfileCookie } from '../profiles'
import { TASK_LIMITS } from './constants'
import { idOf, idsOf } from './validate'

type Doc = Record<string, unknown>

/** Fields whose changes are logged, and how a value is turned into a small, safe log value. */
const SCALARS = ['title', 'status', 'priority', 'dueDate', 'project', 'milestone', 'asset', 'version'] as const
const LISTS = ['assignees', 'labels', 'files'] as const
/** Logged as "edited" only: the content never goes into the log. */
const OPAQUE = ['description', 'customFields'] as const

export interface TaskEventRow {
  field: string
  from: unknown
  to: unknown
}

const ID_FIELDS = new Set(['project', 'milestone', 'asset', 'version'])

function scalar(field: string, v: unknown): unknown {
  if (v === undefined || v === null || v === '') return null
  if (ID_FIELDS.has(field)) return idOf(v)
  if (field === 'title') return String(v).slice(0, TASK_LIMITS.titleMax)
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : null
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The most of an old description the log keeps when it was replaced by a link (T2 lead decision 2). */
export const KEPT_DESCRIPTION_MAX = 64 * 1024

/**
 * What changed between two versions of a task. Empty for a no-op update. With `keepOld` (a link
 * replacing local text), the description row keeps the old document in `from`, up to 64 KB.
 */
export function diffTask(before: Doc, after: Doc, opts: { keepOld?: boolean } = {}): TaskEventRow[] {
  const rows: TaskEventRow[] = []
  for (const f of SCALARS) {
    const a = scalar(f, before[f])
    const b = scalar(f, after[f])
    if (a !== b) rows.push({ field: f, from: a, to: b })
  }
  for (const f of LISTS) {
    const a = idsOf(before[f]).sort((x, y) => x - y)
    const b = idsOf(after[f]).sort((x, y) => x - y)
    if (!sameJson(a, b)) rows.push({ field: f, from: a, to: b })
  }
  for (const f of OPAQUE) {
    if (sameJson(before[f], after[f])) continue
    const old = before[f] ?? null
    const keep = opts.keepOld && f === 'description' && old !== null && JSON.stringify(old).length <= KEPT_DESCRIPTION_MAX
    rows.push({ field: f, from: keep ? old : null, to: null })
  }
  return rows
}

/**
 * Who made the change: an explicit profile set by server code (`req.context.ggProfileId`), else the
 * profile cookie on a REST request, else nobody.
 */
export function profileOf(req: PayloadRequest | undefined): number | null {
  const explicit = idOf((req?.context as { ggProfileId?: unknown } | undefined)?.ggProfileId)
  if (explicit !== null) return explicit
  const headers = (req as { headers?: Headers } | undefined)?.headers
  if (!headers || typeof headers.get !== 'function') return null
  return idOf(readProfileCookie({ headers }))
}

export async function writeTaskEvents(payload: Payload, req: PayloadRequest | undefined, task: Doc, rows: TaskEventRow[]): Promise<void> {
  if (!rows.length) return
  const at = new Date().toISOString()
  const profile = profileOf(req)
  // The task's lasting number (File IO's `ref`): row ids can be reused after a delete, refs never are.
  const taskId = idOf(task.ref) ?? idOf(task)
  const taskTitle = String(task.title ?? '').slice(0, TASK_LIMITS.titleMax)
  // Changes the sync engine applies on behalf of GitHub are marked as such (T2 contract §1).
  const source = (req?.context as { ggSource?: unknown } | undefined)?.ggSource === 'github' ? 'github' : 'local'
  for (const r of rows) {
    await payload.create({
      collection: 'task-events' as never,
      data: { task: taskId, taskTitle, at, source, ...(profile !== null ? { profile } : {}), field: r.field, from: r.from ?? null, to: r.to ?? null } as never,
      req,
      depth: 0,
    })
  }
}

/** The log for one task (by its `ref`), newest first. */
export async function taskEvents(payload: Payload, taskRef: number, limit = 200) {
  const res = await payload.find({ collection: 'task-events' as never, where: { task: { equals: taskRef } } as never, sort: '-id', limit, depth: 0 })
  return res.docs as unknown as { id: number; task: number; taskTitle: string; at: string; source?: 'local' | 'github'; profile?: number | null; field: string; from: unknown; to: unknown }[]
}
