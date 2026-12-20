/**
 * Changing a connection's repositories (owner's report, 2026-12-03: "When I change GitHub repos, the
 * Tasks do not sync"), over the routes and the fake broker. A save that adds a repo reads it at once and
 * offers its issues for import; nothing becomes a task without the person's Import. A removed repo's
 * tasks stay local, and its creates left to finish go. Each repo says when it was last read, or why
 * not. No network.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-repo-change-')
let payload: Payload
let H: typeof import('@/tasks/httpSync')
let P: typeof import('@/tasks/providers/github')
let RT: typeof import('@/tasks/sync/runtime')
beforeAll(async () => {
  payload = await boot()
  H = await import('@/tasks/httpSync')
  P = await import('@/tasks/providers/github')
  RT = await import('@/tasks/sync/runtime')
})
afterEach(() => RT.setTaskSyncRuntime(undefined))
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = Record<string, unknown> & { id: number }
const base = 'http://127.0.0.1:3000'
const ACC = 'github-app:default'
const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString().replace('.000', '')
const send = (method: string, path: string, body?: unknown) =>
  new Request(`${base}${path}`, { method, headers: { 'content-type': 'application/json', origin: base }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const out = async (r: Response) => ({ status: r.status, json: (await r.json()) as Record<string, any> })
const all = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[]

describe('changing a connection’s repositories', () => {
  const connect = async (broker: FakeGithubBroker, name: string, repos: { fullName: string; repoId: number }[]) => {
    RT.setTaskSyncRuntime({ provider: P.createGithubProvider({ broker }), accounts: () => broker.accounts() })
    const project = (await payload.create({ collection: 'projects', data: { name: `${name}-${Date.now()}` }, depth: 0 } as never)) as unknown as Doc
    const created = (await out(await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos })))).json
    return { project, id: created.connection.id as number, created }
  }
  const syncNow = async (id: number) => out(await H.handleSyncNow(payload, String(id), send('POST', `/runtime/task-connections/${id}/sync`)))
  const importDry = async (id: number, filter: Record<string, unknown> = {}) =>
    (await out(await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter, dryRun: true })))).json
  const patch = async (id: number, body: Record<string, unknown>) => out(await H.handleUpdateConnection(payload, String(id), send('PATCH', `/runtime/task-connections/${id}`, body)))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const repoOut = (json: Record<string, any>, fullName: string) => (json.connection.repos as { fullName: string; sync: Record<string, any> }[]).find((r) => r.fullName === fullName)!

  it('a save that adds a repo reads it at once and offers its issues; the old repo’s task stays local, and nothing is imported by itself', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/old-game', 701, [{ number: 1, title: 'Old bug', updated_at: at(1) }])
    broker.addRepo('studio/new-game', 702, [
      { number: 1, title: 'New bug', updated_at: at(2) },
      { number: 2, title: 'New feature', updated_at: at(3), state: 'closed' },
    ])
    const { project, id, created } = await connect(broker, 'repo-change', [{ fullName: 'studio/old-game', repoId: 701 }])
    // Connecting adds the repo: it is read at once, and its issue is offered, not imported.
    expect(created.added).toEqual(['studio/old-game'])
    expect(created.sync).toMatchObject({ state: 'idle', items: 1 })
    expect(created.connection.importable).toEqual({
      count: 1,
      openCount: 1,
      capped: false,
      byRepo: { 'studio/old-game': 1 },
      openByRepo: { 'studio/old-game': 1 },
    })
    expect(await all('tasks', { project: { equals: project.id } })).toHaveLength(0)
    await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: {}, dryRun: false }))
    const oldTask = (await all('tasks', { project: { equals: project.id } }))[0]!
    expect(oldTask.title).toBe('Old bug')
    const reads = () => broker.calls.filter((c) => c.includes('/repos/studio/new-game/issues')).length

    // The person switches the project to the other repository.
    const saved = await patch(id, { repos: [{ fullName: 'studio/new-game', repoId: 702 }] })
    expect(saved.status).toBe(200)
    // The old repository's task is unlinked and kept, with a change-log note; its mirror rows go.
    expect(saved.json.unlinked).toBe(1)
    expect(await all('task-links', { task: { equals: oldTask.id } })).toHaveLength(0)
    expect((await all('tasks', { id: { equals: oldTask.id } }))[0]!.title).toBe('Old bug')
    expect((await all('task-events', { task: { equals: oldTask.id } })).some((e) => e.field === 'unlink')).toBe(true)
    // The new repository was read by the save itself: open and closed issues alike, and the answer says so.
    expect(reads()).toBeGreaterThan(0)
    expect(saved.json.added).toEqual(['studio/new-game'])
    expect(saved.json.sync).toMatchObject({ state: 'idle', items: 2 })
    expect((await all('remote-items', { connection: { equals: id } })).map((i) => i.title).sort()).toEqual(['New bug', 'New feature'])
    expect(saved.json.connection.lastPolledAt).not.toBeNull()
    expect(repoOut(saved.json, 'studio/new-game').sync).toMatchObject({ unread: false, error: null })
    expect(repoOut(saved.json, 'studio/new-game').sync.lastSyncedAt).toEqual(expect.any(String))
    // Nothing became a task: the offer counts the issues, as the import itself would.
    expect((await all('tasks', { project: { equals: project.id } })).map((t) => t.title)).toEqual(['Old bug'])
    expect(saved.json.connection.importable).toEqual({
      count: 2,
      openCount: 1,
      capped: false,
      byRepo: { 'studio/new-game': 2 },
      openByRepo: { 'studio/new-game': 1 },
    })
    expect((await importDry(id, { repo: 'studio/new-game', state: 'all' })).count).toBe(2)

    // Once imported, the offer is gone.
    await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: { repo: 'studio/new-game', state: 'all' }, dryRun: false }))
    expect((await syncNow(id)).json.connection.importable).toEqual({
      count: 0,
      openCount: 0,
      capped: false,
      byRepo: {},
      openByRepo: {},
    })
  })

  it('a repo added clears lastPolledAt, so the timer counts from its first read, not from the old list', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/first', 721, [])
    const { id } = await connect(broker, 'repo-timer', [{ fullName: 'studio/first', repoId: 721 }])
    await syncNow(id)
    const E = await import('@/tasks/sync/engine')
    const before = (await all('task-connections', { id: { equals: id } }))[0]!
    expect(before.lastPolledAt).not.toBeNull()
    // The same list again: the last pass still covers it.
    expect((await E.setRepos(payload, id, [{ fullName: 'studio/first', repoId: 721 }])).added).toEqual([])
    expect((await all('task-connections', { id: { equals: id } }))[0]!.lastPolledAt).toBe(before.lastPolledAt)
    expect((await E.setRepos(payload, id, [{ fullName: 'studio/first', repoId: 721 }, { fullName: 'studio/second', repoId: 722 }])).added).toEqual(['studio/second'])
    expect((await all('task-connections', { id: { equals: id } }))[0]!.lastPolledAt).toBeNull()
  })

  it('each repo says when it was last read and why its last read failed; a repo not read yet says so', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/works', 711, [{ number: 1, title: 'Fine', updated_at: at(1) }])
    // studio/gone is in the list but the fake GitHub doesn't have it: its read fails.
    const { id } = await connect(broker, 'repo-fail', [{ fullName: 'studio/works', repoId: 711 }, { fullName: 'studio/gone', repoId: 712 }])
    const first = await syncNow(id)
    expect(first.json.connection.lastError).toBe('1 of 2 repos failed')
    expect(Object.keys(first.json.connection)).not.toContain('cursor')
    expect(repoOut(first.json, 'studio/gone').sync).toMatchObject({ unread: false, lastSyncedAt: null, error: { kind: 'not_found' } })
    const works = repoOut(first.json, 'studio/works').sync
    expect(works).toMatchObject({ unread: false, error: null })
    expect(works.lastSyncedAt).toEqual(expect.any(String))

    // Read again (since is inclusive, so the newest issue comes back): the ETag is kept from here.
    await new Promise((r) => setTimeout(r, 5))
    const second = await syncNow(id)
    const afterSecond = repoOut(second.json, 'studio/works').sync.lastSyncedAt as string
    expect(afterSecond > works.lastSyncedAt).toBe(true)
    const etag = () => ((all('task-connections', { id: { equals: id } }) as Promise<Doc[]>).then((d) => (d[0]!.cursor as Record<string, { etag?: string }>)['studio/works']?.etag))
    const kept = await etag()
    expect(kept).toEqual(expect.any(String))
    // Nothing changed on GitHub: a real 304. The read still counts, its time moves on, and the ETag stays.
    const statuses: number[] = []
    const request = broker.request.bind(broker)
    broker.request = async (r) => {
      const res = await request(r)
      if (r.path.startsWith('/repos/studio/works/issues')) statuses.push(res.status)
      return res
    }
    await new Promise((r) => setTimeout(r, 5))
    const third = await syncNow(id)
    expect(statuses).toEqual([304])
    expect(repoOut(third.json, 'studio/works').sync.lastSyncedAt > afterSecond).toBe(true)
    expect(await etag()).toBe(kept)

    // A repo added while GameGrid can't read GitHub stays unread, and says so.
    RT.setTaskSyncRuntime(undefined)
    const saved = await patch(id, { repos: [{ fullName: 'studio/works', repoId: 711 }, { fullName: 'studio/gone', repoId: 712 }, { fullName: 'studio/later', repoId: 713 }] })
    expect(saved.json.sync).toBeNull()
    expect(repoOut(saved.json, 'studio/later').sync).toEqual({ unread: true, lastSyncedAt: null, error: null })
  })

  it('a save that adds a repo while the scheduler runs reads it through the same queue as Sync now', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/one', 751, [])
    broker.addRepo('studio/two', 752, [{ number: 1, title: 'Queued', updated_at: at(1) }])
    const { id } = await connect(broker, 'repo-sched', [{ fullName: 'studio/one', repoId: 751 }])
    const S = await import('@/tasks/sync/scheduler')
    const provider = P.createGithubProvider({ broker })
    const scheduler = S.createTaskSyncScheduler({ payload, provider, accounts: () => broker.accounts(), schedule: () => () => undefined })
    const syncNow = scheduler.syncNow.bind(scheduler)
    let queued = 0
    scheduler.syncNow = (cid: number) => (queued++, syncNow(cid))
    RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts(), scheduler })
    const saved = await patch(id, { repos: [{ fullName: 'studio/one', repoId: 751 }, { fullName: 'studio/two', repoId: 752 }] })
    expect(saved.status).toBe(200)
    expect(queued).toBe(1)
    expect(saved.json.sync).toMatchObject({ state: 'idle' })
    expect(repoOut(saved.json, 'studio/two').sync).toMatchObject({ unread: false, error: null })
    expect(saved.json.connection.importable).toEqual({
      count: 1,
      openCount: 1,
      capped: false,
      byRepo: { 'studio/two': 1 },
      openByRepo: { 'studio/two': 1 },
    })
  })

  it('a save that adds a repo GitHub doesn’t have still saves, and that repo’s line says why it wasn’t read', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/here', 761, [])
    const { id } = await connect(broker, 'repo-missing', [{ fullName: 'studio/here', repoId: 761 }])
    const saved = await patch(id, { repos: [{ fullName: 'studio/here', repoId: 761 }, { fullName: 'studio/not-there', repoId: 762 }] })
    expect(saved.status).toBe(200)
    expect(saved.json.added).toEqual(['studio/not-there'])
    expect((await all('task-connections', { id: { equals: id } }))[0]!.repos).toEqual(expect.arrayContaining([expect.objectContaining({ fullName: 'studio/not-there' })]))
    expect(repoOut(saved.json, 'studio/not-there').sync).toMatchObject({ unread: false, lastSyncedAt: null, error: { kind: 'not_found' } })
  })

  it('a create marker committed after the connection was read, before the repo change wrote, is kept', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/stay', 741, [])
    const { project, id } = await connect(broker, 'repo-gap', [{ fullName: 'studio/stay', repoId: 741 }])
    const task = (await payload.create({ collection: 'tasks', data: { project: project.id, title: 'Local' }, depth: 0 } as never)) as unknown as Doc
    const marker = { task: task.id, repo: 'studio/stay', at: at(3) }
    const E = await import('@/tasks/sync/engine')
    // A Create commits its marker in the gap: after setRepos read the connection, before its transaction began.
    const db = payload.db as unknown as { beginTransaction: (...a: unknown[]) => Promise<unknown> }
    const begin = db.beginTransaction
    db.beginTransaction = async (...a: unknown[]) => {
      db.beginTransaction = begin
      await payload.update({ collection: 'task-connections', id, data: { pendingCreates: [marker] }, depth: 0, overrideAccess: true } as never)
      return begin.apply(payload.db, a)
    }
    try {
      await E.setRepos(payload, id, [{ fullName: 'studio/stay', repoId: 741 }, { fullName: 'studio/more', repoId: 742 }])
    } finally {
      db.beginTransaction = begin
    }
    expect((await all('task-connections', { id: { equals: id } }))[0]!.pendingCreates).toEqual([marker])
  })

  it('a removed repo’s creates left to finish are dropped, so no pass asks GitHub for them again', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/keep', 731, [])
    broker.addRepo('studio/drop', 732, [{ number: 9, title: 'Made from a task', updated_at: at(1) }])
    const { project, id } = await connect(broker, 'repo-markers', [{ fullName: 'studio/keep', repoId: 731 }, { fullName: 'studio/drop', repoId: 732 }])
    const task = (await payload.create({ collection: 'tasks', data: { project: project.id, title: 'Local' }, depth: 0 } as never)) as unknown as Doc
    const markers = [
      { task: task.id, repo: 'studio/keep', at: at(2), number: 4 },
      { task: task.id, repo: 'studio/drop', at: at(2), number: 9 },
      { task: task.id, repo: 'Studio/Drop', at: at(2) },
    ]
    await payload.update({ collection: 'task-connections', id, data: { pendingCreates: markers }, depth: 0, overrideAccess: true } as never)
    await patch(id, { repos: [{ fullName: 'studio/keep', repoId: 731 }] })
    expect((await all('task-connections', { id: { equals: id } }))[0]!.pendingCreates).toEqual([markers[0]])
    broker.calls.length = 0
    await syncNow(id)
    expect(broker.calls.some((c) => c.includes('/repos/studio/drop/'))).toBe(false)
  })

  it('the offer’s count is what the import would bring in: issues only, not linked, open and closed, per repo', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/a', 741, [
      { number: 1, title: 'Open', updated_at: at(1) },
      { number: 2, title: 'Closed', updated_at: at(2), state: 'closed' },
      { number: 3, title: 'Linked', updated_at: at(3), labels: ['pick'] },
      { number: 4, title: 'A pull request', updated_at: at(4), pull: true },
    ])
    broker.addRepo('studio/b', 742, [{ number: 1, title: 'Other', updated_at: at(5) }])
    const { id } = await connect(broker, 'repo-count', [{ fullName: 'studio/a', repoId: 741 }, { fullName: 'studio/b', repoId: 742 }])
    await syncNow(id)
    await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: { labels: ['pick'] }, dryRun: false }))
    const conn = (await syncNow(id)).json.connection
    expect(conn.importable).toEqual({
      count: 3,
      openCount: 2,
      capped: false,
      byRepo: { 'studio/a': 2, 'studio/b': 1 },
      openByRepo: { 'studio/a': 1, 'studio/b': 1 },
    })
    expect((await importDry(id)).count).toBe(conn.importable.count)
    for (const [repo, n] of Object.entries(conn.importable.byRepo)) expect((await importDry(id, { repo, state: 'all' })).count).toBe(n)
  })
})
