/**
 * The T1 migrations with data in place: down() must lose nothing it should keep (a table rebuild
 * inside a migration's transaction erased notes' replies once), and the owner -> assignees step.
 */
import { sql } from '@payloadcms/db-sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { down, up } from '@/migrations/20261125_061441_tasks_t1'
import { down as refDown, up as refUp } from '@/migrations/20261125_062447_task_ref'
import { up as assignFromOwner } from '@/migrations/20261125_070000_task_assignees_from_owner'
import { down as searchDown, up as searchUp } from '@/migrations/20261125_080000_task_search'
import { down as t2Down, up as t2Up } from '@/migrations/20261126_012229_tasks_t2'
import { down as twoWayDown, up as twoWayUp } from '@/migrations/20261127_111738_two_way_sync'

import { boot, mkAsset, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-migration-')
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
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as { id: number }
const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }] }
const columns = async (table: string) => (await db().all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${table})`)).map((c) => c.name)
const tables = async () => (await db().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)).map((t) => t.name)

describe('the tasks_t1 migration', () => {
  it('has the indexes the contract asks for', async () => {
    const of = async (index: string) => (await db().all<{ name: string }>(sql`SELECT name FROM pragma_index_info(${index}) ORDER BY seqno`)).map((c) => c.name)
    expect(await of('project_status_idx')).toEqual(['project_id', 'status'])
    expect(await of('project_dueDate_idx')).toEqual(['project_id', 'due_date'])
    expect(await of('project_updatedAt_idx')).toEqual(['project_id', 'updated_at'])
    expect(await of('tasks_milestone_idx')).toEqual(['milestone_id'])
    expect(await of('tasks_rels_profiles_path_parent_idx')).toEqual(['profiles_id', 'path', 'parent_id'])
    expect(await of('project_nameKey_idx')).toEqual(['project_id', 'name_key'])
    expect(await of('project_titleKey_idx')).toEqual(['project_id', 'title_key'])
  })

  it('rolls back and reapplies without losing tasks, notes, replies or their other targets', async () => {
    const asset = await mkAsset(payload, 'kept')
    const project = (asset.project as { id?: number }).id ?? (asset.project as unknown as number)
    const who = await create('profiles', { name: 'Keeper' })
    const milestone = await create('milestones', { project, title: 'm' })
    const task = await create('tasks', { project, title: 'survives', owner: 'Keeper', status: 'blocked', asset: asset.id, milestone: milestone.id, assignees: [who.id], dueDate: '2026-03-01' })
    const onAsset = await create('notes', { body, target: { relationTo: 'assets', value: asset.id } })
    await create('notes', { body, parent: onAsset.id })
    const onTask = await create('notes', { body, target: { relationTo: 'tasks', value: task.id } })
    await create('notes', { body, parent: onTask.id })

    const snapshot = async () => ({
      tasks: await db().all(sql`SELECT id, project_id, title, owner, status, asset_id FROM tasks ORDER BY id`),
      notes: await db().all(sql`SELECT id, parent_id, body FROM notes ORDER BY id`),
      targets: await db().all(sql`SELECT parent_id, assets_id, versions_id FROM notes_rels WHERE assets_id IS NOT NULL OR versions_id IS NOT NULL ORDER BY id`),
      assets: await db().all(sql`SELECT id, project_id, name FROM assets ORDER BY id`),
    })
    const before = await snapshot()
    expect(before.notes.filter((r) => r.parent_id !== null)).toHaveLength(2)
    expect(before.targets).toHaveLength(2)

    // Newest first, as a real rollback goes: the later indexes sit on columns this one drops.
    await migrate(twoWayDown) // its tables point at tasks, task_links and task_connections
    await migrate(t2Down)
    await migrate(searchDown)
    await migrate(down)
    expect(await snapshot()).toEqual(before)
    expect(await columns('tasks')).not.toContain('milestone_id')
    expect(await columns('notes_rels')).not.toContain('tasks_id')
    for (const gone of ['tasks_rels', 'task_events', 'task_labels', 'milestones']) expect(await tables()).not.toContain(gone)
    expect(await db().all(sql`PRAGMA foreign_key_check`)).toEqual([])

    await migrate(up)
    await migrate(assignFromOwner)
    await migrate(searchUp)
    await migrate(t2Up)
    await migrate(twoWayUp)
    expect(await snapshot()).toEqual(before)
    // The assignee comes back from `owner`; the new fields start at their defaults.
    expect(await db().all(sql`SELECT profiles_id FROM tasks_rels WHERE parent_id = ${task.id} AND path = 'assignees'`)).toEqual([{ profiles_id: who.id }])
    expect(await db().all(sql`SELECT priority, due_date FROM tasks WHERE id = ${task.id}`)).toEqual([{ priority: 'none', due_date: null }])
    expect(await db().all(sql`PRAGMA foreign_key_check`)).toEqual([])
  }, 60_000)
})

describe('the task_ref migration', () => {
  const counter = async () => (await db().all<{ value: number }>(sql`SELECT value FROM counters WHERE name = 'task-ref'`)).map((r) => r.value)

  it('numbers existing tasks by id, starts the counter there, and rolls back without losing a task or comment', async () => {
    const project = (await create('projects', { name: `ref-${Date.now()}` })).id
    const a = await create('tasks', { project, title: 'ref-a' })
    await create('notes', { body, target: { relationTo: 'tasks', value: a.id } })
    const snapshot = async () => ({
      tasks: await db().all(sql`SELECT id, title, status FROM tasks ORDER BY id`),
      notes: await db().all(sql`SELECT id, parent_id FROM notes ORDER BY id`),
      targets: await db().all(sql`SELECT parent_id, tasks_id FROM notes_rels ORDER BY id`),
      assigned: await db().all(sql`SELECT parent_id, path, profiles_id FROM tasks_rels ORDER BY id`),
    })
    const before = await snapshot()

    await migrate(refDown)
    expect(await snapshot()).toEqual(before)
    expect(await columns('tasks')).not.toContain('ref')
    expect(await counter()).toEqual([])

    await migrate(refUp)
    expect(await snapshot()).toEqual(before)
    expect(await db().all(sql`SELECT count(*) AS n FROM tasks WHERE ref IS NOT id`)).toEqual([{ n: 0 }])
    const [{ highest }] = await db().all<{ highest: number }>(sql`SELECT max(coalesce((SELECT max(id) FROM tasks), 0), coalesce((SELECT max(task) FROM task_events), 0)) AS highest`)
    expect(await counter()).toEqual([highest])
    expect((await db().all<{ name: string }>(sql`SELECT name FROM pragma_index_info('tasks_ref_idx')`)).map((c) => c.name)).toEqual(['ref'])
    expect(Number(((await create('tasks', { project, title: 'after' })) as unknown as { ref: number }).ref)).toBe(highest + 1)
    await expect(db().run(sql`UPDATE tasks SET ref = ${a.id} WHERE title = 'after'`)).rejects.toThrow()
  }, 60_000)

  it('starts the counter at 0 with no tasks and no log', async () => {
    await migrate(refDown)
    await db().run(sql`DELETE FROM notes_rels WHERE tasks_id IS NOT NULL`)
    await db().run(sql`DELETE FROM tasks`)
    await db().run(sql`DELETE FROM task_events`)
    await migrate(refUp)
    expect(await counter()).toEqual([0])
  }, 60_000)
})

describe('assignees from the old owner text', () => {
  it('assigns exactly one matching profile, keeps owner, re-runs safely and writes no history', async () => {
    const project = (await create('projects', { name: `own-${Date.now()}` })).id
    const profile = async (name: string) => (await create('profiles', { name })).id
    const sam = await profile('Sam Lee')
    const elodie = await profile('Élodie')
    await profile('Alex')
    await profile('alex') // the unique index on names is case-sensitive, so both can exist
    const other = await profile('Other')

    const task = async (owner: string | null, assignees: number[] = []) => (await create('tasks', { project, title: `o-${owner}`, owner, assignees })).id
    const cases = {
      exact: await task('Sam Lee'),
      spacedAndCased: await task('  SAM LEE '),
      unicode: await task('ÉLODIE'),
      ambiguous: await task('ALEX'),
      unmatched: await task('Nobody'),
      partial: await task('Sam'),
      empty: await task('   '),
      none: await task(null),
      alreadyThere: await task('sam lee', [sam]),
      alongside: await task('Sam Lee', [other]),
    }
    const events = async () => (await payload.count({ collection: 'task-events' as never })).totalDocs
    const eventsBefore = await events()
    const assigned = async () => {
      const out: Record<string, number[]> = {}
      for (const [name, id] of Object.entries(cases)) {
        const doc = (await payload.findByID({ collection: 'tasks', id, depth: 0 })) as unknown as { assignees?: number[] }
        out[name] = doc.assignees ?? []
      }
      return out
    }
    const expected = { exact: [sam], spacedAndCased: [sam], unicode: [elodie], ambiguous: [], unmatched: [], partial: [], empty: [], none: [], alreadyThere: [sam], alongside: [other, sam] }

    for (let run = 0; run < 2; run++) {
      await migrate(assignFromOwner)
      expect(await assigned(), `run ${run + 1}`).toEqual(expected)
    }
    expect((await payload.findByID({ collection: 'tasks', id: cases.spacedAndCased, depth: 0 }) as unknown as { owner: string }).owner).toBe('  SAM LEE ')
    expect(await events()).toBe(eventsBefore)
  }, 60_000)
})
