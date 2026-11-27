/**
 * Replaces a libSQL connection that a failed statement may have poisoned.
 *
 * The bug (libsql 0.4.7, docs/upstream/libsql-busy-implicit-txn.md): a prepared statement that
 * fails with SQLITE_BUSY is never reset. Every later write on that connection then reports success,
 * runs inside the dead statement's transaction, never commits and keeps the write lock; after a
 * restart those writes are gone. ROLLBACK does not help ("no transaction is active"); closing the
 * connection does. @libsql/client prepares every execute(), so any refused write does this.
 *
 * So: after ANY failed call except a constraint violation (shown to be harmless), the connection is
 * closed and a new one opened before anything else may use it. Calls run one after another, so that
 * nothing already waiting can slip onto the old connection between its failure and its replacement.
 * (The driver is synchronous: this costs no parallelism.)
 */
import { createClient } from '@libsql/client'

type Method = (...args: unknown[]) => Promise<unknown>

/** A constraint violation ends its own statement; any other failure may not. */
export const mayPoison = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return !(typeof code === 'string' && (code.startsWith('SQLITE_CONSTRAINT') || code === 'CLIENT_CLOSED'))
}

type Recoverable = {
  execute: Method
  batch: Method
  executeMultiple: Method
  migrate: Method
  transaction: Method
  close: () => void
  closed: boolean
  __ggRecovery?: RecoveryStats
}

export interface RecoveryStats {
  /** Connections replaced after a failed call. */
  replaced: number
  /**
   * Runs one call, with `guard` checked at the moment it is its turn (not when it was asked for).
   * For a transaction: statements already waiting must not run once its connection is gone.
   */
  guarded<T = unknown>(guard: () => void, method: 'execute' | 'executeMultiple', arg: unknown): Promise<T>
}

const METHODS = ['execute', 'batch', 'executeMultiple', 'migrate', 'transaction'] as const

/**
 * Makes `target` recover by itself, in place (Payload and drizzle keep their reference to it).
 * `pragmas` are the per-connection settings each replacement needs. Idempotent.
 */
export function recoverFailedStatements(target: unknown, opts: { url: string; pragmas: string[] }): RecoveryStats {
  const client = target as Recoverable
  if (client.__ggRecovery) return client.__ggRecovery
  const stats = { replaced: 0 } as RecoveryStats
  client.__ggRecovery = stats

  type Connection = Pick<Recoverable, (typeof METHODS)[number] | 'close'>
  // Methods are looked up when called, not captured now. The first connection is the client's own,
  // whose methods are replaced below: its originals come from its own properties, else its prototype.
  const own = Object.fromEntries([...METHODS, 'close' as const].filter((name) => Object.hasOwn(client, name)).map((name) => [name, client[name] as Method]))
  const original = Object.fromEntries(
    [...METHODS, 'close' as const].map((name) => [
      name,
      (...args: unknown[]) => ((own[name] ?? (Object.getPrototypeOf(client) as Recoverable)[name]) as Method).apply(client, args),
    ]),
  ) as unknown as Connection
  // Later connections come from clients made here.
  let current: Connection = original
  let poisoned = false
  let shut = false

  const replace = async () => {
    // An open transaction is ended through exec first: close() can leave the old connection alive
    // until garbage collection, and it must not keep a transaction. ("No transaction" is expected.)
    await current.executeMultiple('ROLLBACK').catch(() => undefined)
    current.close() // releases the dead statement's lock; harmless when already closed
    client.closed = false // the first close() marked the object everyone holds
    const next = createClient({ url: opts.url }) as unknown as Recoverable
    for (const pragma of opts.pragmas) await next.execute(pragma)
    current = next
    poisoned = false
    stats.replaced++
  }

  let tail: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(run: () => Promise<T>, guard?: () => void): Promise<T> => {
    const result = tail.then(async () => {
      guard?.() // outside the try: refusing a call says nothing about the connection
      if (poisoned) await replace() // an earlier replacement failed: never run on the old one
      try {
        return await run()
      } catch (error) {
        if (!shut && mayPoison(error)) {
          poisoned = true
          // The caller gets the original error; a replacement that fails is retried by the next call.
          await replace().catch(() => undefined)
        }
        throw error
      }
    })
    tail = result.catch(() => undefined)
    return result
  }

  stats.guarded = <T>(guard: () => void, method: 'execute' | 'executeMultiple', arg: unknown) => inTurn(() => current[method](arg) as Promise<T>, guard)

  for (const name of ['execute', 'batch', 'executeMultiple', 'migrate'] as const) {
    client[name] = (...args) => inTurn(() => (current[name] as Method)(...args))
  }
  // Only reached without the single writer (GG_SINGLE_WRITER=off), which has its own transaction().
  client.transaction = (...args) =>
    inTurn(async () => {
      const tx = (await current.transaction(...args)) as { commit: Method; executeMultiple: Method }
      // Never a prepared COMMIT: one that fails keeps its lock even after the connection is closed.
      tx.commit = async () => void (await tx.executeMultiple('COMMIT'))
      return tx
    })
  client.close = () => {
    shut = true
    current.close()
    client.closed = true
  }
  return stats
}
