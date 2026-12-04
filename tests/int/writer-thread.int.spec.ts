/**
 * The writer thread (src/lib/writerWorker.mjs) against the writer on the server thread: the same
 * results and errors, nothing able to slip past a COMMIT, writes on the main client taking their
 * turn, the waiting limits, a stopped thread, start-up checks, and a process killed during COMMIT.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'

import { createClient, type Client, type InStatement, type ResultSet } from '@libsql/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { singleWriter, writerClosed, writerReady, writesSettled, type SingleWriterOptions } from '@/lib/singleWriter'
import { localBackend, threadBackend, writerWorkerPath, type ThreadBackend, type WriterBackend } from '@/lib/writerBackend'

import { perfBudget } from '../helpers/perfBudget'

const dirs: string[] = []
const cleanup: (() => Promise<unknown> | unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanup.length) await cleanup.pop()!()
  for (const dir of dirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // libsql lets go of a closed file only at garbage collection; helpers/tmp.ts removes the run's folder.
    }
  }
})

const SCHEMA = `
  CREATE TABLE t (n INTEGER);
  CREATE TABLE u (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, big INTEGER, r REAL, b BLOB);
  CREATE TABLE parent (id INTEGER PRIMARY KEY);
  CREATE TABLE child (p INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
  CREATE TABLE now_child (p INTEGER REFERENCES parent(id));`

async function database(wal = true): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-wt-'))
  dirs.push(dir)
  const url = `file:${path.join(dir, 'a.db').replaceAll(path.sep, '/')}`
  const setup = createClient({ url })
  if (wal) await setup.execute('PRAGMA journal_mode = WAL')
  await setup.executeMultiple(SCHEMA)
  setup.close()
  return url
}

type Tx = {
  execute: (s: InStatement) => Promise<ResultSet>
  executeMultiple: (s: string) => Promise<unknown>
  commit: () => Promise<void>
  rollback: () => Promise<void>
  close: () => void
  closed: boolean
}
type Writer = Omit<Client, 'transaction'> & { transaction: (m?: string) => Promise<Tx>; __ggWriterBackend: ThreadBackend }

async function writer(thread: boolean, opts: Partial<SingleWriterOptions> = {}) {
  const url = opts.url ?? (await database())
  const client = createClient({ url })
  await client.execute('PRAGMA busy_timeout = 1500')
  singleWriter(client as never, { busyTimeoutMs: 1500, thread, ...opts, url })
  await writerReady(client)
  cleanup.push(async () => {
    client.close()
    await writerClosed(client)
  })
  return { url, client: client as unknown as Writer }
}

const count = async (client: Pick<Client, 'execute'>, table = 't') => Number((await client.execute(`SELECT count(*) AS c FROM ${table}`)).rows[0]!.c)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const insert = (n: number) => ({ sql: 'INSERT INTO t (n) VALUES (?)', args: [n] })
/** Another connection writes, then the writer must begin, see it and commit. */
async function stillHealthy(url: string, client: Writer) {
  const other = createClient({ url })
  await other.execute('PRAGMA busy_timeout = 1500')
  await other.execute('INSERT INTO parent (id) VALUES (NULL)')
  const seen = await count(other, 'parent')
  other.close()
  const tx = await client.transaction()
  expect(Number((await tx.execute('SELECT count(*) AS c FROM parent')).rows[0]!.c)).toBe(seen)
  await tx.execute(insert(-1))
  await tx.commit()
}

describe('the same results and errors on both threads', () => {
  const describeValue = (v: unknown): unknown =>
    v instanceof ArrayBuffer ? ['ArrayBuffer', [...new Uint8Array(v)]] : typeof v === 'bigint' ? ['bigint', String(v)] : v
  const describeResult = (r: ResultSet) => ({
    type: r.constructor.name,
    columns: r.columns,
    columnTypes: r.columnTypes,
    rowsAffected: r.rowsAffected,
    lastInsertRowid: describeValue(r.lastInsertRowid),
    rows: r.rows.map((row) => ({
      named: Object.entries(row).map(([k, v]) => [k, describeValue(v)]),
      length: row.length,
      byIndex: Array.from({ length: row.length }, (_, i) => describeValue(row[i])),
    })),
  })
  const describeError = (e: unknown) => {
    const error = e as Error & { code?: string; rawCode?: number }
    return { type: error.constructor.name, name: error.name, message: error.message, code: error.code, rawCode: error.rawCode }
  }

  const statements: InStatement[] = [
    { sql: 'INSERT INTO u (name, big, r, b) VALUES (?, ?, ?, ?)', args: ['a', 12, 1.5, Buffer.from([1, 2, 3])] },
    { sql: 'INSERT INTO u (name, big, b) VALUES (?, ?, ?) RETURNING *', args: ['b', true, new Uint8Array([9, 8])] },
    { sql: 'INSERT INTO u (name, big, b) VALUES (:name, :big, :b)', args: { name: 'c', big: 5n, b: new Uint8Array([7]).buffer } },
    { sql: 'INSERT INTO u (name, big) VALUES (?, ?)', args: ['when', new Date(0)] },
    { sql: 'INSERT INTO u (name, big) VALUES (?, ?)', args: ['null', null] },
    'SELECT id, name, big, r, b, id AS name FROM u ORDER BY id',
    'SELECT name FROM u WHERE id < 0',
    'UPDATE u SET r = 2',
    { sql: 'INSERT INTO u (name) VALUES (?)', args: ['a'] },
    { sql: 'INSERT INTO u (name) VALUES (?) RETURNING id', args: ['a'] },
    { sql: 'INSERT INTO u (name) VALUES (?)', args: [null] },
    'INSERT INTO now_child (p) VALUES (777)',
    'SELECT nothing FROM nowhere',
    'SELEC 1',
    'SELECT 9223372036854775807 AS huge',
    { sql: 'SELECT ?', args: [Number.NaN] },
    { sql: 'SELECT ?', args: [Number.POSITIVE_INFINITY] },
    { sql: 'SELECT ?', args: [undefined as never] },
    { sql: 'SELECT ?', args: [2n ** 70n] },
  ]

  async function outcomes(make: (url: string) => WriterBackend) {
    const url = await database()
    const backend = make(url)
    cleanup.push(() => backend.close())
    await backend.ready
    const failed = (e: unknown) => ({ failed: describeError(e) })
    const out: unknown[] = []
    for (const statement of statements) {
      await backend.begin('BEGIN IMMEDIATE')
      out.push(await backend.execute(statement).then(describeResult, failed))
      // Whether the transaction survived that statement, and what became of it.
      out.push(await backend.execute('SELECT count(*) AS c FROM u').then(describeResult, failed))
      const ended = await backend.commit().then(() => 'committed', failed)
      out.push(ended)
      // Only after a failed COMMIT, to clear a lost transaction. Never after one that worked
      // (singleWriter never does): the local backend would count that ROLLBACK as a failure and
      // replace its connection.
      if (ended !== 'committed') await backend.rollback().catch(() => undefined)
    }
    await backend.begin('BEGIN IMMEDIATE')
    await backend.execute('INSERT INTO child (p) VALUES (1)') // only checked at COMMIT
    out.push(await backend.commit().then(() => 'committed', failed))
    // Another connection holds the write lock: BEGIN is refused after busy_timeout.
    const other = createClient({ url })
    const held = await other.transaction('write')
    out.push(await backend.begin('BEGIN IMMEDIATE').then(() => 'begun', failed))
    await held.rollback()
    other.close()
    await backend.begin('BEGIN IMMEDIATE')
    await backend.commit()
    return out
  }

  it('every statement, value and error matches', async () => {
    const local = await outcomes((url) => localBackend(url, 200))
    const threaded = await outcomes((url) => threadBackend(url, 200))
    expect(threaded).toEqual(local)
    expect(local.filter((o) => (o as { failed?: unknown }).failed).length).toBeGreaterThanOrEqual(10)
  })
})

describe.each([
  ['in its own thread', true],
  ['on the server thread', false],
])('transaction boundaries, writer %s', (_name, thread) => {
  // libsql 0.4.7: a PREPARED BEGIN refused as busy wedged the connection until a restart.
  it('a BEGIN refused as busy leaves the writer able to commit, also after others write', async () => {
    const { url, client } = await writer(thread, { busyTimeoutMs: 200 })
    const other = createClient({ url })
    const held = await other.transaction('write')
    await expect(client.transaction()).rejects.toMatchObject({ code: 'SQLITE_BUSY' })
    await held.rollback()
    other.close()
    for (const n of [1, 2]) {
      const tx = await client.transaction()
      await tx.execute(insert(n))
      await tx.commit()
      await stillHealthy(url, client)
    }
  })

  it('commit, rollback and close in every order: commit resolves only if it committed', async () => {
    const { client } = await writer(thread)
    const notCommitted = /rolled back/i
    const a = await client.transaction()
    await a.execute(insert(1))
    const first = a.commit()
    const second = a.commit() // while pending
    expect(a.closed).toBe(true)
    await expect(a.execute(insert(99))).rejects.toThrow(/closed/)
    const quietly = a.rollback()
    a.close()
    await Promise.all([first, second, quietly])
    await expect(a.commit()).resolves.toBeUndefined()
    await expect(a.rollback()).resolves.toBeUndefined()

    const b = await client.transaction()
    await b.execute('INSERT INTO child (p) VALUES (1)')
    const failing = expect(b.commit()).rejects.toThrow(/FOREIGN KEY/)
    const again = expect(b.commit()).rejects.toThrow(/FOREIGN KEY/)
    const quiet = expect(b.rollback()).resolves.toBeUndefined()
    await Promise.all([failing, again, quiet])
    await expect(b.commit()).rejects.toThrow(/FOREIGN KEY/)
    await expect(b.rollback()).resolves.toBeUndefined()
    b.close()

    const c = await client.transaction()
    await c.execute(insert(2))
    const rolling = c.rollback()
    await expect(c.commit()).rejects.toThrow(notCommitted) // pending rollback
    await rolling
    await expect(c.commit()).rejects.toThrow(notCommitted) // done
    await expect(c.rollback()).resolves.toBeUndefined()

    const d = await client.transaction()
    await d.execute(insert(3))
    d.close()
    await expect(d.commit()).rejects.toThrow(notCommitted)
    await expect(d.rollback()).resolves.toBeUndefined()

    expect((await client.execute('SELECT n FROM t')).rows.map((r) => Number(r.n))).toEqual([1])
    expect(await count(client, 'child')).toBe(0)
    await (await client.transaction()).rollback() // the lock was let go exactly once each time
  })

  it('statements racing COMMIT: those sent before it are inside, those after are refused', async () => {
    const { client } = await writer(thread)
    for (const how of ['commit', 'rollback'] as const) {
      await client.execute('DELETE FROM t')
      const tx = await client.transaction()
      const before = Array.from({ length: 200 }, (_, i) => tx.execute(insert(i))) // not awaited
      const ending = tx[how]()
      const late = Promise.allSettled(Array.from({ length: 20 }, (_, i) => tx.execute(insert(1000 + i))))
      await Promise.all([...before, ending])
      expect((await late).every((r) => r.status === 'rejected')).toBe(true)
      expect(await count(client)).toBe(how === 'commit' ? 200 : 0)
    }
  })

  it('a refused COMMIT leaves the writer able to write after others have', async () => {
    const { url, client } = await writer(thread)
    const bad = await client.transaction()
    await bad.execute('INSERT INTO child (p) VALUES (5)')
    await expect(bad.commit()).rejects.toThrow(/FOREIGN KEY/)
    await stillHealthy(url, client)
  })

  it('a constraint violation leaves the transaction usable, and nothing runs through executeMultiple', async () => {
    const { url, client } = await writer(thread)
    const tx = await client.transaction()
    await tx.execute({ sql: 'INSERT INTO u (name) VALUES (?)', args: ['x'] })
    await expect(tx.execute({ sql: 'INSERT INTO u (name) VALUES (?)', args: ['x'] })).rejects.toThrow(/UNIQUE/)
    await expect(tx.executeMultiple('SELECT 1')).rejects.toThrow(/not available/)
    await tx.execute(insert(7))
    await tx.commit()
    expect(await count(client, 'u')).toBe(1)
    expect(await count(client)).toBe(1)
    await stillHealthy(url, client)
  })

  it('any other failure loses the transaction, with what was already sent, and the next one works', async () => {
    const { url, client } = await writer(thread)
    const tx = await client.transaction()
    await tx.execute(insert(1))
    const failing = tx.execute('SELECT 1 FROM missing_table')
    const behind = Array.from({ length: 20 }, (_, i) => tx.execute(insert(i))) // sent before the failure is known
    const results = await Promise.allSettled([failing, ...behind])
    expect(results.every((r) => r.status === 'rejected')).toBe(true)
    expect(String((results[0] as PromiseRejectedResult).reason)).toMatch(/no such table/)
    expect((results[20] as PromiseRejectedResult).reason).toMatchObject({ code: 'TRANSACTION_LOST' })
    await expect(tx.commit()).rejects.toMatchObject({ code: 'TRANSACTION_LOST' })
    await tx.rollback()
    expect(await count(client)).toBe(0)
    await stillHealthy(url, client)
  })

  it('a value that cannot be bound, or even sent to the thread, loses the transaction too', async () => {
    const { url, client } = await writer(thread)
    const tx = await client.transaction()
    await tx.execute(insert(1))
    const bad = tx.execute({ sql: 'INSERT INTO t (n) VALUES (?)', args: [(() => 1) as never] })
    const behind = tx.execute(insert(2))
    expect((await Promise.allSettled([bad, behind])).map((r) => r.status)).toEqual(['rejected', 'rejected'])
    await expect(tx.commit()).rejects.toMatchObject({ code: 'TRANSACTION_LOST' })
    await tx.rollback()
    expect(await count(client)).toBe(0)
    await stillHealthy(url, client)
  })

  it('what is committed is visible only after COMMIT, and writesSettled waits for it', async () => {
    const { client } = await writer(thread)
    const tx = await client.transaction()
    await tx.execute(insert(1))
    expect(await count(client)).toBe(0)
    let settled = false
    const waiting = writesSettled(client).then(() => (settled = true))
    await sleep(20)
    expect(settled).toBe(false)
    await tx.commit()
    expect(await count(client)).toBe(1)
    await waiting
  })
})

describe('the writer thread', () => {
  it('a transaction SQLite ends by itself takes nothing more, even what was already sent', async () => {
    const { url, client } = await writer(true)
    const tx = await client.transaction()
    await tx.execute({ sql: 'INSERT INTO u (name) VALUES (?)', args: ['x'] })
    const sent = Promise.allSettled([
      tx.execute({ sql: 'INSERT OR ROLLBACK INTO u (name) VALUES (?)', args: ['x'] }),
      ...Array.from({ length: 20 }, (_, i) => tx.execute(insert(i))), // posted before the failure is known
    ])
    expect((await sent).every((r) => r.status === 'rejected')).toBe(true)
    await expect(tx.commit()).rejects.toMatchObject({ code: 'TRANSACTION_LOST' })
    await tx.rollback()
    expect(await count(client)).toBe(0)
    expect(await count(client, 'u')).toBe(0)
    await stillHealthy(url, client)
  })

  it('an injected COMMIT or ROLLBACK error reaches its caller and the writer carries on', async () => {
    const { url, client } = await writer(true)
    for (const op of ['commit', 'rollback'] as const) {
      const tx = await client.transaction()
      await tx.execute(insert(1))
      await client.__ggWriterBackend.injectFault(op, 'SQLITE_IOERR')
      // SQLite is still in the transaction here: replacing the connection is what ends it.
      await expect(tx[op]()).rejects.toThrow('injected SQLITE_IOERR')
      expect(await count(client)).toBe(0)
      await stillHealthy(url, client)
      await client.execute('DELETE FROM t')
    }
  })

  it('a writer that says it is stuck is ended, with everything still waiting on it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-wt-'))
    dirs.push(dir)
    const fake = path.join(dir, 'stuck.mjs')
    fs.writeFileSync(
      fake,
      `import { parentPort } from 'node:worker_threads'
       parentPort.postMessage({ ready: true, pragmas: { journal_mode: 'wal', synchronous: 2, foreign_keys: 1 } })
       let first = true
       parentPort.on('message', ({ id }) => {
         if (first) parentPort.postMessage({ id, error: { message: 'no' }, stuck: true })
         first = false
       })`,
    )
    const terminate = vi.spyOn(Worker.prototype, 'terminate')
    const backend = threadBackend('file:unused.db', 100, fake)
    cleanup.push(() => backend.close())
    await backend.ready
    const both = await Promise.allSettled([backend.execute('SELECT 1'), backend.execute('SELECT 2')])
    expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    expect(backend.dead()?.message).toMatch(/could not end a transaction/)
    expect(terminate).toHaveBeenCalled()
  })

  it('writes on the main client wait their turn without freezing the server', async () => {
    const { client } = await writer(true)
    const tx = await client.transaction()
    await tx.execute(insert(1))
    // The longest stall of this thread, not a tick count: Windows timers step about 15.6 ms, and a loaded runner fewer.
    let ticks = 0
    let last = performance.now()
    let longestGapMs = 0
    const ticker = setInterval(() => {
      const t = performance.now()
      longestGapMs = Math.max(longestGapMs, t - last)
      last = t
      ticks++
    }, 10)
    cleanup.push(() => clearInterval(ticker))
    let wrote = false
    const main = client.execute(insert(2)).then(() => (wrote = true))
    await sleep(300) // between two statements of the transaction
    expect(wrote).toBe(false)
    // A main write that reached SQLite would hold this thread for busy_timeout (1500 ms): 0 or 1 ticks.
    expect(ticks).toBeGreaterThan(2)
    expect(longestGapMs).toBeLessThan(perfBudget(100))
    await tx.execute(insert(3)) // would wait out busy_timeout and fail if the main write were in SQLite
    expect(await count(client)).toBe(0) // reads go straight through
    // A COMMIT that takes a while: many rows to flush.
    await tx.execute('WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 300000) INSERT INTO t (n) SELECT i FROM c')
    const during = tx.commit()
    const second = client.execute(insert(4))
    await Promise.all([during, main, second])
    expect(await count(client)).toBe(300_004)
  })

  it('waiting limits: one idle holder, a COMMIT in progress, and the most any write waits', async () => {
    const { client } = await writer(true, { waitMs: 300, maxWaitMs: 1200 })
    // A transaction opened inside another is caught by the holder limit.
    const holder = await client.transaction()
    let started = Date.now()
    await expect(client.transaction()).rejects.toThrow(/open for more than/)
    expect(Date.now() - started).toBeLessThan(900)
    await holder.rollback()

    // A COMMIT longer than the holder limit does not run the limit out.
    const slow = await client.transaction()
    const backend = client.__ggWriterBackend
    const commit = backend.commit.bind(backend)
    vi.spyOn(backend, 'commit').mockImplementationOnce(async () => {
      await sleep(700)
      return commit()
    })
    const patient = client.transaction()
    await slow.commit()
    await (await patient).rollback()

    // Holder after holder, each within the limit: still no write waits more than the total. Its own
    // writer, with a holder limit far above what a 150 ms holder can take on a loaded machine.
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { client: busy } = await writer(true, { waitMs: 30_000, maxWaitMs: 1200 })
    const churn = async () => {
      const tx = await busy.transaction()
      await sleep(150)
      await tx.rollback()
    }
    const queue = Array.from({ length: 12 }, () => churn().catch(() => undefined))
    started = Date.now()
    await expect(busy.execute(insert(1))).rejects.toThrow(/isn't responding.*Nothing of it ran/)
    expect(Date.now() - started).toBeGreaterThanOrEqual(1100)
    await Promise.all(queue)
    expect(await count(busy)).toBe(0)
  })

  it('when the thread stops, everything fails at once and says so', async () => {
    const { client } = await writer(true)
    const tx = await client.transaction()
    await tx.execute(insert(1))
    const committing = tx.commit().then(
      () => undefined, // it had already finished
      (e: Error) => expect(e.message).toMatch(/whether the last change was saved is unknown/),
    )
    await client.__ggWriterBackend.terminate()
    await committing
    const started = Date.now()
    await expect(client.transaction()).rejects.toThrow(/writer stopped/)
    await expect(client.execute(insert(2))).rejects.toThrow(/writer stopped/)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it.each(['close', 'terminate'] as const)('%s during an open transaction frees the write lock', async (how) => {
    const { url, client } = await writer(true)
    const tx = await client.transaction()
    await tx.execute(insert(1))
    await client.__ggWriterBackend[how]()
    const other = createClient({ url })
    await other.execute('PRAGMA busy_timeout = 0')
    const next = await other.transaction('write')
    await next.rollback()
    expect(await count(other)).toBe(0)
    other.close()
  })

  it('start-up fails when the writer cannot open, is not in WAL, or its file is missing', async () => {
    const missing = threadBackend(`file:${path.join(os.tmpdir(), 'gg-no-such-folder', 'x', 'a.db').replaceAll(path.sep, '/')}`, 100)
    await expect(missing.ready).rejects.toThrow(/could not open/)
    await missing.close()
    const rollbackJournal = threadBackend(await database(false), 100)
    await expect(rollbackJournal.ready).rejects.toThrow(/unsafe database settings/)
    await rollbackJournal.close()
    expect(() => writerWorkerPath({ GG_WORKER_DIR: os.tmpdir() } as never)).toThrow(/writer is missing: .*writerWorker\.mjs/)
  })

  it('10,000 transactions of different statements do not grow native memory', async () => {
    const { client } = await writer(true)
    const run = async (from: number, to: number) => {
      for (let i = from; i < to; i++) {
        const tx = await client.transaction()
        await tx.execute(`INSERT INTO t (n) VALUES (${i})`) // new SQL text every time
        await tx.commit()
      }
    }
    await run(0, 500)
    const before = process.memoryUsage().rss
    await run(500, 10_500)
    const grownMb = (process.memoryUsage().rss - before) / 1048576
    console.log(`10,000 transactions grew the process by ${grownMb.toFixed(0)} MB`)
    expect(grownMb).toBeLessThan(150)
    expect(await count(client)).toBe(10_500)
  }, 600_000)

  // Kills the process, so it shows what survives a crash or a forced quit, not a power cut.
  it('a process killed during COMMIT: every acknowledged batch is there, no batch is partial', async () => {
    const url = await database()
    const setup = createClient({ url })
    await setup.executeMultiple(`CREATE TABLE batches (batch INTEGER, n INTEGER, body TEXT);
      CREATE INDEX batches_body ON batches(body);
      CREATE VIRTUAL TABLE words USING fts5(body, content='batches');
      CREATE TRIGGER batches_ai AFTER INSERT ON batches BEGIN INSERT INTO words(rowid, body) VALUES (new.rowid, new.body); END;`)
    setup.close()
    const ROWS = 20_000
    const child = path.resolve('tests/helpers/writerKillChild.mjs')
    let interrupted = 0
    let first = 1
    for (const delay of [0, 3, 10, 25, 60, 150]) {
      const proc = spawn(process.execPath, [child, writerWorkerPath(), url, String(first), String(ROWS)], { stdio: ['ignore', 'pipe', 'inherit'] })
      let out = ''
      await new Promise<void>((resolve, reject) => {
        let armed = false
        proc.once('exit', () => (armed ? resolve() : reject(new Error(`the child stopped by itself: ${out}`))))
        proc.stdout.on('data', (data) => {
          out += data
          // After two acknowledged batches, `delay` ms into a later COMMIT.
          if (!armed && /(ack \d+\n[\s\S]*){2}committing \d+\n$/.test(out)) {
            armed = true
            setTimeout(() => proc.kill('SIGKILL'), delay)
          }
        })
      })
      const numbers = (word: string) => [...out.matchAll(new RegExp(`^${word} (\\d+)$`, 'gm'))].map((m) => Number(m[1]))
      const acks = numbers('ack')
      const lastSent = Math.max(...numbers('committing'))
      const db = createClient({ url })
      await db.execute('PRAGMA busy_timeout = 5000')
      expect((await db.execute('PRAGMA integrity_check')).rows[0]!.integrity_check).toBe('ok')
      expect((await db.execute('PRAGMA foreign_key_check')).rows).toEqual([])
      await db.execute("INSERT INTO words(words, rank) VALUES ('integrity-check', 1)") // throws if the index and table differ
      const stored = (await db.execute('SELECT batch, count(*) AS c FROM batches GROUP BY batch ORDER BY batch')).rows
      expect(stored.every((r) => Number(r.c) === ROWS)).toBe(true)
      const batches = new Set(stored.map((r) => Number(r.batch)))
      for (const ack of acks) expect(batches.has(ack), `acknowledged batch ${ack}`).toBe(true)
      if (!batches.has(lastSent)) interrupted++
      first = Math.max(...batches) + 1
      db.close()
    }
    console.log(`kill during COMMIT: ${interrupted} of 6 kills landed before the batch was durable`)
    expect(interrupted).toBeGreaterThanOrEqual(1)
  }, 300_000)
})
