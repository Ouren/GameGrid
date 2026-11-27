/**
 * A write refused as busy must never poison a connection: afterwards every write that reports
 * success is really stored. "Stored" is always checked from a separate, new connection, and at the
 * end again after the app's connections are closed (a restart).
 */
import { createClient, LibsqlError } from '@libsql/client'
import { commitTransaction, initTransaction, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { mayWrite } from '@/lib/singleWriter'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-busy-')
let payload: Payload
const mustSurvive: string[] = []
const writerOn = process.env.GG_SINGLE_WRITER !== 'off'
const RAW_INSERT = 'INSERT INTO projects (name) VALUES (?)'
type MainClient = { execute: (s: unknown) => Promise<{ rows: Record<string, unknown>[] }>; __ggRecovery?: { replaced: number } }
const client = () => (payload.db as unknown as { client: MainClient }).client

/** The project names a brand new connection can see: what is really committed. */
async function committed(name: string): Promise<number> {
  const fresh = createClient({ url: process.env.DATABASE_URL! })
  try {
    return Number((await fresh.execute({ sql: 'SELECT count(*) AS n FROM projects WHERE name = ?', args: [name] })).rows[0]!.n)
  } finally {
    fresh.close()
  }
}
/** Writes through the main client (no transaction) and demands that it is really stored. */
async function writesDurably(name: string) {
  await payload.create({ collection: 'projects', data: { name }, disableTransaction: true })
  expect.soft(await committed(name), `"${name}" reported success`).toBe(1)
  mustSurvive.push(name)
}
/** Holds the write lock from outside the app until the returned function is called. */
async function lockFromOutside(): Promise<() => Promise<void>> {
  const other = createClient({ url: process.env.DATABASE_URL! })
  const tx = await other.transaction('write')
  return async () => {
    await tx.rollback()
    other.close()
  }
}
const everyCause = (e: unknown): string => {
  const parts: string[] = []
  for (let at = e as { message?: string; code?: string; cause?: unknown } | undefined; at; at = at.cause as typeof at) parts.push(`${at.code ?? ''} ${at.message ?? ''}`)
  return parts.join(' | ')
}
const refusedAsBusy = async (work: () => Promise<unknown>) => {
  const error = await work().then(
    () => {
      throw new Error('the write was not refused')
    },
    (e: unknown) => e,
  )
  expect(everyCause(error)).toMatch(/SQLITE_BUSY|database is locked/i)
}

beforeAll(async () => {
  payload = await boot()
})
afterEach(() => {
  vi.restoreAllMocks()
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('after a write refused as busy', () => {
  it('main client: the next write is really stored (lock held by another process)', async () => {
    await writesDurably('before')
    const unlock = await lockFromOutside()
    await refusedAsBusy(() => payload.create({ collection: 'projects', data: { name: 'refused outside' }, disableTransaction: true }))
    await unlock()
    await writesDurably('after outside lock')
    expect(await committed('refused outside')).toBe(0)
  }, 60_000)

  it('writer: a BEGIN refused as busy does not stop later transactions', async () => {
    const unlock = await lockFromOutside()
    await refusedAsBusy(() => payload.create({ collection: 'projects', data: { name: 'refused begin' } }))
    await unlock()
    await writesDurably('main after refused begin')
    for (const name of ['tx one', 'tx two']) {
      await payload.create({ collection: 'projects', data: { name } })
      expect(await committed(name)).toBe(1)
      mustSurvive.push(name)
      await writesDurably(`main after ${name}`)
    }
    expect(await committed('refused begin')).toBe(0)
  }, 60_000)

  it('writes already waiting behind a refused one are stored, or they reject', async () => {
    const unlock = await lockFromOutside()
    const names = ['queued 1', 'queued 2', 'queued 3']
    const refused = payload.create({ collection: 'projects', data: { name: 'queued refused' }, disableTransaction: true })
    // Asked for while the first is on its way: some are queued behind it when it fails.
    const writes = names.map((name) => client().execute({ sql: RAW_INSERT, args: [name] }))
    await expect(refused).rejects.toBeDefined()
    await unlock()
    const outcomes = await Promise.allSettled(writes)
    for (const [i, outcome] of outcomes.entries()) {
      const stored = await committed(names[i]!)
      expect(stored, names[i]).toBe(outcome.status === 'fulfilled' ? 1 : 0)
      if (stored) mustSurvive.push(names[i]!)
    }
    await writesDurably('after queued')
  }, 90_000)

  it('update and delete refused as busy leave the connection usable, with its settings kept', async () => {
    await writesDurably('to change')
    const before = client().__ggRecovery!.replaced
    for (const sql of ["UPDATE projects SET description = 'x' WHERE name = 'to change'", "DELETE FROM projects WHERE name = 'to change'"]) {
      const unlock = await lockFromOutside()
      await refusedAsBusy(() => client().execute(sql))
      await unlock()
    }
    expect(client().__ggRecovery!.replaced).toBe(before + 2)
    expect(await committed('to change')).toBe(1)
    const pragma = async (name: string) => Number(Object.values((await client().execute(`PRAGMA ${name}`)).rows[0]!)[0])
    expect(await pragma('busy_timeout')).toBe(5000)
    expect(await pragma('foreign_keys')).toBe(1)
    await writesDurably('after update and delete')
    // And others can write: no lock was left behind.
    await (await lockFromOutside())()
  }, 90_000)

  it('a constraint violation does not replace the connection', async () => {
    const before = client().__ggRecovery!.replaced
    await expect(client().execute('INSERT INTO projects (id, name, updated_at, created_at) VALUES (NULL, NULL, 1, 1)')).rejects.toThrow(/CONSTRAINT/i)
    expect(client().__ggRecovery!.replaced).toBe(before)
    await writesDurably('after constraint')
  })

  // The same recovery for failures that cannot be provoked on demand: the driver call is made to
  // fail, as a full or failing disk would.
  it.each(['SQLITE_IOERR', 'SQLITE_FULL', 'SQLITE_BUSY_SNAPSHOT'])('%s on the main client: the connection is replaced and the error reaches the caller', async (code) => {
    const prototype = Object.getPrototypeOf(client()) as { execute: (...a: unknown[]) => Promise<unknown> }
    const original = prototype.execute
    let injected = 0
    vi.spyOn(prototype, 'execute').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const sql = (args[0] as { sql?: string }).sql ?? args[0]
      if (sql === 'DELETE FROM projects WHERE 0' && !injected++) return Promise.reject(new LibsqlError(`injected ${code}`, code))
      return original.apply(this, args)
    })
    const before = client().__ggRecovery!.replaced
    await expect(client().execute('DELETE FROM projects WHERE 0')).rejects.toMatchObject({ code })
    expect(injected).toBe(1)
    expect(client().__ggRecovery!.replaced).toBe(before + 1)
    await writesDurably(`after ${code}`)
  })

  it('a statement that fails inside a transaction ends all of it: nothing waiting runs on its own', async () => {
    type Tx = { execute: (s: unknown) => Promise<unknown>; commit: () => Promise<void>; rollback: () => Promise<void> }
    const tx = (await (client() as unknown as { transaction: () => Promise<Tx> }).transaction()) as Tx
    await tx.execute({ sql: RAW_INSERT, args: ['tx before failure'] })
    const failed = tx.execute('SELECT * FROM gg_no_such_table')
    const waiting = tx.execute({ sql: RAW_INSERT, args: ['tx waiting'] })
    failed.catch(() => undefined)
    waiting.catch(() => undefined)
    await expect(failed).rejects.toThrow()
    if (writerOn) {
      await expect(waiting).rejects.toThrow()
      await expect(tx.execute({ sql: RAW_INSERT, args: ['tx later'] })).rejects.toThrow()
      await expect(tx.commit()).rejects.toThrow(/nothing of it was saved/i)
    }
    await tx.rollback().catch(() => undefined)
    if (writerOn) for (const name of ['tx before failure', 'tx waiting', 'tx later']) expect(await committed(name), name).toBe(0)
    await writesDurably('after failed tx')
    await payload.create({ collection: 'projects', data: { name: 'tx after failed tx' } })
    expect(await committed('tx after failed tx')).toBe(1)
    mustSurvive.push('tx after failed tx')
  })

  it('tells reads from writes for the gate', () => {
    for (const sql of ['select 1', '  -- c\n SELECT 1', '/* c */ pragma busy_timeout = 5', 'with a as (select 1) select * from a', { sql: 'Explain select 1' }])
      expect(mayWrite(sql), JSON.stringify(sql)).toBe(false)
    for (const sql of ['insert into t values (1)', ' UPDATE t SET a = 1', 'delete from t', 'with a as (select 1) delete from t', 'create table t (a)', 'savepoint s', { sql: 'REPLACE INTO t VALUES (1)' }])
      expect(mayWrite(sql), JSON.stringify(sql)).toBe(true)
  })

  it.skipIf(writerOn)('without the single writer there is no gate: the write is refused out loud, and nothing after it is lost', async () => {
    const req = { payload, context: {} } as never
    await initTransaction(req)
    await payload.create({ collection: 'projects', data: { name: 'off inside tx' }, req })
    await refusedAsBusy(() => payload.create({ collection: 'projects', data: { name: 'off main during tx' }, disableTransaction: true }))
    await commitTransaction(req)
    expect(await committed('off inside tx')).toBe(1)
    mustSurvive.push('off inside tx')
    await writesDurably('off after own trigger')
  }, 60_000)

  it.skipIf(!writerOn)('the app’s own trigger: a main-client write while a transaction is open waits for it and is stored', async () => {
    const req = { payload, context: {} } as never
    await initTransaction(req)
    await payload.create({ collection: 'projects', data: { name: 'inside tx' }, req })
    let mainSettled = false
    const main = payload.create({ collection: 'projects', data: { name: 'main during tx' }, disableTransaction: true }).finally(() => (mainSettled = true))
    main.catch(() => undefined)
    // The event loop must stay free: today the synchronous busy wait freezes it for 5 s.
    const started = Date.now()
    await new Promise((r) => setTimeout(r, 300))
    const heldFor = Date.now() - started
    const settledEarly = mainSettled
    await commitTransaction(req)
    await main
    expect(settledEarly, 'it ran while the transaction was open').toBe(false)
    expect(heldFor).toBeLessThan(3000)
    for (const name of ['inside tx', 'main during tx']) {
      expect(await committed(name)).toBe(1)
      mustSurvive.push(name)
    }
    await writesDurably('after own trigger')
  }, 60_000)

  it('everything that reported success is still there after a restart', async () => {
    await payload.destroy()
    const missing: string[] = []
    for (const name of mustSurvive) if ((await committed(name)) !== 1) missing.push(name)
    expect(missing).toEqual([])
    expect(mustSurvive.length).toBeGreaterThan(0)
  })
})
