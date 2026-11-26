/**
 * The tasks_fts trigram table and its triggers (docs/contracts/tasks-t1.md, "Speed fixes"): they
 * come up on a fresh install through Payload's migration runner, follow every way of writing a task
 * inside the single writer's transactions, never miss a row LIKE finds, and roll back and forward
 * cleanly with data in place.
 */
import { sql } from '@payloadcms/db-sqlite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import { migrations } from '@/migrations'
import { down, up } from '@/migrations/20261125_080000_task_search'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-search-')
let payload: Payload
beforeAll(async () => {
  payload = await boot() // a fresh database: every migration through Payload's own runner
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Db = { run(q: unknown): Promise<unknown>; all<T = Record<string, unknown>>(q: unknown): Promise<T[]> }
const db = () => (payload.db as unknown as { drizzle: Db }).drizzle
const session = (txId: string | number) => (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)].db
/** The way Payload runs a migration: inside one transaction, which is the single writer's. */
const inTransaction = async (work: (tx: Db) => Promise<unknown>, finish: 'commit' | 'rollback' = 'commit') => {
  const txId = (await payload.db.beginTransaction())!
  await work(session(txId))
  if (finish === 'commit') await payload.db.commitTransaction(txId)
  else await payload.db.rollbackTransaction(txId)
}
const migrate = (step: (args: never) => Promise<void>) => inTransaction((tx) => step({ db: tx, payload, req: {} } as never))
const tables = async () =>
  (await db().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE substr(name, 1, 9) = 'tasks_fts' ORDER BY name`)).map((t) => t.name)
/** A search term as FTS5 takes it: one quoted string, so nothing in it is query syntax. */
const quoted = (text: string) => `"${text.replaceAll('"', '""')}"`
const match = async (text: string) =>
  (await db().all<{ rowid: number }>(sql`SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ${quoted(text)} ORDER BY rowid`)).map((r) => r.rowid)
/** Compares the whole index with the text in `tasks`; throws if they differ in any way. */
const intact = () => db().run(sql`INSERT INTO tasks_fts (tasks_fts, rank) VALUES ('integrity-check', 1)`)
const triggers = async () =>
  (await db().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'tasks' ORDER BY name`)).map((t) => t.name)
const TRIGGERS = ['tasks_fts_delete', 'tasks_fts_insert', 'tasks_fts_update']
let n = 0
const mkProject = async () => (await payload.create({ collection: 'projects', data: { name: `fts-${Date.now()}-${++n}` } })).id
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

describe('tasks_fts', () => {
  it('exists after a fresh install, recorded by Payload with every other migration', async () => {
    expect(await tables()).toContain('tasks_fts')
    const ran = async () => (await payload.find({ collection: 'payload-migrations', limit: 0, pagination: false, depth: 0 })).docs.map((d) => d.name)
    const first = await ran()
    expect(first).toEqual(expect.arrayContaining(migrations.map((m) => m.name)))
    expect(first).toContain('20261125_080000_task_search')
    // Running the migrations again (every app start does) changes nothing.
    await payload.db.migrate({ migrations: migrations as never })
    expect(await ran()).toEqual(first)
  })

  const INDEXES: Record<string, string[]> = {
    tasks_rels_labels_path_parent_idx: ['task_labels_id', 'path', 'parent_id'],
    tasks_rels_files_path_parent_idx: ['files_id', 'path', 'parent_id'],
    tasks_project_milestone_cover_idx: ['project_id', 'milestone_id', 'status', 'due_date', 'priority'],
  }
  const indexed = async () => {
    const out: Record<string, string[]> = {}
    for (const name of Object.keys(INDEXES)) {
      out[name] = (await db().all<{ name: string }>(sql`SELECT name FROM pragma_index_info(${name}) ORDER BY seqno`)).map((c) => c.name)
    }
    return out
  }

  it('creates the composite indexes and removes them again', async () => {
    expect(await indexed()).toEqual(INDEXES)
    await migrate(down)
    expect(Object.values(await indexed()).flat()).toEqual([])
    const logged = vi.spyOn(payload.logger, 'info')
    await migrate(up)
    expect(logged.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/indexed the existing tasks in \d+ ms/)
    logged.mockRestore()
    expect(await indexed()).toEqual(INDEXES)
    // Dropped after re-measuring: the plain milestone index stays.
    expect(await db().all(sql`SELECT name FROM sqlite_master WHERE name IN ('tasks_milestone_status_due_idx', 'tasks_id_cover_idx')`)).toEqual([])
    expect(await db().all(sql`SELECT name FROM sqlite_master WHERE name = 'tasks_milestone_idx'`)).toHaveLength(1)
  })

  it('follows writes through the local API, and a reused row id', async () => {
    expect(await triggers()).toEqual(TRIGGERS)
    const project = await mkProject()
    const create = async (data: Record<string, unknown>) => (await payload.create({ collection: 'tasks', data: { project, ...data }, depth: 0 } as never)) as unknown as { id: number }
    const task = await create({ title: 'Rig the dragon', description: doc('wings and tail') })
    expect(await match('ragon')).toEqual([task.id])
    expect(await match('WINGS AND')).toEqual([task.id])
    await payload.update({ collection: 'tasks', id: task.id, data: { title: 'Rig the wyvern' } } as never)
    expect(await match('dragon')).toEqual([])
    expect(await match('wyvern')).toEqual([task.id])
    await payload.update({ collection: 'tasks', id: task.id, data: { description: doc('claws') } } as never)
    expect(await match('wings')).toEqual([])
    expect(await match('claws')).toEqual([task.id])
    await payload.update({ collection: 'tasks', id: task.id, data: { status: 'done' } } as never)
    await intact()
    await payload.delete({ collection: 'tasks', id: task.id } as never)
    expect(await match('wyvern')).toEqual([])
    const next = await create({ title: 'Paint the barn' })
    expect(await match('barn')).toEqual([next.id])
    expect(await match('claws')).toEqual([])
    await intact()
  })

  it('follows writes through REST', async () => {
    const routes = await import('@/app/(payload)/api/[...slug]/route')
    const project = await mkProject()
    const call = async (method: 'POST' | 'PATCH' | 'DELETE', slug: string[], body?: unknown) => {
      const res = await routes[method](
        new Request(`http://127.0.0.1:3000/api/${slug.join('/')}`, {
          method,
          headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        { params: Promise.resolve({ slug }) },
      )
      const json = (await res.json()) as { doc?: { id: number } }
      expect(res.status, JSON.stringify(json)).toBeLessThan(300)
      return json
    }
    const id = (await call('POST', ['tasks'], { project, title: 'Sculpt the golem', description: doc('granite') })).doc!.id
    expect(await match('golem')).toEqual([id])
    expect(await match('anit')).toEqual([id])
    await call('PATCH', ['tasks', String(id)], { title: 'Sculpt the titan' })
    expect(await match('golem')).toEqual([])
    expect(await match('titan')).toEqual([id])
    await call('DELETE', ['tasks', String(id)])
    expect(await match('titan')).toEqual([])
    await intact()
  })

  it('follows raw SQL, as a migration would write, and a rolled-back write leaves no trace', async () => {
    const project = await mkProject()
    const insert = (title: string) => sql`INSERT INTO tasks (project_id, title, status, priority) VALUES (${project}, ${title}, 'todo', 'none') RETURNING id`
    let id = 0
    await inTransaction(async (tx) => void (id = (await tx.all<{ id: number }>(insert('Raw lantern')))[0].id))
    expect(await match('lantern')).toEqual([id])
    await inTransaction((tx) => tx.run(sql`UPDATE tasks SET description_text = 'brass and glass' WHERE id = ${id}`))
    expect(await match('brass')).toEqual([id])
    await inTransaction((tx) => tx.all(insert('Never saved phantom')), 'rollback')
    await inTransaction((tx) => tx.run(sql`UPDATE tasks SET title = 'Never kept' WHERE id = ${id}`), 'rollback')
    expect(await match('phantom')).toEqual([])
    expect(await match('kept')).toEqual([])
    expect(await match('lantern')).toEqual([id])
    await intact()
    await inTransaction((tx) => tx.run(sql`DELETE FROM tasks WHERE id = ${id}`))
    expect(await match('lantern')).toEqual([])
    await intact()
  })

  it('never misses a row that the exact LIKE finds, for text of 3 characters or more', async () => {
    const project = await mkProject()
    const parts = ['dragon', 'Éclair', 'éclair', 'ÉCLAIR', '100%_done', 'a "quoted" word', 'NEAR(x y)', 'AND OR NOT', 'tab\there', 'line\nbreak', 'naïve café', 'Straße', 'İstanbul', '龍の翼です', '🐉🐉🐉 fire', "o'brien", 'col:umn*', 'back\\slash', 'a - b', '-dash-']
    for (let i = 0; i < parts.length; i++) {
      await db().run(sql`INSERT INTO tasks (project_id, title, description_text, status, priority) VALUES (${project}, ${`${parts[i]} ${i}`}, ${`${parts[(i + 7) % parts.length]} then ${parts[(i + 3) % parts.length]}`}, 'todo', 'none')`)
    }
    const needles = new Set<string>()
    for (const part of parts) {
      const chars = [...part]
      for (let from = 0; from + 3 <= chars.length; from++) {
        for (const length of [3, 5]) {
          const needle = chars.slice(from, from + length).join('')
          for (const variant of [needle, needle.toUpperCase(), needle.toLowerCase()]) if ([...variant].length >= 3) needles.add(variant)
        }
      }
    }
    let found = 0
    for (const needle of needles) {
      const pattern = `%${needle.replace(/[\\%_]/g, '\\$&')}%`
      const exact = await db().all<{ id: number }>(sql`SELECT id FROM tasks WHERE title LIKE ${pattern} ESCAPE '\\' OR description_text LIKE ${pattern} ESCAPE '\\' ORDER BY id`)
      const candidates = new Set(await match(needle))
      found += exact.length
      expect(exact.filter((r) => !candidates.has(r.id)), JSON.stringify(needle)).toEqual([])
    }
    expect(found, 'the corpus really was searched').toBeGreaterThan(200)
    await intact()
    await db().run(sql`DELETE FROM tasks WHERE project_id = ${project}`)
  }, 60_000)

  it('rolls back, comes back and backfills every task, twice over', async () => {
    const project = await mkProject()
    const create = async (title: string) => (await payload.create({ collection: 'tasks', data: { project, title }, depth: 0 } as never)).id as number
    const first = await create('rig the basilisk')
    const second = await create('texture the castle')
    await db().run(sql`UPDATE tasks SET description_text = 'scales and fangs' WHERE id = ${first}`)
    await db().run(sql`UPDATE tasks SET description_text = NULL WHERE id = ${second}`)
    const tasksBefore = await db().all(sql`SELECT id, title, description_text FROM tasks ORDER BY id`)

    for (let round = 1; round <= 2; round++) {
      await migrate(down)
      expect(await tables(), `round ${round}: nothing of FTS5's is left behind`).toEqual([])
      expect(await triggers()).toEqual([])
      expect(await db().all(sql`SELECT id, title, description_text FROM tasks ORDER BY id`)).toEqual(tasksBefore)
      // With no triggers and no table, tasks can still be written.
      await db().run(sql`UPDATE tasks SET title = title WHERE id = ${first}`)
      await migrate(up)
      expect(await triggers()).toEqual(TRIGGERS)
      expect(await match('fangs')).toEqual([first])
      expect(await match('castle')).toEqual([second])
      await intact()
      // And the triggers work again.
      const third = await create(`round ${round} marker`)
      expect(await match('marker')).toEqual([third])
      await payload.delete({ collection: 'tasks', id: third } as never)
      expect(await match('marker')).toEqual([])
    }
    await intact()
    expect(await db().all(sql`PRAGMA foreign_key_check`)).toEqual([])
  }, 60_000)
})
