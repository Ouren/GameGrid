/**
 * The connection singleWriter.ts runs its transactions on, behind one small interface with two
 * implementations:
 *  - local: a second sqlite3 @libsql/client connection on the server's own thread (GG_WRITER_THREAD=off).
 *  - thread: the same client in a worker thread (writerWorker.mjs), the default.
 * singleWriter decides who may speak to it and when; nothing here queues transactions.
 */
import { createClient } from '@libsql/client/sqlite3'
import type { ResultSet } from '@libsql/core/api'

import { mayPoison, recoverFailedStatements } from './recoveringClient'
import {
  threadBackend,
  WriterDeadError,
  writerWorkerPath,
  type ThreadBackend,
  type WriterBackend,
} from './writerThreadBackend'

export { threadBackend, WriterDeadError, writerWorkerPath, type ThreadBackend, type WriterBackend }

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
