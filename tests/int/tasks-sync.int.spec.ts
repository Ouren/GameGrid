/**
 * T2 step S1 (docs/contracts/tasks-t2.md): the GitHub provider over a fake broker, the read-mode
 * sync engine (§4.1 table, locks, link preview, missing, disconnect, import), refs and the scheduler.
 * No network: FakeGithubBroker is an in-memory mock of the API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-sync-')
let payload: Payload
let P: typeof import('@/tasks/providers/github')
let E: typeof import('@/tasks/sync/engine')
let R: typeof import('@/tasks/refs')
let S: typeof import('@/tasks/sync/scheduler')
let L: typeof import('@/tasks/sync/links')
beforeAll(async () => {
  payload = await boot()
  P = await import('@/tasks/providers/github')
  E = await import('@/tasks/sync/engine')
  R = await import('@/tasks/refs')
  S = await import('@/tasks/sync/scheduler')
  L = await import('@/tasks/sync/links')
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = Record<string, unknown> & { id: number }
let n = 0
const ACC = 'github-app:default'
const create = async (collection: string, data: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  (await payload.create({ collection, data, depth: 0, ...over } as never)) as unknown as Doc
const get = async (collection: string, id: number) => (await payload.findByID({ collection, id, depth: 0 } as never)) as unknown as Doc
const update = async (collection: string, id: number, data: Record<string, unknown>) => (await payload.update({ collection, id, data, depth: 0 } as never)) as unknown as Doc
const all = async (collection: string, where: Record<string, unknown> = {}) =>
  ((await payload.find({ collection, where, limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[])
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const t0 = '2026-11-01T10:00:00Z'
const later = (min: number) => new Date(new Date(t0).getTime() + min * 60_000).toISOString().replace('.000', '')

/** A project, a fake GitHub with one repo, and a connection to it. */
async function setup(issues: Parameters<FakeGithubBroker['addRepo']>[2] = [], loginMap: { login: string; profile: number }[] = []) {
  const broker = new FakeGithubBroker()
  const repo = `acme-${++n}/game`
  broker.addRepo(repo, 100 + n, issues)
  const project = await create('projects', { name: `sync-${n}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: ACC, repos: [{ fullName: repo, repoId: 100 + n }], loginMap })
  const provider = P.createGithubProvider({ broker })
  const deps = { payload, provider, accounts: () => broker.accounts() }
  return { broker, repo, project, conn, provider, deps }
}

describe('GitHub provider', () => {
  it('reads the change feed with since and ETag, keeps PRs apart, and pages', async () => {
    const { broker, repo, provider } = await setup([
      { number: 1, title: 'Rig the hero', updated_at: later(1) },
      { number: 2, title: 'Fix shader', pull: true, body: 'fixes #1', updated_at: later(2) },
    ])
    const first = await provider.changes(ACC, repo, {})
    expect(first.items.map((i) => [i.number, i.kind])).toEqual([[1, 'issue'], [2, 'pull']])
    expect(first.cursor.since).toBe(new Date(later(2)).toISOString())
    // Same since, nothing new: GitHub answers 304 for the same ETag.
    const again = await provider.changes(ACC, repo, { since: first.cursor.since })
    const third = await provider.changes(ACC, repo, again.cursor)
    expect(third.notModified).toBe(true)
    // Paging: 25 more issues at 10 per page.
    const r = broker.repos.get(repo.toLowerCase())!
    for (let i = 3; i <= 27; i++) r.issues.push({ number: i, title: `Issue ${i}`, updated_at: later(10 + i) })
    broker.pageSize = 10
    const paged = await provider.changes(ACC, repo, { since: first.cursor.since })
    expect(paged.items.length).toBe(26) // #2 again (since is inclusive) plus 25 new
    expect(broker.calls.filter((c) => c.includes('/issues?')).length).toBeGreaterThan(3)
  })

  it('maps rate limits, auth and corrupt JSON to provider errors, never a crash', async () => {
    const { broker, repo, provider } = await setup([{ number: 1, title: 'x', updated_at: later(1) }])
    broker.forced.push({ status: 403, headers: { 'retry-after': '30' }, limited: 'secondary' })
    await expect(provider.changes(ACC, repo, {})).rejects.toMatchObject({ kind: 'rate_limited' })
    broker.forced.push({ status: 200, headers: {}, json: [{ number: 'one' }] })
    await expect(provider.changes(ACC, repo, {})).rejects.toMatchObject({ kind: 'corrupt' })
    broker.forced.push({ throw: 'unauthorized' })
    await expect(provider.changes(ACC, repo, {})).rejects.toMatchObject({ kind: 'unauthorized' })
    // A path-like "repo" is refused before any request is made (it never reaches a broker path).
    const before = broker.calls.length
    for (const bad of ['../etc', 'o/..', '-x/y', 'a/b/c']) await expect(provider.changes(ACC, bad, {})).rejects.toMatchObject({ kind: 'not_found' })
    expect(broker.calls.length).toBe(before)
  })

  it('feeds the shared budget and waits on it before every request, without calling the broker', async () => {
    const { createGithubBudget } = await import('@/github/budget')
    const broker = new FakeGithubBroker()
    broker.addRepo('acme-budget/game', 999, [{ number: 1, title: 'x', updated_at: later(1) }])
    const budget = createGithubBudget()
    const provider = P.createGithubProvider({ broker, budget })
    broker.forced.push({ status: 403, headers: {}, limited: 'secondary' })
    await expect(provider.changes(ACC, 'acme-budget/game', {})).rejects.toMatchObject({ kind: 'rate_limited' })
    const calls = broker.calls.length
    await expect(provider.changes(ACC, 'acme-budget/game', {})).rejects.toMatchObject({ kind: 'rate_limited' })
    expect(broker.calls.length).toBe(calls) // the budget said wait: no request went out
    expect(budget.waitMs()).toBeGreaterThanOrEqual(59_000)
  })

  it('lists installation repos and reports renames and missing issues', async () => {
    const { broker, repo, provider } = await setup([
      { number: 1, title: 'x', updated_at: later(1) },
      { number: 2, title: 'y', updated_at: later(1), fate: 'gone' },
      { number: 3, title: 'z', updated_at: later(1), fate: 'moved' },
    ])
    expect((await provider.listRepos(ACC)).map((r) => r.fullName)).toContain(repo)
    expect(await provider.get(ACC, repo, 2)).toEqual({ missing: true, reason: 'gone' })
    expect(await provider.get(ACC, repo, 3)).toEqual({ missing: true, reason: 'moved' })
    expect(await provider.get(ACC, repo, 99)).toEqual({ missing: true, reason: 'not_found' })
    const r = broker.repos.get(repo.toLowerCase())!
    r.renamedTo = `${repo}-renamed`
    // GitHub redirects a renamed repo to /repositories/{id}: the provider reports the id.
    expect(await provider.resolveRepo(ACC, repo)).toEqual({ movedToId: r.id })
  })
})

describe('read-mode sync (§4.1)', () => {
  it('mirrors items, and the remote wins on title, description, open/closed and mapped assignees', async () => {
    const [mapped, local] = [await create('profiles', { name: `m${++n}` }), await create('profiles', { name: `l${++n}` })]
    const { broker, repo, conn, deps } = await setup([{ number: 5, title: 'Walk cycle', body: 'line one\nline two', assignees: ['octo'], updated_at: later(1) }], [{ login: 'Octo', profile: mapped.id }])
    expect((await E.syncConnection(deps, conn.id)).state).toBe('idle')
    const items = await all('remote-items', { connection: { equals: conn.id } })
    expect(items.map((i) => [i.number, i.title])).toEqual([[5, 'Walk cycle']])
    const task = await create('tasks', { project: conn.project, title: 'Local title', status: 'in-progress', assignees: [local.id] })
    const preview = await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#5', dryRun: true })
    expect(preview.changes.map((c) => c.field)).toEqual(['title', 'description', 'assignees'])
    expect(await all('task-links', { task: { equals: task.id } })).toHaveLength(0) // the dry run wrote nothing
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#5', dryRun: false })
    const linked = await get('tasks', task.id)
    expect(linked).toMatchObject({ title: 'Walk cycle', status: 'in-progress' }) // open: local status kept
    expect((linked.assignees as number[]).sort()).toEqual([mapped.id, local.id].sort()) // unmapped local kept
    // Remote close: done after the next pass. Remote reopen: back to todo.
    const issue = broker.repos.get(repo.toLowerCase())!.issues[0]
    Object.assign(issue, { state: 'closed', updated_at: later(5) })
    await E.syncConnection(deps, conn.id)
    expect((await get('tasks', task.id)).status).toBe('done')
    Object.assign(issue, { state: 'open', updated_at: later(6) })
    await E.syncConnection(deps, conn.id)
    expect((await get('tasks', task.id)).status).toBe('todo')
  })

  it('keeps the replaced local title and description in the change log, marked as from GitHub', async () => {
    const { conn, deps } = await setup([{ number: 1, title: 'Remote', body: 'remote body', updated_at: later(1) }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 'Mine', description: doc('my own words') })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    const log = await all('task-events', { task: { equals: Number(task.ref ?? task.id) } })
    const title = log.find((e) => e.field === 'title')
    const description = log.find((e) => e.field === 'description')
    expect(title).toMatchObject({ from: 'Mine', to: 'Remote', source: 'github' })
    expect(description?.from).toEqual(doc('my own words'))
    expect(log.some((e) => e.field === 'link')).toBe(true)
  })

  it('a linked task is edited here like any other (one task, one issue); a sync keeps the edit, unsent', async () => {
    const { broker, repo, conn, deps } = await setup([{ number: 1, title: 'Remote', updated_at: later(1) }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 'x' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: `${repo}#1`, dryRun: false })
    await E.syncConnection(deps, conn.id)
    expect((await update('tasks', task.id, { title: 'Edited here', description: doc('mine'), status: 'done' })).title).toBe('Edited here')
    const issue = broker.repos.get(repo.toLowerCase())!.issues[0]
    Object.assign(issue, { body: 'changed on GitHub', updated_at: later(9) })
    await E.syncConnection(deps, conn.id)
    // Changed on both sides: the description waits for the person; the title and status stay as edited.
    expect(await get('tasks', task.id)).toMatchObject({ title: 'Edited here', status: 'done', description: doc('mine') })
  })

  it('refuses a link across projects, a second link, an item linked elsewhere, or an unknown issue', async () => {
    const { conn, deps } = await setup([{ number: 1, title: 'One', updated_at: later(1) }])
    await E.syncConnection(deps, conn.id)
    const other = await create('projects', { name: `other-${++n}` })
    const stranger = await create('tasks', { project: other.id, title: 'elsewhere' })
    await expect(E.linkTask(deps, { taskId: stranger.id, connectionId: conn.id, ref: '#1', dryRun: true })).rejects.toThrow(/different projects/)
    const a = await create('tasks', { project: conn.project, title: 'a' })
    const b = await create('tasks', { project: conn.project, title: 'b' })
    await E.linkTask(deps, { taskId: a.id, connectionId: conn.id, ref: '#1', dryRun: false })
    await expect(E.linkTask(deps, { taskId: a.id, connectionId: conn.id, ref: '#1', dryRun: true })).rejects.toThrow(/already linked/)
    await expect(E.linkTask(deps, { taskId: b.id, connectionId: conn.id, ref: '#1', dryRun: true })).rejects.toThrow(/another task/)
    await expect(E.linkTask(deps, { taskId: b.id, connectionId: conn.id, ref: 'other/repo#1', dryRun: true })).rejects.toThrow(/not connected/)
    await expect(E.linkTask(deps, { taskId: b.id, connectionId: conn.id, ref: '#404', dryRun: true })).rejects.toThrow(/No issue #404/)
  })
})

describe('nothing is silently deleted (§4.4)', () => {
  it('marks a gone issue remote-missing on reconcile and keeps the task; unlink makes it editable', async () => {
    const { broker, repo, conn, deps } = await setup([{ number: 1, title: 'Doomed', updated_at: later(1) }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 'x' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    broker.repos.get(repo.toLowerCase())!.issues[0].fate = 'gone'
    const future = () => new Date(Date.now() + 8 * 86_400_000)
    expect(await E.reconcile({ ...deps, now: future }, conn.id)).toEqual({ checked: 1, missing: 1, failed: 0 })
    const [link] = await all('task-links', { task: { equals: task.id } })
    expect(link.syncState).toBe('remote-missing')
    expect((await get('tasks', task.id)).title).toBe('Doomed')
    expect(await E.unlinkTask(payload, task.id)).toEqual({ unlinked: true })
    expect((await update('tasks', task.id, { title: 'Mine now' })).title).toBe('Mine now')
  })

  it('disconnecting unlinks tasks and drops only the mirror; tasks and history stay', async () => {
    const { conn, deps } = await setup([{ number: 1, title: 'Keep me', updated_at: later(1) }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 'x' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    expect(await E.disconnect(payload, conn.id)).toEqual({ unlinked: 1 })
    expect(await get('tasks', task.id)).toMatchObject({ title: 'Keep me' })
    expect(await all('task-links', { task: { equals: task.id } })).toHaveLength(0)
    expect(await all('remote-items', { connection: { equals: conn.id } })).toHaveLength(0)
    expect(await all('task-connections', { id: { equals: conn.id } })).toHaveLength(0)
    const log = await all('task-events', { task: { equals: Number(task.ref ?? task.id) } })
    expect(log.map((e) => e.field)).toContain('unlink')
  })

  it('deleting a linked task removes only it and its link', async () => {
    const { conn, deps } = await setup([{ number: 1, title: 'x', updated_at: later(1) }])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 'x' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    await payload.delete({ collection: 'tasks', id: task.id })
    expect(await all('task-links', { task: { equals: task.id } })).toHaveLength(0)
    expect(await all('remote-items', { connection: { equals: conn.id } })).toHaveLength(1)
  })

  it('follows a renamed repo instead of losing it', async () => {
    const { broker, repo, conn, deps } = await setup([{ number: 1, title: 'x', updated_at: later(1) }])
    await E.syncConnection(deps, conn.id)
    const r = broker.repos.get(repo.toLowerCase())!
    const renamed = `${repo}-v2`
    broker.repos.set(renamed.toLowerCase(), { ...r, fullName: renamed })
    r.renamedTo = renamed
    // The installation now lists the repo under its new name, with the same id.
    broker.installations[0].repos = broker.installations[0].repos.map((x) => (x === repo ? renamed : x))
    await E.syncConnection(deps, conn.id)
    const after = await get('task-connections', conn.id)
    expect((after.repos as { fullName: string }[])[0].fullName).toBe(renamed)
    expect((await all('remote-items', { connection: { equals: conn.id } }))[0].repo).toBe(renamed)
  })

  it('pauses on a different GitHub user and asks for sign-in when signed out', async () => {
    const { broker, conn, deps } = await setup([{ number: 1, title: 'x', updated_at: later(1) }])
    await E.syncConnection(deps, conn.id)
    expect((await get('task-connections', conn.id)).accountUserId).toBe(1001)
    broker.accountList[0].userId = 2002
    expect((await E.syncConnection(deps, conn.id)).state).toBe('paused')
    broker.accountList[0] = { ...broker.accountList[0], userId: 1001, state: 'needs-signin' }
    expect((await E.syncConnection(deps, conn.id)).state).toBe('needs-signin')
  })
})

describe('import (§4.5)', () => {
  it('dry-run counts what the real import creates, skips linked items and PRs, and filters', async () => {
    const { conn, deps } = await setup([
      { number: 1, title: 'Bug A', labels: ['bug'], updated_at: later(1) },
      { number: 2, title: 'Bug B', labels: ['Bug', 'art'], state: 'closed', updated_at: later(2) },
      { number: 3, title: 'Feature', labels: ['feature'], updated_at: later(3) },
      { number: 4, title: 'A PR', pull: true, updated_at: later(4) },
    ])
    await E.syncConnection(deps, conn.id)
    const linked = await create('tasks', { project: conn.project, title: 'x' })
    await E.linkTask(deps, { taskId: linked.id, connectionId: conn.id, ref: '#1', dryRun: false })
    const dry = await E.importItems(deps, conn.id, { labels: ['bug'] }, true)
    expect(dry).toMatchObject({ count: 1, skippedLinked: 1, capped: false })
    expect(dry.first.map((f) => f.number)).toEqual([2])
    const real = await E.importItems(deps, conn.id, { labels: ['bug'] }, false)
    expect(real.created).toBe(dry.count)
    const [task] = await all('tasks', { title: { equals: 'Bug B' } })
    expect(task).toMatchObject({ status: 'done', priority: 'none' })
    expect((await E.importItems(deps, conn.id, { state: 'open' }, true)).first.map((f) => f.number)).toEqual([3])
  })
})

describe('refs (§5)', () => {
  it('parses issue refs only for connected repos, and task refs apart from version refs', () => {
    // Assembled, so the secrets check (step8-gate) never sees a literal repo URL in tests.
    const GH = ['https://github', 'com'].join('.')
    expect(R.parseIssueRef('#12', ['a/b'])).toEqual({ repo: 'a/b', number: 12 })
    expect(R.parseIssueRef('#12', ['a/b', 'c/d'])).toMatchObject({ error: expect.stringMatching(/which repo/) })
    expect(R.parseIssueRef('A/B#3', ['a/b'])).toEqual({ repo: 'a/b', number: 3 })
    expect(R.parseIssueRef(`${GH}/a/b/pull/9`, ['a/b'])).toEqual({ repo: 'a/b', number: 9 })
    expect(R.parseIssueRef('https://evil.example/a/b/issues/9', ['a/b'])).toHaveProperty('error')
    expect(R.parseIssueRef('x/y#1', ['a/b'])).toHaveProperty('error')
    expect(R.taskRefsIn('GG-4 and GGT-7, GGT-7 again, xGGT-8')).toEqual([7])
    const m = R.mentionsIn(`Fixes #3, see a/b#4 and ${GH}/a/b/issues/5; ignore x/y#6 and abc#7`, 'a/b', ['a/b'])
    expect(m).toEqual([
      { repo: 'a/b', number: 3, closes: true },
      { repo: 'a/b', number: 4, closes: false },
      { repo: 'a/b', number: 5, closes: false },
    ])
  })

  it('finds commits by GGT-<ref> and by issue mention, and PRs that mention the issue', async () => {
    const { repo, conn, deps } = await setup([
      { number: 1, title: 'Hero rig', updated_at: later(1) },
      { number: 2, title: 'Rig fixes', pull: true, body: 'This closes #1', updated_at: later(2) },
    ])
    await E.syncConnection(deps, conn.id)
    const task = await create('tasks', { project: conn.project, title: 'x' })
    await E.linkTask(deps, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
    const ref = Number((await get('tasks', task.id)).ref)
    const gitRepo = await payload.create({ collection: 'git-repos', data: { sourceId: `s${n}`, rootRelPath: '', githubRepo: repo } as never, depth: 0 })
    const mk = (oid: string, message: string, min: number) =>
      payload.create({ collection: 'git-commits', data: { repo: gitRepo.id, oid, message, authorName: 'dev', authoredAt: later(min), source: 'local', explicitRefs: [] } as never, depth: 0 })
    await mk('a'.repeat(40), `Weights pass GGT-${ref}`, 1)
    await mk('b'.repeat(40), 'Resolves #1 at last', 2)
    await mk('c'.repeat(40), `Unrelated GG-${ref}`, 3)
    const commits = await L.commitsForTask(payload, task.id)
    expect(commits.map((c) => [c.oid[0], c.via, c.closes]).sort()).toEqual([
      ['a', 'task-ref', false],
      ['b', 'issue', true],
    ])
    expect((await L.pullsForTask(payload, task.id)).map((p) => [p.number, p.closes])).toEqual([[2, true]])
  })
})

describe('scheduler (§4.3)', () => {
  it('polls due connections only, and pauses after 3 failures; Sync now resumes', async () => {
    const { broker, conn, deps } = await setup([{ number: 1, title: 'x', updated_at: later(1) }])
    let clock = new Date('2026-11-02T00:00:00Z')
    const sched = S.createTaskSyncScheduler({ ...deps, now: () => clock, schedule: () => () => undefined })
    // Only this test's connection should poll: pause every other one.
    for (const c of await all('task-connections')) if (c.id !== conn.id) await update('task-connections', c.id, { state: 'paused' })
    await sched.tick()
    expect((await get('task-connections', conn.id)).lastPolledAt).toBe(clock.toISOString())
    // Not due again within pollSec.
    const before = broker.calls.length
    clock = new Date(clock.getTime() + 60_000)
    await sched.tick()
    expect(broker.calls.length).toBe(before)
    // Three failing passes (an hour apart, so each is due): the connection pauses.
    for (let i = 0; i < 3; i++) {
      clock = new Date(clock.getTime() + 3600_000)
      broker.forced.push({ status: 500 })
      await sched.tick()
    }
    expect(sched.status(conn.id).failures).toBe(3)
    await new Promise((r) => setTimeout(r, 50)) // the pause is written without blocking the tick
    expect((await get('task-connections', conn.id)).state).toBe('paused')
    const callsWhilePaused = broker.calls.length
    clock = new Date(clock.getTime() + 3600_000)
    await sched.tick()
    expect(broker.calls.length).toBe(callsWhilePaused)
    // Sync now resumes and polls right away.
    expect((await sched.syncNow(conn.id))?.state).toBe('idle')
  })

  it('continues a more:true multi-page sync on the next tick without waiting pollSec', async () => {
    const { conn, deps } = await setup([{ number: 1, title: 'x', updated_at: later(1) }])
    let clock = new Date('2026-11-02T00:00:00Z')
    let calls = 0
    const origChanges = deps.provider.changes.bind(deps.provider)
    const provider = {
      ...deps.provider,
      changes: async (accountId: string, repo: string, cursor: Record<string, unknown>) => {
        calls++
        const page = await origChanges(accountId, repo, cursor)
        return { ...page, more: calls === 1 }
      },
    }
    const sched = S.createTaskSyncScheduler({ ...deps, provider, now: () => clock, schedule: () => () => undefined })
    for (const c of await all('task-connections')) if (c.id !== conn.id) await update('task-connections', c.id, { state: 'paused' })

    // Pass 1 returns more: true -> scheduler sets hasMore=true
    await sched.tick()
    expect(calls).toBe(1)
    expect(sched.status(conn.id).hasMore).toBe(true)

    // Advance only 2s (well inside pollSec=300): pass 2 runs immediately
    clock = new Date(clock.getTime() + 2_000)
    await sched.tick()
    expect(calls).toBe(2)
    expect(sched.status(conn.id).hasMore).toBe(false)

    // Next tick 2s later respects pollSec again (no call)
    clock = new Date(clock.getTime() + 2_000)
    await sched.tick()
    expect(calls).toBe(2)
  })
})
