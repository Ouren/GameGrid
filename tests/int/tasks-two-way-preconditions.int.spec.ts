/**
 * What must hold before any code creates outbox rows (docs/integrations/github-two-way-sync.md
 * §2.4, §2.7, §5.2): every way of removing a link refuses while a change may be on its way and
 * discards the unsent ones; a row with nowhere to go is never sent; keys are random; and a body
 * stored by T2 is not editable until it has been read in full. A fake GitHub, no network.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseWriteRequest } from '@/github/writeOps'
import { down, up } from '@/migrations/20261127_111738_two_way_sync'
import { sendRefusal } from '@/tasks/sync/removal'

import { FakeGithubBroker, type MockIssue } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-two-way-pre-')
let payload: Payload
let E: typeof import('@/tasks/sync/engine')
let O: typeof import('@/tasks/sync/outbox')
let P: typeof import('@/tasks/providers/github')
beforeAll(async () => {
  payload = await boot()
  E = await import('@/tasks/sync/engine')
  O = await import('@/tasks/sync/outbox')
  P = await import('@/tasks/providers/github')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

type Db = { run(q: unknown): Promise<unknown>; all<T = Record<string, unknown>>(q: unknown): Promise<T[]> }
const db = () => (payload.db as unknown as { drizzle: Db }).drizzle
type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const find = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id' } as never)).docs as unknown as Doc[]
const exists = async (collection: string, id: number) => (await find(collection, { id: { equals: id } })).length === 1
const states = async (rows: Doc[]) => {
  const out: Record<number, string> = {}
  for (const r of await find('task-outbox', { id: { in: rows.map((x) => x.id) } })) out[r.id] = String(r.state)
  return rows.map((r) => out[r.id])
}
let n = 0

const REPO_ID = 7001
async function world() {
  const k = ++n
  const project = await create('projects', { name: `pre-${k}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', repos: [{ fullName: `fake-org/pre${k}`, repoId: REPO_ID + k }] })
  const linked = async () => {
    const m = ++n
    const item = await create('remote-items', { connection: conn.id, remoteId: `I_pre_${m}`, repo: `fake-org/pre${k}`, number: m, kind: 'issue', state: 'open', title: 't', bodyMarkdown: 'b' })
    const task = await create('tasks', { project: project.id, title: `task ${m}` })
    const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
    return { item, task, link }
  }
  return { k, project, conn, repo: `fake-org/pre${k}`, repoId: REPO_ID + k, linked }
}
const row = (data: Record<string, unknown>) => create('task-outbox', { target: 'title', op: 'issue.setTitle', args: {}, key: O.newOutboxKey(), ...data })

type World = Awaited<ReturnType<typeof world>>
type Linked = Awaited<ReturnType<World['linked']>>
const REMOVALS: [string, (w: World, a: Linked) => Promise<unknown>][] = [
  ['unlink', (_w, a) => E.unlinkTask(payload, a.task.id)],
  ['removing the repo', (w) => E.setRepos(payload, w.conn.id, [])],
  ['disconnect', (w) => E.disconnect(payload, w.conn.id)],
  ['deleting the task', (_w, a) => payload.delete({ collection: 'tasks', id: a.task.id })],
]

describe.each(REMOVALS)('%s (design §2.7)', (_name, remove) => {
  it.each(['sending', 'unknown'])('is refused while a change is %s, and changes nothing', async (state) => {
    const w = await world()
    const a = await w.linked()
    const blocker = await row({ connection: w.conn.id, task: a.task.id, link: a.link.id, args: { repoId: w.repoId }, state })
    const waiting = await row({ connection: w.conn.id, task: a.task.id, link: a.link.id, args: { repoId: w.repoId }, target: 'body' })
    await expect(remove(w, a)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/may have reached it|being sent/) })
    expect(await exists('task-links', a.link.id)).toBe(true)
    expect(await exists('tasks', a.task.id)).toBe(true)
    expect(await exists('task-connections', w.conn.id)).toBe(true)
    expect((await find('task-connections', { id: { equals: w.conn.id } }))[0].repos).toHaveLength(1)
    expect(await states([blocker, waiting])).toEqual([state, 'waiting'])
  })

  it('discards every unsent change, leaves finished ones and other tasks alone', async () => {
    const w = await world()
    const a = await w.linked()
    const mine = { connection: w.conn.id, task: a.task.id, link: a.link.id, args: { repoId: w.repoId } }
    const unsent = [await row({ ...mine, state: 'waiting' }), await row({ ...mine, state: 'held' }), await row({ ...mine, state: 'failed' })]
    const sent = await row({ ...mine, state: 'sent' })
    const elsewhere = await world()
    const b = await elsewhere.linked()
    const other = await row({ connection: elsewhere.conn.id, task: b.task.id, link: b.link.id, args: { repoId: elsewhere.repoId } })
    await remove(w, a)
    expect(await states(unsent)).toEqual(['discarded', 'discarded', 'discarded'])
    expect(await states([sent, other])).toEqual(['sent', 'waiting'])
    expect(await find('task-links', { id: { equals: a.link.id } })).toHaveLength(0)
  })
})

describe('changes for an issue not yet created (no link yet)', () => {
  const pendingCreate = async (w: World, state = 'waiting') => {
    const task = await create('tasks', { project: w.project.id, title: `new ${++n}` })
    return { task, create: await row({ connection: w.conn.id, task: task.id, target: 'create', op: 'issue.create', args: { repoId: w.repoId }, state }) }
  }
  it.each([
    ['removing its repo', (w: World) => E.setRepos(payload, w.conn.id, [])],
    ['disconnect', (w: World) => E.disconnect(payload, w.conn.id)],
  ])('%s discards it, and is refused while it is sending', async (_name, remove) => {
    const w = await world()
    const waiting = await pendingCreate(w)
    const sending = await pendingCreate(w, 'sending')
    await expect(remove(w)).rejects.toMatchObject({ status: 409 })
    expect(await states([waiting.create, sending.create])).toEqual(['waiting', 'sending'])
    await db().run(sql`UPDATE task_outbox SET state = 'sent' WHERE id = ${sending.create.id}`)
    await remove(w)
    expect(await states([waiting.create, sending.create])).toEqual(['discarded', 'sent'])
  })
  it('removing another repo leaves it waiting', async () => {
    const w = await world()
    await payload.update({ collection: 'task-connections' as never, id: w.conn.id, data: { repos: [{ fullName: w.repo, repoId: w.repoId }, { fullName: `${w.repo}-b`, repoId: w.repoId + 500 }] } as never })
    const waiting = await pendingCreate(w)
    await E.setRepos(payload, w.conn.id, [{ fullName: w.repo, repoId: w.repoId }])
    expect(await states([waiting.create])).toEqual(['waiting'])
  })
  it('deleting its task discards it', async () => {
    const w = await world()
    const pending = await pendingCreate(w)
    await payload.delete({ collection: 'tasks', id: pending.task.id })
    expect(await states([pending.create])).toEqual(['discarded'])
  })
})

describe('a row with nowhere to go is never sent', () => {
  const repos = [{ repoId: 5 }]
  const ok = { op: 'issue.setTitle', connection: 1, task: 3, link: 2, args: { repoId: 5 } }
  it('needs a connection, a task, a link and a connected repo; only a create goes without a link', () => {
    expect(sendRefusal(ok, repos)).toBeNull()
    expect(sendRefusal({ ...ok, op: 'issue.create', link: null }, repos)).toBeNull()
    for (const link of [null, undefined]) expect(sendRefusal({ ...ok, link }, repos)).toBe('no-link')
    expect(sendRefusal({ ...ok, op: 'issue.comment.create', link: null }, repos)).toBe('no-link')
    for (const op of ['issue.setTitle', 'issue.create']) {
      expect(sendRefusal({ ...ok, op, connection: null }, repos), op).toBe('no-connection')
      expect(sendRefusal({ ...ok, op, task: null }, repos), op).toBe('task-deleted')
      expect(sendRefusal({ ...ok, op, args: { repoId: 6 } }, repos), op).toBe('repo-removed')
      expect(sendRefusal({ ...ok, op, args: null }, repos), op).toBe('repo-removed')
      expect(sendRefusal({ ...ok, op }, []), op).toBe('repo-removed')
    }
  })
  it('a Project op names no repo, and needs its link like any other', () => {
    const project = { ...ok, op: 'project.item.setField', args: { projectId: 'P_1' } }
    expect(sendRefusal(project, repos)).toBeNull()
    expect(sendRefusal({ ...project, link: null }, repos)).toBe('no-link')
  })
  it('a removed link or dependency really leaves null behind', async () => {
    const w = await world()
    const a = await w.linked()
    const first = await row({ connection: w.conn.id, task: a.task.id, link: a.link.id, state: 'sent' })
    const second = await row({ connection: w.conn.id, task: a.task.id, link: a.link.id, dependsOn: first.id, state: 'sent' })
    await payload.delete({ collection: 'task-links' as never, id: a.link.id, overrideAccess: true })
    await db().run(sql`DELETE FROM task_outbox WHERE id = ${first.id}`)
    const [left] = await db().all<{ link_id: number | null; depends_on_id: number | null }>(sql`SELECT link_id, depends_on_id FROM task_outbox WHERE id = ${second.id}`)
    expect(left).toEqual({ link_id: null, depends_on_id: null })
  })
})

describe('outbox keys', () => {
  it('are random, accepted by main, and not made from anything about the row', () => {
    const keys = Array.from({ length: 2000 }, () => O.newOutboxKey())
    expect(new Set(keys).size).toBe(keys.length)
    for (const key of keys.slice(0, 20)) {
      expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(() => parseWriteRequest({ accountId: 'a', key, op: 'issue.setTitle', args: { repoId: 1, number: 1, title: 't' }, expected: { title: 'x' } })).not.toThrow()
    }
    expect(O.newOutboxKey.length).toBe(0)
  })
})

describe('the migration rolled back with rows in the new tables', () => {
  it('down drops them, keeps what was there before, and up works again', async () => {
    const w = await world()
    const a = await w.linked()
    await create('task-sync-targets', { link: a.link.id, target: 'title', state: 'local-pending', base: { value: 'x' } })
    const first = await row({ connection: w.conn.id, task: a.task.id, link: a.link.id })
    const second = await row({ connection: w.conn.id, task: a.task.id, link: a.link.id, dependsOn: first.id })
    await row({ connection: w.conn.id, task: a.task.id, link: a.link.id, dependsOn: second.id })
    const migrate = async (step: (args: never) => Promise<void>) => {
      const txId = (await payload.db.beginTransaction())!
      const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
      await step({ db: session.db, payload, req: {} } as never)
      await payload.db.commitTransaction(txId)
    }
    await migrate(down)
    expect(await db().all(sql`SELECT name FROM sqlite_master WHERE name IN ('task_outbox', 'task_sync_targets')`)).toEqual([])
    const count = async (q: unknown) => (await db().all(q)).length
    expect(await count(sql`SELECT id FROM tasks WHERE id = ${a.task.id}`)).toBe(1)
    expect(await count(sql`SELECT id FROM task_links WHERE id = ${a.link.id}`)).toBe(1)
    expect(await count(sql`SELECT id FROM remote_items WHERE id = ${a.item.id}`)).toBe(1)
    expect(await db().all(sql`PRAGMA foreign_key_check`)).toEqual([])
    await migrate(up)
    expect(await find('task-outbox')).toEqual([])
    expect(await find('task-sync-targets')).toEqual([])
    await row({ connection: w.conn.id, task: a.task.id, link: a.link.id })
  })
})

describe("the mirror holds a description up to GitHub's limit", () => {
  it('65,536 characters are stored, past the 40,000 Payload allows by itself; one more is refused', async () => {
    const w = await world()
    const item = (body: string, number: number) => create('remote-items', { connection: w.conn.id, remoteId: `I_len_${w.k}_${number}`, repo: w.repo, number, kind: 'issue', state: 'open', title: 't', bodyMarkdown: body })
    expect(String((await item('a'.repeat(65_536), 1)).bodyMarkdown)).toHaveLength(65_536)
    await expect(item('a'.repeat(65_537), 2)).rejects.toThrow()
  })
  it('a sync pass stores an issue with a 50,000-character description', async () => {
    const w = await world()
    const broker = new FakeGithubBroker()
    broker.addRepo(w.repo, w.repoId, [{ number: 1, title: 'long', body: 'b'.repeat(50_000), updated_at: '2026-11-01T00:00:00Z' }])
    const result = await E.syncConnection({ payload, provider: P.createGithubProvider({ broker }) }, w.conn.id)
    expect(result).toMatchObject({ state: 'idle', items: 1 })
    expect(result.repoErrors).toBeUndefined()
    expect(String((await find('remote-items', { connection: { equals: w.conn.id } }))[0].bodyMarkdown)).toHaveLength(50_000)
  })
})

describe('the full re-read of bodies T2 may have cut (§2.4)', () => {
  const at = (i: number) => `2026-11-01T00:${String(i).padStart(2, '0')}:00Z`
  const full = (i: number) => `full body ${i} ${'漢'.repeat(30_000)}`

  /** A connection whose mirror rows are as T2 left them: cut short and flagged. */
  async function t2World(issues: MockIssue[], linkedNumbers: number[]) {
    const w = await world()
    const broker = new FakeGithubBroker()
    broker.addRepo(w.repo, w.repoId, issues)
    const rows = new Map<number, Doc>()
    for (const issue of issues) {
      const item = await create('remote-items', { connection: w.conn.id, remoteId: `I_${w.repoId}_${issue.number}`, repo: w.repo, number: issue.number, kind: 'issue', state: 'open', title: issue.title, bodyMarkdown: 'cut', bodyTruncated: true, remoteUpdatedAt: issue.updated_at })
      rows.set(issue.number, item)
      if (linkedNumbers.includes(issue.number)) {
        const task = await create('tasks', { project: w.project.id, title: issue.title })
        await create('task-links', { task: task.id, connection: w.conn.id, remoteItem: item.id })
      }
    }
    const deps = { payload, provider: P.createGithubProvider({ broker }), accounts: () => broker.accounts() }
    const mirror = async (num: number) => (await find('remote-items', { id: { equals: rows.get(num)!.id } }))[0]
    return { w, broker, deps, mirror }
  }
  const issue = (i: number, over: Partial<MockIssue> = {}): MockIssue => ({ number: i, title: `issue ${i}`, body: full(i), updated_at: at(i), ...over })

  it('reads linked rows in full from the issues list, across more pages than one pass holds', async () => {
    const numbers = Array.from({ length: 13 }, (_, i) => i + 1)
    const t = await t2World(numbers.map((i) => issue(i)), numbers.filter((i) => i !== 2))
    t.broker.pageSize = 1
    expect(E.bodyIsComplete(await t.mirror(1))).toBe(false)
    expect(await E.rereadBodies(t.deps, t.w.conn.id)).toEqual({ wanted: 12, cleared: 12, stillCut: 0, notRead: 0 })
    for (const i of [1, 12, 13]) {
      const stored = await t.mirror(i)
      expect(stored.bodyMarkdown).toBe(full(i))
      expect(E.bodyIsComplete(stored)).toBe(true)
    }
    // Not linked to a task: skipped.
    expect(await t.mirror(2)).toMatchObject({ bodyMarkdown: 'cut', bodyTruncated: true })
    // Everything came from the list: no request per issue, and no `since` on the first one.
    expect(t.broker.calls.filter((c) => /\/issues\/\d+/.test(c))).toEqual([])
    expect(t.broker.calls[0]).not.toContain('since=')
    // Nothing left to read: no request at all.
    t.broker.calls = []
    expect(await E.rereadBodies(t.deps, t.w.conn.id)).toEqual({ wanted: 0, cleared: 0, stillCut: 0, notRead: 0 })
    expect(t.broker.calls).toEqual([])
  }, 60_000)

  it('asks for an issue the list left out by itself, and keeps the flag where no full body came', async () => {
    const t = await t2World([issue(1), issue(2, { body: 'a'.repeat(70_000) }), issue(3), issue(4, { fate: 'gone' })], [1, 2, 3, 4])
    // The list leaves 3 out; asking for it by number still answers.
    const real = t.deps.provider
    const provider = {
      ...real,
      changes: async (...a: Parameters<typeof real.changes>) => {
        const page = await real.changes(...a)
        return { ...page, items: page.items.filter((i) => i.number !== 3) }
      },
    }
    expect(await E.rereadBodies({ ...t.deps, provider }, t.w.conn.id)).toEqual({ wanted: 4, cleared: 2, stillCut: 1, notRead: 1 })
    expect(E.bodyIsComplete(await t.mirror(1))).toBe(true)
    expect(E.bodyIsComplete(await t.mirror(3))).toBe(true)
    expect(E.bodyIsComplete(await t.mirror(2))).toBe(false) // longer than the cap: read-only for good
    expect(await t.mirror(4)).toMatchObject({ bodyMarkdown: 'cut', bodyTruncated: true })
  })

  it('a response with no body field at all is not a full read', async () => {
    const t = await t2World([issue(1)], [1])
    const broker = {
      accounts: () => t.broker.accounts(),
      request: async (r: Parameters<FakeGithubBroker['request']>[0]) => {
        const res = await t.broker.request(r)
        if (Array.isArray(res.json)) res.json = res.json.map((x) => ({ ...(x as object), body: undefined }))
        return res
      },
    }
    const items = (await P.createGithubProvider({ broker }).changes('github-app:default', t.w.repo, {})).items
    expect(items[0].bodyTruncated).toBe(true)
  })

  it('never brings back a row that was removed while it was being read', async () => {
    const t = await t2World([issue(1)], [1])
    t.broker.onRequest = async (p) => {
      if (p.includes('/issues?')) await E.setRepos(payload, t.w.conn.id, [])
    }
    await E.rereadBodies(t.deps, t.w.conn.id)
    expect(await find('remote-items', { connection: { equals: t.w.conn.id } })).toEqual([])
  })

  it('reads nothing for a different GitHub user', async () => {
    const t = await t2World([issue(1)], [1])
    await payload.update({ collection: 'task-connections' as never, id: t.w.conn.id, data: { accountUserId: 4 } as never })
    await expect(E.rereadBodies(t.deps, t.w.conn.id)).rejects.toMatchObject({ status: 409 })
    expect(t.broker.calls).toEqual([])
  })
})
