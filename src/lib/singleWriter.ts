/**
 * All write transactions on ONE reused libSQL connection, one at a time.
 *
 * The bug this fixes (the 0xC0000005 crash while indexing a big Unreal project): @libsql/client 0.14
 * in sqlite3 mode hands its native connection to every transaction and opens a brand new one for the
 * next call, and the `libsql` 0.4.7 native module leaks about 160 KB for every connection it opens
 * (closed or not; measured: 3,000 open/BEGIN/COMMIT/close cycles = +490 MB of rss). A big index is
 * thousands of transactions, so memory ran out natively and the process died with an access
 * violation (SIGSEGV), in whatever was running at that moment (usually a large file read).
 *
 * The fix: never call the client's own `transaction()`. A second client (the "writer") keeps one
 * connection for ever and runs BEGIN IMMEDIATE / COMMIT / ROLLBACK as plain statements; a FIFO lock
 * lets one transaction at a time use it (SQLite has one writer anyway, so nothing is lost). The main
 * client's connection then also stays the same one, so its busy_timeout and WAL settings last, and
 * reads and statements outside a transaction never wait for a writer (WAL).
 *
 * A transaction that waits more than `waitMs` for its turn fails with DatabaseBusyError instead of
 * hanging; the usual cause is a second transaction started inside a first without sharing it.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

import { createClient, type Client as LibsqlClient, type InArgs, type InStatement, type ResultSet } from '@libsql/client'

type MainClient = {
  transaction: (...args: unknown[]) => Promise<unknown>
  close: () => void
  __ggSingleWriter?: SingleWriterStats
  __ggWritesSettled?: () => Promise<void>
}

// On globalThis: the Next.js server can load more than one copy of this module.
const G = globalThis as unknown as { __ggTxSignal?: AsyncLocalStorage<AbortSignal> }
const txSignal = (G.__ggTxSignal ??= new AsyncLocalStorage<AbortSignal>())

/**
 * Runs `fn` so that a transaction it begins stops waiting for its turn as soon as `signal` aborts.
 * Wrap only the call that begins the transaction.
 */
export const withTransactionSignal = <T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> =>
  signal ? txSignal.run(signal, fn) : fn()

/**
 * Resolves when every transaction open or waiting right now has finished. For work that a collection
 * hook starts but must not run inside the transaction that is saving the document. Never await it
 * from inside that transaction.
 */
export const writesSettled = (client: unknown): Promise<void> =>
  (client as MainClient | undefined)?.__ggWritesSettled?.() ?? Promise.resolve()

export class DatabaseBusyError extends Error {
  constructor(waitMs: number) {
    super(`The database is busy: another write has been open for more than ${Math.round(waitMs / 1000)} seconds.`)
    this.name = 'DatabaseBusyError'
  }
}

export interface SingleWriterStats {
  /** Transactions started. */
  transactions: number
  /** Transactions that had to wait for another to finish. */
  waited: number
  /** Most transactions waiting at once. */
  maxQueue: number
}

const BEGIN: Record<string, string> = { write: 'BEGIN IMMEDIATE', read: 'BEGIN DEFERRED', deferred: 'BEGIN DEFERRED' }

export function singleWriter(client: MainClient, opts: { url: string; busyTimeoutMs: number; waitMs?: number }): SingleWriterStats {
  if (client.__ggSingleWriter) return client.__ggSingleWriter
  const stats: SingleWriterStats = { transactions: 0, waited: 0, maxQueue: 0 }
  client.__ggSingleWriter = stats
  const waitMs = opts.waitMs ?? 30_000

  const writer: LibsqlClient = createClient({ url: opts.url })
  const ready = writer.execute(`PRAGMA busy_timeout = ${Math.floor(opts.busyTimeoutMs)}`).then(() => undefined)
  ready.catch(() => undefined) // reported by the first transaction that awaits it

  let tail: Promise<void> = Promise.resolve()
  let queued = 0
  client.__ggWritesSettled = () => tail
  const acquire = (signal?: AbortSignal): Promise<() => void> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const previous = tail
      let release!: () => void
      tail = previous.then(() => new Promise<void>((r) => (release = r)))
      queued++
      if (queued > 1) stats.waited++
      stats.maxQueue = Math.max(stats.maxQueue, queued)
      let gaveUp = false
      const giveUp = (reason: unknown) => {
        gaveUp = true
        queued--
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        reject(reason)
      }
      const onAbort = () => giveUp(signal!.reason)
      const timer = setTimeout(() => giveUp(new DatabaseBusyError(waitMs)), waitMs)
      timer.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
      void previous.then(() => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (gaveUp) release() // our turn came after we gave up: pass it on at once
        else resolve(() => void (queued--, release()))
      })
    })

  client.transaction = async (mode: unknown = 'write') => {
    const begin = BEGIN[String(mode)] ?? BEGIN.write
    const release = await acquire(txSignal.getStore())
    try {
      await ready
      await writer.execute(begin)
    } catch (e) {
      release()
      throw e
    }
    stats.transactions++
    let open = true
    const finish = async (sql: 'COMMIT' | 'ROLLBACK') => {
      if (!open) return
      try {
        await writer.execute(sql)
      } catch (e) {
        // A failed COMMIT leaves SQLite inside the transaction. This connection is shared by every
        // later transaction, so end it now or nothing could ever be written again.
        if (sql === 'COMMIT') await writer.execute('ROLLBACK').catch(() => undefined)
        throw e
      } finally {
        open = false
        release()
      }
    }
    const check = () => {
      if (!open) throw Object.assign(new Error('The transaction is closed'), { code: 'TRANSACTION_CLOSED' })
    }
    return {
      execute: async (stmt: InStatement | string, args?: InArgs): Promise<ResultSet> => {
        check()
        return typeof stmt === 'string' ? writer.execute({ sql: stmt, args: args ?? [] }) : writer.execute(stmt)
      },
      batch: async (stmts: (InStatement | string)[]): Promise<ResultSet[]> => {
        const out: ResultSet[] = []
        for (const s of stmts) {
          check()
          out.push(await writer.execute(s as InStatement))
        }
        return out
      },
      executeMultiple: async (sql: string) => {
        check()
        return writer.executeMultiple(sql)
      },
      commit: () => finish('COMMIT'),
      rollback: () => finish('ROLLBACK'),
      close: () => void finish('ROLLBACK').catch(() => undefined),
      get closed() {
        return !open
      },
    }
  }

  const close = client.close.bind(client)
  client.close = () => {
    try {
      writer.close()
    } finally {
      close()
    }
  }
  return stats
}
