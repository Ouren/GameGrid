/**
 * A version's linked tasks as the version page shows them once the project syncs: each task's status, its
 * issue (number, open or closed) and its Send state, from the same Send plan the task page runs (syncView).
 * Read only: the version page never sends. When every linked task is Done or Cancelled (and at least one is
 * Done) and the version isn't approved, it suggests approving; the person clicks. Server only.
 */
import type { Payload } from 'payload'

import type { TaskWriter } from '../providers/types'
import { idOf } from '../validate'
import { COLLECTIONS } from './engine'
import { CUSTOM_FIELDS, fieldDefsOf } from './hybrid'
import type { HybridField } from './screenTypes'
import { createSyncView, syncView } from './writes'

type Doc = Record<string, unknown> & { id: number }

/** The most linked tasks one version page lists. */
export const VERSION_TASKS_MAX = 100

export interface VersionTask {
  id: number
  title: string
  status: string
  /** The issue it is linked to, or null. */
  issue: { label: string; url: string; number: number; state: string; missing: boolean } | null
  /** Its Send state, from the Send plan; null when it isn't linked or the project isn't connected. */
  send: { pending: HybridField[]; held: HybridField[]; conflicts: HybridField[] } | null
  /** Not linked, and Create on GitHub could go now (edits on, a granted repository). */
  canCreate: boolean
}

/** Whether the tracker has the field: 'ok', none of that name, one of the wrong type, or its fields not read. */
export type FieldOnGithub = { name: string; state: 'ok' | 'no-field' | 'wrong-type' | 'fields-not-read' }

export interface VersionTasks {
  reviewStatus: string
  tasks: VersionTask[]
  capped: boolean
  /** Every linked task is finished and the version isn't approved: the page asks "Approve this version?". */
  suggestApprove: boolean
  /** What GitHub holds for this version, on each linked issue: null when the project isn't connected. */
  github: { fields: { version: FieldOnGithub; artReview: FieldOnGithub } } | null
}

const FINISHED = new Set(['done', 'cancelled'])

/** Every linked task finished, at least one done, and the version not approved yet. */
export const suggestsApprove = (reviewStatus: string, statuses: readonly string[]) =>
  reviewStatus !== 'approved' && statuses.length > 0 && statuses.every((s) => FINISHED.has(s)) && statuses.includes('done')

function onGithub(conn: Doc, f: 'version' | 'artReview'): FieldOnGithub {
  const { defs, wrong } = fieldDefsOf(conn)
  const names = (conn.issueFields as { names?: Record<string, string> } | null | undefined)?.names
  const name = names?.[f] ?? CUSTOM_FIELDS[f]
  if (defs[f]) return { name: defs[f]!.name, state: 'ok' }
  if (wrong[f]) return { name: wrong[f]!.name, state: 'wrong-type' }
  return { name, state: Array.isArray((conn.issueFields as { defs?: unknown } | null | undefined)?.defs) ? 'no-field' : 'fields-not-read' }
}

const first = async (payload: Payload, collection: string, where: Record<string, unknown>) =>
  (await payload.find({ collection: collection as never, where: where as never, limit: 1, depth: 0 })).docs[0] as unknown as Doc | undefined

export async function versionTasks(payload: Payload, writer: TaskWriter | undefined, versionId: number): Promise<VersionTasks | null> {
  const version = await first(payload, 'versions', { id: { equals: versionId } })
  if (!version) return null
  const asset = await first(payload, 'assets', { id: { equals: idOf(version.asset) } })
  const conn = asset ? await first(payload, COLLECTIONS.connections, { project: { equals: idOf(asset.project) } }) : undefined
  const all = (await payload.find({ collection: 'tasks', where: { version: { equals: versionId } }, sort: 'id', limit: VERSION_TASKS_MAX + 1, depth: 0 })).docs as unknown as Doc[]
  const capped = all.length > VERSION_TASKS_MAX
  const tasks: VersionTask[] = []
  for (const task of all.slice(0, VERSION_TASKS_MAX)) {
    const row: VersionTask = { id: task.id, title: String(task.title ?? ''), status: String(task.status ?? 'todo'), issue: null, send: null, canCreate: false }
    if (conn) {
      const link = await first(payload, COLLECTIONS.links, { task: { equals: task.id } })
      const item = link ? await first(payload, COLLECTIONS.items, { id: { equals: idOf(link.remoteItem) } }) : undefined
      if (link && item) {
        const view = await syncView(payload, writer, link, item)
        row.issue = { label: `${String(item.repo)}#${Number(item.number)}`, url: String(item.url ?? ''), number: Number(item.number), state: String(item.state), missing: Boolean(item.missing) }
        row.send = { pending: view.pending, held: view.held.map((h) => h.field), conflicts: view.conflicts }
      } else if (!link) {
        const view = await createSyncView(payload, writer, task)
        row.canCreate = Boolean(view?.canSend.ok && view.create?.repos.length)
      }
    }
    tasks.push(row)
  }
  const reviewStatus = String(version.reviewStatus ?? 'pending')
  return {
    reviewStatus,
    tasks,
    capped,
    suggestApprove: !capped && suggestsApprove(reviewStatus, tasks.map((t) => t.status)),
    github: conn ? { fields: { version: onGithub(conn, 'version'), artReview: onGithub(conn, 'artReview') } } : null,
  }
}
