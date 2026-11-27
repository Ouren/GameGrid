/**
 * The two-way sync schema (docs/integrations/github-two-way-sync.md §2.3, §2.4, §5.2): the
 * task-sync-targets and task-outbox collections, their cascades, the remote-items bodyTruncated
 * flag set on every T2 row by the migration (lead's re-review (b)), and the provider's body cap at
 * GitHub's 65,536 characters. No network.
 */
import { sql } from '@payloadcms/db-sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { down, up } from '@/migrations/20261127_111738_two_way_sync'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-two-way-schema-')
let payload: Payload
let P: typeof import('@/tasks/providers/github')
let E: typeof import('@/tasks/sync/engine')
let O: typeof import('@/tasks/sync/outbox')
beforeAll(async () => {
  payload = await boot()
  P = await import('@/tasks/providers/github')
  E = await import('@/tasks/sync/engine')
  O = await import('@/tasks/sync/outbox')
}, 120_000)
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
const find = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[]
let n = 0

async function linkedTask() {
  const project = await create('projects', { name: `two-way-${++n}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'acct', repos: [] })
  const item = await create('remote-items', { connection: conn.id, remoteId: `I_tw_${n}`, repo: 'fake-org/game', number: n, kind: 'issue', state: 'open', title: 't', bodyMarkdown: 'b' })
  const task = await create('tasks', { project: project.id, title: `task ${n}` })
  const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
  return { project, conn, item, task, link }
}

describe('the two_way_sync migration', () => {
  it('marks every row stored before it as possibly cut, and new rows default to not cut', async () => {
    const { item } = await linkedTask()
    expect(item.bodyTruncated).toBe(false)
    await migrate(down)
    await migrate(up) // as if the T2 row were there before the migration
    const [row] = await db().all<{ body_truncated: number }>(sql`SELECT body_truncated FROM remote_items WHERE id = ${item.id}`)
    expect(row.body_truncated).toBe(1)
    const fresh = await linkedTask()
    expect(fresh.item.bodyTruncated).toBe(false)
  })

  it('has one sync target per link and target', async () => {
    const { link } = await linkedTask()
    await create('task-sync-targets', { link: link.id, target: 'title', state: 'clean', base: { value: 'x' }, mirror: { value: 'x' } })
    await expect(create('task-sync-targets', { link: link.id, target: 'title', state: 'clean' })).rejects.toThrow()
    await create('task-sync-targets', { link: link.id, target: 'labels:bug', state: 'local-pending', editSeq: 3, base: { value: false }, mirror: { value: false } })
    const of = async (index: string) => (await db().all<{ name: string }>(sql`SELECT name FROM pragma_index_info(${index}) ORDER BY seqno`)).map((c) => c.name)
    expect(await of('link_target_idx')).toEqual(['link_id', 'target'])
  })

  it('an outbox key is unique', async () => {
    const { conn, task } = await linkedTask()
    await create('task-outbox', { connection: conn.id, task: task.id, target: 'title', op: 'issue.setTitle', args: {}, key: `k-unique-${n}` })
    await expect(create('task-outbox', { connection: conn.id, task: task.id, target: 'title', op: 'issue.setTitle', args: {}, key: `k-unique-${n}` })).rejects.toThrow()
  })

  it('cascades: a link takes its sync targets; outbox rows outlive their task, link and connection', async () => {
    const a = await linkedTask()
    await create('task-sync-targets', { link: a.link.id, target: 'title', state: 'clean' })
    await payload.delete({ collection: 'task-links', id: a.link.id, overrideAccess: true } as never)
    expect(await find('task-sync-targets', { link: { equals: a.link.id } })).toHaveLength(0)

    const b = await linkedTask()
    const row = await create('task-outbox', { connection: b.conn.id, task: b.task.id, target: 'title', op: 'issue.setTitle', args: {}, key: `k-task-${n}` })
    await db().run(sql`DELETE FROM task_links WHERE task_id = ${b.task.id}`)
    await db().run(sql`DELETE FROM tasks WHERE id = ${b.task.id}`)
    const [kept] = await db().all<{ task_id: number | null }>(sql`SELECT task_id FROM task_outbox WHERE id = ${row.id}`)
    expect(kept.task_id).toBeNull() // the finished row stays for the activity view
    await payload.delete({ collection: 'task-connections', id: b.conn.id, overrideAccess: true } as never)
    const [still] = await db().all<{ connection_id: number | null }>(sql`SELECT connection_id FROM task_outbox WHERE id = ${row.id}`)
    expect(still.connection_id).toBeNull() // kept for the activity view (File IO's review)
  })

  it('a connection may now be two-way', async () => {
    const { conn } = await linkedTask()
    const two = (await payload.update({ collection: 'task-connections', id: conn.id, data: { mode: 'two-way' }, depth: 0, overrideAccess: true } as never)) as unknown as Doc
    expect(two.mode).toBe('two-way')
  })
})

describe("the provider's body cap: GitHub's 65,536 characters, never bytes (lead's re-review (b))", () => {
  const changes = async (body: string) => {
    const broker = new FakeGithubBroker()
    broker.addRepo('fake-org/cap', 4242, [{ number: 1, title: 'cap', body, updated_at: '2026-11-01T00:00:00Z' }])
    const page = await P.createGithubProvider({ broker }).changes('github-app:default', 'fake-org/cap', {})
    return page.items[0]
  }
  it('a 40,000-character CJK body (about 120 KB of UTF-8) is kept whole and not flagged', async () => {
    const body = '漢'.repeat(40_000)
    const item = await changes(body)
    expect(item.bodyMarkdown).toBe(body)
    expect(item.bodyTruncated).toBe(false)
  })
  it('a body over 65,536 characters is cut there and flagged', async () => {
    const item = await changes('a'.repeat(70_000))
    expect(item.bodyMarkdown.length).toBe(65_536)
    expect(item.bodyTruncated).toBe(true)
  })
  it('the cut never splits a character in two', async () => {
    const item = await changes('a'.repeat(65_535) + '😀' + 'b')
    expect(item.bodyMarkdown).toBe('a'.repeat(65_535))
    expect(item.bodyTruncated).toBe(true)
  })
})

describe("File IO's review: ids never reused, disconnect refused mid-send, the order index used", () => {
  const outboxRow = async (conn: number, state: string, k: string) => create('task-outbox', { connection: conn, target: 'title', op: 'issue.setTitle', args: {}, key: k, state })
  it('pruning removes old finished rows but always keeps the newest, so a new id is above every id used', async () => {
    const { conn } = await linkedTask()
    const rows = [await outboxRow(conn.id, 'sent', `k-prune-a-${n}`), await outboxRow(conn.id, 'superseded', `k-prune-b-${n}`), await outboxRow(conn.id, 'sent', `k-prune-c-${n}`)]
    const waiting = await outboxRow(conn.id, 'waiting', `k-prune-d-${n}`)
    const newest = await outboxRow(conn.id, 'sent', `k-prune-e-${n}`)
    await db().run(sql`UPDATE task_outbox SET updated_at = '2026-01-01T00:00:00.000Z'`)
    const maxBefore = newest.id
    const pruned = await O.pruneOutbox(payload, new Date('2026-11-27T00:00:00Z'))
    expect(pruned).toBeGreaterThanOrEqual(3)
    const left = (await db().all<{ id: number }>(sql`SELECT id FROM task_outbox`)).map((r) => r.id)
    expect(left).toContain(newest.id) // old and finished, but the newest: kept
    expect(left).toContain(waiting.id) // not finished: kept
    for (const r of rows) expect(left).not.toContain(r.id)
    const next = await outboxRow(conn.id, 'waiting', `k-prune-f-${n}`)
    expect(next.id).toBeGreaterThan(maxBefore)
  })
  it("pruning keeps an old finished row an unfinished row depends on, so the dependant's dependsOn never turns null (File IO's review)", async () => {
    const { conn } = await linkedTask()
    const deps: Record<string, Doc> = {}
    const dependants: Record<string, Doc> = {}
    for (const state of ['waiting', 'held', 'sending', 'unknown', 'failed']) {
      deps[state] = await outboxRow(conn.id, 'discarded', `k-dep-${state}-${n}`)
      dependants[state] = await create('task-outbox', { connection: conn.id, target: null, op: 'issue.comment.create', args: {}, key: `k-dependant-${state}-${n}`, state, dependsOn: deps[state].id })
    }
    const freeDep = await outboxRow(conn.id, 'discarded', `k-dep-free-${n}`)
    const finishedDependant = await create('task-outbox', { connection: conn.id, target: null, op: 'issue.comment.create', args: {}, key: `k-dependant-done-${n}`, state: 'sent', dependsOn: freeDep.id })
    await outboxRow(conn.id, 'waiting', `k-dep-newest-${n}`)
    await db().run(sql`UPDATE task_outbox SET updated_at = '2026-01-01T00:00:00.000Z'`)
    const before = (await db().all<{ c: number }>(sql`SELECT count(*) AS c FROM task_outbox`))[0].c
    const pruned = await O.pruneOutbox(payload, new Date('2026-11-27T00:00:00Z'))
    const after = (await db().all<{ c: number }>(sql`SELECT count(*) AS c FROM task_outbox`))[0].c
    expect(pruned).toBe(before - after) // what was really deleted
    const left = new Set((await db().all<{ id: number }>(sql`SELECT id FROM task_outbox`)).map((r) => r.id))
    for (const state of Object.keys(deps)) {
      expect(left.has(deps[state].id)).toBe(true)
      const [row] = await db().all<{ depends_on_id: number | null }>(sql`SELECT depends_on_id FROM task_outbox WHERE id = ${dependants[state].id}`)
      expect(row.depends_on_id).toBe(deps[state].id)
    }
    // A finished dependant doesn't hold its dependency back: both go.
    expect(left.has(freeDep.id)).toBe(false)
    expect(left.has(finishedDependant.id)).toBe(false)
  })
  it('a disconnect is refused while a row is sending or unknown, and allowed once rows are finished', async () => {
    for (const state of ['sending', 'unknown']) {
      const { conn } = await linkedTask()
      const row = await outboxRow(conn.id, state, `k-disc-${state}-${n}`)
      await expect(E.disconnect(payload, conn.id)).rejects.toMatchObject({ status: 409 })
      expect((await find('task-connections', { id: { equals: conn.id } })).length).toBe(1) // nothing was dropped
      await db().run(sql`UPDATE task_outbox SET state = 'sent' WHERE id = ${row.id}`)
      await E.disconnect(payload, conn.id)
      const [kept] = await db().all<{ connection_id: number | null; state: string }>(sql`SELECT connection_id, state FROM task_outbox WHERE id = ${row.id}`)
      expect(kept).toEqual({ connection_id: null, state: 'sent' })
    }
  })
  it('the sender query by link, target and state uses its index', async () => {
    const plan = await db().all<{ detail: string }>(sql`EXPLAIN QUERY PLAN SELECT id FROM task_outbox WHERE link_id = 1 AND target = 'title' AND state = 'waiting'`)
    expect(plan.map((p) => p.detail).join(' ')).toContain('link_target_state_idx')
  })
})
