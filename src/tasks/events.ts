/**
 * The task change log, `task-events` (contract §2, decisions 2-3, D). One row per changed field on
 * update, one `create` row on create, one `delete` row on delete. Written through the local API
 * in the caller's request, so it commits or rolls back with the change it records. Server only.
 */
import type { Payload, PayloadRequest } from 'payload'

import { readProfileCookie } from '../profiles'
import { TASK_LIMITS } from './constants'
import { capUtf8, sliceWhole } from './remoteText'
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

/** An old description for the history: whole when it fits in 64 KB, else its leading blocks, marked truncated. */
export function keptDescription(old: unknown): unknown {
  const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8')
  if (size(old) <= KEPT_DESCRIPTION_MAX) return old
  const blocks = Array.isArray((old as { content?: unknown })?.content) ? ((old as { content: unknown[] }).content) : []
  const doc: { type: 'doc'; content: unknown[] } = { type: 'doc', content: [] }
  for (const b of blocks) {
    doc.content.push(b)
    if (size({ truncated: true, doc }) > KEPT_DESCRIPTION_MAX) {
      doc.content.pop()
      break
    }
  }
  if (!doc.content.length && blocks.length) {
    // The first block alone is too big: keep its text, capped, rather than nothing.
    const texts: string[] = []
    const walk = (n: unknown) => {
      if (!n || typeof n !== 'object') return
      const node = n as { text?: unknown; content?: unknown[] }
      if (typeof node.text === 'string') texts.push(node.text)
      for (const c of node.content ?? []) walk(c)
    }
    walk(blocks[0])
    // Capped on the SERIALISED size: quotes, backslashes and control characters grow in JSON.
    let text = capUtf8(texts.join(' '), KEPT_DESCRIPTION_MAX)
    const fits = (s: string) => size({ truncated: true, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: s }] }] } }) <= KEPT_DESCRIPTION_MAX
    while (text && !fits(text)) text = sliceWhole(text, Math.floor(text.length * 0.9))
    if (text) doc.content.push({ type: 'paragraph', content: [{ type: 'text', text }] })
  }
  return { truncated: true, doc }
}

/**
 * What changed between two versions of a task. Empty for a no-op update. With `keepOld` (a link
 * replacing local text), the description row keeps the old document in `from`. Past 64 KB it keeps
 * as many leading blocks as fit, as `{ truncated: true, doc }`: capped, never dropped (review 12).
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
    const kept = opts.keepOld && f === 'description' && old !== null ? keptDescription(old) : null
    rows.push({ field: f, from: kept, to: null })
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
  // Changes the sync engine applies on behalf of a tracker carry its provider id in req.context.ggSource.
  const rawSource = (req?.context as { ggSource?: unknown } | undefined)?.ggSource
  const source = typeof rawSource === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(rawSource) ? rawSource : 'local'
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
  return res.docs as unknown as { id: number; task: number; taskTitle: string; at: string; source?: string; profile?: number | null; field: string; from: unknown; to: unknown }[]
}
