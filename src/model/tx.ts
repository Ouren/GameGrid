import type { Payload, PayloadRequest } from 'payload'

import { withTransactionSignal } from '../lib/singleWriter'

export interface DrizzleTxDb {
  run(query: unknown): Promise<unknown>
  all<T = Record<string, unknown>>(query: unknown): Promise<T[]>
}

/** Resolves the session Drizzle instance for an active transaction, falling back to adapter.drizzle. */
export async function txDb(
  payload: Payload,
  req?: { transactionID?: string | number | Promise<string | number> },
): Promise<DrizzleTxDb> {
  const adapter = payload.db as unknown as { drizzle: DrizzleTxDb; sessions?: Record<string, { db: DrizzleTxDb }> }
  const tid = await req?.transactionID
  if (typeof tid === 'string' || typeof tid === 'number') {
    const session = adapter.sessions?.[String(tid)]
    if (session?.db) return session.db
  }
  return adapter.drizzle
}

/** Runs `fn` in one database transaction: everything commits together, or nothing does. */
export async function inTransaction<T>(
  payload: Payload,
  fn: (req: PayloadRequest) => Promise<T>,
  opts?: { signal?: AbortSignal },
): Promise<T> {
  const req = { payload } as unknown as PayloadRequest
  const begin = () => payload.db.beginTransaction()
  const txId = opts?.signal ? await withTransactionSignal(opts.signal, begin) : await begin()
  if (txId) req.transactionID = txId
  try {
    const out = await fn(req)
    if (txId) await payload.db.commitTransaction(txId)
    return out
  } catch (e) {
    if (txId) await payload.db.rollbackTransaction(txId)
    throw e
  }
}

export const CHUNK = 400

/** Splits a list into chunks for `in` queries. */
export function chunked<T>(items: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}
