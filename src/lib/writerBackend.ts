/**
 * The connection singleWriter.ts runs its transactions on, behind one small interface with two
 * implementations:
 *  - local: a second @libsql/client on the server's own thread (GG_WRITER_THREAD=off).
 *  - thread: the same client in a worker thread (writerWorker.mjs), the default.
 * singleWriter decides who may speak to it and when; nothing here queues transactions.
 */
import path from 'node:path'
import { Worker } from 'node:worker_threads'

import { createClient, LibsqlError, type InStatement, type ResultSet } from '@libsql/client'
import { ResultSetImpl } from '@libsql/core/util'

import { firstExisting } from '../storage/appFiles'
import { mayPoison, recoverFailedStatements } from './recoveringClient'

export interface WriterBackend {
  /** Resolves when the connection can be used; rejects when it cannot. */
  ready: Promise<void>
  begin(sql: string): Promise<void>
  execute(stmt: InStatement): Promise<ResultSet>
  /** Resolves only when SQLite has committed. A failed COMMIT is rolled back before it rejects. */
  commit(): Promise<void>
  rollback(): Promise<void>
  /** Closes after everything already sent has run. */
  close(): Promise<void>
  /** Set once the connection can no longer be used. */
  dead(): Error | undefined
}

const lostError = (cause: unknown) =>
  Object.assign(new Error('An earlier statement of this transaction failed and ended it; nothing of it was saved', { cause }), {
    code: 'TRANSACTION_LOST',
  })

export function localBackend(url: string, busyTimeoutMs: number): WriterBackend {
  const client = createClient({ url })
  const pragma = `PRAGMA busy_timeout = ${Math.floor(busyTimeoutMs)}`
  // A BEGIN refused as busy, like any failed statement, would otherwise poison it (recoveringClient).
  const recovery = recoverFailedStatements(client, { url, pragmas: [pragma] })
  const ready = client.execute(pragma).then(() => undefined)

  /** The connection the open transaction began on, and the failure that took it. */
  let connection = 0
  let lost: { error: unknown } | undefined
  const gone = () => lost !== undefined || recovery.replaced !== connection
  // Never run what is left of a lost transaction as separate writes that commit by themselves.
  const stillInside = () => {
    if (gone()) throw lostError(lost?.error)
  }
  const run = async <T>(method: 'execute' | 'executeMultiple', arg: unknown): Promise<T> => {
    try {
      return await recovery.guarded<T>(stillInside, method, arg)
    } catch (e) {
      if (mayPoison(e)) lost ??= { error: e }
      throw e
    }
  }

  return {
    ready,
    begin: async (sql) => {
      await client.execute(sql)
      connection = recovery.replaced
      lost = undefined
    },
    execute: (stmt) => run<ResultSet>('execute', stmt),
    commit: async () => {
      if (gone()) throw lostError(lost?.error)
      // COMMIT goes through exec (executeMultiple), never a prepared statement: libsql 0.4.7
      // leaves a prepared COMMIT that failed un-reset, ROLLBACK or not. This one connection then
      // keeps its old snapshot, and as soon as anyone else writes, every later BEGIN fails with
      // SQLITE_BUSY_SNAPSHOT and its reads are stale, until a restart.
      // A COMMIT that fails leaves SQLite inside the transaction; replacing the connection ends it.
      await run('executeMultiple', 'COMMIT')
    },
    rollback: async () => {
      if (gone()) return // rolled back with its connection: nothing is left to do
      await run('execute', 'ROLLBACK')
    },
    close: async () => client.close(),
    dead: () => undefined,
  }
}

const WORKER_FILE = 'writerWorker.mjs'

/** The packaged app (GG_WORKER_DIR, or workers/ beside a standalone server), else the source file. */
export function writerWorkerPath(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
  // A folder that was named must hold the file: no quiet fallback to another copy. Joined at run
  // time from plain strings, so that the server bundler leaves the file alone.
  const dirs = env.GG_WORKER_DIR ? [env.GG_WORKER_DIR] : [[cwd, 'workers'].join(path.sep), [cwd, 'src', 'lib'].join(path.sep)]
  const tried = dirs.map((dir) => [dir, WORKER_FILE].join(path.sep))
  const found = firstExisting(tried)
  if (!found) throw new Error(`The database writer is missing: ${tried.join(', ')}`)
  return found
}

export class WriterDeadError extends Error {
  constructor(why: string) {
    super(`The database writer stopped (${why}). Restart GameGrid; changes made from now on are not saved.`)
    this.name = 'WriterDeadError'
  }
}

type WireError = { name?: string; message: string; code?: string; rawCode?: number }
type WireResult = { columns: string[]; columnTypes: string[]; rows: unknown[][]; rowsAffected: number; lastInsertRowid: bigint | undefined }
type Reply = { id: number; result?: WireResult; error?: WireError; stuck?: boolean }

/** The row shape @libsql/client makes: columns by name, with hidden positions and length. */
function toRow(columns: string[], values: unknown[]): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  Object.defineProperty(row, 'length', { value: values.length })
  for (let i = 0; i < values.length; ++i) {
    const value = values[i]
    Object.defineProperty(row, i, { value })
    if (!Object.hasOwn(row, columns[i])) Object.defineProperty(row, columns[i], { value, enumerable: true, configurable: true, writable: true })
  }
  return row
}

const toResult = (r: WireResult): ResultSet =>
  new ResultSetImpl(r.columns, r.columnTypes, r.rows.map((values) => toRow(r.columns, values)) as never, r.rowsAffected, r.lastInsertRowid)

/** The same class, name, code and message the client would have thrown on this thread. */
function toError(e: WireError): Error {
  let error: Error & { code?: string; rawCode?: number }
  if (e.name === 'LibsqlError') error = new LibsqlError('', e.code ?? 'UNKNOWN', e.rawCode)
  else if (e.name === 'RangeError') error = new RangeError()
  else if (e.name === 'TypeError') error = new TypeError()
  else error = new Error()
  error.message = e.message // already carries the code, as LibsqlError writes it
  if (e.name) error.name = e.name
  if (e.code !== undefined) error.code = e.code
  if (e.rawCode !== undefined) error.rawCode = e.rawCode
  return error
}

export interface ThreadBackend extends WriterBackend {
  /** Tests only (VITEST): the next COMMIT or ROLLBACK fails with this code, and SQLite is not told. */
  injectFault(op: 'commit' | 'rollback', code: string): Promise<void>
  /** Tests only: ends the thread as a crash would. */
  terminate(): Promise<void>
}

export function threadBackend(url: string, busyTimeoutMs: number, file: string = writerWorkerPath()): ThreadBackend {
  const worker = new Worker(file, { workerData: { url, busyTimeoutMs, testHooks: !!process.env.VITEST } })
  const pending = new Map<number, { op: string; resolve: (r: Reply) => void; reject: (e: unknown) => void }>()
  let next = 0
  let dead: Error | undefined
  let closing: Promise<void> | undefined
  let started!: () => void
  let failed!: (e: Error) => void
  const ready = new Promise<void>((resolve, reject) => {
    started = resolve
    failed = reject
  })
  ready.catch(() => undefined) // reported by whoever awaits it: start-up and every transaction

  /** An idle writer must not keep the process alive; one with work to do must. */
  let isReady = false
  const holdProcess = () => {
    if (!isReady || pending.size) worker.ref()
    else worker.unref()
  }

  const die = (why: string) => {
    if (dead) return
    dead = new WriterDeadError(why)
    failed(dead)
    for (const { op, reject } of pending.values()) {
      reject(op === 'commit' ? new WriterDeadError(`${why}; whether the last change was saved is unknown`) : dead)
    }
    pending.clear()
  }

  worker.on('message', (m: Reply & { ready?: boolean; pragmas?: Record<string, unknown> }) => {
    if (m.ready !== undefined) {
      // Tests only (smoke mode and its own variable, both): the writer reports a setting that must be
      // refused, to prove that start-up then fails and says why.
      const forced = !!process.env.GG_SMOKE_OUT && process.env.GG_TEST_WRITER_FAILURE === '1'
      const p = forced ? { ...m.pragmas, synchronous: 0 } : m.pragmas
      if (m.ready && p?.journal_mode === 'wal' && Number(p.synchronous) === 2 && Number(p.foreign_keys) === 1) {
        isReady = true
        holdProcess()
        started()
      } else {
        die(m.error ? `it could not open the database: ${m.error.message}` : `unsafe database settings: ${JSON.stringify(p)}`)
        void worker.terminate()
      }
      return
    }
    const waiting = pending.get(m.id)
    if (!waiting) return
    pending.delete(m.id)
    holdProcess()
    // Dead before the caller hears of it, so that nothing it does next reaches the connection.
    if (m.stuck) {
      die('it could not end a transaction')
      // Lets go of the write lock, and no longer keeps the process alive.
      void worker.terminate()
    }
    if (m.error) waiting.reject(toError(m.error))
    else waiting.resolve(m)
  })
  worker.on('error', (e) => die(`it failed: ${e.message}`))
  worker.on('exit', (code) => die(`it exited with code ${code}`))

  /** Posts at once, in the caller's own synchronous step: the order of calls is the order of statements. */
  const send = (op: string, stmt?: unknown): Promise<Reply> => {
    if (dead) return Promise.reject(dead)
    if (closing) return Promise.reject(new WriterDeadError('it is closing'))
    return new Promise((resolve, reject) => {
      const id = ++next
      try {
        worker.postMessage({ id, op, stmt })
      } catch (e) {
        // The worker never saw it, but a statement that fails loses its transaction (mayPoison),
        // here as on the server thread. Posted now, so it is ahead of anything sent after.
        if (op === 'execute') send('lose').catch(() => undefined)
        return reject(new TypeError(`This value cannot be saved in the database: ${(e as Error).message}`))
      }
      pending.set(id, { op, resolve, reject })
      holdProcess()
    })
  }

  return {
    ready,
    begin: async (sql) => void (await send('begin', sql)),
    execute: async (stmt) => toResult((await send('execute', stmt)).result!),
    commit: async () => void (await send('commit')),
    rollback: async () => void (await send('rollback')),
    close: () => {
      if (closing) return closing
      // Sent behind everything already posted, so it cannot cut a COMMIT short.
      const done = dead ? Promise.resolve() : send('close').then(() => undefined, () => undefined)
      return (closing = done.then(async () => {
        die('it was closed')
        await worker.terminate()
      }))
    },
    dead: () => dead,
    injectFault: async (op, code) => void (await send('fault', { op, code })),
    terminate: async () => void (await worker.terminate()),
  }
}
