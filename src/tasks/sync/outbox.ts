/**
 * Outbox housekeeping (docs/integrations/github-two-way-sync.md §5.2). No GitHub calls.
 *
 * task-outbox ids are its sequence, and the table is `id integer PRIMARY KEY` without
 * AUTOINCREMENT: SQLite reuses the highest id once that row is gone. So pruning never removes the
 * newest row, and nothing else ever deletes outbox rows (File IO's review). Order, keys and
 * dependsOn can then rely on an id never coming round again.
 */
import { randomUUID } from 'node:crypto'

import type { Payload } from 'payload'
import { chunked, inTransaction } from '../../model/tx'

/**
 * A new row's key: main refuses a key it has seen (§7.2). Random, and made from nothing about the
 * row: row ids can come round again after a rolled-back migration or a restored database.
 */
export const newOutboxKey = (): string => randomUUID()

/** Finished rows older than this are pruned. */
export const OUTBOX_KEEP_DAYS = 90

/** States that are finished: nothing more happens to the row by itself. */
const FINISHED = ['sent', 'not-applied', 'superseded', 'discarded', 'untracked']
/** States not yet finished: a row in one of them may still be sent, so the row it depends on stays. */
const UNFINISHED = ['waiting', 'held', 'sending', 'unknown', 'failed']

type Row = { id: number; dependsOn?: number | { id: number } | null }

/**
 * Deletes finished rows last changed more than OUTBOX_KEEP_DAYS ago, in one transaction. It always
 * keeps the row with the highest id, and every row an unfinished row depends on: dependsOn is "set
 * null", so pruning it would make the dependant look like a row with no dependency, and a comment
 * waiting on a create that never happened would then go (File IO's review). Only direct
 * dependencies are kept: the sender (outboxPlan's nextToSend) decides from the direct dependency's
 * state alone and never walks a chain. If that ever changes, keep the whole chain here. Returns how many rows
 * were really deleted: Payload's bulk delete reports a row it couldn't delete in its result's
 * errors instead of throwing.
 */
export async function pruneOutbox(payload: Payload, now: Date = new Date()): Promise<number> {
  return inTransaction(payload, async (req) => {
    const find = async (where: Record<string, unknown>, limit = 0, sort?: string) =>
      (await payload.find({ collection: 'task-outbox' as never, where: where as never, sort, limit, depth: 0, pagination: false, req, overrideAccess: true } as never)).docs as unknown as Row[]
    const [newest] = await find({}, 1, '-id')
    if (!newest) return 0
    const cutoff = new Date(now.getTime() - OUTBOX_KEEP_DAYS * 86_400_000).toISOString()
    const needed = new Set(
      (await find({ and: [{ state: { in: UNFINISHED } }, { dependsOn: { exists: true } }] }))
        .map((r) => (typeof r.dependsOn === 'object' && r.dependsOn ? r.dependsOn.id : r.dependsOn))
        .filter((id): id is number => typeof id === 'number'),
    )
    const doomed = (await find({ and: [{ state: { in: FINISHED } }, { updatedAt: { less_than: cutoff } }, { id: { less_than: newest.id } }] }))
      .map((r) => r.id)
      .filter((id) => !needed.has(id))
    let deleted = 0
    for (const ids of chunked(doomed)) {
      const res = (await payload.delete({ collection: 'task-outbox' as never, where: { id: { in: ids } } as never, req, depth: 0, overrideAccess: true } as never)) as unknown as { docs: unknown[] }
      deleted += res.docs.length
    }
    return deleted
  })
}
