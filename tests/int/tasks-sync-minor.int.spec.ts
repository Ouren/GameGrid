/**
 * The lead's six minor items on T2 S2 (2026-11-26), one section each:
 *  A. a failing error mark is never swallowed: the repo turns 'internal' and its cursor stays;
 *  B. errored links are retried oldest first, past the 50-a-pass cap, with a back-off;
 *  C. only apply errors are retried from the mirror, never fetch (reconcile) errors;
 *  D. a thrown rate limit never sets the connection to 'error';
 *  E. reconcile applies with the connection as re-read, not the stale one;
 *  F. owner/repo#n and bare #n need a name boundary; home text needs the full URL; LRM/RLM/ALM in
 *     labels and logins.
 * Mock GitHub only: no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CollectionBeforeChangeHook, CollectionBeforeValidateHook, Payload } from 'payload'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-sync-minor-')
let payload: Payload
let P: typeof import('@/tasks/providers/github')
let T: typeof import('@/tasks/providers/types')
let E: typeof import('@/tasks/sync/engine')
let S: typeof import('@/tasks/sync/scheduler')
let L: typeof import('@/tasks/sync/links')
beforeAll(async () => {
  payload = await boot()
  P = await import('@/tasks/providers/github')
  T = await import('@/tasks/providers/types')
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
/** Moves every repo's cursor past the fixtures (GitHub's since is inclusive), so a pass reads nothing new. */
const quietFeed = async (connId: number) => {
  const c = await get('task-connections', connId)
  const cursor = Object.fromEntries(Object.keys((c.cursor as Record<string, unknown>) ?? {}).map((k) => [k, { since: '2027-01-01T00:00:00.000Z' }]))
  await update('task-connections', connId, { cursor })
}
const linkOfTask = async (taskId: number) => (await all('task-links', { task: { equals: taskId } }))[0]

async function setup(repos: { issues?: Parameters<FakeGithubBroker['addRepo']>[2] }[] = [{}]) {
  for (const c of await all('task-connections')) await update('task-connections', c.id, { state: 'paused' })
  const broker = new FakeGithubBroker()
  const made = repos.map((r) => {
    const fullName = `min-${++n}/game`
    broker.addRepo(fullName, 8000 + n, r.issues ?? [])
    return { fullName, repoId: 8000 + n }
  })
  const project = await create('projects', { name: `min-${n}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: ACC, repos: made })
  const provider = P.createGithubProvider({ broker })
  let clock = new Date('2026-11-10T12:00:00Z')
  const deps = { payload, provider, accounts: () => broker.accounts(), now: () => clock }
  const advance = (min: number) => {
    clock = new Date(clock.getTime() + min * 60_000)
  }
  return { broker, repos: made, project, conn, provider, deps, advance, at: () => clock }
}

async function withTaskHook<T>(hook: CollectionBeforeValidateHook, fn: () => Promise<T>): Promise<T> {
  const hooks = (payload.collections.tasks.config.hooks.beforeValidate ??= [])
  hooks.unshift(hook)
  try {
    return await fn()
  } finally {
    hooks.splice(hooks.indexOf(hook), 1)
  }
}

async function linkedTasks(conn: Doc, deps: Parameters<typeof E.linkTask>[0], count: number, repo?: string): Promise<Doc[]> {
  const out: Doc[] = []
  for (let i = 1; i <= count; i++) {
    const t = await create('tasks', { project: conn.project, title: `t${i}` })
    await E.linkTask(deps, { taskId: t.id, connectionId: conn.id, ref: repo ? `${repo}#${i}` : `#${i}`, dryRun: false })
    out.push(t)
  }
  return out
}

describe('A: a failing error mark is never swallowed', () => {
  it("turns the repo 'internal' and keeps its cursor, so the update is fetched again", async () => {
    const { broker, repos, conn, deps, advance } = await setup([{ issues: [{ number: 1, title: 'One', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const [task] = await linkedTasks(conn, deps, 1)
    const sinceBefore = ((await get('task-connections', conn.id)).cursor as Record<string, { since?: string }>)[repos[0].fullName].since
    const repo = broker.repos.get(repos[0].fullName.toLowerCase())!
    Object.assign(repo.issues[0], { title: 'One v2', updated_at: later(10) })
    const refuse: CollectionBeforeValidateHook = ({ originalDoc, data }) => {
      if (originalDoc?.id === task.id) throw new Error('hook refused this task')
      return data
    }
    // The link's error mark fails INSIDE Payload's own operation (a real beforeChange hook on
    // task-links), as a failing write would: not a stubbed payload.update (review finding 5).
    const markFails: CollectionBeforeChangeHook = ({ data }) => {
      if ((data as { syncState?: string }).syncState === 'error') throw new Error('disk I/O error')
      return data
    }
    const linkHooks = (payload.collections['task-links'].config.hooks.beforeChange ??= [])
    linkHooks.unshift(markFails)
    let r: Awaited<ReturnType<typeof E.syncConnection>>
    try {
      r = await withTaskHook(refuse, () => E.syncConnection(deps, conn.id))
    } finally {
      linkHooks.splice(linkHooks.indexOf(markFails), 1)
    }
    expect(r.state).toBe('error')
    expect(r.repoErrors).toEqual({ [repos[0].fullName]: 'internal' })
    const cursor = ((await get('task-connections', conn.id)).cursor as Record<string, { since?: string }>)[repos[0].fullName]
    expect(cursor.since).toBe(sinceBefore) // not moved past the update that was never recorded
    // Next pass, all is well again: the update is fetched again and lands.
    advance(1)
    await E.syncConnection(deps, conn.id)
    expect((await get('tasks', task.id)).title).toBe('One v2')
  })
})

describe('B: errored links are retried oldest first, with a back-off', () => {
  it('backs off 5, 10, 20 minutes and so on, up to 6 hours', () => {
    const t0 = '2026-11-10T12:00:00.000Z'
    const base = new Date(t0).getTime()
    expect(E.retryDueAt(t0, 1) - base).toBe(5 * 60_000)
    expect(E.retryDueAt(t0, 2) - base).toBe(10 * 60_000)
    expect(E.retryDueAt(t0, 3) - base).toBe(20 * 60_000)
    expect(E.retryDueAt(t0, 50) - base).toBe(6 * 3_600_000)
  })

  it('reaches every errored link across passes when more than 50 are waiting, oldest failure first', async () => {
    const issues = Array.from({ length: 55 }, (_, i) => ({ number: i + 1, title: `I${i + 1}`, updated_at: later(1) }))
    const { conn, deps, advance, at } = await setup([{ issues }])
    await E.syncConnection(deps, conn.id)
    const tasks = await linkedTasks(conn, deps, 55)
    // Mark all 55 as apply errors; the LAST five created failed earliest, so creation order is not age order.
    const links = await Promise.all(tasks.map((t) => linkOfTask(t.id)))
    await quietFeed(conn.id)
    const oldest = new Set(links.slice(50).map((l) => l.id))
    for (const [i, l] of links.entries()) {
      const failedAt = new Date(at().getTime() - (oldest.has(l.id) ? 120 : 60 - i * 0.1) * 60_000).toISOString()
      await update('task-links', l.id, { syncState: 'error', errorKind: 'apply', lastError: 'refused', lastErrorAt: failedAt, errorCount: 1 })
    }
    await E.syncConnection(deps, conn.id)
    const after1 = await all('task-links', { connection: { equals: conn.id } })
    const still = after1.filter((l) => l.syncState === 'error')
    expect(still).toHaveLength(5)
    for (const l of links.slice(50)) expect(after1.find((x) => x.id === l.id)?.syncState).toBe('linked') // the oldest went first
    advance(1)
    await E.syncConnection(deps, conn.id)
    expect((await all('task-links', { connection: { equals: conn.id } })).every((l) => l.syncState === 'linked')).toBe(true)
  })

  it('leaves a link that keeps being refused alone until its back-off has passed, and counts the failures', async () => {
    const { conn, deps, advance } = await setup([{ issues: [{ number: 1, title: 'Remote', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const [task] = await linkedTasks(conn, deps, 1)
    let attempts = 0
    const refuse: CollectionBeforeValidateHook = ({ originalDoc, data }) => {
      if (originalDoc?.id === task.id) {
        attempts++
        throw new Error('refused')
      }
      return data
    }
    await quietFeed(conn.id)
    // The stored base differs from the mirror, so every retry has a task update to make.
    const l0 = await linkOfTask(task.id)
    await update('task-links', l0.id, { base: { title: 'stale' }, syncState: 'error', errorKind: 'apply', lastError: 'refused', lastErrorAt: deps.now().toISOString(), errorCount: 1 })
    await payload.db.updateOne({ collection: 'tasks', id: task.id, data: { title: 'stale' } } as never)
    await withTaskHook(refuse, async () => {
      advance(1)
      await E.syncConnection(deps, conn.id) // 1 minute later: inside the 5-minute back-off
      expect(attempts).toBe(0)
      advance(5)
      await E.syncConnection(deps, conn.id) // due: tried, refused again
      expect(attempts).toBe(1)
      expect(await linkOfTask(task.id)).toMatchObject({ syncState: 'error', errorKind: 'apply', errorCount: 2 })
      advance(6)
      await E.syncConnection(deps, conn.id) // the second failure waits 10 minutes
      expect(attempts).toBe(1)
      advance(5)
      await E.syncConnection(deps, conn.id)
      expect(attempts).toBe(2)
    })
    advance(30)
    await E.syncConnection(deps, conn.id)
    expect(await linkOfTask(task.id)).toMatchObject({ syncState: 'linked', errorKind: null, errorCount: 0, lastError: null })
    expect((await get('tasks', task.id)).title).toBe('Remote')
  })
})

describe('C: only apply errors are retried from the mirror', () => {
  it('keeps a reconcile (fetch) error until the item is read again', async () => {
    const { broker, conn, deps, advance } = await setup([{ issues: [{ number: 1, title: 'Remote', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const [task] = await linkedTasks(conn, deps, 1)
    await quietFeed(conn.id)
    advance(9 * 24 * 60) // the item is now stale: reconcile fetches it
    broker.forced.push({ status: 500, headers: {} })
    const rec = await E.reconcile(deps, conn.id)
    expect(rec.failed).toBe(1)
    expect(await linkOfTask(task.id)).toMatchObject({ syncState: 'error', errorKind: 'fetch' })
    // A sync pass with nothing new for this item does not "fix" it from the old mirror row.
    advance(60)
    await E.syncConnection(deps, conn.id)
    expect(await linkOfTask(task.id)).toMatchObject({ syncState: 'error', errorKind: 'fetch' })
    // Reading it again (the next reconcile) does.
    advance(9 * 24 * 60)
    await E.reconcile(deps, conn.id)
    expect(await linkOfTask(task.id)).toMatchObject({ syncState: 'linked', errorKind: null })
  })
})

describe("D: a thrown rate limit is a wait, not an 'error'", () => {
  it('keeps the state, counts no failure and waits', async () => {
    const { conn, deps, at } = await setup([{ issues: [{ number: 1, title: 'x', updated_at: later(1) }] }])
    const retryAt = new Date(at().getTime() + 10 * 60_000)
    const sched = S.createTaskSyncScheduler({
      ...deps,
      accounts: async () => {
        throw new T.ProviderError('rate_limited', retryAt)
      },
      schedule: () => () => undefined,
    })
    await sched.tick()
    expect((await get('task-connections', conn.id)).state).toBe('idle')
    expect(sched.status(conn.id).failures).toBe(0)
    expect(sched.status(conn.id).waitingUntil).toBeTruthy()
  })
})

describe('E: reconcile applies with the connection as re-read', () => {
  it('uses a login map changed after the reconcile began', async () => {
    const { broker, repos, conn, deps, advance } = await setup([{ issues: [{ number: 1, title: 'Remote', assignees: ['dev-a'], updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const [task] = await linkedTasks(conn, deps, 1)
    const profile = await create('profiles', { name: `Dev A ${n}` })
    // The login map is set while the item is being fetched: the stale conn has none.
    broker.onRequest = async (path) => {
      if (path.endsWith(`/repos/${repos[0].fullName}/issues/1`)) {
        broker.onRequest = undefined
        await update('task-connections', conn.id, { loginMap: [{ login: 'dev-a', profile: profile.id }] })
      }
    }
    advance(9 * 24 * 60)
    await E.reconcile(deps, conn.id)
    const assignees = (await get('tasks', task.id)).assignees as unknown[]
    expect(assignees.map((a) => (typeof a === 'object' && a ? (a as { id: number }).id : a))).toEqual([profile.id])
  })
})

describe('F: mentions need a name boundary, and home text the full URL', () => {
  const url = (repo: string, kind: string, num: number) => `${['https://github', 'com'].join('.')}/${repo}/${kind}/${num}`

  it('a commit naming superOWNER/repo#1 never crowds out a real owner/repo#1', async () => {
    const { repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'A one', updated_at: later(1) }] }, { issues: [] }])
    await E.syncConnection(deps, conn.id)
    const [task] = await linkedTasks(conn, deps, 1, repos[0].fullName)
    const gitB = await payload.create({ collection: 'git-repos', data: { sourceId: `fb${n}`, rootRelPath: '', githubRepo: repos[1].fullName } as never, depth: 0 })
    const commit = (oid: string, message: string, min: number) =>
      payload.create({ collection: 'git-commits', data: { repo: gitB.id, oid, message, authorName: 'dev', authoredAt: later(min), source: 'local', explicitRefs: [] } as never, depth: 0 })
    await commit('e'.repeat(40), `see ${repos[0].fullName}#1`, 0)
    for (let i = 0; i < 210; i++) await commit(`${i.toString(16).padStart(39, '0')}8`, `see super${repos[0].fullName}#1 and x/${repos[0].fullName}#1`, 10 + i)
    expect((await L.commitsForTask(payload, task.id)).map((c) => c.oid)).toEqual(['e'.repeat(40)])
  })

  it("in home text, another repo's #1 or its issue URL never crowds out a bare #1", async () => {
    const { repos, conn, deps } = await setup([{ issues: [{ number: 1, title: 'A one', updated_at: later(1) }] }])
    await E.syncConnection(deps, conn.id)
    const [task] = await linkedTasks(conn, deps, 1)
    const gitA = await payload.create({ collection: 'git-repos', data: { sourceId: `fa${n}`, rootRelPath: '', githubRepo: repos[0].fullName } as never, depth: 0 })
    const commit = (oid: string, message: string, min: number) =>
      payload.create({ collection: 'git-commits', data: { repo: gitA.id, oid, message, authorName: 'dev', authoredAt: later(min), source: 'local', explicitRefs: [] } as never, depth: 0 })
    await commit('f'.repeat(40), 'fixes #1', 0)
    await commit('d'.repeat(40), `also ${url(repos[0].fullName, 'issues', 1)}`, 1)
    for (let i = 0; i < 210; i++) await commit(`${i.toString(16).padStart(39, '0')}7`, `other/elsewhere#1 and ${url('other/elsewhere', 'issues', 1)}`, 10 + i)
    expect((await L.commitsForTask(payload, task.id)).map((c) => [c.oid[0], c.closes]).sort()).toEqual([
      ['d', false],
      ['f', true],
    ])
  })

  it('pullsForTask: finds pulls by bare #n at home and by owner/repo#n elsewhere, never superowner/repo#n', async () => {
    const A = `min-${n + 1}/game`
    const { repos, conn, deps } = await setup([
      {
        issues: [
          { number: 1, title: 'A one', updated_at: later(1) },
          { number: 2, title: 'Fixes #1', pull: true, updated_at: later(2) },
          { number: 3, title: 'Unrelated', body: `see other/elsewhere#1 and ${url('other/elsewhere', 'pull', 1)}`, pull: true, updated_at: later(3) },
        ],
      },
      {
        issues: [
          { number: 1, title: 'B pull', body: `closes ${A}#1`, pull: true, updated_at: later(4) },
          { number: 2, title: 'B other', body: `see super${A}#1`, pull: true, updated_at: later(5) },
        ],
      },
    ])
    expect(repos[0].fullName).toBe(A)
    await E.syncConnection(deps, conn.id)
    const [task] = await linkedTasks(conn, deps, 1, A)
    const pulls = await L.pullsForTask(payload, task.id)
    expect(pulls.map((p) => [p.repo, p.number, p.closes]).sort()).toEqual([
      [repos[0].fullName, 2, true],
      [repos[1].fullName, 1, true],
    ])
  })

  it('strips LRM, RLM and ALM from labels and logins', async () => {
    const { conn, deps } = await setup([
      { issues: [{ number: 1, title: 't', labels: [`bu${ch(0x200e)}g`, `${ch(0x061c)}ui`], assignees: [`de${ch(0x200f)}v`], updated_at: later(1) }] },
    ])
    await E.syncConnection(deps, conn.id)
    const item = (await all('remote-items', { connection: { equals: conn.id } }))[0]
    const text = JSON.stringify([item.labels, item.assignees])
    for (const c of [0x200e, 0x200f, 0x061c]) expect(text.includes(ch(c))).toBe(false)
    expect(item.labels).toEqual(['bug', 'ui'])
    expect(JSON.stringify(item.assignees)).toContain('dev')
  })
})

describe('review blocker 8: a remote body is parsed once, when the mirror row is written', () => {
  it('a re-sync of the same body, task views and linking never parse it again', async () => {
    const MB = await import('@/tasks/markdownBody')
    const H = await import('@/tasks/httpSync')
    const RT = await import('@/tasks/sync/runtime')
    const { useMarkdownWorker } = await import('../helpers/markdownWorker')
    const stop = await useMarkdownWorker()
    const start = MB.markdownStats.parses
    const parses = () => MB.markdownStats.parses - start
    try {
      const { broker, repos, conn, deps, provider, advance } = await setup([{ issues: [{ number: 1, title: 'Remote', body: 'Some **bold** text', updated_at: later(1) }] }])
      RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })
      await E.syncConnection(deps, conn.id)
      expect(parses()).toBe(1)
      const item = (await all('remote-items', { connection: { equals: conn.id } }))[0]
      expect(JSON.stringify(item.bodyDoc)).toContain('"bold"') // the mark: formatted, in the worker
      advance(10)
      await E.syncConnection(deps, conn.id) // GitHub's since is inclusive: the same item comes back
      const [task] = await linkedTasks(conn, deps, 1)
      for (let i = 0; i < 3; i++) expect((await H.handleTaskGithub(payload, String(task.id))).status).toBe(200)
      expect(parses()).toBe(1)
      expect(JSON.stringify((await get('tasks', task.id)).description)).toContain('"bold"')
      // A changed body is parsed once more.
      Object.assign(broker.repos.get(repos[0].fullName.toLowerCase())!.issues[0], { body: 'Now _italic_', updated_at: later(20) })
      advance(10)
      await E.syncConnection(deps, conn.id)
      expect(parses()).toBe(2)
      expect(JSON.stringify((await get('tasks', task.id)).description)).toContain('"italic"')
    } finally {
      await stop()
    }
  })
})
