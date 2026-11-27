/**
 * The app's own batched writers, now that a failed COMMIT rejects: the indexer's batches and the
 * T2 sync's page and per-link transactions. Each must store nothing partial, carry on or stop as it
 * was built to, and put things right on the next pass.
 */
import fs from 'node:fs'
import path from 'node:path'
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model/folderSources'
import { currentOs, localAdapter } from '@/storage'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

const tmp = tempDb('gg-commit-callers-')
let payload: Payload
type Db = { run(q: unknown): Promise<unknown>; all<T = Record<string, unknown>>(q: unknown): Promise<T[]> }
const db = () => (payload.db as unknown as { drizzle: Db }).drizzle
type Doc = Record<string, unknown> & { id: number }
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const get = async (collection: string, id: number) => (await payload.findByID({ collection, id, depth: 0 } as never)) as unknown as Doc
const all = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[]

/** While `work` runs, a write that matches breaks a foreign key that SQLite only checks at COMMIT. */
async function failingAtCommit<T>(event: string, table: string, when: string, work: () => Promise<T>): Promise<T> {
  await db().run(sql.raw(`CREATE TRIGGER gg_poison AFTER ${event} ON ${table} WHEN ${when} BEGIN INSERT INTO gg_child (p) VALUES (4242); END`))
  try {
    return await work()
  } finally {
    await db().run(sql`DROP TRIGGER gg_poison`)
  }
}

beforeAll(async () => {
  payload = await boot()
  await db().run(sql`CREATE TABLE gg_parent (id INTEGER PRIMARY KEY)`)
  await db().run(sql`CREATE TABLE gg_child (p INTEGER REFERENCES gg_parent(id) DEFERRABLE INITIALLY DEFERRED)`)
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('the indexer', () => {
  it('reports a batch that cannot commit, stores none of it, and indexes everything on the next scan', async () => {
    const root = path.join(tmp, 'root')
    fs.mkdirSync(root)
    for (const name of ['a.dat', 'b.dat', 'poison.dat']) fs.writeFileSync(path.join(root, name), name)
    const doc = await create('folder-sources', { name: 'commit', mappings: { [currentOs()]: root }, caseSensitive: 'auto' })
    const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
    const lost: string[] = []
    indexer.on('rootLost', (e) => lost.push(e.reason))
    const records = () => all('files', { sourceId: { equals: String(doc.id) } })
    try {
      const failed = await failingAtCommit('INSERT', 'files', "new.name = 'poison.dat'", () => indexer.reconcile())
      expect(failed.errors).toBeGreaterThan(0)
      expect(failed.added).toBe(0)
      expect(lost.join()).toMatch(/FOREIGN KEY/i)
      expect(await records()).toEqual([])
      expect(await db().all(sql`SELECT * FROM file_events`)).toEqual([])

      const healed = await indexer.reconcile()
      expect(healed).toMatchObject({ added: 3, errors: 0 })
      expect((await records()).map((r) => r.name).sort()).toEqual(['a.dat', 'b.dat', 'poison.dat'])
    } finally {
      await indexer.stop()
    }
  }, 60_000)
})

describe('the T2 sync', () => {
  const t0 = '2026-11-01T10:00:00Z'
  async function setup() {
    const P = await import('@/tasks/providers/github')
    const broker = new FakeGithubBroker()
    const repo = 'acme-commit/game'
    broker.addRepo(repo, 900, [{ number: 1, title: 'First', updated_at: t0 }, { number: 2, title: 'Second', updated_at: t0 }])
    const project = await create('projects', { name: `commit-sync-${Math.random()}` })
    const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', repos: [{ fullName: repo, repoId: 900 }] })
    const deps = { payload, provider: P.createGithubProvider({ broker }), accounts: () => broker.accounts() }
    return { broker, repo, project, conn, deps }
  }

  it('a page, or one link, that cannot commit is kept apart, and the next pass lands it', async () => {
    const E = await import('@/tasks/sync/engine')
    const { broker, repo, project, conn, deps } = await setup()
    const mirror = () => all('remote-items', { connection: { equals: conn.id } })
    const cursor = async () => ((await get('task-connections', conn.id)).cursor as Record<string, { since?: string; error?: string }>)[repo] ?? {}

    // The page: its mirror rows go in one transaction. None may stay, and the cursor must not move.
    const page = await failingAtCommit('INSERT', 'remote_items', 'new.number = 2', () => E.syncConnection(deps, conn.id))
    expect(page.state).toBe('error')
    expect(page.repoErrors).toEqual({ [repo]: 'internal' })
    expect(await mirror()).toEqual([])
    expect(await cursor()).toMatchObject({ error: 'internal' })
    expect((await cursor()).since).toBeUndefined()
    expect((await E.syncConnection(deps, conn.id)).state).toBe('idle')
    expect((await mirror()).map((i) => i.number).sort()).toEqual([1, 2])

    // Two linked tasks, then both issues change; only the second task's transaction cannot commit.
    const items = (await mirror()).sort((a, b) => Number(a.number) - Number(b.number))
    const tasks: Doc[] = []
    for (const item of items) {
      const task = await create('tasks', { project: project.id, title: String(item.title) })
      await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
      tasks.push(task)
    }
    const issues = broker.repos.get(repo)!.issues
    issues[0]!.title = 'First, renamed'
    issues[1]!.title = 'Second, renamed'
    for (const issue of issues) issue.updated_at = '2026-11-02T10:00:00Z'
    const events = async () => (await db().all(sql`SELECT * FROM task_events WHERE task = ${tasks[1]!.ref as number} AND field = 'title'`)).length
    const eventsBefore = await events()
    const links = async () => (await all('task-links', { connection: { equals: conn.id } })).sort((a, b) => Number(a.task) - Number(b.task)).map((l) => l.syncState)

    await failingAtCommit('UPDATE', 'tasks', "new.title = 'Second, renamed'", () => E.syncConnection(deps, conn.id))
    expect([(await get('tasks', tasks[0]!.id)).title, (await get('tasks', tasks[1]!.id)).title]).toEqual(['First, renamed', 'Second'])
    expect(await links()).toEqual(['linked', 'error'])
    expect(await events()).toBe(eventsBefore)

    await E.syncConnection(deps, conn.id)
    expect((await get('tasks', tasks[1]!.id)).title).toBe('Second, renamed')
    expect(await links()).toEqual(['linked', 'linked'])
    expect(await db().all(sql`SELECT * FROM gg_child`)).toEqual([])
  }, 60_000)
})
