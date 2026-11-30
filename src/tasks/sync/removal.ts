/**
 * What happens to a task's unsent changes when its link goes: the one step shared by unlink, repo
 * removal, disconnect and task delete (docs/integrations/github-two-way-sync.md §2.7). Server only.
 *
 * It runs INSIDE the transaction that removes the link, so no send can start between its check and
 * the removal, and a removal that fails keeps every change as it was.
 */
import { APIError, type Payload, type PayloadRequest } from 'payload'

import { chunked } from '../../model/tx'
import { TERMINAL, type OutboxState } from './outboxPlan'

/** A change may be on its way to GitHub, or have reached it: nothing is removed until that is settled. */
export class OutboxBusyError extends APIError {
  constructor() {
    super('A change is being sent to GitHub, or may have reached it. Resolve it before removing the link.', 409, null, true)
    this.name = 'OutboxBusyError'
  }
}

/** What is being removed. A row matching any part of it is covered. */
export interface Removal {
  /** A whole connection. */
  connection?: number
  /** Tasks that are deleted or lose their link, with their not yet created issues. */
  tasks?: number[]
  links?: number[]
  /** Repos removed from one connection, with the issues still to be created in them. */
  repos?: { connection: number; repoIds: number[] }
}

type Row = { id: number; state: OutboxState; args?: unknown }

const STATES: OutboxState[] = ['waiting', 'held', 'sending', 'unknown', 'failed', 'sent', 'not-applied', 'superseded', 'discarded', 'untracked']
const OPEN = STATES.filter((s) => !TERMINAL.has(s))

/**
 * Refuses (OutboxBusyError, nothing changed) while a covered row is sending or unknown; otherwise
 * marks every covered unfinished row `discarded`. Finished rows stay as they are. Returns how many
 * were discarded.
 */
export async function releaseOutbox(payload: Payload, req: PayloadRequest, removal: Removal): Promise<number> {
  const find = async (where: Record<string, unknown>) =>
    (await payload.find({ collection: 'task-outbox' as never, where: { and: [{ state: { in: OPEN } }, where] } as never, limit: 0, pagination: false, depth: 0, req, overrideAccess: true } as never))
      .docs as unknown as Row[]

  const covered = new Map<number, Row>()
  const add = (rows: Row[]) => rows.forEach((r) => covered.set(r.id, r))
  if (removal.connection !== undefined) add(await find({ connection: { equals: removal.connection } }))
  for (const part of chunked(removal.tasks ?? [])) add(await find({ task: { in: part } }))
  for (const part of chunked(removal.links ?? [])) add(await find({ link: { in: part } }))
  if (removal.repos?.repoIds.length) {
    const ids = new Set(removal.repos.repoIds)
    const rows = await find({ connection: { equals: removal.repos.connection } })
    add(rows.filter((r) => ids.has(Number((r.args as { repoId?: unknown } | null | undefined)?.repoId))))
  }

  const rows = [...covered.values()]
  if (rows.some((r) => r.state === 'sending' || r.state === 'unknown')) throw new OutboxBusyError()
  // By id: Payload's update by `where` records a failed row in its result and resolves.
  for (const r of rows) {
    await payload.update({ collection: 'task-outbox' as never, id: r.id, data: { state: 'discarded' } as never, req, depth: 0, overrideAccess: true } as never)
  }
  return rows.length
}

export type SendRefusal = 'no-connection' | 'task-deleted' | 'no-link' | 'repo-removed'

const gone = (v: unknown): boolean => v === null || v === undefined

/**
 * Why a stored row may never be sent, or null. The sender reads the row, and the repos its
 * connection has now, in the same transaction that marks the row `sending`, and calls this there.
 * A row whose connection, task or link was removed has nowhere safe to go; only a create has no
 * link yet. An issue op names its repo (`args.repoId`), which must still be connected; Project ops
 * name none and rely on their link.
 */
export function sendRefusal(row: { op: string; connection: unknown; task: unknown; link: unknown; args: unknown }, connectionRepos: readonly { repoId: number }[]): SendRefusal | null {
  if (gone(row.connection)) return 'no-connection'
  if (gone(row.task)) return 'task-deleted'
  if (row.op !== 'issue.create' && gone(row.link)) return 'no-link'
  if (row.op.startsWith('issue.')) {
    const repoId = (row.args as { repoId?: unknown } | null | undefined)?.repoId
    if (!connectionRepos.some((r) => r.repoId === repoId)) return 'repo-removed'
  }
  return null
}
