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

/** Set on req.context while this module tombstones a deleted task's notes. Server-set only. */
export const TASK_DELETE_CONTEXT = 'ggTaskDelete'

/** Validates a task (project-scoped refs, limits, title, dates, description) and derives descriptionText. */
export const tasksBeforeValidate: CollectionBeforeValidateHook = async ({ data, originalDoc, operation, req }) => {
  if (!data) return data
  const { idOf, validateTask } = await import('./validate')
  const checked = await validateTask(req.payload, req, data, originalDoc, operation === 'create' ? 'create' : 'update')
  if (operation === 'update' && originalDoc && checked.project !== undefined && idOf(checked.project) !== idOf(originalDoc.project)) {
    await unlinkMovedTask(req, originalDoc as Record<string, unknown>)
  }
  return checked
}

/**
 * A move to another project unlinks the task: its link belongs to the old project's connection. The
 * task keeps its values and its change log, and the issue stays as it is, here and on GitHub. In the
 * save's own transaction, so a save that fails later keeps everything.
 */
async function unlinkMovedTask(req: Parameters<CollectionBeforeValidateHook>[0]['req'], task: Record<string, unknown>): Promise<void> {
  const { payload } = req
  if (!(payload.collections as Record<string, unknown>)['task-links']) return
  const [{ idOf }, { recordAutoImportDismissal }, { writeTaskEvents }] = await Promise.all([
    import('./validate'),
    import('./sync/taskConnection'),
    import('./events'),
  ])
  const links = (await payload.find({ collection: 'task-links' as never, where: { task: { equals: task.id } } as never, limit: 0, pagination: false, depth: 0, req })).docs as unknown as { id: number; connection: unknown; remoteItem: unknown }[]
  for (const link of links) {
    const item = (await payload.find({ collection: 'remote-items' as never, where: { id: { equals: idOf(link.remoteItem) } } as never, limit: 1, depth: 0, req })).docs[0] as { id?: number; repo?: unknown; number?: unknown; remoteId?: unknown } | undefined
    await payload.delete({ collection: 'task-links' as never, id: link.id, req })
    if (item?.id) {
      await payload.update({ collection: 'remote-items' as never, id: item.id, data: { events: null, eventsEtag: null } as never, req, depth: 0 })
    }
    const connId = idOf(link.connection)
    if (connId !== null && typeof item?.remoteId === 'string' && item.remoteId) {
      await recordAutoImportDismissal(payload, req, connId, [item.remoteId])
    }
    await writeTaskEvents(payload, req, task as Parameters<typeof writeTaskEvents>[2], [{ field: 'unlink', from: item ? { repo: item.repo, number: item.number } : null, to: null }])
  }
}

/** Writes task-events rows: one per changed field on update (none for a no-op), one `create` row on create. */
export const tasksAfterChange: CollectionAfterChangeHook = async ({ doc, previousDoc, operation, req }) => {
  const { diffTask, writeTaskEvents } = await import('./events')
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
  // A linked task's link goes with it (T2 contract §1). The remote issue is never touched, and its
  // remoteId is dismissed from automatic import so future sync passes never resurrect the deleted task.
  if ((req.payload.collections as Record<string, unknown>)['task-links']) {
    const [{ idOf }, { recordAutoImportDismissal }] = await Promise.all([
      import('./validate'),
      import('./sync/taskConnection'),
    ])
    const links = (
      await req.payload.find({
        collection: 'task-links' as never,
        where: { task: { equals: id } } as never,
        limit: 0,
        pagination: false,
        depth: 0,
        req,
      })
    ).docs as unknown as { id: number; connection: unknown; remoteItem: unknown }[]
    for (const link of links) {
      const connId = idOf(link.connection)
      const itemId = idOf(link.remoteItem)
      if (connId !== null && itemId !== null && (req.payload.collections as Record<string, unknown>)['remote-items']) {
        const item = (await req.payload
          .findByID({ collection: 'remote-items' as never, id: itemId, depth: 0, req })
          .catch(() => null)) as unknown as { remoteId?: unknown } | null
        if (typeof item?.remoteId === 'string' && item.remoteId) {
          await recordAutoImportDismissal(req.payload, req, connId, [item.remoteId])
        }
      }
    }
    if (links.length) {
      await req.payload.delete({ collection: 'task-links' as never, where: { task: { equals: id } } as never, req })
    }
  }
}

/** Writes the task-events `delete` row, with the title as it was. */
export const tasksAfterDelete: CollectionAfterDeleteHook = async ({ doc, req }) => {
  const { writeTaskEvents } = await import('./events')
  await writeTaskEvents(req.payload, req, doc, [{ field: 'delete', from: null, to: null }])
  return doc
}

/** Validates a task label: name 1-50, colour #rrggbb, derives nameKey (unique per project, any case). */
export const labelBeforeValidate: CollectionBeforeValidateHook = async ({ data, originalDoc, req }) => {
  if (!data) return data
  const { validateLabel } = await import('./validate')
  return validateLabel(req.payload, req, data, originalDoc)
}

/** Validates a milestone: title 1-120, dueOn YYYY-MM-DD, state, derives titleKey (unique per project, any case). */
export const milestoneBeforeValidate: CollectionBeforeValidateHook = async ({ data, originalDoc, req }) => {
  if (!data) return data
  const { validateMilestone } = await import('./validate')
  return validateMilestone(req.payload, req, data, originalDoc)
}

export const taskHooks = {
  beforeValidate: [tasksBeforeValidate],
  afterChange: [tasksAfterChange],
  beforeDelete: [tasksBeforeDelete],
  afterDelete: [tasksAfterDelete],
}

export const labelHooks = { beforeValidate: [labelBeforeValidate] }

export const milestoneHooks = { beforeValidate: [milestoneBeforeValidate] }
