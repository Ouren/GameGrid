/**
 * For the task page (server side): whether the task is linked to a GitHub issue, and so which of
 * its fields are locked (contract §4.2). The server enforces the locks itself (src/tasks/validate.ts);
 * this only lets the page say so before anyone tries.
 */
import type { Payload } from 'payload'

import type { GithubLock } from './githubTasksView'

const idOf = (v: unknown): number | null => (typeof v === 'number' ? v : v && typeof v === 'object' && 'id' in v ? Number((v as { id: unknown }).id) : null)

export async function loadGithubLock(payload: Payload, taskId: number): Promise<GithubLock | null> {
  if (!(payload.collections as Record<string, unknown>)['task-links']) return null
  const link = (await payload.find({ collection: 'task-links' as never, where: { task: { equals: taskId } } as never, limit: 1, depth: 0 })).docs[0] as Record<string, unknown> | undefined
  if (!link) return null
  const itemId = idOf(link.remoteItem)
  const item = itemId === null ? null : ((await payload.findByID({ collection: 'remote-items' as never, id: itemId, depth: 0 }).catch(() => null)) as Record<string, unknown> | null)
  if (!item) return null
  return {
    repo: String(item.repo),
    number: Number(item.number),
    url: String(item.url ?? ''),
    closed: item.state === 'closed',
    missing: Boolean(item.missing) || link.syncState === 'remote-missing',
  }
}
