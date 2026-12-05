/**
 * The T2 migrations with data in place (docs/contracts/tasks-t2.md §1): the new tables and their
 * indexes, a rollback that loses nothing older, and the recompute of the commits' refs.
 */
import fs from 'fs'
import path from 'path'
import { sql } from '@payloadcms/db-sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { TASK_SYNC_CASCADES, taskSyncCascades } from '@/collections/TaskSync'
import { down, up } from '@/migrations/20261126_012229_tasks_t2'
import { down as refsDown, up as refsUp } from '@/migrations/20261126_012300_commit_refs_ggt'
import { down as uniqueDown, up as uniqueUp } from '@/migrations/20261126_025651_task_links_item_unique'
import { down as errorKindDown, up as errorKindUp } from '@/migrations/20261126_053213_task_links_error_kind'
import { down as bodyDocDown, up as bodyDocUp } from '@/migrations/20261126_065515_remote_items_body_doc'
import { down as twoWayDown, up as twoWayUp } from '@/migrations/20261201_120000_two_way_sync'
import { down as hybridDown, up as hybridUp } from '@/migrations/20261202_054737_hybrid_tasks'
import { down as stepsDown, up as stepsUp } from '@/migrations/20261202_150000_task_steps'
import { down as milestonesDown, up as milestonesUp } from '@/migrations/20261202_160000_milestone_remote'
import { down as trackerSeamDown, up as trackerSeamUp } from '@/migrations/20261204_150000_tracker_seam'
import { down as githubDepthDown, up as githubDepthUp } from '@/migrations/20261205_150000_github_depth'
import { down as commentsHistoryDown, up as commentsHistoryUp } from '@/migrations/20261205_220000_github_comments_history'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-t2-migration-')
let payload: Payload
beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Db = { run(q: unknown): Promise<unknown>; all<T = Record<string, unknown>>(q: unknown): Promise<T[]> }
const db = () => (payload.db as unknown as { drizzle: Db }).drizzle
/** The way Payload runs a migration: inside one transaction. */
const migrate = async (step: (args: never) => Promise<void>) => {
  const txId = (await payload.db.beginTransaction())!
  const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
  await step({ db: session.db, payload, req: {} } as never)
  await payload.db.commitTransaction(txId)
}
type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const tables = async () => (await db().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)).map((t) => t.name)
const columns = async (table: string) => (await db().all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${table})`)).map((c) => c.name)

/** One project with a connection, a mirrored issue and a task linked to it. */
async function linked(name: string) {
  const project = (await create('projects', { name })).id
  const connection = await create('task-connections', { project, provider: 'github', accountId: 'acct-1' })
  const item = await create('remote-items', { connection: connection.id, remoteId: 'I_1', repo: 'owner/name', number: 1, kind: 'issue', state: 'open' })
  const task = await create('tasks', { project, title: `task of ${name}` })
  const link = await create('task-links', { task: task.id, connection: connection.id, remoteItem: item.id })
  return { project, connection, item, task, link }
}

describe('the tasks_t2 migration', () => {
  it('has the indexes the contract asks for, and the defaults', async () => {
    const of = async (index: string) => (await db().all<{ name: string }>(sql`SELECT name FROM pragma_index_info(${index}) ORDER BY seqno`)).map((c) => c.name)
    expect(await of('project_provider_idx')).toEqual(['project_id', 'provider'])
    expect(await of('connection_repo_number_idx')).toEqual(['connection_id', 'repo', 'number'])
    expect(await of('connection_remoteId_idx')).toEqual(['connection_id', 'remote_id'])
    expect(await of('connection_remoteUpdatedAt_idx')).toEqual(['connection_id', 'remote_updated_at'])
    expect(await of('task_links_task_idx')).toEqual(['task_id'])
    expect(await of('task_links_connection_idx')).toEqual(['connection_id'])

    const { project, connection, item, task, link } = await linked('defaults')
    expect(connection).toMatchObject({ mode: 'read', pollSec: 300, state: 'idle', repos: [], loginMap: [], cursor: {} })
    expect(item.missing).toBe(false)
    expect(link.syncState).toBe('linked')
    await expect(create('task-connections', { project, provider: 'github', accountId: 'acct-2' })).rejects.toThrow()
    await expect(create('task-connections', { project: (await create('projects', { name: 'poll' })).id, provider: 'github', accountId: 'a', pollSec: 59 })).rejects.toThrow()
    await expect(create('remote-items', { connection: connection.id, remoteId: 'I_2', repo: 'owner/name', number: 1 })).rejects.toThrow()
    await expect(create('remote-items', { connection: connection.id, remoteId: 'I_1', repo: 'owner/name', number: 2 })).rejects.toThrow()
    await expect(create('task-links', { task: task.id, connection: connection.id, remoteItem: item.id })).rejects.toThrow()
    const event = await create('task-events', { task: 1, at: '2026-01-02T03:04:05.000Z', field: 'title' })
    expect(event.source).toBe('local')
  }, 60_000)

  it('is read-only over REST', async () => {
    for (const slug of ['task-connections', 'remote-items', 'task-links', 'task-link-comments'] as const) {
      const { access } = payload.collections[slug as keyof typeof payload.collections].config
      for (const op of ['create', 'update', 'delete'] as const) expect(await access[op]({} as never), `${slug} ${op}`).toBe(false)
    }
  })

  it('says the same about every foreign key in the newest snapshot, the schema and the database', async () => {
    const mine = ['task_connections', 'remote_items', 'task_links', 'task_link_comments', 'task_events', 'tasks', 'notes']
    type Snapshot = { tables: Record<string, { foreignKeys: Record<string, { columnsFrom: string[]; tableTo: string; onDelete?: string }> }> }
    const line = (table: string, column: string, target: string, onDelete = 'no action') => `${table}.${column} -> ${target} ${onDelete.toLowerCase()}`
    const ofSnapshot = (s: Snapshot) => mine.flatMap((t) => Object.values(s.tables[t]!.foreignKeys).map((k) => line(t, k.columnsFrom.join(), k.tableTo, k.onDelete))).sort()

    // The newest snapshot is what the next generated migration starts from, whichever it is by then.
    const dir = path.resolve(__dirname, '../../src/migrations')
    const newest = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().at(-1)!
    const snapshot = JSON.parse(fs.readFileSync(path.join(dir, newest), 'utf8')) as Snapshot
    type Kit = { generateDrizzleJson: (schema: unknown) => Promise<Snapshot>; generateMigration: (a: Snapshot, b: Snapshot) => Promise<string[]> }
    const adapter = payload.db as unknown as { requireDrizzleKit: () => Kit; schema: unknown }
    const kit = adapter.requireDrizzleKit()
    const live = await kit.generateDrizzleJson(adapter.schema)

    const real: string[] = []
    for (const table of mine) {
      for (const k of await db().all<{ col: string; target: string; onDelete: string }>(sql`SELECT "from" AS col, "table" AS target, on_delete AS onDelete FROM pragma_foreign_key_list(${table})`)) real.push(line(table, k.col, k.target, k.onDelete))
    }
    real.sort()

    // One difference older than T2: the notes_author migration added notes.profile_id without its
    // "on delete set null". It is listed exactly, so any other difference (or its repair) shows here.
    const declared = real.map((k) => (k === 'notes.profile_id -> profiles no action' ? 'notes.profile_id -> profiles set null' : k)).sort()
    expect(real).toContain('notes.profile_id -> profiles no action')
    expect(ofSnapshot(snapshot)).toEqual(declared)
    expect(ofSnapshot(live)).toEqual(declared)
    expect(real.filter((k) => k.endsWith(' cascade') && /^(task_connections|remote_items|task_links|task_link_comments)\./.test(k)).map((k) => k.split(' ')[0]).sort()).toEqual(
      TASK_SYNC_CASCADES.map(([table, column]) => `${table}.${column}`).sort(),
    )
    expect(real.filter((k) => /^(tasks|notes|task_events)\./.test(k) && k.endsWith(' cascade'))).toEqual([])
    // And what `migrate:create` would write now touches none of these tables.
    const next = await kit.generateMigration(snapshot, live)
    expect(next.filter((statement) => /task_connections|remote_items|task_links|task_link_comments|task_events/.test(statement))).toEqual([])
  }, 60_000)

  it('stops start-up when a key it should make cascade is not there', () => {
    const tables = () =>
      Object.fromEntries(
        TASK_SYNC_CASCADES.map(([table]) => [table, { columns: Object.fromEntries(TASK_SYNC_CASCADES.filter(([t]) => t === table).map(([, column, target]) => [column, { name: column, reference: { table: target, onDelete: 'set null' } }])) }]),
      )
    const run = (rawTables: unknown) => taskSyncCascades({ adapter: { rawTables }, schema: {} } as never)
    const whole = tables()
    run(whole)
    expect(Object.values(whole).flatMap((t) => Object.values(t.columns).map((c) => c.reference.onDelete))).toEqual(TASK_SYNC_CASCADES.map(() => 'cascade'))
    for (const [table, column] of TASK_SYNC_CASCADES) {
      const renamed = tables()
      ;(renamed[table]!.columns[column] as { name: string }).name = `${column}_renamed`
      expect(() => run(renamed), `${table}.${column}`).toThrow(`${table}.${column}`)
    }
    expect(() => run({})).toThrow('taskSyncCascades')
    expect(() => taskSyncCascades({ schema: {} } as never)).toThrow('taskSyncCascades')
  })

  it('cascades only into the connection, mirror and link tables', async () => {
    const mine = ['task_connections', 'remote_items', 'task_links', 'task_link_comments']
    const keys = await db().all<{ child: string; parent: string; col: string; onDelete: string }>(
      sql`SELECT m.name AS child, f."table" AS parent, f."from" AS col, f.on_delete AS onDelete FROM sqlite_master m, pragma_foreign_key_list(m.name) f WHERE m.type = 'table'`,
    )
    // Every foreign key into or out of the new tables, apart from Payload's own lock bookkeeping.
    const touching = keys.filter((k) => (mine.includes(k.child) || mine.includes(k.parent)) && k.child !== 'payload_locked_documents_rels')
    expect(touching.map((k) => `${k.parent} -> ${k.child}.${k.col} ${k.onDelete}`).sort()).toEqual([
      'notes -> task_link_comments.note_id SET NULL',
      'projects -> task_connections.project_id CASCADE',
      'remote_items -> task_links.remote_item_id CASCADE',
      'task_connections -> remote_items.connection_id CASCADE',
      'task_connections -> task_links.connection_id CASCADE',
      'task_links -> task_link_comments.link_id CASCADE',
      'tasks -> task_links.task_id CASCADE',
    ])
    expect(keys.filter((k) => k.child === 'payload_locked_documents_rels' && mine.includes(k.parent)).map((k) => k.onDelete)).not.toContain('CASCADE')
  })

  it('never deletes a task by cascade, whichever parent goes', async () => {
    const rows = async (table: string, id: number) => (await db().all(sql`SELECT id FROM ${sql.identifier(table)} WHERE id = ${id}`)).length
    const left = async (x: Awaited<ReturnType<typeof linked>>) => ({
      task: await rows('tasks', x.task.id),
      connection: await rows('task_connections', x.connection.id),
      item: await rows('remote_items', x.item.id),
      link: await rows('task_links', x.link.id),
    })
    const cases: [string, (x: Awaited<ReturnType<typeof linked>>) => unknown, Record<string, number>][] = [
      ['the link', (x) => sql`DELETE FROM task_links WHERE id = ${x.link.id}`, { task: 1, connection: 1, item: 1, link: 0 }],
      ['the mirrored item', (x) => sql`DELETE FROM remote_items WHERE id = ${x.item.id}`, { task: 1, connection: 1, item: 0, link: 0 }],
      ['the connection', (x) => sql`DELETE FROM task_connections WHERE id = ${x.connection.id}`, { task: 1, connection: 0, item: 0, link: 0 }],
      ['the task', (x) => sql`DELETE FROM tasks WHERE id = ${x.task.id}`, { task: 0, connection: 1, item: 1, link: 0 }],
    ]
    for (const [what, statement, expected] of cases) {
      const x = await linked(`cascade ${what}`)
      await db().run(statement(x))
      expect(await left(x), `deleting ${what}`).toEqual(expected)
    }

    // A project that still has tasks cannot be deleted from under them: nothing goes.
    const held = await linked('cascade project with tasks')
    await expect(db().run(sql`DELETE FROM projects WHERE id = ${held.project}`)).rejects.toThrow()
    expect(await left(held)).toEqual({ task: 1, connection: 1, item: 1, link: 1 })

    // A project with no tasks takes its connection and mirror; a link left over from a task elsewhere goes, not the task.
    const gone = await linked('cascade empty project')
    const elsewhere = (await create('projects', { name: 'cascade elsewhere' })).id
    await db().run(sql`UPDATE tasks SET project_id = ${elsewhere} WHERE id = ${gone.task.id}`)
    await db().run(sql`DELETE FROM projects WHERE id = ${gone.project}`)
    expect(await left(gone)).toEqual({ task: 1, connection: 0, item: 0, link: 0 })
    expect(await db().all(sql`PRAGMA foreign_key_check`)).toEqual([])
  }, 60_000)

  it('goes up, down and up again on a database that already holds T1 tasks', async () => {
    const project = (await create('projects', { name: 'round trip' })).id
    const who = (await create('profiles', { name: 'Round Tripper' })).id
    const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a zeppelin sighting' }] }] }
    const task = await create('tasks', { project, title: 'held since T1', description: body, assignees: [who], status: 'blocked', dueDate: '2026-03-01' })
    await payload.update({ collection: 'tasks', id: task.id, data: { title: 'renamed in T1' } } as never)
    await create('notes', { body, target: { relationTo: 'tasks', value: task.id } })
    // Back to a T1 database: the same rows, without anything T2 added. Newest first, as a real rollback goes.
    await migrate(commentsHistoryDown)
    await migrate(githubDepthDown)
    await migrate(trackerSeamDown)
    await migrate(milestonesDown)
    await migrate(stepsDown)
    await migrate(hybridDown)
    await migrate(twoWayDown)
    await migrate(bodyDocDown)
    await migrate(errorKindDown)
    await migrate(uniqueDown)
    await migrate(down)

    const snapshot = async () => ({
      // T1's columns by name: a later migration adds others to tasks (start_date, effort), and a cached
      // SELECT * would not see the change of shape.
      tasks: await db().all(
        sql`SELECT id, project_id, title, owner, status, asset_id, version_id, custom_fields, updated_at, created_at, description, description_text, priority, due_date, milestone_id, ref FROM tasks ORDER BY id`,
      ),
      assigned: await db().all(sql`SELECT * FROM tasks_rels ORDER BY id`),
      notes: await db().all(sql`SELECT * FROM notes ORDER BY id`),
      targets: await db().all(sql`SELECT * FROM notes_rels ORDER BY id`),
      events: await db().all(sql`SELECT id, task, task_title, at, profile_id, field, "from", "to" FROM task_events ORDER BY id`),
      triggers: await db().all(sql`SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`),
      counter: await db().all(sql`SELECT * FROM counters ORDER BY name`),
      found: await db().all(sql`SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH 'zeppelin'`),
    })
    const atT1 = async () => {
      for (const absent of ['task_connections', 'remote_items', 'task_links', 'task_link_comments']) expect(await tables()).not.toContain(absent)
      expect(await columns('task_events')).not.toContain('source')
      expect(await columns('payload_locked_documents_rels')).not.toContain('task_links_id')
      expect(await columns('payload_locked_documents_rels')).not.toContain('task_link_comments_id')
      expect(await db().all(sql`PRAGMA foreign_key_check`)).toEqual([])
    }
    const atT2 = async () => {
      for (const present of ['task_connections', 'remote_items', 'task_links', 'task_link_comments']) expect(await tables()).toContain(present)
      expect(await columns('remote_items')).toContain('body_doc')
      expect(await columns('remote_items')).toContain('events')
      expect(await columns('remote_items')).toContain('events_etag')
      for (const c of ['error_kind', 'last_error_at', 'error_count']) expect(await columns('task_links')).toContain(c)
      expect(await db().all(sql`SELECT DISTINCT source FROM task_events`)).toEqual([{ source: 'local' }])
      expect(await db().all(sql`PRAGMA foreign_key_check`)).toEqual([])
    }
    const before = await snapshot()
    expect(before.events.length).toBeGreaterThanOrEqual(2)
    expect(before.assigned.length).toBeGreaterThanOrEqual(1)
    expect(before.triggers.length).toBeGreaterThanOrEqual(3)
    expect(before.found).toEqual([{ rowid: task.id }])
    await atT1()

    const allUp = [up, uniqueUp, errorKindUp, bodyDocUp, twoWayUp, hybridUp, stepsUp, milestonesUp, trackerSeamUp, githubDepthUp, commentsHistoryUp]
    const allDown = [commentsHistoryDown, githubDepthDown, trackerSeamDown, milestonesDown, stepsDown, hybridDown, twoWayDown, bodyDocDown, errorKindDown, uniqueDown, down]
    for (const [steps, check] of [[allUp, atT2], [allDown, atT1], [allUp, atT2]] as const) {
      for (const step of steps) await migrate(step)
      expect(await snapshot()).toEqual(before)
      await check()
    }
    await linked('after the round trip')
  }, 60_000)
})

describe('one task per remote item', () => {
  const index = async () => db().all<{ unique: number }>(sql`SELECT "unique" FROM pragma_index_list('task_links') WHERE name = 'task_links_remote_item_idx'`)
  const links = async () => db().all(sql`SELECT * FROM task_links ORDER BY id`)

  it('refuses a second link to the same item', async () => {
    expect(await index()).toEqual([{ unique: 1 }])
    const a = await linked('unique item')
    const other = (await create('tasks', { project: a.project, title: 'second' })).id
    await expect(create('task-links', { task: other, connection: a.connection.id, remoteItem: a.item.id })).rejects.toThrow()
  }, 60_000)

  it('stops loudly on rows that break it, changing nothing, and goes up once they are gone; down() restores the plain index', async () => {
    const a = await linked('duplicate item')
    const other = (await create('tasks', { project: a.project, title: 'second' })).id
    await migrate(uniqueDown)
    expect(await index()).toEqual([{ unique: 0 }])
    const second = await create('task-links', { task: other, connection: a.connection.id, remoteItem: a.item.id })
    const before = await links()

    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    await expect(uniqueUp({ db: session.db, payload, req: {} } as never)).rejects.toThrow(
      `1 remote item(s) have more than one task link, and nothing was changed (remote item ${a.item.id}: links ${a.link.id},${second.id})`,
    )
    await payload.db.rollbackTransaction(txId)
    expect(await links()).toEqual(before)
    expect(await index()).toEqual([{ unique: 0 }])

    await db().run(sql`DELETE FROM task_links WHERE id = ${second.id}`)
    const kept = await links()
    for (const [step, unique] of [[uniqueUp, 1], [uniqueDown, 0], [uniqueUp, 1]] as const) {
      await migrate(step)
      expect(await index()).toEqual([{ unique }])
      expect(await links()).toEqual(kept)
    }
  }, 60_000)
})

describe('the task_links error_kind migration', () => {
  it('backfills links already in error as apply errors, due at once, and leaves the others alone (review finding 6)', async () => {
    const failed = await linked('backfill failed')
    const fine = await linked('backfill fine')
    await migrate(errorKindDown)
    // As S1 left them: an error with no kind.
    await db().run(sql`UPDATE task_links SET sync_state = 'error', last_error = 'refused' WHERE id = ${failed.link.id}`)
    await migrate(errorKindUp)
    const row = async (id: number) => (await db().all(sql`SELECT sync_state, error_kind, error_count, last_error_at, last_error FROM task_links WHERE id = ${id}`))[0]
    expect(await row(failed.link.id)).toEqual({ sync_state: 'error', error_kind: 'apply', error_count: 1, last_error_at: null, last_error: 'refused' })
    expect(await row(fine.link.id)).toEqual({ sync_state: 'linked', error_kind: null, error_count: 0, last_error_at: null, last_error: null })
  }, 60_000)
})

describe('recomputing the commit refs', () => {
  it('adds GGT- refs from the messages, can run again, and down() keeps only GG-', async () => {
    const repo = (await create('git-repos', { sourceId: '1', rootRelPath: '' })).id
    /** [message, refs as stored before T2, refs after] */
    const cases: [string | null, string[] | null, string[]][] = [
      ['Fix GGT-4, see GG-012 and GG-12 and GGT-4', ['GG-12'], ['GGT-4', 'GG-12']],
      ['only GGT-7', [], ['GGT-7']],
      ['GG-1 then GGT-1', ['GG-1'], ['GG-1', 'GGT-1']],
      ['XGG-2 ggt-3 GGTT-4 GG-1234567890', [], []],
      ['nothing here', [], []],
      [null, [], []],
    ]
    const ids: number[] = []
    for (const [i, [message, explicitRefs]] of cases.entries()) ids.push((await create('git-commits', { repo, oid: `oid-${i}`, message, explicitRefs })).id)
    // More than one page, so the walk by id is exercised.
    for (let i = 0; i < 1005; i++) await db().run(sql`INSERT INTO git_commits (repo_id, oid, message, explicit_refs, source) VALUES (${repo}, ${`bulk-${i}`}, ${`GGT-${i}`}, '[]', 'local')`)
    const refs = async () => {
      const out: unknown[] = []
      for (const id of ids) out.push(((await payload.findByID({ collection: 'git-commits', id, depth: 0 })) as unknown as Doc).explicitRefs)
      return out
    }
    const bulk = async () => db().all(sql`SELECT count(*) AS n FROM git_commits WHERE oid LIKE 'bulk-%' AND explicit_refs = '["' || message || '"]'`)

    for (let run = 0; run < 2; run++) {
      await migrate(refsUp)
      expect(await refs(), `run ${run + 1}`).toEqual(cases.map((c) => c[2]))
      expect(await bulk()).toEqual([{ n: 1005 }])
    }
    await migrate(refsDown)
    expect(await refs()).toEqual(cases.map((c) => c[2].filter((r) => r.startsWith('GG-'))))
    expect(await db().all(sql`SELECT count(*) AS n FROM git_commits WHERE explicit_refs LIKE '%GGT-%'`)).toEqual([{ n: 0 }])
    await migrate(refsUp)
    expect(await refs()).toEqual(cases.map((c) => c[2]))
  }, 90_000)
})

describe('the task_steps migration', () => {
  it('rolls back with every status one the earlier schema accepts, and goes up again', async () => {
    const project = (await create('projects', { name: 'steps' })).id
    const ids: Record<string, number> = {}
    for (const status of ['backlog', 'todo', 'in-progress', 'in-review', 'blocked', 'done', 'cancelled']) ids[status] = (await create('tasks', { project, title: status, status })).id
    await migrate(stepsDown)
    const now = async () => Object.fromEntries((await db().all<{ id: number; status: string }>(sql`SELECT id, status FROM tasks WHERE project_id = ${project}`)).map((t) => [t.id, t.status]))
    const after = await now()
    expect(Object.fromEntries(Object.entries(ids).map(([s, id]) => [s, after[id]]))).toEqual({
      backlog: 'todo', todo: 'todo', 'in-progress': 'in-progress', 'in-review': 'in-progress', blocked: 'blocked', done: 'done', cancelled: 'cancelled',
    })
    expect(await columns('remote_items')).not.toContain('status_name')
    await migrate(stepsUp)
    expect(await columns('remote_items')).toContain('status_name')
  })
})

describe('the milestone_remote migration', () => {
  it('rolls back with every milestone kept, and goes up again', async () => {
    const project = (await create('projects', { name: 'milestones' })).id
    const m = await create('milestones', { project, title: 'Alpha', dueOn: '2026-12-24', description: 'First playable' })
    await migrate(milestonesDown)
    expect(await columns('milestones')).not.toContain('remote')
    expect(await db().all(sql`SELECT id, title, due_on, state FROM milestones WHERE id = ${m.id}`)).toEqual([{ id: m.id, title: 'Alpha', due_on: '2026-12-24', state: 'open' }])
    await migrate(milestonesUp)
    expect(await columns('milestones')).toEqual(expect.arrayContaining(['description', 'remote']))
  })
})
