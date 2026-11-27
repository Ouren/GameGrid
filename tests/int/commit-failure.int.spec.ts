/**
 * A COMMIT that fails must be reported: the operation rejects and nothing of it is stored.
 * Two ways of forcing one: a deferred foreign-key violation, which SQLite itself only finds at
 * COMMIT, and an error injected in place of the writer's COMMIT statement (disk I/O, busy, full).
 * "Nothing of it is stored" is checked against every row of every table.
 */
import { sql } from '@payloadcms/db-sqlite'
import { LibsqlError } from '@libsql/client'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ThreadBackend, WriterBackend } from '@/lib/writerBackend'
import { inTransaction } from '@/model/tx'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-commit-')
let payload: Payload
type Db = { run(q: unknown): Promise<unknown>; all<T = Record<string, unknown>>(q: unknown): Promise<T[]> }
const db = () => (payload.db as unknown as { drizzle: Db }).drizzle
const sessions = () => (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions
const projects = async (name: string) => (await db().all<{ name: string }>(sql`SELECT name FROM projects WHERE name = ${name}`)).length
const tables = async (name: string) => (await db().all(sql`SELECT name FROM sqlite_master WHERE name = ${name}`)).length
/** The writer must be free and outside any transaction afterwards. */
const stillWrites = async () => {
  const name = `after-${Math.random()}`
  await payload.create({ collection: 'projects', data: { name } })
  expect(await projects(name)).toBe(1)
}

/** Every row of every table (the test's own two aside). */
async function everything(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {}
  const names = (await db().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)).map((t) => t.name)
  for (const name of names.filter((n) => !n.startsWith('gg_'))) out[name] = await db().all(sql`SELECT * FROM ${sql.identifier(name)}`)
  return out
}
/** Runs `work`, which must reject, and checks that it left no row anywhere, whole or partial. */
async function rejectsAndLeavesNothing(work: () => Promise<unknown>, error: RegExp | string) {
  const before = await everything()
  await expect(work()).rejects.toThrow(error)
  expect(await everything()).toEqual(before)
  expect(await db().all(sql`SELECT p FROM gg_child`)).toEqual([])
}
const poisonTrigger = (when: 'INSERT' | 'UPDATE' | 'DELETE') => {
  const row = when === 'DELETE' ? 'old' : 'new'
  return db().run(sql.raw(`CREATE TRIGGER gg_poison_${when} AFTER ${when} ON projects WHEN ${row}.name LIKE 'poison%' BEGIN INSERT INTO gg_child (p) VALUES (4242); END`))
}
/** Gives a row a poisoned name without tripping the update trigger, so that deleting it fails. */
async function poisonName(id: number | string, name: string) {
  await db().run(sql`DROP TRIGGER gg_poison_UPDATE`)
  await db().run(sql`UPDATE projects SET name = ${name} WHERE id = ${id}`)
  await poisonTrigger('UPDATE')
}

beforeAll(async () => {
  payload = await boot()
  await db().run(sql`CREATE TABLE gg_parent (id INTEGER PRIMARY KEY)`)
  await db().run(sql`CREATE TABLE gg_child (p INTEGER REFERENCES gg_parent(id) DEFERRABLE INITIALLY DEFERRED)`)
  // Any project whose name starts with "poison" breaks a foreign key that is only checked at COMMIT.
  for (const when of ['INSERT', 'UPDATE', 'DELETE'] as const) await poisonTrigger(when)
  expect((payload.db as unknown as { __ggReportsFailedCommits?: true }).__ggReportsFailedCommits).toBe(true) // the app installs it
})
afterAll(async () => {
  await payload?.destroy?.()
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** Replaces the next COMMIT statement with an error, as a failing disk would; the transaction stays open in SQLite. */
function failNextCommit(code: string) {
  type Method = (...a: unknown[]) => Promise<unknown>
  const prototype = Object.getPrototypeOf((payload.db as unknown as { client: object }).client) as { execute: Method; executeMultiple: Method }
  const seen = { injected: 0 }
  // A spy here cannot reach the writer thread: the thread takes the fault itself and leaves the
  // transaction open in SQLite, as above. The message is posted before any statement that follows.
  const backend = (payload.db as unknown as { client: { __ggWriterBackend?: Partial<ThreadBackend> & WriterBackend } }).client.__ggWriterBackend
  if (backend?.injectFault) {
    void backend.injectFault('commit', code)
    const commit = backend.commit.bind(backend)
    vi.spyOn(backend, 'commit').mockImplementation(() =>
      commit().catch((e: Error) => {
        if (e.message.includes(`injected ${code}`)) seen.injected++
        throw e
      }),
    )
    return seen
  }
  // Both ways of sending it, so that the test does not depend on which the writer uses.
  for (const method of ['execute', 'executeMultiple'] as const) {
    const original = prototype[method]
    vi.spyOn(prototype, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
      if (args[0] === 'COMMIT' && !seen.injected) {
        seen.injected++
        return Promise.reject(new LibsqlError(`injected ${code}`, code))
      }
      return original.apply(this, args)
    })
  }
  return seen
}

describe('a COMMIT that SQLite refuses', () => {
  // Deliberately without commitTransaction's verdict: this is about the writer connection itself.
  it('leaves the writer able to write, and to see what others wrote afterwards', async () => {
    type Tx = { execute: (s: string) => Promise<{ rows: { n: unknown }[] }>; commit: () => Promise<void>; rollback: () => Promise<void> }
    const client = (payload.db as unknown as { client: { transaction: () => Promise<Tx>; execute: (s: string) => Promise<unknown> } }).client
    const bad = await client.transaction()
    await bad.execute('INSERT INTO gg_child (p) VALUES (99)')
    await expect(bad.commit()).rejects.toThrow(/FOREIGN KEY/i)
    await bad.rollback() // what drizzle does next
    await client.execute('INSERT INTO gg_parent (id) VALUES (7)') // a write on the other connection
    for (let i = 0; i < 3; i++) {
      const next = await client.transaction()
      expect(Number((await next.execute('SELECT count(*) AS n FROM gg_parent')).rows[0]!.n)).toBe(1)
      await next.execute(`INSERT INTO gg_parent (id) VALUES (${100 + i})`)
      await next.commit()
      await client.execute(`DELETE FROM gg_parent WHERE id = ${100 + i}`)
    }
    await client.execute('DELETE FROM gg_parent')
    await stillWrites()
  })

  it('payload.create rejects and stores nothing', async () => {
    await rejectsAndLeavesNothing(() => payload.create({ collection: 'projects', data: { name: 'poison create' } }), /FOREIGN KEY/i)
    await stillWrites()
  })

  it('payload.update and payload.delete reject and change nothing', async () => {
    const kept = await payload.create({ collection: 'projects', data: { name: 'kept' } })
    await rejectsAndLeavesNothing(() => payload.update({ collection: 'projects', id: kept.id, data: { name: 'poison update' } }), /FOREIGN KEY/i)
    await poisonName(kept.id, 'poison delete')
    await rejectsAndLeavesNothing(() => payload.delete({ collection: 'projects', id: kept.id }), /FOREIGN KEY/i)
    expect(await projects('poison delete')).toBe(1)
    await stillWrites()
  })

  it('REST create, update and delete answer with an error and change nothing', async () => {
    const routes = await import('@/app/(payload)/api/[...slug]/route')
    const call = async (method: 'POST' | 'PATCH' | 'DELETE', slug: string[], body?: unknown) => {
      const response = await routes[method](
        new Request(`http://127.0.0.1:3000/api/${slug.join('/')}`, {
          method,
          headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        { params: Promise.resolve({ slug }) },
      )
      return { status: response.status, json: (await response.json()) as { doc?: { id: number }; errors?: unknown[] } }
    }
    const ok = await call('POST', ['projects'], { name: 'rest kept' })
    expect(ok.status).toBeLessThan(300)
    const id = ok.json.doc!.id
    const refused = async (method: 'POST' | 'PATCH' | 'DELETE', slug: string[], body?: unknown) => {
      const before = await everything()
      const answer = await call(method, slug, body)
      expect(answer.status, JSON.stringify(answer.json)).toBeGreaterThanOrEqual(400)
      expect(answer.json.doc).toBeUndefined()
      expect(answer.json.errors?.length).toBeGreaterThan(0)
      expect(await everything()).toEqual(before)
    }
    await refused('POST', ['projects'], { name: 'poison rest create' })
    await refused('PATCH', ['projects', String(id)], { name: 'poison rest update' })
    await poisonName(id, 'poison rest delete')
    await refused('DELETE', ['projects', String(id)])
    await stillWrites()
  })

  it('commitTransaction and the app helper reject', async () => {
    const id = (await payload.db.beginTransaction())!
    await sessions()[String(id)]!.db.run(sql`INSERT INTO gg_child (p) VALUES (1)`)
    await expect(payload.db.commitTransaction(id)).rejects.toThrow(/FOREIGN KEY/i)
    expect(await db().all(sql`SELECT p FROM gg_child`)).toEqual([])
    await rejectsAndLeavesNothing(
      () =>
        inTransaction(payload, async (req) => {
          await payload.create({ collection: 'projects', data: { name: 'innocent' }, req })
          await payload.create({ collection: 'projects', data: { name: 'poison helper' }, req })
        }),
      /FOREIGN KEY/i,
    )
    await stillWrites()
  })

  // Waiting a turn is the single writer's doing: without it, parallel writes collide.
  it.skipIf(process.env.GG_SINGLE_WRITER === 'off')('only the transaction that failed rejects, among several waiting their turn', async () => {
    const names = ['one', 'poison two', 'three', 'poison four', 'five']
    const results = await Promise.allSettled(names.map((name) => payload.create({ collection: 'projects', data: { name } })))
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'rejected', 'fulfilled'])
    expect(await Promise.all(names.map(projects))).toEqual([1, 0, 1, 0, 1])
  })

  it('a rollback is still quiet, and a commit after it is ignored as before', async () => {
    const id = (await payload.db.beginTransaction())!
    await sessions()[String(id)]!.db.run(sql`INSERT INTO gg_child (p) VALUES (2)`)
    await expect(payload.db.rollbackTransaction(id)).resolves.toBeUndefined()
    await expect(payload.db.commitTransaction(id)).resolves.toBeUndefined()
    await stillWrites()
  })
})

describe('an error at COMMIT', () => {
  // With GG_SINGLE_WRITER=off there is no writer statement to replace; the deferred-key tests cover that path.
  it.skipIf(process.env.GG_SINGLE_WRITER === 'off').each(['SQLITE_IOERR', 'SQLITE_BUSY', 'SQLITE_FULL'])('%s: creating a task rejects and stores nothing', async (code) => {
    // A task writes to several tables: its number counter, its assignees, its change log and the search index.
    const project = (await payload.create({ collection: 'projects', data: { name: `holds ${code}` } })).id
    const who = (await payload.create({ collection: 'profiles', data: { name: `who ${code}` } })).id
    let seen!: { injected: number }
    await rejectsAndLeavesNothing(async () => {
      seen = failNextCommit(code)
      return payload.create({ collection: 'tasks', data: { project, title: `injected ${code}`, assignees: [who] } as never })
    }, `injected ${code}`)
    expect(seen.injected).toBe(1)
    await stillWrites()
  })
})

describe('migrations', () => {
  const logged = () => {
    const lines: string[] = []
    const info = payload.logger.info.bind(payload.logger) as (...a: unknown[]) => void
    vi.spyOn(payload.logger, 'info').mockImplementation(((line: unknown, ...rest: unknown[]) => {
      lines.push(typeof line === 'string' ? line : String((line as { msg?: unknown }).msg))
      return info(line, ...rest)
    }) as never)
    return lines
  }
  const stopOnExit = () =>
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`)
    })
  type Up = { req: { transactionID?: unknown } }
  const migration = (name: string, up: (args: Up) => Promise<unknown>) => ({ name, up, down: async () => {} })

  it.each([
    ['at COMMIT', sql`INSERT INTO gg_child (p) VALUES (3)`],
    ['in a statement', sql`INSERT INTO gg_no_such_table (p) VALUES (3)`],
  ])('one that fails %s stops start-up: nothing stored, never logged as migrated, nothing runs after it', async (_how, breaking) => {
    const lines = logged()
    const exit = stopOnExit()
    let later = false
    const before = await everything()
    const migrations = [
      migration('29990101_000000_fails', async ({ req }) => {
        const tx = sessions()[String(await req.transactionID)]!.db
        await tx.run(sql`CREATE TABLE gg_migrated (n INTEGER)`)
        await tx.run(breaking)
      }),
      migration('29990101_000001_later', async () => void (later = true)),
    ]
    await expect(payload.db.migrate({ migrations: migrations as never })).rejects.toThrow('process.exit(1)')
    expect(exit).toHaveBeenCalledWith(1)
    expect(later).toBe(false)
    expect(lines.filter((l) => l.startsWith('Migrating: 2999'))).toEqual(['Migrating: 29990101_000000_fails'])
    expect(lines.filter((l) => l.startsWith('Migrated:'))).toEqual([])
    expect(await tables('gg_migrated')).toBe(0)
    expect(await everything()).toEqual(before)
    exit.mockRestore()
    await stillWrites()
  })

  it('one that commits is logged as migrated, once, and only after it is stored', async () => {
    const lines = logged()
    const migrated = () => lines.filter((l) => l.startsWith('Migrated:'))
    const stored = async (name: string) => (await db().all(sql`SELECT name FROM payload_migrations WHERE name = ${name}`)).length
    let seenBySecond: { lines: number; stored: number } | null = null
    await payload.db.migrate({
      migrations: [
        migration('29980101_000000_first', async () => undefined),
        migration('29980101_000001_second', async () => {
          seenBySecond = { lines: migrated().length, stored: await stored('29980101_000000_first') }
        }),
      ] as never,
    })
    expect(seenBySecond).toEqual({ lines: 1, stored: 1 })
    expect(migrated().map((l) => l.split(' (')[0])).toEqual(['Migrated:  29980101_000000_first', 'Migrated:  29980101_000001_second'])
    // The logger is handed back as it was.
    payload.logger.info('Migrated: not a migration')
    expect(lines).toContain('Migrated: not a migration')
    await db().run(sql`DELETE FROM payload_migrations WHERE name LIKE '2998%'`)
  })
})
