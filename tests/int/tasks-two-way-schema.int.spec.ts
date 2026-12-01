/**
 * The schema for GitHub issue writes (docs/integrations/github-two-way-sync.md revision 7): the
 * remote-items bodyTruncated flag set on every T2 row by the migration, a connection's two-way mode,
 * and the provider's body cap at GitHub's 65,536 characters. No network.
 */
import { sql } from '@payloadcms/db-sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { down, up } from '@/migrations/20261201_120000_two_way_sync'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-two-way-schema-')
let payload: Payload
let P: typeof import('@/tasks/providers/github')
let E: typeof import('@/tasks/sync/engine')
beforeAll(async () => {
  payload = await boot()
  P = await import('@/tasks/providers/github')
  E = await import('@/tasks/sync/engine')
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

  it('down() leaves only values 1.0 accepts: edits off, and no "sent" change-log rows', async () => {
    const { conn, task } = await linkedTask()
    await db().run(sql`UPDATE task_connections SET mode = 'two-way' WHERE id = ${conn.id}`)
    await payload.create({ collection: 'task-events', data: { task: task.id, at: new Date().toISOString(), field: 'remote:title', source: 'sent' }, depth: 0, overrideAccess: true } as never)
    await migrate(down)
    const [c] = await db().all<{ mode: string }>(sql`SELECT mode FROM task_connections WHERE id = ${conn.id}`)
    expect(c.mode).toBe('read')
    expect(await db().all(sql`SELECT id FROM task_events WHERE source = 'sent'`)).toEqual([])
    await migrate(up)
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
