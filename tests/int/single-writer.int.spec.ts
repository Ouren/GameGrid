/**
 * Regression for the native crash 0xC0000005 while indexing a big Unreal project: @libsql/client opens a
 * new native connection per transaction and the native module leaks ~160 KB per connection, so thousands
 * of transactions ran the process out of memory. All transactions now run on one reused connection
 * (src/lib/singleWriter.ts). The memory test fails on demand without the fix (GG_SINGLE_WRITER=off).
 */
import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-writer-')
let payload: Payload
type Tx = { execute: (s: unknown) => Promise<{ rows: Record<string, unknown>[] }>; commit: () => Promise<void>; rollback: () => Promise<void>; close: () => void; closed: boolean }
type Client = { transaction: (m?: string) => Promise<Tx>; execute: (s: unknown) => Promise<{ rows: Record<string, unknown>[] }> }
const client = () => (payload.db as unknown as { client: Client }).client
const mb = () => process.memoryUsage().rss / 1048576

beforeAll(async () => {
  payload = await boot()
  await client().execute('CREATE TABLE IF NOT EXISTS gg_writer_test (n INTEGER)')
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('single writer connection', () => {
  it('thousands of transactions do not grow native memory (the crash)', async () => {
    const before = mb()
    for (let i = 0; i < 1500; i++) {
      const tx = await client().transaction('write')
      await tx.execute({ sql: 'INSERT INTO gg_writer_test (n) VALUES (?)', args: [i] })
      await tx.commit()
    }
    // Without the fix this grows by about 240 MB (160 KB per transaction); with it, a few MB.
    expect(mb() - before).toBeLessThan(100)
    expect((await client().execute('SELECT count(*) AS c FROM gg_writer_test')).rows[0].c).toBe(1500)
  }, 60_000)

  it('real Payload writes in parallel all land, one transaction at a time', async () => {
    const files = await Promise.all(Array.from({ length: 40 }, (_, i) => mkFile(payload, { relPath: `parallel/${i}.bin` })))
    expect(new Set(files.map((f) => f.id)).size).toBe(40)
    const found = await payload.find({ collection: 'files', where: { relPath: { like: 'parallel/' } }, limit: 0, pagination: false, depth: 0 })
    expect(found.docs.length).toBe(40)
  })

  it('transactions never overlap; a rollback frees the lock and undoes its writes', async () => {
    let active = 0
    let maxActive = 0
    const run = async (i: number) => {
      const tx = await client().transaction('write')
      active++
      maxActive = Math.max(maxActive, active)
      await tx.execute({ sql: 'INSERT INTO gg_writer_test (n) VALUES (?)', args: [100_000 + i] })
      await new Promise((r) => setTimeout(r, 5))
      active--
      if (i % 2) await tx.rollback()
      else await tx.commit()
    }
    await Promise.all(Array.from({ length: 10 }, (_, i) => run(i)))
    expect(maxActive).toBe(1)
    const rows = (await client().execute('SELECT n FROM gg_writer_test WHERE n >= 100000 ORDER BY n')).rows.map((r) => r.n)
    expect(rows).toEqual([100000, 100002, 100004, 100006, 100008])
  })

  it('an aborted waiter leaves the queue at once, without waiting for the open transaction', async () => {
    const { withTransactionSignal } = await import('@/lib/singleWriter')
    const holder = await client().transaction('write')
    const abort = new AbortController()
    const waiting = withTransactionSignal(abort.signal, () => client().transaction('write'))
    const started = Date.now()
    setTimeout(() => abort.abort(), 20)
    await expect(waiting).rejects.toThrow(/abort/i)
    expect(Date.now() - started).toBeLessThan(2000)
    await expect(withTransactionSignal(abort.signal, () => client().transaction('write'))).rejects.toThrow(/abort/i)
    await holder.rollback()
    await (await client().transaction('write')).rollback() // the queue still works
  })

  it('a COMMIT that fails is rolled back: the writer is not left inside the transaction', async () => {
    await client().execute('CREATE TABLE IF NOT EXISTS gg_parent (id INTEGER PRIMARY KEY)')
    await client().execute('CREATE TABLE IF NOT EXISTS gg_child (p INTEGER REFERENCES gg_parent(id) DEFERRABLE INITIALLY DEFERRED)')
    const bad = await client().transaction('write')
    await bad.execute('INSERT INTO gg_child (p) VALUES (12345)') // only checked at COMMIT
    await expect(bad.commit()).rejects.toThrow(/FOREIGN KEY/i)
    await bad.rollback() // what drizzle does next: must be harmless
    const next = await client().transaction('write') // failed with "within a transaction" before the fix
    await next.execute({ sql: 'INSERT INTO gg_writer_test (n) VALUES (?)', args: [-2] })
    await next.commit()
    expect((await client().execute('SELECT count(*) AS c FROM gg_writer_test WHERE n = -2')).rows[0].c).toBe(1)
    expect((await client().execute('SELECT count(*) AS c FROM gg_child')).rows[0].c).toBe(0)
  })

  it('a finished transaction is closed, and closing an open one rolls it back and frees the lock', async () => {
    const tx = await client().transaction('write')
    await tx.commit()
    expect(tx.closed).toBe(true)
    await expect(tx.execute('SELECT 1')).rejects.toThrow(/closed/)
    const open = await client().transaction('write')
    await open.execute({ sql: 'INSERT INTO gg_writer_test (n) VALUES (?)', args: [-1] })
    open.close()
    const next = await client().transaction('write') // would hang if close() kept the lock
    await next.rollback()
    expect((await client().execute('SELECT count(*) AS c FROM gg_writer_test WHERE n = -1')).rows[0].c).toBe(0)
  })
})
