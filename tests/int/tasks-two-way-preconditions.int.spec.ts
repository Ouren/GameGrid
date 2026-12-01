/**
 * What must hold before a description is editable from GameGrid (docs/integrations/github-two-way-sync.md
 * revision 7, §2, §3.3): the mirror holds a body up to GitHub's 65,536 characters, and a body stored
 * by T2 is not editable until it has been read in full. A fake GitHub, no network.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FakeGithubBroker, type MockIssue } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-two-way-pre-')
let payload: Payload
let E: typeof import('@/tasks/sync/engine')
let P: typeof import('@/tasks/providers/github')
beforeAll(async () => {
  payload = await boot()
  E = await import('@/tasks/sync/engine')
  P = await import('@/tasks/providers/github')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const find = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id' } as never)).docs as unknown as Doc[]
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
