/**
 * Outbox housekeeping (docs/integrations/github-two-way-sync.md §5.2). No GitHub calls.
 *
 * task-outbox ids are its sequence, and the table is `id integer PRIMARY KEY` without
 * AUTOINCREMENT: SQLite reuses the highest id once that row is gone. So pruning never removes the
 * newest row, and nothing else ever deletes outbox rows (File IO's review). Order, keys and
 * dependsOn can then rely on an id never coming round again.
 */
import type { Payload } from 'payload'

/** Finished rows older than this are pruned. */
export const OUTBOX_KEEP_DAYS = 90

/** States that are finished: nothing more happens to the row by itself. */
const FINISHED = ['sent', 'not-applied', 'superseded', 'discarded', 'untracked']

/**
 * Deletes finished rows last changed more than OUTBOX_KEEP_DAYS ago, always keeping the row with
 * the highest id. Returns how many were deleted.
 */
export async function pruneOutbox(payload: Payload, now: Date = new Date()): Promise<number> {
  const newest = (await payload.find({ collection: 'task-outbox' as never, sort: '-id', limit: 1, depth: 0, pagination: false } as never)).docs[0] as { id: number } | undefined
  if (!newest) return 0
  const cutoff = new Date(now.getTime() - OUTBOX_KEEP_DAYS * 86_400_000).toISOString()
  const where = { and: [{ state: { in: FINISHED } }, { updatedAt: { less_than: cutoff } }, { id: { less_than: newest.id } }] }
  const doomed = await payload.find({ collection: 'task-outbox' as never, where: where as never, limit: 0, depth: 0, pagination: false } as never)
  if (!doomed.docs.length) return 0
  await payload.delete({ collection: 'task-outbox' as never, where: where as never, overrideAccess: true } as never)
  return doomed.docs.length
}
