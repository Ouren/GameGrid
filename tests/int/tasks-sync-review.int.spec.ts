/**
 * Tests for the lead's T2 S1 review (2026-11-26): one or more per blocker and should-fix, named by
 * the review's finding. No network: FakeGithubBroker is an in-memory mock of the API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-sync-review-')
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

/** A project connected to one or more fake repos. Other connections are paused so ticks only see this one. */
async function setup(repos: { issues?: Parameters<FakeGithubBroker['addRepo']>[2] }[] = [{}], loginMap: { login: string; profile: number }[] = []) {
  for (const c of await all('task-connections')) await update('task-connections', c.id, { state: 'paused' })
  const broker = new FakeGithubBroker()
  const made = repos.map((r) => {
    const fullName = `rev-${++n}/game`
    broker.addRepo(fullName, 9000 + n, r.issues ?? [])
    return { fullName, repoId: 9000 + n }
  })
  const project = await create('projects', { name: `rev-${n}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: ACC, repos: made, loginMap })
  const provider = P.createGithubProvider({ broker })
  const deps = { payload, provider, accounts: () => broker.accounts() }
  return { broker, repos: made, project, conn, provider, deps }
}

describe('review 1 (blocker): a rate limit is a wait, never a failure', () => {
  it('three rate-limited passes through the scheduler leave the connection unpaused, waiting at least 60 s each time', async () => {
    const { broker, conn, deps } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    let clock = new Date('2026-11-03T00:00:00Z')
    const sched = S.createTaskSyncScheduler({ ...deps, now: () => clock, schedule: () => () => undefined })
    for (let i = 0; i < 3; i++) {
      broker.forced.push({ status: 403, headers: { 'retry-after': '10' }, limited: 'secondary' })
      await sched.tick()
      const s = sched.status(conn.id)
      expect(s.failures).toBe(0)
      expect(new Date(s.waitingUntil!).getTime() - clock.getTime()).toBeGreaterThanOrEqual(60_000)
      const c = await get('task-connections', conn.id)
      expect(c.state).not.toBe('paused')
      expect(c.state).not.toBe('error')
      // Within the wait nothing is called; after it, the next tick polls.
      const calls = broker.calls.length
      await sched.tick()
      expect(broker.calls.length).toBe(calls)
      clock = new Date(new Date(s.waitingUntil!).getTime() + 1000)
    }
    await sched.tick()
    expect((await get('task-connections', conn.id)).state).toBe('idle')
    expect(await all('remote-items', { connection: { equals: conn.id } })).toHaveLength(1)
  })

  it('a budget at zero also waits instead of failing', async () => {
    const { conn, deps, broker } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    const { createGithubBudget } = await import('@/github/budget')
    const budget = createGithubBudget()
    budget.noteLimited('secondary', 120)
    const provider = P.createGithubProvider({ broker, budget })
    const sched = S.createTaskSyncScheduler({ ...deps, provider, schedule: () => () => undefined })
    for (let i = 0; i < 3; i++) await sched.syncNow(conn.id)
    expect(sched.status(conn.id).failures).toBe(0)
    expect((await get('task-connections', conn.id)).state).not.toBe('paused')
  })
})

describe('review 2 (blocker): one pass at a time, Sync now included', () => {
  it('a tick and Sync now never run the same connection at once', async () => {
    const issues = () => Array.from({ length: 30 }, (_, i) => ({ number: i + 1, title: `Issue ${i + 1}`, updated_at: later(i) }))
    const { broker, conn, deps } = await setup([{ issues: issues() }, { issues: issues() }])
    broker.delayMs = 5
    let active = 0
    let maxActive = 0
    const provider = deps.provider
    const tracked = {
      ...provider,
      async changes(...args: Parameters<typeof provider.changes>) {
        active++
        maxActive = Math.max(maxActive, active)
        try {
          return await provider.changes(...args)
        } finally {
          active--
        }
      },
    }
    const sched = S.createTaskSyncScheduler({ ...deps, provider: tracked, schedule: () => () => undefined })
    await Promise.all([sched.tick(), sched.syncNow(conn.id), sched.syncNow(conn.id), sched.tick()])
    expect(maxActive).toBe(1)
    expect(await all('remote-items', { connection: { equals: conn.id } })).toHaveLength(60)
    expect((await get('task-connections', conn.id)).state).toBe('idle')
  })

  it('a stale polling state from an earlier run is cleared on start', async () => {
    const { conn, deps } = await setup()
    await update('task-connections', conn.id, { state: 'polling' })
    const sched = S.createTaskSyncScheduler({ ...deps, schedule: () => () => undefined })
    await sched.start()
    sched.stop()
    expect((await get('task-connections', conn.id)).state).toBe('idle')
  })
})

describe('review 3: renamed repos follow /repositories/{id}', () => {
  it('finds the new name by id and polls it there next pass', async () => {
    const { broker, repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    const [{ fullName }] = repos
    type Cursor = Record<string, { etag?: string; since?: string; readAt?: string }>
    // Read once under the old name: its read time and cursor go with the rename.
    expect((await E.syncConnection(deps, conn.id)).state).toBe('idle')
    const read = ((await get('task-connections', conn.id)).cursor as Cursor)[fullName]!
    expect(read.readAt).toEqual(expect.any(String))
    const r = broker.repos.get(fullName.toLowerCase())!
    const renamed = `${fullName}2`
    broker.repos.set(renamed.toLowerCase(), { ...r, fullName: renamed })
    r.renamedTo = renamed
    broker.installations[0].repos = [renamed]
    expect((await E.syncConnection(deps, conn.id)).state).toBe('idle')
    const moved = await get('task-connections', conn.id)
    expect((moved.repos as { fullName: string }[])[0].fullName).toBe(renamed)
    expect((moved.cursor as Cursor)[renamed]).toEqual({ etag: read.etag, since: read.since, readAt: read.readAt })
    expect((moved.cursor as Cursor)[fullName]).toBeUndefined()
    await E.syncConnection(deps, conn.id)
    expect((await all('remote-items', { connection: { equals: conn.id } }))[0].repo).toBe(renamed)
  })

  it('does not follow a redirect to a different repo id', async () => {
    const { broker, repos, conn, deps } = await setup()
    const r = broker.repos.get(repos[0].fullName.toLowerCase())!
    r.renamedTo = 'x'
    r.id = 424242 // the redirect names an id that is not this repo's
    const res = await E.syncConnection(deps, conn.id)
    expect(res.repoErrors?.[repos[0].fullName]).toBe('not_found')
    expect(((await get('task-connections', conn.id)).repos as { fullName: string }[])[0].fullName).toBe(repos[0].fullName)
  })
})

describe('review 4: one failing repo never stops the others', () => {
  it('records the failure on that repo and syncs the rest', async () => {
    const { broker, repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'gone repo', updated_at: later(1) }] }, { issues: [{ number: 1, title: 'healthy', updated_at: later(1) }] }])
    broker.repos.delete(repos[0].fullName.toLowerCase()) // the App lost access to the first repo
    const res = await E.syncConnection(deps, conn.id)
    expect(res.state).toBe('idle')
    expect(res.repoErrors).toEqual({ [repos[0].fullName]: 'not_found' })
    expect((await all('remote-items', { connection: { equals: conn.id } })).map((i) => i.title)).toEqual(['healthy'])
    const c = await get('task-connections', conn.id)
    expect((c.cursor as Record<string, { error?: string }>)[repos[0].fullName].error).toBe('not_found')
    expect(c.lastError).toBe('1 of 2 repos failed')
  })

  it('is an error state only when every repo failed', async () => {
    const { broker, repos, conn, deps } = await setup([{}, {}])
    for (const r of repos) broker.repos.delete(r.fullName.toLowerCase())
    expect((await E.syncConnection(deps, conn.id)).state).toBe('error')
  })
})

describe('review 5: one invalid linked task never stops sync', () => {
  it('drops a deleted profile from mapped assignees, and records a per-link error for a task that fails', async () => {
    await create('profiles', { name: `keeper-${++n}` }) // the last profile can never be deleted
    const gone = await create('profiles', { name: `gone-${++n}` })
    const { broker, repos, conn, deps } = await setup(
      [{ issues: [{ number: 1, title: 'A', assignees: ['alice'], updated_at: later(1) }, { number: 2, title: 'B', updated_at: later(1) }] }],
      [{ login: 'alice', profile: gone.id }],
    )
    await E.syncConnection(deps, conn.id)
    const [a, b] = [await create('tasks', { project: conn.project, title: 'a' }), await create('tasks', { project: conn.project, title: 'b' })]
    await E.linkTask(deps, { taskId: a.id, connectionId: conn.id, ref: '#1', dryRun: false })
    await E.linkTask(deps, { taskId: b.id, connectionId: conn.id, ref: '#2', dryRun: false })
    await payload.delete({ collection: 'profiles', id: gone.id })
    const issues = broker.repos.get(repos[0].fullName.toLowerCase())!.issues
    Object.assign(issues[0], { title: 'A2', updated_at: later(10) })
    Object.assign(issues[1], { title: 'B2', updated_at: later(10) })
    // Task b's update is refused on the next sync, as a failing validation would be.
    const holder = payload as unknown as { update: typeof payload.update }
    const orig = holder.update.bind(payload)
    holder.update = ((args: { collection: string; id?: number }) => {
      if (args.collection === 'tasks' && args.id === b.id) return Promise.reject(Object.assign(new Error('ValidationError'), { data: { errors: [{ message: 'test refusal' }] } }))
      return orig(args as never)
    }) as typeof payload.update
    try {
      expect((await E.syncConnection(deps, conn.id)).state).toBe('idle')
    } finally {
      holder.update = orig as typeof payload.update
    }
    expect((await get('tasks', a.id)).title).toBe('A2')
    expect((await get('tasks', a.id)).assignees ?? []).toEqual([])
    const [linkB] = await all('task-links', { task: { equals: b.id } })
    expect(linkB).toMatchObject({ syncState: 'error', lastError: 'test refusal' })
  })

  it('import skips an item that cannot become a task and imports the rest', async () => {
    const { conn, deps } = await setup([{ issues: [{ number: 1, title: 'ok one', updated_at: later(1) }, { number: 2, title: 'ok two', updated_at: later(2) }] }])
    await E.syncConnection(deps, conn.id)
    const holder = payload as unknown as { create: typeof payload.create }
    const orig = holder.create.bind(payload)
    let seen = 0
    holder.create = ((args: { collection: string }) => {
      if (args.collection === 'tasks' && ++seen === 1) return Promise.reject(new Error('boom'))
      return orig(args as never)
    }) as typeof payload.create
    let res
    try {
      res = await E.importItems(deps, conn.id, {}, false)
    } finally {
      holder.create = orig as typeof payload.create
    }
    expect(res).toMatchObject({ created: 1, failed: 1 })
  })
})

describe('review 6: an unparseable date is corrupt, not a crash', () => {
  it('fails the item check and is recorded as corrupt on the repo', async () => {
    const { broker, repos, conn, deps, provider } = await setup()
    const bad = (updated_at: string) => [{ node_id: 'I_x', number: 1, title: 't', state: 'open', html_url: 'x', updated_at }]
    broker.forced.push({ status: 200, headers: {}, json: bad('not-a-date') })
    await expect(provider.changes(ACC, repos[0].fullName, {})).rejects.toMatchObject({ kind: 'corrupt' })
    broker.forced.push({ status: 200, headers: {}, json: bad('') })
    expect((await E.syncConnection(deps, conn.id)).repoErrors).toEqual({ [repos[0].fullName]: 'corrupt' })
  })
})

describe('review 7 and the body nit: remote text is clean in the mirror', () => {
  it("strips control and bidi characters from titles, labels, logins and milestones, and caps bodies at GitHub's 65,536 characters, not bytes", async () => {
    const body = '🐉'.repeat(20_000) // 80 KB of UTF-8, 40,000 UTF-16 units
    const { conn, deps } = await setup([
      {
        issues: [
          { number: 1, title: `Fix ${ch(0x202e)}exe.txt${ch(7)}`, labels: [`bad${ch(0x2066)}`, `ok${ch(10)}line`], assignees: [`dev${ch(0x202a)}`], milestone: `M${ch(0x202d)}1`, body, updated_at: later(1) },
        ],
      },
    ])
    await E.syncConnection(deps, conn.id)
    const [item] = await all('remote-items', { connection: { equals: conn.id } })
    expect(item.title).toBe('Fix exe.txt')
    expect(item.labels).toEqual(['bad', 'ok line'])
    expect(item.assignees).toEqual(['dev'])
    expect(item.milestone).toBe('M1')
    // Two-way design §2.4: 40,000 characters is under GitHub's limit, so the body is kept whole and not
    // flagged, though it is 80 KB of UTF-8 (T2 used to cut it there, with no flag).
    expect(item.bodyMarkdown).toBe(body)
    expect(item.bodyTruncated).toBe(false)
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(String(item.bodyMarkdown))).toBe(false)
  })
})

describe('review 8 and 9: commit and PR mentions', () => {
  async function linkedTask() {
    const env = await setup([{ issues: [{ number: 1, title: 'Issue one', updated_at: later(1) }] }])
    await E.syncConnection(env.deps, env.conn.id)
    const task = await create('tasks', { project: env.conn.project, title: 't' })
    await E.linkTask(env.deps, { taskId: task.id, connectionId: env.conn.id, ref: '#1', dryRun: false })
    return { ...env, task }
  }
  const commit = (repo: number, oid: string, message: string, min: number) =>
    payload.create({ collection: 'git-commits', data: { repo, oid, message, authorName: 'dev', authoredAt: later(min), source: 'local', explicitRefs: [] } as never, depth: 0 })

  it('ignores owner/repo#n in commits of repos that are not connected', async () => {
    const { repos, task } = await linkedTask()
    const outside = await payload.create({ collection: 'git-repos', data: { sourceId: `out${n}`, rootRelPath: '', githubRepo: 'other/tools' } as never, depth: 0 })
    await commit(Number(outside.id), 'd'.repeat(40), `fixes ${repos[0].fullName}#1`, 5)
    expect(await L.commitsForTask(payload, task.id)).toEqual([])
  })

  it('finds "fixes #1" behind more than 200 newer commits that mention #10-#19 (whole numbers only)', async () => {
    const { repos, task } = await linkedTask()
    const repo = await payload.create({ collection: 'git-repos', data: { sourceId: `in${n}`, rootRelPath: '', githubRepo: repos[0].fullName } as never, depth: 0 })
    await commit(Number(repo.id), 'e'.repeat(40), 'fixes #1 for real', 0)
    for (let i = 0; i < 210; i++) await commit(Number(repo.id), i.toString(16).padStart(40, 'f'), `work on #1${i % 10}`, 10 + i)
    const commits = await L.commitsForTask(payload, task.id)
    expect(commits.map((c) => [c.oid[0], c.closes])).toEqual([['e', true]])
  })
})

describe('review 10: a pass never resurrects a removed repo or a disconnected connection', () => {
  it('skips a repo removed mid-pass and keeps its cursor and mirror rows gone', async () => {
    const { broker, repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'A1', updated_at: later(1) }] }, { issues: [{ number: 1, title: 'B1', updated_at: later(1) }] }])
    let removed = false
    broker.onRequest = async (path) => {
      if (!removed && path.includes(repos[0].fullName)) {
        removed = true
        await E.setRepos(payload, conn.id, [repos[0]]) // remove B while A is being fetched
      }
    }
    await E.syncConnection(deps, conn.id)
    const items = await all('remote-items', { connection: { equals: conn.id } })
    expect(items.map((i) => i.title)).toEqual(['A1'])
    expect(Object.keys((await get('task-connections', conn.id)).cursor as object)).toEqual([repos[0].fullName])
  })

  it('stops when the connection is disconnected mid-pass, leaving no orphan rows', async () => {
    const { broker, conn, deps } = await setup([{ issues: [{ number: 1, title: 'A1', updated_at: later(1) }] }])
    broker.onRequest = async () => {
      broker.onRequest = undefined
      await E.disconnect(payload, conn.id)
    }
    expect((await E.syncConnection(deps, conn.id)).state).toBe('gone')
    expect(await all('remote-items', { connection: { equals: conn.id } })).toHaveLength(0)
  })
})

describe('review 11: an item marked missing is still checked for an existing link', () => {
  it('refuses a second task for an issue that came back after being marked missing', async () => {
    const { conn, deps } = await setup([{ issues: [{ number: 5, title: 'Five', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const [a, b] = [await create('tasks', { project: conn.project, title: 'a' }), await create('tasks', { project: conn.project, title: 'b' })]
    await E.linkTask(deps, { taskId: a.id, connectionId: conn.id, ref: '#5', dryRun: false })
    const [item] = await all('remote-items', { connection: { equals: conn.id } })
    await update('remote-items', item.id, { missing: true })
    await expect(E.linkTask(deps, { taskId: b.id, connectionId: conn.id, ref: '#5', dryRun: false })).rejects.toThrow(/another task/)
    expect(await all('task-links', { remoteItem: { equals: item.id } })).toHaveLength(1)
  })
})

describe('review 12: a large replaced description is capped in history, never dropped', () => {
  it('keeps the leading blocks of a 100 KB description, marked truncated', async () => {
    const { conn, deps } = await setup([{ issues: [{ number: 1, title: 'Remote', body: 'remote', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const para = (i: number) => ({ type: 'paragraph', content: [{ type: 'text', text: `${i} ${'w'.repeat(1000)}` }] })
    const big = { type: 'doc', content: Array.from({ length: 100 }, (_, i) => para(i)) }
    const task = await create('tasks', { project: conn.project, title: 'Mine', description: big })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    const row = (await all('task-events', { task: { equals: Number(task.ref ?? task.id) } })).find((e) => e.field === 'description')
    const from = row?.from as { truncated: boolean; doc: { content: unknown[] } }
    expect(from.truncated).toBe(true)
    expect(from.doc.content.length).toBeGreaterThan(30)
    expect(from.doc.content[0]).toEqual(para(0))
    expect(Buffer.byteLength(JSON.stringify(from), 'utf8')).toBeLessThanOrEqual(64 * 1024)
  })
})

describe('review 13: a reconcile failure is not a sync failure', () => {
  it('never pauses a connection whose feed works', async () => {
    const { broker, repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 't' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    // Two more passes settle the cursor on an ETag, so the feed answers 304 and nothing refreshes
    // lastSeenAt: then the linked item really is stale and reconcile fetches it.
    await E.syncConnection(deps, conn.id)
    await E.syncConnection(deps, conn.id)
    let clock = new Date(Date.now() + 9 * 86_400_000)
    const sched = S.createTaskSyncScheduler({ ...deps, now: () => clock, schedule: () => () => undefined })
    broker.onRequest = (path) => {
      if (path.endsWith(`/repos/${repos[0].fullName}/issues/1`)) broker.forced.push({ status: 200, headers: {}, json: { broken: true } })
    }
    for (let i = 0; i < 3; i++) {
      await sched.syncNow(conn.id)
      clock = new Date(clock.getTime() + 25 * 3600_000)
    }
    expect(sched.status(conn.id).failures).toBe(0)
    expect(sched.status(conn.id).lastReconcileError).toBeUndefined() // per-item errors stay on the link
    expect((await get('task-connections', conn.id)).state).toBe('idle')
    expect((await all('task-links', { task: { equals: task.id } }))[0]).toMatchObject({ syncState: 'error', lastError: 'corrupt' })
  })
})

describe('Sync now reconciles every linked item, at most once per 10 minutes (lead, after S4)', () => {
  it('a deleted issue is missing after Sync now; a second Sync now within 10 minutes asks GitHub nothing more', async () => {
    const issues = [
      { number: 1, title: 'kept', updated_at: later(1) },
      { number: 2, title: 'deleted soon', updated_at: later(2) },
    ]
    const { broker, repos, conn, deps } = await setup([{ issues }])
    await E.syncConnection(deps, conn.id)
    const tasks = [await create('tasks', { project: conn.project, title: 'a' }), await create('tasks', { project: conn.project, title: 'b' })]
    await E.linkTask(deps, { taskId: tasks[0].id, connectionId: conn.id, ref: '#1', dryRun: false })
    await E.linkTask(deps, { taskId: tasks[1].id, connectionId: conn.id, ref: '#2', dryRun: false })
    issues.splice(1, 1) // gone on GitHub: seen minutes ago, so the daily reconcile would not look at it for 7 days

    let clock = new Date()
    const gets: string[] = []
    const singleIssue = new RegExp(`^/repos/${repos[0].fullName}/issues/\\d+$`)
    broker.onRequest = (p) => {
      if (singleIssue.test(p)) gets.push(p) // single issues only (exclude list queries, /issues/comments, /issues/:n/events)
    }
    const sched = S.createTaskSyncScheduler({ ...deps, now: () => clock, schedule: () => () => undefined })
    await sched.syncNow(conn.id)
    expect(gets).toHaveLength(2) // both linked items, the recently seen one too
    const link = async (t: Doc) => (await all('task-links', { task: { equals: t.id } }))[0]
    expect(await link(tasks[1])).toMatchObject({ syncState: 'remote-missing' })
    expect((await link(tasks[0])).syncState).not.toBe('remote-missing')
    expect(await get('tasks', tasks[1].id)).toMatchObject({ title: 'deleted soon' }) // the task is kept

    clock = new Date(clock.getTime() + 9 * 60_000)
    await sched.syncNow(conn.id)
    expect(gets).toHaveLength(2) // within 10 minutes: no reconcile

    clock = new Date(clock.getTime() + 2 * 60_000)
    await sched.syncNow(conn.id)
    expect(gets).toHaveLength(4) // past 10 minutes: every linked item again
  })

  it('not while the shared budget is waiting, and never on a timer pass', async () => {
    const { broker, repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 't' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    const gets: string[] = []
    broker.onRequest = (p) => {
      if (p.endsWith(`/repos/${repos[0].fullName}/issues/1`)) gets.push(p)
    }
    let wait = 30_000
    const budget = { waitMs: () => wait, stretch: () => 1 }
    const clock = new Date()
    const sched = S.createTaskSyncScheduler({ ...deps, budget, now: () => clock, schedule: () => () => undefined })
    await sched.syncNow(conn.id)
    expect(gets).toHaveLength(0) // the budget is waiting: no reconcile by hand (the daily one finds nothing stale)
    wait = 0
    await sched.tick()
    expect(gets).toHaveLength(0) // a timer pass never reconciles recently seen items
    await sched.syncNow(conn.id)
    expect(gets).toHaveLength(1)
  })
})
