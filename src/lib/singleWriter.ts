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
 *
 * The writer connection lives in its own thread (writerBackend.ts, writerWorker.mjs), so that a slow
 * COMMIT or INSERT does not freeze the server. Other JavaScript therefore runs while a transaction
 * holds SQLite's write lock, and a write on the main client would then wait for that lock ON THE
 * SERVER THREAD (busy_timeout is synchronous): it stalls everything and fails. So every statement on
 * the main client that is not plainly a read takes the same queue (the gate, at the end of
 * singleWriter). GG_WRITER_THREAD=off keeps the writer on the server thread, with the same gate and
 * the plain waiting limit.
 *
 * A connection that a failed statement may have poisoned is replaced (recoveringClient.ts; the
 * writer thread follows the same rule, mayPoison.mjs), and its transaction is lost.
 *
 * A second fix lives here too: reportFailedCommits, so that a COMMIT that fails is not reported as
 * a success.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

import type { InArgs, InStatement, ResultSet } from '@libsql/client'

import { localBackend, threadBackend, type WriterBackend } from './writerBackend'
import { consumePrewarmedWriter } from './writerPrewarm'

type MainClient = {
  transaction: (...args: unknown[]) => Promise<unknown>
  close: () => void
  __ggSingleWriter?: SingleWriterStats
  __ggWritesSettled?: () => Promise<void>
  __ggStopWrites?: () => Promise<void>
  __ggWriterBackend?: WriterBackend
  __ggWriterClosed?: Promise<void>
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

/**
 * For quitting: from now on every new write is refused. Resolves when those already open or waiting
 * have finished; only then may the database be closed.
 */
export const stopWrites = (client: unknown): Promise<void> => (client as MainClient | undefined)?.__ggStopWrites?.() ?? Promise.resolve()

export class DatabaseClosingError extends Error {
  constructor() {
    super('GameGrid is closing: this change was not saved.')
    this.name = 'DatabaseClosingError'
  }
}

/** Resolves when the writer can be used. Await it at start-up: a normal launch may write nothing. */
export const writerReady = (client: unknown): Promise<void> =>
  (client as MainClient | undefined)?.__ggWriterBackend?.ready ?? Promise.resolve()

/** Resolves when a closed writer has let go of the database file. */
export const writerClosed = (client: unknown): Promise<void> =>
  (client as MainClient | undefined)?.__ggWriterClosed ?? Promise.resolve()

export class DatabaseBusyError extends Error {
  constructor(waitMs: number, stalled = false) {
    const seconds = Math.round(waitMs / 1000)
    super(
      stalled
        ? `The database isn't responding: this write waited ${seconds} seconds for its turn. Nothing of it ran.`
        : `The database is busy: another write has been open for more than ${seconds} seconds.`,
    )
    this.name = 'DatabaseBusyError'
  }
}

type CommitOutcome = { failure?: { error: unknown } }
type TransactionId = number | string

/** The parts of Payload's drizzle adapter that a transaction goes through. */
type CommitReportingDb = {
  drizzle: { transaction: (work: (tx: unknown) => Promise<unknown>, config?: unknown) => Promise<unknown> }
  beginTransaction: (...args: unknown[]) => Promise<TransactionId | null>
  commitTransaction: (id: TransactionId | Promise<TransactionId>) => Promise<void>
  rollbackTransaction: (id: TransactionId | Promise<TransactionId>) => Promise<void>
  migrate: (...args: unknown[]) => Promise<void>
  payload: { logger: { info: (...args: unknown[]) => void } }
  __ggReportsFailedCommits?: true
}

/** The line Payload's migrate logs once a migration's up() has returned, which is BEFORE its COMMIT. */
const saysMigrated = (line: unknown): boolean => {
  const message = typeof line === 'string' ? line : (line as { msg?: unknown } | null)?.msg
  return typeof message === 'string' && message.startsWith('Migrated:')
}

/**
 * Makes `payload.db.commitTransaction` reject when the COMMIT fails.
 *
 * The bug: Payload's beginTransaction runs the whole transaction inside `drizzle.transaction()` and
 * catches its rejection only to report a failure to BEGIN. A COMMIT that failed (disk full, I/O
 * error, busy, a deferred foreign key) was rolled back and then swallowed, so commitTransaction
 * resolved: creates, updates and deletes reported success with nothing stored, and a migration
 * logged "Migrated" and let the next one run. It does not depend on the single writer.
 *
 * So the rejection is noted where it still exists, on drizzle's transaction, and thrown by the
 * commit of that same transaction. It counts only once the work had finished, which is when COMMIT
 * is what failed; a rollback rejects too and stays quiet. Install it before the first transaction
 * (migrations included). An adapter it does not recognise stops start-up.
 *
 * It also holds back each migration's "Migrated:" log line until that migration has committed.
 *
 * All of this leans on how Payload and drizzle are written now: tests/int/commit-failure-pin
 * fails when an upgrade changes that (docs/upstream/payload-commit-failure.md).
 */
export function reportFailedCommits(adapter: unknown): void {
  const db = adapter as CommitReportingDb
  if (db.__ggReportsFailedCommits) return
  for (const name of ['beginTransaction', 'commitTransaction', 'rollbackTransaction', 'migrate'] as const) {
    if (typeof db[name] !== 'function') throw new Error(`reportFailedCommits: the database adapter has no ${name}`)
  }
  if (typeof db.drizzle?.transaction !== 'function') throw new Error('reportFailedCommits: the database adapter has no drizzle.transaction')
  db.__ggReportsFailedCommits = true

  // Which outcome the drizzle transaction being started belongs to.
  const starting = new AsyncLocalStorage<CommitOutcome>()
  const outcomes = new Map<TransactionId, CommitOutcome>()

  const transaction = db.drizzle.transaction.bind(db.drizzle)
  db.drizzle.transaction = (work, config) => {
    const outcome = starting.getStore()
    let committing = false
    return transaction(async (tx) => {
      const result = await work(tx)
      committing = true
      return result
    }, config).catch((error: unknown) => {
      if (committing && outcome) outcome.failure = { error }
      throw error
    })
  }

  const begin = db.beginTransaction.bind(db)
  db.beginTransaction = async (...args) => {
    const outcome: CommitOutcome = {}
    const id = await starting.run(outcome, () => begin(...args))
    if (id !== null) outcomes.set(id, outcome)
    return id
  }

  // "Migrated:" lines waiting for their commit; null outside migrate().
  let held: unknown[][] | null = null
  let writeHeld: (line: unknown[]) => void = () => undefined

  const commit = db.commitTransaction.bind(db)
  db.commitTransaction = async (incoming) => {
    const id = await incoming
    const outcome = outcomes.get(id)
    outcomes.delete(id)
    await commit(id) // resolves only once drizzle's transaction has settled, either way
    if (outcome?.failure) {
      held?.splice(0)
      throw outcome.failure.error
    }
    held?.splice(0).forEach(writeHeld)
  }

  const rollback = db.rollbackTransaction.bind(db)
  db.rollbackTransaction = async (incoming) => {
    const id = await incoming
    outcomes.delete(id)
    held?.splice(0)
    await rollback(id)
  }

  const migrate = db.migrate.bind(db)
  db.migrate = async (...args) => {
    const logger = db.payload.logger
    const info = logger.info
    const lines: unknown[][] = []
    held = lines
    writeHeld = (line) => info.apply(logger, line)
    logger.info = (...line) => {
      if (saysMigrated(line[0])) lines.push(line)
      else info.apply(logger, line)
    }
    try {
      await migrate(...args)
    } finally {
      held = null
      logger.info = info
    }
  }
}

export interface SingleWriterStats {
  /** Transactions started. */
  transactions: number
  /** Transactions that had to wait for another to finish. */
  waited: number
  /** Most transactions waiting at once. */
  maxQueue: number
  /** The writer connection runs in its own thread. */
  thread: boolean
}

/** The writer's figures, for the health check; undefined when there is no single writer. */
export const writerStats = (client: unknown): SingleWriterStats | undefined => (client as MainClient | undefined)?.__ggSingleWriter

const BEGIN: Record<string, string> = { write: 'BEGIN IMMEDIATE', read: 'BEGIN DEFERRED', deferred: 'BEGIN DEFERRED' }

/** Anything that is not plainly a read. A PRAGMA counts as a read: it is how settings are kept. */
export function mayWrite(statement: unknown): boolean {
  const text = typeof statement === 'string' ? statement : String((statement as { sql?: unknown } | null)?.sql ?? '')
  const sql = text.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, '')
  if (/^(select|pragma|explain|values)\b/i.test(sql)) return false
  if (/^with\b/i.test(sql)) return /\b(insert|update|delete|replace)\b/i.test(sql)
  return true
}

/** One holder of the writer lock. */
interface Turn {
  since: number
  /** Its COMMIT or ROLLBACK has been sent. */
  finishing: boolean
  release: () => void
}

export interface SingleWriterOptions {
  url: string
  busyTimeoutMs: number
  /** How long one holder may keep the others waiting. */
  waitMs?: number
  /** With the writer thread: the most any write waits in all, however many are ahead of it. */
  maxWaitMs?: number
  /** Overrides GG_WRITER_THREAD. */
  thread?: boolean
}

export function singleWriter(client: MainClient, opts: SingleWriterOptions): SingleWriterStats {
  if (client.__ggSingleWriter) return client.__ggSingleWriter
  const waitMs = opts.waitMs ?? 30_000
  const maxWaitMs = opts.maxWaitMs ?? 5 * 60_000
  // A database in memory belongs to one connection's thread.
  const thread = (opts.thread ?? process.env.GG_WRITER_THREAD !== 'off') && !opts.url.includes(':memory:')
  const stats: SingleWriterStats = { transactions: 0, waited: 0, maxQueue: 0, thread }

  const writer = thread ? (consumePrewarmedWriter(opts.url, opts.busyTimeoutMs) ?? threadBackend(opts.url, opts.busyTimeoutMs)) : localBackend(opts.url, opts.busyTimeoutMs)
  writer.ready.catch(() => undefined) // reported by start-up, or by the first transaction that awaits it
  client.__ggSingleWriter = stats
  client.__ggWriterBackend = writer

  let tail: Promise<void> = Promise.resolve()
  let queued = 0
  let holder: Turn | undefined
  client.__ggWritesSettled = () => tail
  /** Quitting: no write joins the queue any more, so `tail` is the last one. */
  let stopped = false
  client.__ggStopWrites = () => {
    stopped = true
    return tail
  }
  const acquire = (signal?: AbortSignal): Promise<Turn> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      if (stopped) return reject(new DatabaseClosingError())
      const previous = tail
      let release!: () => void
      tail = previous.then(() => new Promise<void>((r) => (release = r)))
      queued++
      if (queued > 1) stats.waited++
      stats.maxQueue = Math.max(stats.maxQueue, queued)
      let gaveUp = false
      const timers: { holder?: NodeJS.Timeout; total?: NodeJS.Timeout } = {}
      const stopTimers = () => {
        clearTimeout(timers.holder)
        clearTimeout(timers.total)
      }
      const giveUp = (reason: unknown) => {
        gaveUp = true
        queued--
        stopTimers()
        signal?.removeEventListener('abort', onAbort)
        reject(reason)
      }
      const onAbort = () => giveUp(signal!.reason)
      if (!thread) {
        timers.holder = setTimeout(() => giveUp(new DatabaseBusyError(waitMs)), waitMs)
        timers.holder.unref?.()
      } else {
        // Timers now fire while a COMMIT runs, and one on a busy disk can take half a minute. So the
        // limit is on how long ONE holder keeps the lock without finishing (a transaction opened
        // inside another is caught by that), and never runs out during a COMMIT or ROLLBACK.
        const watch = (ms: number) => {
          timers.holder = setTimeout(() => {
            const held = holder && !holder.finishing ? performance.now() - holder.since : 0
            if (held >= waitMs) giveUp(new DatabaseBusyError(waitMs))
            else watch(waitMs - held)
          }, ms)
          timers.holder.unref?.()
        }
        watch(waitMs)
        timers.total = setTimeout(() => {
          console.error('[db] a write gave up waiting: the database is not responding')
          giveUp(new DatabaseBusyError(maxWaitMs, true))
        }, maxWaitMs)
        timers.total.unref?.()
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      void previous.then(() => {
        stopTimers()
        signal?.removeEventListener('abort', onAbort)
        if (gaveUp) return release() // our turn came after we gave up: pass it on at once
        const turn: Turn = {
          since: performance.now(),
          finishing: false,
          release: () => {
            if (holder === turn) holder = undefined
            queued--
            release()
          },
        }
        holder = turn
        resolve(turn)
      })
    })

  client.transaction = async (mode: unknown = 'write') => {
    const begin = BEGIN[String(mode)] ?? BEGIN.write
    const turn = await acquire(txSignal.getStore())
    try {
      await writer.ready
      await writer.begin(begin)
    } catch (e) {
      turn.release()
      throw e
    }
    stats.transactions++

    // open -> finishing -> closed. It leaves "open" in the same step that sends COMMIT or ROLLBACK,
    // so nothing can be sent behind them, and the lock is let go once, when they have settled.
    let ending: { how: 'commit' | 'rollback'; done: Promise<void> } | undefined
    const end = (how: 'commit' | 'rollback') => {
      turn.finishing = true
      const done = (async () => {
        try {
          await writer[how]() // sent before the first await
        } finally {
          turn.release()
        }
      })()
      ending = { how, done }
      return done
    }
    const closedError = (message: string) => Object.assign(new Error(message), { code: 'TRANSACTION_CLOSED' })
    const check = () => {
      if (ending) throw closedError('The transaction is closed')
    }
    // Quiet when the transaction is already ending: drizzle rolls back after a failed COMMIT, and
    // that must not hide why it failed.
    const rollback = (): Promise<void> => (ending ? ending.done.catch(() => undefined) : end('rollback'))
    return {
      execute: async (stmt: InStatement | string, args?: InArgs): Promise<ResultSet> => {
        check()
        return writer.execute(typeof stmt === 'string' ? { sql: stmt, args: args ?? [] } : stmt)
      },
      batch: async (stmts: (InStatement | string)[]): Promise<ResultSet[]> => {
        const out: ResultSet[] = []
        for (const s of stmts) {
          check()
          out.push(await writer.execute(s as InStatement))
        }
        return out
      },
      // The client's own executeMultiple rolls an open transaction back when it is done.
      executeMultiple: async (): Promise<never> => {
        throw new Error('executeMultiple is not available inside a transaction')
      },
      /** Resolves only if THIS transaction committed. */
      commit: (): Promise<void> => {
        if (!ending) return end('commit')
        if (ending.how === 'commit') return ending.done
        return Promise.reject(closedError('The transaction was rolled back: nothing was committed'))
      },
      rollback,
      close: () => void rollback().catch(() => undefined),
      get closed() {
        return !!ending
      },
    }
  }

  // The gate: a write on the main connection takes its turn like a transaction. Otherwise it meets
  // this process's own write lock, where waiting can only fail: the driver blocks the very thread
  // that would COMMIT. Reads never wait.
  const gated = client as unknown as Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>
  for (const name of ['execute', 'batch', 'executeMultiple', 'migrate'] as const) {
    const direct = gated[name]?.bind(client)
    if (!direct) continue
    gated[name] = async (...args) => {
      if (name === 'execute' && !mayWrite(args[0])) return direct(...args)
      const turn = await acquire(txSignal.getStore())
      try {
        if (thread) {
          await writer.ready
          // A stopped writer may still hold SQLite's lock: fail at once instead of waiting for it.
          const dead = writer.dead()
          if (dead) throw dead
        }
        return await direct(...args)
      } finally {
        turn.release()
      }
    }
  }

  const close = client.close.bind(client)
  client.close = () => {
    try {
      client.__ggWriterClosed = writer.close().catch(() => undefined)
    } finally {
      close()
    }
  }
  return stats
}
