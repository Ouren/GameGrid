/**
 * Collection hooks for tasks, task labels and milestones (docs/contracts/tasks-t1.md §2, final
 * clarifications). File IO spreads the hook arrays into the collection configs:
 *   hooks: { ...taskHooks }       // tasks (with customFieldsHook added to beforeValidate)
 *   hooks: { ...labelHooks }      // task-labels
 *   hooks: { ...milestoneHooks }  // milestones
 * Every database call passes the hook's `req`, so it joins the same transaction. Server only.
 */
import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  CollectionBeforeDeleteHook,
  CollectionBeforeValidateHook,
} from 'payload'

import { diffTask, writeTaskEvents } from './events'
import { releaseOutbox } from './sync/removal'
import { idOf, validateLabel, validateMilestone, validateTask } from './validate'

/** Set on req.context while this module tombstones a deleted task's notes. Server-set only. */
export const TASK_DELETE_CONTEXT = 'ggTaskDelete'

/** Validates a task (project-scoped refs, limits, title, dates, description) and derives descriptionText. */
export const tasksBeforeValidate: CollectionBeforeValidateHook = async ({ data, originalDoc, operation, req }) => {
  if (!data) return data
  const checked = await validateTask(req.payload, req, data, originalDoc, operation === 'create' ? 'create' : 'update')
  // A move to another project goes through the same step as a removed link (two-way design §2.7):
  // refused while a change may be on its way to GitHub, its unsent changes discarded. In the save's
  // own transaction, so a save that fails later keeps them.
  if (operation === 'update' && originalDoc && checked.project !== undefined && idOf(checked.project) !== idOf(originalDoc.project)) {
    if ((req.payload.collections as Record<string, unknown>)['task-outbox']) await releaseOutbox(req.payload, req, { tasks: [Number(originalDoc.id)] })
  }
  return checked
}

/** Writes task-events rows: one per changed field on update (none for a no-op), one `create` row on create. */
export const tasksAfterChange: CollectionAfterChangeHook = async ({ doc, previousDoc, operation, req }) => {
  const keepOld = (req.context as { ggKeepOld?: unknown } | undefined)?.ggKeepOld === true
  const rows = operation === 'create' ? [{ field: 'create', from: null, to: null }] : diffTask(previousDoc ?? {}, doc, { keepOld })
  await writeTaskEvents(req.payload, req, doc, rows)
  return doc
}

/**
 * Tombstones the task's notes and their replies (decision 13). Runs before the delete, because the
 * notes' links to the task cascade away with it. Replies carry their thread's target (src/model/notes.ts),
 * so one query finds them all. File IO's notes hook lets only this server-set context mark someone
 * else's note deleted.
 */
export const tasksBeforeDelete: CollectionBeforeDeleteHook = async ({ id, req }) => {
  // First, in the delete's own transaction: a task whose change may be on its way to GitHub is not
  // deleted, and its unsent changes are discarded (two-way design §2.7).
  if ((req.payload.collections as Record<string, unknown>)['task-outbox']) await releaseOutbox(req.payload, req, { tasks: [Number(id)] })
  const ctx = req.context as Record<string, unknown>
  const before = ctx[TASK_DELETE_CONTEXT]
  ctx[TASK_DELETE_CONTEXT] = true
  try {
    await req.payload.update({
      collection: 'notes',
      where: { and: [{ 'target.relationTo': { equals: 'tasks' } }, { 'target.value': { equals: id } }, { deleted: { not_equals: true } }] } as never,
      data: { deleted: true },
      req,
      depth: 0,
    })
  } finally {
    if (before === undefined) delete ctx[TASK_DELETE_CONTEXT]
    else ctx[TASK_DELETE_CONTEXT] = before
  }
  // A linked task's link goes with it (T2 contract §1). The remote issue is never touched.
  if ((req.payload.collections as Record<string, unknown>)['task-links']) {
    await req.payload.delete({ collection: 'task-links' as never, where: { task: { equals: id } } as never, req })
  }
}

/** Writes the task-events `delete` row, with the title as it was. */
export const tasksAfterDelete: CollectionAfterDeleteHook = async ({ doc, req }) => {
  await writeTaskEvents(req.payload, req, doc, [{ field: 'delete', from: null, to: null }])
  return doc
}

/** Validates a task label: name 1-50, colour #rrggbb, derives nameKey (unique per project, any case). */
export const labelBeforeValidate: CollectionBeforeValidateHook = async ({ data, originalDoc, req }) =>
  data ? validateLabel(req.payload, req, data, originalDoc) : data

/** Validates a milestone: title 1-120, dueOn YYYY-MM-DD, state, derives titleKey (unique per project, any case). */
export const milestoneBeforeValidate: CollectionBeforeValidateHook = async ({ data, originalDoc, req }) =>
  data ? validateMilestone(req.payload, req, data, originalDoc) : data

export const taskHooks = {
  beforeValidate: [tasksBeforeValidate],
  afterChange: [tasksAfterChange],
  beforeDelete: [tasksBeforeDelete],
  afterDelete: [tasksAfterDelete],
}

export const labelHooks = { beforeValidate: [labelBeforeValidate] }

export const milestoneHooks = { beforeValidate: [milestoneBeforeValidate] }
