/**
 * A long GitHub issue never stops a repo's sync. Payload limits a textarea to 40,000 characters by
 * itself, and the mirror keeps up to 65,536: one longer description failed its whole page, so the
 * cursor never moved. And one item that cannot be stored fails alone, recorded as its own error.
 * A fake GitHub, no network.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { FakeGithubBroker, type MockIssue } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-long-body-')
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

const issue = (number: number, over: Partial<MockIssue> = {}): MockIssue => ({ number, title: `issue ${number}`, body: 'short', updated_at: `2026-11-01T00:${String(number).padStart(2, '0')}:00Z`, ...over })

async function world(issues: MockIssue[]) {
  const k = ++n
  const repo = `fake-org/long${k}`
  const project = await create('projects', { name: `long-${k}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', repos: [{ fullName: repo, repoId: 9000 + k }] })
  const broker = new FakeGithubBroker()
  broker.addRepo(repo, 9000 + k, issues)
  const provider = P.createGithubProvider({ broker })
  const sync = (over: Partial<Parameters<typeof E.syncConnection>[0]> = {}) => E.syncConnection({ payload, provider, ...over }, conn.id)
  const mirror = async () => new Map((await find('remote-items', { connection: { equals: conn.id } })).map((d) => [Number(d.number), d]))
  const cursor = async () =>
    ((await find('task-connections', { id: { equals: conn.id } }))[0].cursor as Record<string, { since?: string; error?: string; itemErrors?: { number: number; error: string }[] }> | null)?.[repo]
  return { repo, project, conn, broker, provider, sync, mirror, cursor }
}

describe('a long issue description', () => {
  it.each([40_001, 65_536])('of %i ASCII characters is stored, and the rest of its page with it', async (length) => {
    const w = await world([issue(1), issue(2, { body: 'a'.repeat(length) }), issue(3)])
    const result = await w.sync()
    expect(result.repoErrors).toBeUndefined()
    expect(result).toMatchObject({ state: 'idle', items: 3 })
    const rows = await w.mirror()
    expect([...rows.keys()].sort()).toEqual([1, 2, 3])
    expect(String(rows.get(2)!.bodyMarkdown)).toHaveLength(length)
    expect((await w.cursor())?.since).toBe('2026-11-01T00:03:00.000Z')
  })
})

describe('one item that cannot be stored fails alone', () => {
  /** The provider, but issue 2 comes back with a body past what the mirror accepts. */
  const spoil = (real: ReturnType<typeof P.createGithubProvider>, bad: () => boolean) => ({
    ...real,
    changes: async (...a: Parameters<typeof real.changes>) => {
      const page = await real.changes(...a)
      return { ...page, items: page.items.map((i) => (i.number === 2 && bad() ? { ...i, bodyMarkdown: 'x'.repeat(70_000) } : i)) }
    },
  })

  it('the others are stored, the cursor moves on, and the item is recorded until it can be stored', async () => {
    const w = await world([issue(1), issue(2), issue(3)])
    let broken = true
    const result = await w.sync({ provider: spoil(w.provider, () => broken) })
    expect(result.state).toBe('idle')
    expect(result.repoErrors).toBeUndefined()
    expect([...(await w.mirror()).keys()].sort()).toEqual([1, 3])
    const saved = await w.cursor()
    expect(saved?.since).toBe('2026-11-01T00:03:00.000Z')
    expect(saved?.error).toBeUndefined()
    expect(saved?.itemErrors).toEqual([{ number: 2, error: expect.stringMatching(/Body Markdown/i), at: expect.any(String) }])
    // A pass that does not see the item keeps the record.
    await w.sync({ provider: spoil(w.provider, () => broken) })
    // A later pass that stores it takes the record off.
    broken = false
    w.broker.repos.get(w.repo.toLowerCase())!.issues[1].updated_at = '2026-11-01T00:09:00Z'
    await w.sync()
    expect([...(await w.mirror()).keys()].sort()).toEqual([1, 2, 3])
    expect((await w.cursor())?.itemErrors).toBeUndefined()
  })

  it('a linked task whose item cannot be stored says so on its link', async () => {
    const w = await world([issue(1), issue(2)])
    await w.sync()
    const item = (await w.mirror()).get(2)!
    const task = await create('tasks', { project: w.project.id, title: 'linked' })
    const link = await create('task-links', { task: task.id, connection: w.conn.id, remoteItem: item.id })
    w.broker.repos.get(w.repo.toLowerCase())!.issues[1].updated_at = '2026-11-01T00:09:00Z'
    await w.sync({ provider: spoil(w.provider, () => true) })
    expect((await find('task-links', { id: { equals: link.id } }))[0]).toMatchObject({ syncState: 'error', errorKind: 'fetch' })
  })

  const reshaped = (w: Awaited<ReturnType<typeof world>>, change: (x: { number: number }) => object) => ({
    accounts: () => w.broker.accounts(),
    request: async (r: Parameters<FakeGithubBroker['request']>[0]) => {
      const res = await w.broker.request(r)
      if (Array.isArray(res.json)) res.json = res.json.map((x) => change(x as { number: number }))
      return res
    },
  })

  it('an item GitHub sends in a shape that cannot be read is left out, not the whole page', async () => {
    const w = await world([issue(1), issue(2), issue(3)])
    const broker = reshaped(w, (x) => (x.number === 2 ? { ...x, node_id: 'N'.repeat(300) } : x))
    const result = await w.sync({ provider: P.createGithubProvider({ broker }) })
    expect(result.repoErrors).toBeUndefined()
    expect([...(await w.mirror()).keys()].sort()).toEqual([1, 3])
    expect((await w.cursor())?.itemErrors).toEqual([{ number: 2, error: 'unreadable', at: expect.any(String) }])
  })

  it('a page in which nothing can be read is still a corrupt answer: the cursor stays', async () => {
    const w = await world([issue(1), issue(2)])
    const result = await w.sync({ provider: P.createGithubProvider({ broker: reshaped(w, (x) => ({ ...x, node_id: 7 })) }) })
    expect(result.repoErrors).toEqual({ [w.repo]: 'corrupt' })
    expect((await w.cursor())?.since).toBeUndefined()
  })

  it('a failure that is not about one item still fails the page, and the cursor stays', async () => {
    const w = await world([issue(1), issue(2)])
    const original = payload.create.bind(payload)
    const spy = vi.spyOn(payload, 'create').mockImplementation(((args: { collection: string }) =>
      args.collection === 'remote-items' ? Promise.reject(new Error('disk is full')) : original(args as never)) as never)
    try {
      const result = await w.sync()
      expect(result.repoErrors).toEqual({ [w.repo]: 'internal' })
    } finally {
      spy.mockRestore()
    }
    expect((await w.cursor())?.since).toBeUndefined()
    expect((await w.mirror()).size).toBe(0)
  })

  it('long values GitHub should never send are cut, not refused', async () => {
    const w = await world([issue(1, { state_reason: 'r'.repeat(50_000) })])
    const result = await w.sync()
    expect(result.repoErrors).toBeUndefined()
    expect(String((await w.mirror()).get(1)!.stateReason).length).toBeLessThanOrEqual(40)
  })
})

describe('text read from a git repository', () => {
  it('an origin address or default branch too long to be real is not stored', async () => {
    const { parseGithubRemote } = await import('@/git/sync')
    expect(parseGithubRemote('https://github.com/owner/name.git')).toBe('owner/name')
    expect(parseGithubRemote(`https://github.com/owner/${'n'.repeat(50_000)}`)).toBeNull()
  })
})
