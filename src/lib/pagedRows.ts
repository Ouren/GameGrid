/**
 * Reading many rows without freezing the server. The SQLite driver is synchronous: one read of 50k
 * rows, through Payload or as plain SQL, blocks every request while it runs. So the rows are read a
 * page at a time, each page starting after the last id of the one before, with a pause between pages.
 * Server only.
 */
import type { Payload } from 'payload'

export const READ_PAGE = 1000

export type RowReader = { all<T>(query: unknown): Promise<T[]> }

export const rowReader = (payload: Payload): RowReader => (payload.db as unknown as { drizzle: RowReader }).drizzle

/** Lets waiting requests, timers and a cancel take their turn. */
export const pause = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve))

/**
 * `query(after, limit)` must select `id`, return rows with id > after, ordered by id, at most
 * `limit` of them. Write other conditions as "+column" so that SQLite keeps walking the table in id
 * order and never has to sort a page.
 */
export async function* pagedRows<T extends { id: number }>(
  payload: Payload,
  query: (after: number, limit: number) => unknown,
  signal?: AbortSignal,
  size = READ_PAGE,
): AsyncGenerator<T[]> {
  const db = rowReader(payload)
  let after = 0
  for (;;) {
    signal?.throwIfAborted()
    const rows = await db.all<T>(query(after, size))
    if (rows.length) yield rows
    if (rows.length < size) return
    after = rows[rows.length - 1].id
    await pause()
  }
}
