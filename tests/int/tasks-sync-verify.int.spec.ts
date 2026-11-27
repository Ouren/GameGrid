/**
 * Tests for the lead's T2 S1 fix verification (2026-11-26): the per-link transaction blocker (with
 * a REAL failure inside the Payload operation, so Payload's killTransaction runs), the stuck
 * 'polling' state, internal errors, the reconcile re-check, the JSON-size cap, repo-scoped
 * mentions, the extra bidi marks and the rate-limit time. No network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CollectionBeforeValidateHook, Payload } from 'payload'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-sync-verify-')
let payload: Payload
let P: typeof import('@/tasks/providers/github')
let E: typeof import('@/tasks/sync/engine')
let S: typeof import('@/tasks/sync/scheduler')
let L: typeof import('@/tasks/sync/links')
beforeAll(async () => {
  payload = await boot()
  P = await import('@/tasks/providers/github')
  E = await import('@/tasks/sync/engine')
  S = await import('@/tasks/sync/scheduler')
  L = await import('@/tasks/sync/links')
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = Record<string, unknown> & { id: number }
let n = 0
const ACC = 'github-app:default'
const ch = (...c: number[]) => String.fromCharCode(...c)
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const get = async (collection: string, id: number) => (await payload.findByID({ collection, id, depth: 0 } as never)) as unknown as Doc
const update = async (collection: string, id: number, data: Record<string, unknown>) => (await payload.update({ collection, id, data, depth: 0 } as never)) as unknown as Doc
const all = async (collection: string, where: Record<string, unknown> = {}) =>
  ((await payload.find({ collection, where, limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[])
const later = (min: number) => new Date(Date.UTC(2026, 10, 1, 10, 0) + min * 60_000).toISOString().replace('.000', '')

async function setup(repos: { issues?: Parameters<FakeGithubBroker['addRepo']>[2] }[] = [{}]) {
  for (const c of await all('task-connections')) await update('task-connections', c.id, { state: 'paused' })
  const broker = new FakeGithubBroker()
  const made = repos.map((r) => {
    const fullName = `ver-${++n}/game`
    broker.addRepo(fullName, 7000 + n, r.issues ?? [])
    return { fullName, repoId: 7000 + n }
  })
  const project = await create('projects', { name: `ver-${n}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: ACC, repos: made })
  const provider = P.createGithubProvider({ broker })
  return { broker, repos: made, project, conn, provider, deps: { payload, provider, accounts: () => broker.accounts() } }
}

/** Adds a real beforeValidate hook to the tasks collection for the duration of `fn`. */
async function withTaskHook<T>(hook: CollectionBeforeValidateHook, fn: () => Promise<T>): Promise<T> {
  const hooks = (payload.collections.tasks.config.hooks.beforeValidate ??= [])
  hooks.unshift(hook)
  try {
    return await fn()
  } finally {
    hooks.splice(hooks.indexOf(hook), 1)
  }
}

describe('blocker: a task failing INSIDE the Payload operation loses nothing else', () => {
  it('keeps the page mirror rows and the other links, records the failure, and retries it later', async () => {
    const issues = [1, 2, 3].map((i) => ({ number: i, title: `Issue ${i}`, updated_at: later(i) }))
    const { broker, repos, conn, deps } = await setup([{ issues }])
    await E.syncConnection(deps, conn.id)
    const tasks: Doc[] = []
    for (const i of [1, 2, 3]) {
      const t = await create('tasks', { project: conn.project, title: `t${i}` })
      await E.linkTask(deps, { taskId: t.id, connectionId: conn.id, ref: `#${i}`, dryRun: false })
      tasks.push(t)
    }
    const repo = broker.repos.get(repos[0].fullName.toLowerCase())!
    for (const i of repo.issues) Object.assign(i, { title: `${i.title} v2`, updated_at: later(20 + i.number) })
    repo.issues.push({ number: 4, title: 'Brand new', updated_at: later(30) })
    // Task 2 is refused by a real hook inside payload.update: Payload's killTransaction runs.
    const refuse: CollectionBeforeValidateHook = ({ originalDoc, data }) => {
      if (originalDoc?.id === tasks[1].id) throw new Error('hook refused this task')
      return data
    }
    const res = await withTaskHook(refuse, () => E.syncConnection(deps, conn.id))
    expect(res.state).toBe('idle')
    expect((await get('tasks', tasks[0].id)).title).toBe('Issue 1 v2')
    expect((await get('tasks', tasks[2].id)).title).toBe('Issue 3 v2')
    expect((await get('tasks', tasks[1].id)).title).toBe('Issue 2') // only its own update was rolled back
    const items = await all('remote-items', { connection: { equals: conn.id } })
    expect(items.map((i) => i.title).sort()).toEqual(['Brand new', 'Issue 1 v2', 'Issue 2 v2', 'Issue 3 v2'])
    expect((await all('task-links', { task: { equals: tasks[1].id } }))[0]).toMatchObject({ syncState: 'error' })
    expect(((await get('task-connections', conn.id)).cursor as Record<string, { since?: string }>)[repos[0].fullName].since).toBe(new Date(later(30)).toISOString())
    // A later pass (past the 5-minute retry back-off), the hook no longer refuses and nothing changed
    // remotely: the failed update lands anyway.
    await E.syncConnection({ ...deps, now: () => new Date(Date.now() + 10 * 60_000) }, conn.id)
    expect((await get('tasks', tasks[1].id)).title).toBe('Issue 2 v2')
    expect((await all('task-links', { task: { equals: tasks[1].id } }))[0]).toMatchObject({ syncState: 'linked' })
  })
})

describe("should-fix: a pass that throws never leaves the connection stuck in 'polling'", () => {
  it('resets the state so later ticks retry, and counts the failure', async () => {
    const { conn, deps } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    let clock = new Date('2026-11-04T00:00:00Z')
    const sched = S.createTaskSyncScheduler({ ...deps, now: () => clock, schedule: () => () => undefined })
    const holder = payload as unknown as { update: typeof payload.update }
    const orig = holder.update.bind(payload)
    holder.update = ((args: { collection: string; data?: { lastPolledAt?: unknown } }) => {
      if (args.collection === 'task-connections' && args.data?.lastPolledAt !== undefined) return Promise.reject(new Error('disk full'))
      return orig(args as never)
    }) as typeof payload.update
    try {
      await sched.tick()
    } finally {
      holder.update = orig as typeof payload.update
    }
    expect((await get('task-connections', conn.id)).state).toBe('error')
    expect(sched.status(conn.id).failures).toBe(1)
    clock = new Date(clock.getTime() + 3600_000)
    await sched.tick()
    expect((await get('task-connections', conn.id)).state).toBe('idle')
  })
})

describe('should-fix: internal errors are failures, not repo problems', () => {
  it("a database fault in a repo's page makes the pass 'error' and the scheduler counts it", async () => {
    const { repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    const holder = payload as unknown as { create: typeof payload.create }
    const orig = holder.create.bind(payload)
    holder.create = ((args: { collection: string }) => {
      if (args.collection === 'remote-items') return Promise.reject(Object.assign(new Error('SQLITE_BUSY'), { code: 'SQLITE_BUSY' }))
      return orig(args as never)
    }) as typeof payload.create
    const sched = S.createTaskSyncScheduler({ ...deps, schedule: () => () => undefined })
    try {
      const r = await sched.syncNow(conn.id)
      expect(r?.state).toBe('error')
      expect(r?.repoErrors).toEqual({ [repos[0].fullName]: 'internal' })
    } finally {
      holder.create = orig as typeof payload.create
    }
    expect(sched.status(conn.id).failures).toBe(1)
  })
})

describe('should-fix: reconcile re-checks the repo before writing', () => {
  it('never brings back a mirror row for a repo removed during the reconcile', async () => {
    const { broker, repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'A', updated_at: later(1) }] }, { issues: [{ number: 1, title: 'B', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 't' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: `${repos[1].fullName}#1`, dryRun: false })
    broker.onRequest = async (path) => {
      if (path.endsWith(`/repos/${repos[1].fullName}/issues/1`)) {
        broker.onRequest = undefined
        await E.setRepos(payload, conn.id, [repos[0]]) // B is removed while its item is being fetched
      }
    }
    const future = () => new Date(Date.now() + 9 * 86_400_000)
    await E.reconcile({ ...deps, now: future }, conn.id)
    expect((await all('remote-items', { connection: { equals: conn.id } })).map((i) => i.repo)).toEqual([repos[0].fullName])
  })
})

describe('should-fix: the 64 KB history cap holds on the serialised size', () => {
  it('a first block of quote-heavy text is cut until its JSON fits', async () => {
    const { conn, deps } = await setup([{ issues: [{ number: 1, title: 'Remote', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const item = () => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '"'.repeat(2000) }] }] })
    const description = { type: 'doc', content: [{ type: 'bulletList', content: Array.from({ length: 50 }, item) }] }
    const task = await create('tasks', { project: conn.project, title: 'Mine', description })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    const row = (await all('task-events', { task: { equals: Number(task.ref ?? task.id) } })).find((e) => e.field === 'description')
    const from = row?.from as { truncated: boolean; doc: { content: { content: { text: string }[] }[] } }
    expect(from.truncated).toBe(true)
    expect(from.doc.content[0].content[0].text.length).toBeGreaterThan(1000)
    expect(Buffer.byteLength(JSON.stringify(from), 'utf8')).toBeLessThanOrEqual(64 * 1024)
  })
})

describe('should-fix: mentions are scoped by repo before the limit', () => {
  it('finds A#1 behind 210 newer commits in B that say a bare #1, and counts an explicit A#1 from B', async () => {
    const { repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'A one', updated_at: later(1) }] }, { issues: [{ number: 1, title: 'B one', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 't' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: `${repos[0].fullName}#1`, dryRun: false })
    const gitA = await payload.create({ collection: 'git-repos', data: { sourceId: `a${n}`, rootRelPath: '', githubRepo: repos[0].fullName } as never, depth: 0 })
    const gitB = await payload.create({ collection: 'git-repos', data: { sourceId: `b${n}`, rootRelPath: '', githubRepo: repos[1].fullName } as never, depth: 0 })
    const commit = (repo: unknown, oid: string, message: string, min: number) =>
      payload.create({ collection: 'git-commits', data: { repo, oid, message, authorName: 'dev', authoredAt: later(min), source: 'local', explicitRefs: [] } as never, depth: 0 })
    await commit(gitA.id, 'a'.repeat(40), 'fixes #1', 0)
    await commit(gitB.id, 'b'.repeat(40), `see ${repos[0].fullName.toUpperCase()}#1`, 1)
    for (let i = 0; i < 210; i++) await commit(gitB.id, `${i.toString(16).padStart(39, '0')}9`, 'B work on #1', 10 + i)
    const found = await L.commitsForTask(payload, task.id)
    expect(found.map((c) => [c.oid[0], c.closes]).sort()).toEqual([
      ['a', true],
      ['b', false],
    ])
  })
})

describe('minor: more bidi marks, and when a rate limit ends', () => {
  it('strips LRM, RLM and ALM from mirror text', async () => {
    const { conn, deps } = await setup([{ issues: [{ number: 1, title: `a${ch(0x200e)}b${ch(0x200f)}c${ch(0x061c)}d`, updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    expect((await all('remote-items', { connection: { equals: conn.id } }))[0].title).toBe('abcd')
  })

  it('stores when sync resumes after a rate limit', async () => {
    const { broker, conn, deps } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    broker.forced.push({ status: 429, headers: { 'retry-after': '300' } })
    const r = await E.syncConnection(deps, conn.id)
    expect(r.state).toBe('waiting')
    expect(String((await get('task-connections', conn.id)).lastError)).toBe(`rate_limited until ${r.retryAt}`)
  })
})
