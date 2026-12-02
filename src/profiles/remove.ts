/**
 * Deleting a local profile: it is marked, never removed, so its notes, reviews and history keep their name.
 * Server only. In one transaction its tasks lose it as an assignee, its GitHub match goes and what each link
 * last agreed on forgets that login, so nothing is left waiting to be sent; its preferences and recent items
 * are cleared.
 */
import type { Payload, PayloadRequest } from 'payload'

import { inTransaction } from '../model/tx'
import { forgetLogins } from '../tasks/sync/forget'
import { idsOf } from '../tasks/validate'
import { IN_USE } from '.'

type Doc = Record<string, unknown> & { id: number }
export type RemoveResult = { ok: true } | { ok: false; why: 'not-found' | 'last' }

/** `by`: the profile in use, for the tasks' change log. */
export async function removeProfile(payload: Payload, id: number, by: number | null = null): Promise<RemoveResult> {
  return inTransaction(payload, async (req: PayloadRequest): Promise<RemoveResult> => {
    const find = async (collection: string, where: Record<string, unknown>) => (await payload.find({ collection: collection as never, where: where as never, limit: 0, pagination: false, depth: 0, req })).docs as unknown as Doc[]
    const [profile] = await find('profiles', { and: [{ id: { equals: id } }, IN_USE] })
    if (!profile) return { ok: false, why: 'not-found' }
    if (!(await find('profiles', { and: [{ id: { not_equals: id } }, IN_USE] })).length) return { ok: false, why: 'last' }

    const context = { ...(by !== null ? { ggProfileId: by } : {}) }
    for (const task of await find('tasks', { assignees: { in: [id] } }))
      await payload.update({ collection: 'tasks', id: task.id, data: { assignees: idsOf(task.assignees).filter((p) => p !== id) } as never, depth: 0, req, context })
    for (const conn of await find('task-connections', {})) {
      const map = Array.isArray(conn.loginMap) ? (conn.loginMap as { login: string; profile: number }[]) : []
      const gone = map.filter((e) => Number(e.profile) === id).map((e) => String(e.login))
      if (!gone.length) continue
      await payload.update({ collection: 'task-connections' as never, id: conn.id, data: { loginMap: map.filter((e) => Number(e.profile) !== id) } as never, depth: 0, req })
      await forgetLogins(payload, req, conn.id, gone)
    }
    await payload.update({ collection: 'profiles', id, data: { deletedAt: new Date().toISOString(), preferences: {}, recentItems: [] } as never, depth: 0, req, context: { ggRemoveProfile: true } })
    return { ok: true }
  })
}

export interface ProfileUsage {
  /** Tasks it is assigned to: a delete takes it off them. */
  tasks: number
  /** What keeps its name: notes that aren't themselves deleted, reviews, publishes and the tasks' change log. */
  notes: number
  reviews: number
  publishes: number
  taskEvents: number
}

/** What a profile is used by, for the confirmation. */
export async function profileUsage(payload: Payload, id: number): Promise<ProfileUsage> {
  const count = async (collection: string, where: Record<string, unknown>) => (await payload.count({ collection: collection as never, where: where as never })).totalDocs
  const by = { profile: { equals: id } }
  const [tasks, notes, reviews, publishes, taskEvents] = await Promise.all([
    count('tasks', { assignees: { in: [id] } }),
    count('notes', { and: [by, { deleted: { not_equals: true } }] }),
    count('version-reviews', by),
    count('publishes', by),
    count('task-events', by),
  ])
  return { tasks, notes, reviews, publishes, taskEvents }
}
