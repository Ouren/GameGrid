/**
 * One task, one issue (docs/integrations/github-hybrid-tasks.md): a linked task has one set of fields,
 * edited locally at any time, and synced by state. For each synced field the link keeps `base`: the
 * field as both sides held it the last time they agreed, in each side's own terms (a key). Then:
 *
 *  - only the tracker changed it: the task takes the tracker's value;
 *  - only the task changed it: it is unsent, listed for Send;
 *  - both changed it: the same value now counts as agreement; otherwise it is a conflict, and the
 *    person chooses (resolveField).
 *
 * Nothing here talks to a tracker: the engine passes the mirror row it read, and Send (writes.ts) works
 * out the changes. Tracker-neutral: a mirror row has the same shape for any tracker. Server only.
 */
import { createHash } from 'node:crypto'

import type { Payload, PayloadRequest } from 'payload'

import { nameKeyOf } from '../../collections/TaskCollections'
import type { NoteDoc } from '../../model/noteBody'
import { TASK_LIMITS } from '../constants'
import { mirrorBodyDoc } from '../markdownBody'
import { docToMarkdown, normaliseMarkdown } from '../markdownOut'
import { taskTitleFromRemote } from '../remoteText'
import { idOf, idsOf } from '../validate'

type Doc = Record<string, unknown> & { id: number }

/** The fields a link keeps in step, in the order the page lists them. */
export const SYNC_FIELDS = ['title', 'description', 'state', 'assignees', 'labels', 'milestone'] as const
export type SyncField = (typeof SYNC_FIELDS)[number]

/** The last agreement, per field, in each side's terms. */
export interface SyncBase {
  v: 2
  local: Partial<Record<SyncField, string>>
  remote: Partial<Record<SyncField, string>>
  /**
   * Not stored: a link from before (read mode) kept the values the sync last wrote onto the task
   * (`{ title, description, status, assignees }`), or nothing. Until each field has its own entry, the
   * old rule holds for those four: the tracker wins unless the task changed since.
   */
  legacy?: { from: Record<string, unknown> | null }
}

export type FieldState = 'same' | 'unsent' | 'conflict'

/** A key that no value has: makes a side count as changed, so a first difference is never lost silently. */
const UNSEEN = '\u0000unseen'

const fold = (s: string) => s.trim().toLowerCase()
const listKey = (xs: string[]) => JSON.stringify([...new Set(xs.map(fold))].sort())
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32)
const bodyKey = (markdown: string) => `md:${hash(normaliseMarkdown(markdown))}`

export function baseOf(link: Record<string, unknown> | undefined): SyncBase {
  const b = link?.base as Partial<SyncBase> | null | undefined
  if (b && b.v === 2 && b.local && b.remote) return { v: 2, local: { ...b.local }, remote: { ...b.remote } }
  return { v: 2, local: {}, remote: {}, legacy: { from: b && typeof b === 'object' ? (b as Record<string, unknown>) : null } }
}

const LEGACY: ReadonlySet<SyncField> = new Set(['title', 'description', 'state', 'assignees'])

/** Has the task changed this field since a read-mode sync last wrote it? */
function changedSinceLegacy(f: SyncField, task: Doc, from: Record<string, unknown>): boolean {
  switch (f) {
    case 'title':
      return String(task.title ?? '') !== String(from.title ?? '')
    case 'description':
      return JSON.stringify(task.description ?? null) !== JSON.stringify(from.description ?? null)
    case 'state':
      return (task.status === 'done') !== (from.status === 'done')
    case 'assignees':
      return JSON.stringify(idsOf(task.assignees).sort((a, b) => a - b)) !== JSON.stringify(idsOf(from.assignees).sort((a, b) => a - b))
    default:
      return true
  }
}

/** What a task's fields mean on the tracker's side. */
export interface SyncContext {
  /** Profile id → the tracker login it is matched to. */
  loginOf: Map<number, string>
  /** Folded login → the profile matched to it (that still exists). */
  profileOf: Map<string, number>
  /** The task's labels: id → name. */
  labelNames: Map<number, string>
  /** The task's milestone title, or null. */
  milestoneTitle: string | null
}

export async function contextFor(payload: Payload, req: PayloadRequest | undefined, conn: Record<string, unknown>, task: Doc): Promise<SyncContext> {
  const map = Array.isArray(conn.loginMap) ? (conn.loginMap as { login: string; profile: number }[]) : []
  const ids = [...new Set(map.map((e) => Number(e.profile)).filter((n) => Number.isInteger(n) && n > 0))]
  const known = ids.length ? new Set((await payload.find({ collection: 'profiles', where: { id: { in: ids } }, limit: 0, depth: 0, req } as never)).docs.map((p) => Number((p as unknown as Doc).id))) : new Set<number>()
  const loginOf = new Map<number, string>()
  const profileOf = new Map<string, number>()
  for (const e of map) {
    if (!known.has(Number(e.profile))) continue
    loginOf.set(Number(e.profile), String(e.login))
    profileOf.set(fold(String(e.login)), Number(e.profile))
  }
  const labelIds = idsOf(task.labels)
  const labels = labelIds.length ? ((await payload.find({ collection: 'task-labels', where: { id: { in: labelIds } }, limit: 0, depth: 0, req } as never)).docs as unknown as Doc[]) : []
  const milestoneId = idOf(task.milestone)
  const milestone = milestoneId ? ((await payload.find({ collection: 'milestones', where: { id: { equals: milestoneId } }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined) : undefined
  return { loginOf, profileOf, labelNames: new Map(labels.map((l) => [l.id, String(l.name)])), milestoneTitle: milestone ? String(milestone.title) : null }
}

/** The task's matched logins (a profile with no match has no tracker side). */
const localLogins = (task: Doc, ctx: SyncContext) => idsOf(task.assignees).flatMap((p) => (ctx.loginOf.has(p) ? [ctx.loginOf.get(p)!] : []))
/** The tracker's logins that are matched to a profile: only those are the task's to agree with. */
const remoteLogins = (item: Doc, ctx: SyncContext) => (Array.isArray(item.assignees) ? (item.assignees as string[]) : []).filter((l) => ctx.profileOf.has(fold(l)))
const remoteLabels = (item: Doc) => (Array.isArray(item.labels) ? (item.labels as string[]) : [])

export function localKey(f: SyncField, task: Doc, ctx: SyncContext): string {
  switch (f) {
    case 'title':
      return String(task.title ?? '')
    case 'description':
      return bodyKey(docToMarkdown((task.description ?? null) as NoteDoc | null))
    case 'state':
      return task.status === 'done' ? 'closed' : 'open'
    case 'assignees':
      return listKey(localLogins(task, ctx))
    case 'labels':
      return listKey([...ctx.labelNames.values()])
    case 'milestone':
      return ctx.milestoneTitle ? fold(ctx.milestoneTitle) : ''
  }
}

export function remoteKey(f: SyncField, item: Doc, ctx: SyncContext): string {
  switch (f) {
    case 'title':
      return taskTitleFromRemote(String(item.title ?? ''), Number(item.number))
    case 'description':
      return bodyKey(String(item.bodyMarkdown ?? ''))
    case 'state':
      return item.state === 'closed' ? 'closed' : 'open'
    case 'assignees':
      return listKey(remoteLogins(item, ctx))
    case 'labels':
      return listKey(remoteLabels(item))
    case 'milestone':
      return item.milestone ? fold(String(item.milestone)) : ''
  }
}

/** Do the two sides hold the same value now (in the tracker's terms)? */
export function agree(f: SyncField, task: Doc, item: Doc, ctx: SyncContext): boolean {
  if (f === 'description' && JSON.stringify(task.description ?? null) === JSON.stringify(mirrorBodyDoc(item) ?? null)) return true
  return localKey(f, task, ctx) === remoteKey(f, item, ctx)
}

const emptyLocal = (f: SyncField, task: Doc, ctx: SyncContext) =>
  (f === 'description' && localKey(f, task, ctx) === bodyKey('')) || ((f === 'assignees' || f === 'labels') && localKey(f, task, ctx) === '[]') || (f === 'milestone' && !ctx.milestoneTitle)
const emptyRemote = (f: SyncField, item: Doc, ctx: SyncContext) =>
  (f === 'description' && remoteKey(f, item, ctx) === bodyKey('')) || ((f === 'assignees' || f === 'labels') && remoteKey(f, item, ctx) === '[]') || (f === 'milestone' && !item.milestone)

/** Each field's state, without changing anything. A field with no base yet is judged as `reconcile` would first set it. */
export function assess(base: SyncBase, task: Doc, item: Doc, ctx: SyncContext): Record<SyncField, FieldState | 'take'> {
  const out = {} as Record<SyncField, FieldState | 'take'>
  for (const f of SYNC_FIELDS) {
    const lk = localKey(f, task, ctx)
    const rk = remoteKey(f, item, ctx)
    const bl = base.local[f]
    const br = base.remote[f]
    if (bl === undefined || br === undefined) {
      if (agree(f, task, item, ctx)) out[f] = 'same'
      else if (LEGACY.has(f) && base.legacy) out[f] = !base.legacy.from || !changedSinceLegacy(f, task, base.legacy.from) ? 'take' : 'conflict'
      else out[f] = emptyRemote(f, item, ctx) ? 'unsent' : emptyLocal(f, task, ctx) ? 'take' : 'conflict'
      continue
    }
    const lc = lk !== bl
    const rc = rk !== br
    out[f] = !lc && !rc ? 'same' : !lc ? 'take' : !rc ? 'unsent' : agree(f, task, item, ctx) ? 'same' : 'conflict'
  }
  return out
}

/** Writes the task the tracker's value of `fields` (the sync's own write: no lock, logged as from the tracker). */
async function take(payload: Payload, req: PayloadRequest, task: Doc, item: Doc, fields: SyncField[], ctx: SyncContext, context: Record<string, unknown>): Promise<boolean> {
  const patch: Record<string, unknown> = {}
  for (const f of fields) {
    switch (f) {
      case 'title':
        patch.title = taskTitleFromRemote(String(item.title ?? ''), Number(item.number))
        break
      case 'description':
        patch.description = mirrorBodyDoc(item)
        break
      case 'state':
        patch.status = item.state === 'closed' ? 'done' : task.status === 'done' ? 'todo' : task.status
        break
      case 'assignees': {
        // The tracker's matched logins, plus the task's profiles that have no tracker side.
        const keep = idsOf(task.assignees).filter((p) => !ctx.loginOf.has(p))
        const remote = remoteLogins(item, ctx).map((l) => ctx.profileOf.get(fold(l))!)
        patch.assignees = [...new Set([...keep, ...remote])].slice(0, TASK_LIMITS.assignees)
        break
      }
      case 'labels':
        patch.labels = (await labelIds(payload, req, idOf(task.project) as number, remoteLabels(item))).slice(0, TASK_LIMITS.labels)
        break
      case 'milestone':
        patch.milestone = item.milestone ? await milestoneId(payload, req, idOf(task.project) as number, String(item.milestone)) : null
        break
    }
  }
  if (!Object.keys(patch).length) return false
  const prior = req.context
  req.context = { ...(prior ?? {}), ...context }
  try {
    await payload.update({ collection: 'tasks', id: task.id, data: patch as never, req, depth: 0 })
  } finally {
    req.context = prior
  }
  return true
}

/** The project's labels with these names, made where missing (a label is local data: making one sends nothing). */
async function labelIds(payload: Payload, req: PayloadRequest, project: number, names: string[]): Promise<number[]> {
  const out: number[] = []
  for (const name of names) {
    const clean = name.trim().slice(0, TASK_LIMITS.labelNameMax)
    if (!clean) continue
    const found = (await payload.find({ collection: 'task-labels', where: { and: [{ project: { equals: project } }, { nameKey: { equals: nameKeyOf(clean) } }] }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined
    out.push(found ? found.id : ((await payload.create({ collection: 'task-labels', data: { project, name: clean } as never, req, depth: 0 } as never)) as unknown as Doc).id)
  }
  return [...new Set(out)]
}

async function milestoneId(payload: Payload, req: PayloadRequest, project: number, title: string): Promise<number> {
  const clean = title.trim().slice(0, TASK_LIMITS.milestoneTitleMax)
  const found = (await payload.find({ collection: 'milestones', where: { and: [{ project: { equals: project } }, { titleKey: { equals: nameKeyOf(clean) } }] }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined
  return found ? found.id : ((await payload.create({ collection: 'milestones', data: { project, title: clean } as never, req, depth: 0 } as never)) as unknown as Doc).id
}

const loadTask = async (payload: Payload, req: PayloadRequest, id: number) => (await payload.find({ collection: 'tasks', where: { id: { equals: id } }, limit: 1, depth: 0, req } as never)).docs[0] as unknown as Doc | undefined

/**
 * Brings one link in step with the tracker's row `item`, inside the caller's transaction: takes the
 * tracker's value where only it changed, records agreements, and leaves unsent changes and conflicts
 * alone. `settle`: fields just sent and answered as sent: the task takes the tracker's value if it
 * differs (the task follows what the tracker holds). Returns the new states.
 */
export async function reconcile(
  payload: Payload,
  req: PayloadRequest,
  conn: Record<string, unknown>,
  link: Doc,
  task: Doc,
  item: Doc,
  opts: { context: Record<string, unknown>; settle?: SyncField[] },
): Promise<{ changed: boolean; states: Record<SyncField, FieldState>; base: SyncBase }> {
  const base = baseOf(link)
  let ctx = await contextFor(payload, req, conn, task)
  const states = assess(base, task, item, ctx)
  for (const f of opts.settle ?? []) if (!agree(f, task, item, ctx)) states[f] = 'take'
  const taking = SYNC_FIELDS.filter((f) => states[f] === 'take')
  let now = task
  const changed = taking.length ? await take(payload, req, task, item, taking, ctx, opts.context) : false
  if (changed) {
    now = (await loadTask(payload, req, task.id)) ?? task
    ctx = await contextFor(payload, req, conn, now)
  }
  const out = {} as Record<SyncField, FieldState>
  for (const f of SYNC_FIELDS) {
    const s = states[f]
    if (s === 'take' || s === 'same' || opts.settle?.includes(f)) {
      base.local[f] = localKey(f, now, ctx)
      base.remote[f] = remoteKey(f, item, ctx)
      out[f] = 'same'
    } else if (base.local[f] === undefined || base.remote[f] === undefined) {
      // First seen and different: an empty tracker side makes the task's value unsent; otherwise both
      // count as changed, so the person chooses.
      base.remote[f] = s === 'unsent' ? remoteKey(f, item, ctx) : UNSEEN
      base.local[f] = UNSEEN
      out[f] = s
    } else out[f] = s
  }
  delete base.legacy
  await payload.update({ collection: 'task-links' as never, id: link.id, data: { base } as never, req, depth: 0 })
  return { changed, states: out, base }
}

/**
 * The person's choice in a conflict: `theirs` takes the tracker's value now; `mine` keeps the task's,
 * which then counts as unsent (sent by the next Send).
 */
export async function resolveField(payload: Payload, req: PayloadRequest, conn: Record<string, unknown>, link: Doc, task: Doc, item: Doc, field: SyncField, choice: 'mine' | 'theirs', context: Record<string, unknown>): Promise<void> {
  const base = baseOf(link)
  const ctx = await contextFor(payload, req, conn, task)
  if (choice === 'theirs') {
    await take(payload, req, task, item, [field], ctx, context)
    const now = (await loadTask(payload, req, task.id)) ?? task
    const after = await contextFor(payload, req, conn, now)
    base.local[field] = localKey(field, now, after)
    base.remote[field] = remoteKey(field, item, after)
  } else {
    base.remote[field] = remoteKey(field, item, ctx)
    base.local[field] = UNSEEN
  }
  delete base.legacy
  await payload.update({ collection: 'task-links' as never, id: link.id, data: { base } as never, req, depth: 0 })
}

/** A field's value for the page, on either side: plain text and lists, never a document. */
export function shown(f: SyncField, side: 'mine' | 'theirs', task: Doc, item: Doc, ctx: SyncContext): unknown {
  if (side === 'mine') {
    switch (f) {
      case 'title':
        return String(task.title ?? '')
      case 'description':
        return docToMarkdown((task.description ?? null) as NoteDoc | null)
      case 'state':
        return task.status === 'done' ? 'closed' : 'open'
      case 'assignees':
        return localLogins(task, ctx)
      case 'labels':
        return [...ctx.labelNames.values()]
      case 'milestone':
        return ctx.milestoneTitle
    }
  }
  switch (f) {
    case 'title':
      return String(item.title ?? '')
    case 'description':
      return String(item.bodyMarkdown ?? '')
    case 'state':
      return item.state === 'closed' ? 'closed' : 'open'
    case 'assignees':
      return remoteLogins(item, ctx)
    case 'labels':
      return remoteLabels(item)
    case 'milestone':
      return item.milestone ? String(item.milestone) : null
  }
}

/** The task's matched logins and label names, as the tracker writes them (for Send). */
export const sendLists = (task: Doc, ctx: SyncContext) => ({ logins: localLogins(task, ctx), labels: [...ctx.labelNames.values()] })
export { fold as foldName }
