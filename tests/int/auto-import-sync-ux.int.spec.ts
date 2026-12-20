/**
 * Verifies automatic issue import (`autoImport: 'open' | 'all' | 'off'`), login auto-mapping during
 * connection creation, project-folder `.git` repository suggestions, and extended shell sync summary
 * counts (`importable`, `connectionAttention`) while preserving backward-compatible defaults.
 */
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-auto-import-sync-')
let payload: Payload
let H: typeof import('@/tasks/httpSync')
let E: typeof import('@/tasks/sync/engine')
let P: typeof import('@/tasks/providers/github')
let RT: typeof import('@/tasks/sync/runtime')
let SUM: typeof import('@/app/(frontend)/runtime/tasks/sync-summary/summary')
let EV: typeof import('@/runtime/events')

beforeAll(async () => {
  payload = await boot()
  H = await import('@/tasks/httpSync')
  E = await import('@/tasks/sync/engine')
  P = await import('@/tasks/providers/github')
  RT = await import('@/tasks/sync/runtime')
  SUM = await import('@/app/(frontend)/runtime/tasks/sync-summary/summary')
  EV = await import('@/runtime/events')
})
afterEach(() => RT.setTaskSyncRuntime(undefined))
afterAll(async () => {
  await payload?.destroy?.()
})

let n = 0
const base = 'http://127.0.0.1:3000'
const ACC = 'github-app:default'
const later = (min: number) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString().replace('.000', '')
const send = (method: string, path: string, body?: unknown) =>
  new Request(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: base },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
const getReq = (path: string) => new Request(`${base}${path}`, { headers: { 'sec-fetch-site': 'same-origin' } })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const out = async (r: Response) => ({ status: r.status, json: (await r.json()) as Record<string, any> })
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Record<string, unknown> & { id: number }

describe('auto-import, login auto-map & suggested repos', () => {
  it('auto-imports open issues on connect & future syncs, skips closed and PRs, and maps login when opted in', async () => {
    const broker = new FakeGithubBroker()
    const repo = `studio-${++n}/game`
    broker.addRepo(repo, 900 + n, [
      { number: 1, title: 'Open bug', state: 'open', assignees: ['octocat'], updated_at: later(1) },
      { number: 2, title: 'Closed bug', state: 'closed', updated_at: later(2) },
      { number: 3, title: 'Feature PR', pull: true, state: 'open', updated_at: later(3) },
    ])
    const provider = P.createGithubProvider({ broker })
    RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })

    const project = await create('projects', { name: `auto-open-${n}` })
    await create('profiles', { name: `Producer-${n}` })

    const seenEvents: number[] = []
    const off = EV.subscribeRuntimeEvents((e) => {
      if (e.name === 'taskSync') seenEvents.push(Number(e.data.projectId))
    })
    try {
      const made = await out(
        await H.handleCreateConnection(
          payload,
          send('POST', '/runtime/task-connections', {
            project: project.id,
            accountId: ACC,
            repos: [{ fullName: repo, repoId: 900 + n }],
            autoImport: 'open',
            autoMapLogin: true,
          }),
        ),
      )
      expect(made.status).toBe(201)
      expect(made.json.connection.autoImport).toBe('open')
      expect(made.json.connection.loginMap).toHaveLength(1)
      expect(made.json.connection.loginMap[0].login).toBe('tester')
      expect(made.json.sync.items).toBe(3)
      expect(made.json.sync.tasksImported).toBe(1)

      const tasksAfterConnect = await payload.find({ collection: 'tasks', where: { project: { equals: project.id } }, limit: 50, depth: 0 })
      expect(tasksAfterConnect.docs.map((t) => t.title)).toEqual(['Open bug'])

      // A brand-new open issue lands on GitHub -> next sync imports it automatically and emits taskSync
      broker.repos.get(repo.toLowerCase())!.issues.push({
        number: 4,
        title: 'Fresh open issue',
        state: 'open',
        updated_at: later(10),
      })
      const synced = await E.syncConnection(
        { payload, provider, accounts: () => broker.accounts(), now: () => new Date(later(11)) },
        made.json.connection.id,
      )
      expect(synced.tasksImported).toBe(1)

      const tasksAfterPoll = await payload.find({ collection: 'tasks', where: { project: { equals: project.id } }, limit: 50, depth: 0, sort: 'id' })
      expect(tasksAfterPoll.docs.map((t) => t.title)).toEqual(['Open bug', 'Fresh open issue'])
      expect(seenEvents).toContain(project.id)
    } finally {
      off()
    }
  })

  it('defaults POST to autoImport=off and empty loginMap, then imports mirrored issues immediately when patched to autoImport=all', async () => {
    const broker = new FakeGithubBroker()
    const repo = `studio-${++n}/manual`
    broker.addRepo(repo, 900 + n, [
      { number: 1, title: 'Open one', state: 'open', updated_at: later(1) },
      { number: 2, title: 'Closed one', state: 'closed', updated_at: later(2) },
    ])
    const provider = P.createGithubProvider({ broker })
    RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })

    const project = await create('projects', { name: `manual-${n}` })
    const made = await out(
      await H.handleCreateConnection(
        payload,
        send('POST', '/runtime/task-connections', {
          project: project.id,
          accountId: ACC,
          repos: [{ fullName: repo, repoId: 900 + n }],
        }),
      ),
    )
    expect(made.status).toBe(201)
    expect(made.json.connection.autoImport).toBe('off')
    expect(made.json.connection.loginMap).toEqual([])
    expect((await payload.find({ collection: 'tasks', where: { project: { equals: project.id } } })).totalDocs).toBe(0)

    const patched = await out(
      await H.handleUpdateConnection(
        payload,
        String(made.json.connection.id),
        send('PATCH', `/runtime/task-connections/${made.json.connection.id}`, { autoImport: 'all' }),
      ),
    )
    expect(patched.status).toBe(200)
    expect(patched.json.imported).toBe(2)
    expect(patched.json.connection.autoImport).toBe('all')
    expect((await payload.find({ collection: 'tasks', where: { project: { equals: project.id } } })).totalDocs).toBe(2)
  })

  it('returns suggestedRepos from attached folder git-repos and reports importable/connectionAttention in sync summary', async () => {
    const broker = new FakeGithubBroker()
    const repo = `studio-${++n}/linked`
    broker.addRepo(repo, 900 + n, [{ number: 10, title: 'Unimported open', state: 'open', updated_at: later(1) }])
    const provider = P.createGithubProvider({ broker })
    RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })

    const project = await create('projects', { name: `suggest-${n}` })
    const src = await create('folder-sources', { project: project.id, name: 'RepoFolder', mappings: { win32: 'C:\\none' }, caseSensitive: 'auto', ignore: [] })
    await create('git-repos', { sourceId: String(src.id), rootRelPath: '', originSuggestion: repo })

    const listBefore = await out(await H.handleListConnections(payload, getReq(`/runtime/task-connections?project=${project.id}`)))
    expect(listBefore.status).toBe(200)
    expect(listBefore.json.suggestedRepos).toEqual([repo])

    const made = await out(
      await H.handleCreateConnection(
        payload,
        send('POST', '/runtime/task-connections', {
          project: project.id,
          accountId: ACC,
          repos: [{ fullName: repo, repoId: 900 + n }],
          autoImport: 'off',
        }),
      ),
    )
    expect(made.status).toBe(201)

    SUM.clearSyncSummaryCache()
    const summaryWithImportable = await SUM.taskSyncSummary(payload, project.id)
    expect(summaryWithImportable).toMatchObject({ unsent: 0, conflict: 0, importable: 1 })
    expect(summaryWithImportable.connectionAttention).toBeUndefined()

    await payload.update({
      collection: 'task-connections' as never,
      id: made.json.connection.id,
      data: { state: 'needs-signin' } as never,
      depth: 0,
    })
    SUM.clearSyncSummaryCache()
    const summaryNeedsSignIn = await SUM.taskSyncSummary(payload, project.id)
    expect(summaryNeedsSignIn.connectionAttention).toBe('needs-signin')
    expect(summaryNeedsSignIn.importable).toBe(1)
  })

  it('dismisses unlinked and deleted auto-imported tasks from future auto-import while manual import clears dismissal', async () => {
    const broker = new FakeGithubBroker()
    const repo = `studio-${++n}/dismiss`
    broker.addRepo(repo, 900 + n, [
      { number: 1, title: 'Unlink me', state: 'open', updated_at: later(1) },
      { number: 2, title: 'Delete me', state: 'open', updated_at: later(2) },
      { number: 3, title: 'Closed historical', state: 'closed', updated_at: later(3) },
    ])
    const provider = P.createGithubProvider({ broker })
    let commentCalls = 0
    const origComments = provider.issueComments
    if (origComments) {
      provider.issueComments = async (...args) => {
        commentCalls++
        return origComments(...args)
      }
    }
    RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })

    const project = await create('projects', { name: `dismiss-${n}` })
    const made = await out(
      await H.handleCreateConnection(
        payload,
        send('POST', '/runtime/task-connections', {
          project: project.id,
          accountId: ACC,
          repos: [{ fullName: repo, repoId: 900 + n }],
          autoImport: 'open',
        }),
      ),
    )
    expect(made.status).toBe(201)
    expect(made.json.sync.tasksImported).toBe(2)
    // No synchronous comment-fetch storm during import/auto-import
    expect(commentCalls).toBe(0)
    // importableCounts distinguishes open vs total closed issues
    expect(made.json.connection.importable.count).toBe(1)
    expect(made.json.connection.importable.openCount).toBe(0)

    const tasks = (
      await payload.find({ collection: 'tasks', where: { project: { equals: project.id } }, limit: 10, depth: 0, sort: 'id' })
    ).docs as { id: number; title: string }[]
    const unlinkTarget = tasks.find((t) => t.title === 'Unlink me')!
    const deleteTarget = tasks.find((t) => t.title === 'Delete me')!

    await E.unlinkTask(payload, unlinkTarget.id)
    await payload.delete({ collection: 'tasks', id: deleteTarget.id })

    // Subsequent sync must NOT resurrect either task
    const resync = await E.syncConnection(
      { payload, provider, accounts: () => broker.accounts(), now: () => new Date(later(5)) },
      made.json.connection.id,
    )
    expect(resync.tasksImported).toBe(0)
    const remaining = await payload.find({ collection: 'tasks', where: { project: { equals: project.id } }, limit: 10, depth: 0 })
    expect(remaining.docs.map((t) => t.title)).toEqual(['Unlink me'])

    // Manual import brings back both issues and clears their dismissal
    const manual = await E.importItems(
      { payload, provider, accounts: () => broker.accounts() },
      made.json.connection.id,
      { state: 'open' },
      false,
    )
    expect(manual.created).toBe(2)
  })

  it('announces taskSync when a sync transitions to needs-signin', async () => {
    const broker = new FakeGithubBroker()
    const repo = `studio-${++n}/health`
    broker.addRepo(repo, 900 + n, [])
    const provider = P.createGithubProvider({ broker })
    RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })

    const project = await create('projects', { name: `health-${n}` })
    const made = await out(
      await H.handleCreateConnection(
        payload,
        send('POST', '/runtime/task-connections', {
          project: project.id,
          accountId: ACC,
          repos: [{ fullName: repo, repoId: 900 + n }],
          autoImport: 'off',
        }),
      ),
    )
    expect(made.status).toBe(201)

    const seen: number[] = []
    const off = EV.subscribeRuntimeEvents((e) => {
      if (e.name === 'taskSync') seen.push(Number(e.data.projectId))
    })
    try {
      const signedOutBroker = { accounts: async () => [] }
      const res = await E.syncConnection(
        { payload, provider, accounts: () => signedOutBroker.accounts(), now: () => new Date(later(10)) },
        made.json.connection.id,
      )
      expect(res.state).toBe('needs-signin')
      expect(seen).toContain(project.id)
    } finally {
      off()
    }
  })

  it('preserves open-only importable count consistency with taskSyncSummary', async () => {
    const broker = new FakeGithubBroker()
    const repo = `studio-${++n}/counts`
    broker.addRepo(repo, 900 + n, [
      { number: 1, title: 'Open issue', state: 'open', updated_at: later(1) },
      { number: 2, title: 'Closed issue A', state: 'closed', updated_at: later(2) },
      { number: 3, title: 'Closed issue B', state: 'closed', updated_at: later(3) },
    ])
    const provider = P.createGithubProvider({ broker })
    RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })

    const project = await create('projects', { name: `counts-${n}` })
    const made = await out(
      await H.handleCreateConnection(
        payload,
        send('POST', '/runtime/task-connections', {
          project: project.id,
          accountId: ACC,
          repos: [{ fullName: repo, repoId: 900 + n }],
          autoImport: 'off',
        }),
      ),
    )
    expect(made.json.connection.importable.count).toBe(3)
    expect(made.json.connection.importable.openCount).toBe(1)

    SUM.clearSyncSummaryCache()
    const summary = await SUM.taskSyncSummary(payload, project.id)
    expect(summary.importable).toBe(made.json.connection.importable.openCount)
  })

  it('dismisses an auto-imported task from the old project when moved to another project', async () => {
    const broker = new FakeGithubBroker()
    const repo = `studio-${++n}/move`
    broker.addRepo(repo, 900 + n, [{ number: 1, title: 'Move me', state: 'open', updated_at: later(1) }])
    const provider = P.createGithubProvider({ broker })
    RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })

    const p1 = await create('projects', { name: `move-from-${n}` })
    const p2 = await create('projects', { name: `move-to-${n}` })
    const made = await out(
      await H.handleCreateConnection(
        payload,
        send('POST', '/runtime/task-connections', {
          project: p1.id,
          accountId: ACC,
          repos: [{ fullName: repo, repoId: 900 + n }],
          autoImport: 'open',
        }),
      ),
    )
    expect(made.json.sync.tasksImported).toBe(1)
    const movedTask = (await payload.find({ collection: 'tasks', where: { project: { equals: p1.id } }, limit: 1, depth: 0 })).docs[0]!

    await payload.update({ collection: 'tasks', id: movedTask.id, data: { project: p2.id } })

    const resync = await E.syncConnection(
      { payload, provider, accounts: () => broker.accounts(), now: () => new Date(later(5)) },
      made.json.connection.id,
    )
    expect(resync.tasksImported).toBe(0)
    expect((await payload.find({ collection: 'tasks', where: { project: { equals: p1.id } }, depth: 0 })).totalDocs).toBe(0)
    expect((await payload.find({ collection: 'tasks', where: { project: { equals: p2.id } }, depth: 0 })).totalDocs).toBe(1)
  })
})
