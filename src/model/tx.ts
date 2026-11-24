import type { Payload, PayloadRequest } from 'payload'

/** Runs `fn` in one database transaction: everything commits together, or nothing does. */
export async function inTransaction<T>(payload: Payload, fn: (req: PayloadRequest) => Promise<T>): Promise<T> {
  const req = { payload } as unknown as PayloadRequest
  const txId = await payload.db.beginTransaction()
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
