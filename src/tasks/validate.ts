/**
 * Validation for tasks, task labels and milestones (docs/contracts/tasks-t1.md §2 and the lead
 * decisions). Runs in the collections' beforeValidate hooks, so Payload REST and the local API get
 * the same rules. It refuses; it never truncates or repairs. Server only.
 */
import type { Payload, PayloadRequest } from 'payload'
import { ValidationError } from 'payload'

import { NoteBodyError, validateNoteBody } from '../model/noteBody'
import type { NoteNode } from '../model/noteBody'
import { MILESTONE_STATES, TASK_LIMITS, isTaskPriority, isTaskStatus } from './constants'
import { isYmd } from './dates'

type Data = Record<string, unknown>

export const idOf = (v: unknown): number | null => {
  const raw = v && typeof v === 'object' ? (v as { id?: unknown }).id : v
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

/** Ids of a hasMany value (ids or populated docs), de-duplicated, in order. */
export const idsOf = (v: unknown): number[] => {
  if (v === null || v === undefined) return []
  const list = Array.isArray(v) ? v : [v]
  const out: number[] = []
  for (const item of list) {
    const id = idOf(item)
    if (id !== null && !out.includes(id)) out.push(id)
  }
  return out
}

const fail = (collection: string, path: string, message: string) => new ValidationError({ collection, errors: [{ path, message }] })

// Control characters (C0, DEL, C1) and bidi overrides have no place in a one-line name.
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/

/** Case- and form-insensitive key for unique names (decision 10). */
export const nameKeyOf = (s: string): string => s.trim().normalize('NFC').toLowerCase()

function oneLine(collection: string, path: string, value: unknown, max: number, what: string): string {
  if (typeof value !== 'string') throw fail(collection, path, `A ${what} is required.`)
  const v = value.trim()
  if (!v) throw fail(collection, path, `A ${what} is required.`)
  if (v.length > max) throw fail(collection, path, `The ${what} can be at most ${max} characters (this one has ${v.length}).`)
  if (BAD_CHARS.test(v)) throw fail(collection, path, `The ${what} contains characters that are not allowed.`)
  return v
}

/** The plain text of a description, for search and (later) agents. Blocks are separated by new lines. */
export function descriptionTextOf(doc: NoteNode | null | undefined): string {
  if (!doc) return ''
  const out: string[] = []
  const walk = (n: NoteNode) => {
    if (n.type === 'text' && typeof n.text === 'string') out.push(n.text)
    else if (n.type === 'hardBreak') out.push('\n')
    for (const c of n.content ?? []) walk(c)
    if (n.type !== 'text' && n.type !== 'hardBreak' && n.type !== 'doc' && n.type !== 'listItem') out.push('\n')
  }
  walk(doc)
  return out.join('').replace(/\n{2,}/g, '\n').trim().slice(0, TASK_LIMITS.descriptionTextMax)
}

/** A plain review note turned into a description: one paragraph per non-empty line (decision 6). */
export function docFromPlainText(text: string): NoteNode & { type: 'doc' } {
  const lines = text
    .slice(0, TASK_LIMITS.reviewNoteMax)
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (!lines.length) return { type: 'doc', content: [{ type: 'paragraph' }] }
  return { type: 'doc', content: lines.map((l) => ({ type: 'paragraph', content: [{ type: 'text', text: l }] })) }
}

async function countIn(payload: Payload, req: PayloadRequest | undefined, collection: string, ids: number[], extra?: Data): Promise<number> {
  if (!ids.length) return 0
  const where = extra ? { and: [{ id: { in: ids } }, extra] } : { id: { in: ids } }
  const res = await payload.find({ collection: collection as never, where: where as never, limit: 0, pagination: false, depth: 0, select: {} as never, req })
  return res.docs.length
}

/**
 * Checks and normalises the incoming task data. `data` is changed in place (trimmed title, derived
 * descriptionText, de-duplicated relations) and returned.
 */
export async function validateTask(
  payload: Payload,
  req: PayloadRequest | undefined,
  data: Data,
  originalDoc: Data | undefined,
  operation: 'create' | 'update',
): Promise<Data> {
  const C = 'tasks'
  const has = (k: string) => Object.prototype.hasOwnProperty.call(data, k) && data[k] !== undefined
  const merged = (k: string) => (has(k) ? data[k] : originalDoc?.[k])
  // Payload passes unchanged relationships along on update, so "sent" means "different from before".
  const changedIds = (k: string) => has(k) && JSON.stringify(idsOf(data[k])) !== JSON.stringify(idsOf(originalDoc?.[k]))

  // Title: checked when it is new or changes (decision 11). Nothing is truncated.
  if (operation === 'create' || (has('title') && data.title !== originalDoc?.title)) {
    data.title = oneLine(C, 'title', data.title ?? originalDoc?.title, TASK_LIMITS.titleMax, 'title')
  }

  if (has('status') && !isTaskStatus(data.status)) throw fail(C, 'status', 'Status must be todo, in-progress, blocked or done.')
  if (has('priority') && !isTaskPriority(data.priority)) throw fail(C, 'priority', 'Priority must be none, low, medium, high or urgent.')

  if (has('dueDate') || data.dueDate === null) {
    if (data.dueDate === '' || data.dueDate === null) data.dueDate = null
    else if (!isYmd(data.dueDate)) throw fail(C, 'dueDate', 'The due date must be a real day written YYYY-MM-DD.')
  }

  // The description: only this module validates it (decision 6), and descriptionText follows it.
  if (has('description') || data.description === null) {
    if (data.description === null) {
      data.descriptionText = ''
    } else {
      try {
        const doc = validateNoteBody(data.description)
        data.description = doc
        data.descriptionText = descriptionTextOf(doc)
      } catch (e) {
        if (e instanceof NoteBodyError) throw fail(C, 'description', e.message)
        throw e
      }
    }
  } else if (has('descriptionText')) {
    delete data.descriptionText // derived only, never written by a caller
  }

  const project = idOf(merged('project'))
  const assignees = idsOf(merged('assignees'))
  const labels = idsOf(merged('labels'))
  const files = idsOf(merged('files'))
  const milestone = idOf(merged('milestone'))
  if (has('assignees')) data.assignees = assignees
  if (has('labels')) data.labels = labels
  if (has('files')) data.files = files

  if (assignees.length > TASK_LIMITS.assignees) throw fail(C, 'assignees', `A task can have at most ${TASK_LIMITS.assignees} assignees.`)
  if (labels.length > TASK_LIMITS.labels) throw fail(C, 'labels', `A task can have at most ${TASK_LIMITS.labels} labels.`)
  if (files.length > TASK_LIMITS.files) throw fail(C, 'files', `A task can link at most ${TASK_LIMITS.files} files.`)

  // Assignees: profiles are global, so they only need to exist (decision 1).
  if (changedIds('assignees') && assignees.length && (await countIn(payload, req, 'profiles', assignees)) !== assignees.length) {
    throw fail(C, 'assignees', 'One of the assignees does not exist.')
  }

  // Labels and milestone belong to the task's project. Checked whenever they or the project change,
  // so moving a task to another project with the old project's labels is refused (decision 15).
  const projectChanged = operation === 'update' && has('project') && idOf(data.project) !== idOf(originalDoc?.project)
  if (project !== null && labels.length && (changedIds('labels') || projectChanged || operation === 'create')) {
    if ((await countIn(payload, req, 'task-labels', labels, { project: { equals: project } })) !== labels.length) {
      throw fail(C, 'labels', projectChanged && !changedIds('labels') ? "The task's labels belong to its old project: replace or clear them in the same change." : 'Every label must belong to the task\'s project.')
    }
  }
  if (project !== null && milestone !== null && (changedIds('milestone') || projectChanged || operation === 'create')) {
    if ((await countIn(payload, req, 'milestones', [milestone], { project: { equals: project } })) !== 1) {
      throw fail(C, 'milestone', projectChanged && !changedIds('milestone') ? "The task's milestone belongs to its old project: replace or clear it in the same change." : "The milestone must belong to the task's project.")
    }
  }
  if (operation === 'update' && originalDoc) await assertNotLocked(payload, req, data, originalDoc, changedIds)
  return data
}

/** The read-mode lock message (T2 contract §4.2). */
export const LOCKED_MESSAGE = 'This field comes from GitHub: edit it there.'

/**
 * The read-mode locks (T2 contract §4.2): on a linked task, title, description and assignees come
 * from GitHub, and status follows open/closed (todo, in-progress and blocked stay free while the
 * issue is open; moving into or out of done is refused). Writes from the sync engine carry
 * `req.context.ggSync` and pass.
 */
async function assertNotLocked(payload: Payload, req: PayloadRequest | undefined, data: Data, originalDoc: Data, changedIds: (k: string) => boolean): Promise<void> {
  if ((req?.context as { ggSync?: unknown } | undefined)?.ggSync === true) return
  if (!(payload.collections as Record<string, unknown>)['task-links']) return
  const has = (k: string) => Object.prototype.hasOwnProperty.call(data, k) && data[k] !== undefined
  const titleChanged = has('title') && data.title !== originalDoc.title
  const descriptionChanged = has('description') && JSON.stringify(data.description ?? null) !== JSON.stringify(originalDoc.description ?? null)
  const statusChanged = has('status') && data.status !== originalDoc.status
  const assigneesChanged = changedIds('assignees')
  if (!titleChanged && !descriptionChanged && !statusChanged && !assigneesChanged) return
  const link = (await payload.find({ collection: 'task-links' as never, where: { task: { equals: idOf(originalDoc) } } as never, limit: 1, depth: 0, req })).docs[0] as Data | undefined
  if (!link) return
  const C = 'tasks'
  if (titleChanged) throw fail(C, 'title', LOCKED_MESSAGE)
  if (descriptionChanged) throw fail(C, 'description', LOCKED_MESSAGE)
  if (assigneesChanged) throw fail(C, 'assignees', LOCKED_MESSAGE)
  if (statusChanged) {
    const item = (await payload.find({ collection: 'remote-items' as never, where: { id: { equals: idOf(link.remoteItem) } } as never, limit: 1, depth: 0, req })).docs[0] as Data | undefined
    const closed = item?.state === 'closed'
    if (closed || data.status === 'done' || originalDoc.status === 'done') {
      throw fail(C, 'status', closed ? 'The issue is closed on GitHub: reopen it there to change the status.' : 'Close the issue on GitHub to mark this task done.')
    }
  }
}

/** A task label: name 1-50, colour #rrggbb, nameKey derived. Uniqueness: a friendly check here, the unique index in the database. */
export async function validateLabel(payload: Payload, req: PayloadRequest | undefined, data: Data, originalDoc: Data | undefined): Promise<Data> {
  const C = 'task-labels'
  if (data.name !== undefined || !originalDoc) {
    data.name = oneLine(C, 'name', data.name, TASK_LIMITS.labelNameMax, 'label name')
    data.nameKey = nameKeyOf(data.name as string)
  } else if (data.nameKey !== undefined) delete data.nameKey
  if (data.color !== undefined) {
    // Left out on create, the collection's default colour applies.
    if (typeof data.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(data.color)) throw fail(C, 'color', 'The colour must look like #3366cc.')
    data.color = data.color.toLowerCase()
  }
  const project = idOf(data.project ?? originalDoc?.project)
  const key = (data.nameKey as string | undefined) ?? (originalDoc?.nameKey as string | undefined)
  if (project !== null && key && (data.nameKey !== undefined || data.project !== undefined)) {
    const clash = await payload.find({ collection: 'task-labels' as never, where: { and: [{ project: { equals: project } }, { nameKey: { equals: key } }] } as never, limit: 2, depth: 0, req })
    if (clash.docs.some((d) => idOf(d) !== idOf(originalDoc))) throw fail(C, 'name', 'This project already has a label with that name.')
  }
  return data
}

/** A milestone: title 1-120, dueOn YYYY-MM-DD or empty, state open|closed, titleKey derived. */
export async function validateMilestone(payload: Payload, req: PayloadRequest | undefined, data: Data, originalDoc: Data | undefined): Promise<Data> {
  const C = 'milestones'
  if (data.title !== undefined || !originalDoc) {
    data.title = oneLine(C, 'title', data.title, TASK_LIMITS.milestoneTitleMax, 'milestone title')
    data.titleKey = nameKeyOf(data.title as string)
  } else if (data.titleKey !== undefined) delete data.titleKey
  if (data.dueOn !== undefined) {
    if (data.dueOn === '' || data.dueOn === null) data.dueOn = null
    else if (!isYmd(data.dueOn)) throw fail(C, 'dueOn', 'The due date must be a real day written YYYY-MM-DD.')
  }
  if (data.state !== undefined && !(MILESTONE_STATES as readonly string[]).includes(data.state as string)) throw fail(C, 'state', 'State must be open or closed.')
  const project = idOf(data.project ?? originalDoc?.project)
  const key = (data.titleKey as string | undefined) ?? (originalDoc?.titleKey as string | undefined)
  if (project !== null && key && (data.titleKey !== undefined || data.project !== undefined)) {
    const clash = await payload.find({ collection: 'milestones' as never, where: { and: [{ project: { equals: project } }, { titleKey: { equals: key } }] } as never, limit: 2, depth: 0, req })
    if (clash.docs.some((d) => idOf(d) !== idOf(originalDoc))) throw fail(C, 'title', 'This project already has a milestone with that title.')
  }
  return data
}
