/**
 * The writer connection, in its own thread: a synchronous COMMIT (or a slow INSERT) blocks this
 * thread and not the server. Spoken to by src/lib/writerBackend.ts. Plain JavaScript, so that
 * tests, development and the packaged app run this very file.
 *
 * ORDER: every message is handled in one synchronous step up to the driver call. NEVER await
 * anything between receiving a message and calling the driver: the connection runs statements in
 * the order they were posted, and that is what keeps a statement inside its transaction.
 *
 * The connection is made here, not by createClient, only so that `db.inTransaction` can be read:
 * it says whether SQLite is still in the transaction without running any statement. A prepared
 * statement used as a probe could leave libsql 0.4.7 stuck (see singleWriter.ts on COMMIT).
 *
 * REPLACING IT: after any failure that mayPoison names (the rule recoveringClient.ts uses), the
 * transaction is lost and the connection is rolled back, closed and opened again, before the next
 * message is handled. Only microtasks may happen on the way: a message is a macrotask.
 */
import { parentPort, workerData } from 'node:worker_threads'

import { expandConfig } from '@libsql/core/config'
import { LibsqlError, Sqlite3Client } from '@libsql/client/sqlite3'
import Database from 'libsql'

import { mayPoison } from './mayPoison.mjs'

const { url, busyTimeoutMs, testHooks } = workerData

let file
let db
let client
/** A replacement failed: the connection cannot be used again. */
let broken = false
/** The open transaction is gone: nothing more of it may run. */
let lost = false
let inside = false
/** Test only: the code the next COMMIT or ROLLBACK fails with, without reaching SQLite. */
let fault = null

const transactionGone = () =>
  Object.assign(new Error('An earlier statement of this transaction failed and ended it; nothing of it was saved'), {
    code: 'TRANSACTION_LOST',
  })

const plainError = (e) => ({
  name: e?.name,
  message: String(e?.message ?? e),
  code: e?.code,
  rawCode: e?.rawCode,
})

const plainResult = (r) => ({
  columns: r.columns,
  columnTypes: r.columnTypes,
  // A row's values by position: its index properties are hidden, so they would not be copied.
  rows: r.rows.map((row) => Array.from({ length: row.length }, (_, i) => row[i])),
  rowsAffected: r.rowsAffected,
  lastInsertRowid: r.lastInsertRowid,
})

/** A message copies a Buffer as a plain Uint8Array, which the client does not know as a blob. */
const argument = (v) => (v instanceof Uint8Array ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v)
const statement = (s) => {
  if (typeof s === 'string' || !s.args) return s
  const args = Array.isArray(s.args) ? s.args.map(argument) : Object.fromEntries(Object.entries(s.args).map(([k, v]) => [k, argument(v)]))
  return { sql: s.sql, args }
}

const takeFault = (op) => {
  if (!fault || fault.op !== op) return
  const { code } = fault
  fault = null
  throw new LibsqlError(`injected ${code}`, code)
}

const open = () => {
  db = new Database(file, {})
  client = new Sqlite3Client(file, {}, db, 'number')
  db.exec(`PRAGMA busy_timeout = ${Math.floor(busyTimeoutMs)}`)
  // Tuning only, never safety (journal_mode, synchronous and foreign_keys are checked by settings()).
  // Per connection, so they are set here and are set again whenever the connection is replaced.
  db.exec('PRAGMA cache_size = -16384') // a 16 MiB page cache for the writer (the default is about 2 MiB)
  db.exec('PRAGMA temp_store = MEMORY') // sorts and indexes built inside a transaction stay off the disk
  db.exec('PRAGMA wal_autocheckpoint = 2000') // checkpoint at about 8 MiB of WAL: fewer, larger checkpoints (default 1000 pages)
}

const settings = async () => {
  const read = async (name) => Object.values((await client.execute(`PRAGMA ${name}`)).rows[0])[0]
  return { journal_mode: await read('journal_mode'), synchronous: await read('synchronous'), foreign_keys: await read('foreign_keys') }
}

const safe = (p) => p.journal_mode === 'wal' && Number(p.synchronous) === 2 && Number(p.foreign_keys) === 1

async function replace() {
  // ROLLBACK before close: close() can leave the old connection alive until garbage collection.
  // ("No transaction is active" is expected.)
  await client.executeMultiple('ROLLBACK').catch(() => undefined)
  client.close()
  open()
  inside = false
  const now = await settings()
  if (!safe(now)) throw new Error(`unsafe database settings after reopening: ${JSON.stringify(now)}`)
}

/** Replaces the connection if this failure may have poisoned it, then passes the failure on. */
async function failed(error) {
  if (mayPoison(error)) {
    lost = true
    try {
      await replace()
    } catch (e) {
      broken = true
      console.error('[db] the writer could not reopen the database:', e?.code ?? e?.message)
    }
  }
  throw error
}

/** Runs one message. Everything up to and including the driver call happens synchronously. */
async function run({ op, stmt }) {
  if (op === 'begin') {
    lost = false
    // Through exec, never a prepared statement: a prepared BEGIN refused as busy is left un-reset
    // by libsql 0.4.7, the next COMMIT fails, and later BEGINs get SQLITE_BUSY_SNAPSHOT until a
    // restart. client.executeMultiple would roll the new transaction straight back, hence db.exec.
    try {
      db.exec(stmt)
    } catch (e) {
      throw e instanceof Database.SqliteError ? new LibsqlError(e.message, e.code, e.rawCode) : e
    } finally {
      inside = db.inTransaction
    }
    return
  }
  if (op === 'execute') {
    if (lost) throw transactionGone()
    // execute() reaches SQLite before it returns its promise, whether it succeeds or fails, and the
    // check below runs before this thread can take another message: statements already posted
    // cannot slip in as autocommits.
    const pending = client.execute(statement(stmt))
    // A constraint can end the whole transaction (OR ROLLBACK, RAISE(ROLLBACK)): mayPoison does not
    // name it, so it is seen here.
    if (inside && !db.inTransaction) lost = true
    return plainResult(await pending.catch(failed))
  }
  // A statement of this transaction could not even be sent here.
  if (op === 'lose') {
    if (!lost) await failed(new TypeError('unsendable statement')).catch(() => undefined)
    return
  }
  if (op === 'commit') {
    if (lost) {
      inside = false
      throw transactionGone()
    }
    try {
      takeFault('commit')
      // Through exec, never a prepared statement. The client rolls back by itself if this fails
      // and SQLite is still in the transaction.
      await client.executeMultiple('COMMIT')
    } catch (e) {
      // A constraint (a deferred foreign key): the client has rolled back by itself.
      if (!mayPoison(e) && db.inTransaction) await client.execute('ROLLBACK').catch(() => undefined)
      inside = db.inTransaction
      await failed(e)
    }
    inside = false
    return
  }
  if (op === 'rollback') {
    const gone = lost
    lost = false
    if (gone || !db.inTransaction) {
      inside = false
      return
    }
    try {
      takeFault('rollback')
      await client.execute('ROLLBACK')
    } catch (e) {
      await failed(e)
    } finally {
      inside = db.inTransaction
    }
    return
  }
  if (op === 'close') {
    // Frees the write lock explicitly rather than trusting close() to do it.
    if (db.inTransaction) await client.executeMultiple('ROLLBACK').catch(() => undefined)
    client.close()
    return
  }
  if (op === 'fault' && testHooks) {
    fault = stmt
    return
  }
  throw new Error(`writer thread: unknown operation ${op}`)
}

parentPort.on('message', (message) => {
  const { id, op } = message
  const reply = (body) => {
    // After a COMMIT or ROLLBACK the connection must be outside any transaction, or it is unusable.
    const stuck = broken || ((op === 'commit' || op === 'rollback') && db.inTransaction)
    parentPort.postMessage({ id, ...body, stuck })
  }
  run(message).then(
    (result) => reply({ result }),
    (e) => reply({ error: plainError(e) }),
  )
})

try {
  file = expandConfig({ url }, true).path // the file path createClient would open
  open()
  parentPort.postMessage({ ready: true, pragmas: await settings() })
} catch (e) {
  parentPort.postMessage({ ready: false, error: plainError(e) })
}
