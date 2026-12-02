/**
 * GitHub's milestones read into a project (docs/integrations/github-hybrid-tasks.md, 1a): one test per rule.
 * Against the fake GitHub. No network.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FakeGithubBroker, type MockRepo } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-milestones-')
let payload: Payload
let M: typeof import('@/tasks/sync/milestones')
let E: typeof import('@/tasks/sync/engine')
let W: typeof import('@/tasks/sync/writes')
let P: typeof import('@/tasks/providers/github')
let GW: typeof import('@/tasks/providers/githubWriter')
beforeAll(async () => {
  payload = await boot()
  M = await import('@/tasks/sync/milestones')
  E = await import('@/tasks/sync/engine')
  W = await import('@/tasks/sync/writes')
  P = await import('@/tasks/providers/github')
  GW = await import('@/tasks/providers/githubWriter')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
type Remote = NonNullable<MockRepo['milestones']>[number]
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0, overrideAccess: true } as never)) as unknown as Doc
const find = async (collection: string, where: Record<string, unknown>) => (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id', overrideAccess: true } as never)).docs as unknown as Doc[]
const update = (collection: string, id: number, data: Record<string, unknown>) => payload.update({ collection, id, data, depth: 0, overrideAccess: true } as never)
let n = 0

async function world(lists: Remote[][]) {
  const k = ++n
  const broker = new FakeGithubBroker()
  const repos = lists.map((milestones, i) => {
    const repo = broker.addRepo(`fake-org/ms${k}-${i}`, 9700 + k * 10 + i, [{ number: 1, title: 'Walk', labels: [], assignees: [], updated_at: '2026-12-02T10:00:00Z' }])
    repo.milestones = milestones
    return repo
  })
  const writer = new FakeGithubWriter(broker)
  for (const r of repos) writer.granted.add(r.id)
  const project = await create('projects', { name: `milestones-${k}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', mode: 'two-way', repos: repos.map((r) => ({ fullName: r.fullName, repoId: r.id })) })
  const deps = { payload, provider: P.createGithubProvider({ broker }), writer: GW.createGithubTaskWriter(writer), accounts: () => broker.accounts() }
  const read = () => M.syncMilestones(deps, conn.id, true)
  const mine = () => find('milestones', { project: { equals: project.id } })
  const view = () => M.projectMilestonesView(payload, project.id)
  return { broker, repos, writer, project, conn, deps, read, mine, view }
}
const alpha = (over: Partial<Remote> = {}): Remote => ({ number: 4, title: 'Alpha', ...over })

describe('reading', () => {
  it('title, description, due date, state and counts come in, behind the seam, and nothing is sent', async () => {
    const w = await world([[alpha({ description: 'First\nplayable', due_on: '2026-12-24T08:00:00Z', open_issues: 3, closed_issues: 2 }), alpha({ number: 5, title: 'Beta', state: 'closed' })]])
    await w.read()
    expect(await w.mine()).toMatchObject([
      { title: 'Alpha', description: 'First\nplayable', dueOn: '2026-12-24', state: 'open' },
      { title: 'Beta', state: 'closed' },
    ])
    const v = await w.view()
    const [a] = await w.mine()
    expect(v.connection).toEqual({ id: w.conn.id, repos: [w.repos[0]!.fullName] })
    expect(v.milestones[a!.id]).toMatchObject({ source: { repo: w.repos[0]!.fullName, number: 4, counts: { open: 3, closed: 2 } }, repos: [w.repos[0]!.fullName], gone: false, clashes: [], fields: {} })
    expect(w.writer.requests).toEqual([])
    await w.read()
    expect(await w.mine()).toHaveLength(2)
  })

  it('a pass reads them at most every 15 minutes, Sync now at once; a list that fails changes nothing', async () => {
    const w = await world([[alpha()]])
    let asked = 0
    const inner = w.broker.request.bind(w.broker)
    w.broker.request = async (r) => {
      if (/\/milestones\?/.test(r.path)) asked++
      return inner(r)
    }
    await E.syncConnection(w.deps, w.conn.id)
    await E.syncConnection(w.deps, w.conn.id)
    expect(asked).toBe(1)
    await E.syncConnection(w.deps, w.conn.id, { forceFields: true })
    expect(asked).toBe(2)
    w.repos[0]!.milestones = []
    w.broker.forced.push({ throw: 'network' })
    await w.read()
    expect((await w.view()).milestones[(await w.mine())[0]!.id]!.gone).toBe(false)
  })

  it('a project with no connection says so; another project’s milestones are never touched', async () => {
    const other = await create('projects', { name: `other-${Date.now()}` })
    await create('milestones', { project: other.id, title: 'Alpha', dueOn: '2027-01-01' })
    const w = await world([[alpha({ due_on: '2026-12-24T00:00:00Z' })]])
    await w.read()
    expect(await M.projectMilestonesView(payload, other.id)).toEqual({ connection: null, milestones: {} })
    expect(await find('milestones', { project: { equals: other.id } })).toMatchObject([{ title: 'Alpha', dueOn: '2027-01-01' }])
  })
})

describe('matching', () => {
  it('the first time by title without case, never a second one; then by its number through a rename', async () => {
    const w = await world([[alpha()]])
    const local = await create('milestones', { project: w.project.id, title: 'ALPHA' })
    await w.read()
    expect(await w.mine()).toMatchObject([{ id: local.id, title: 'Alpha' }])
    w.repos[0]!.milestones = [alpha({ title: 'Vertical slice' })]
    await w.read()
    expect(await w.mine()).toMatchObject([{ id: local.id, title: 'Vertical slice' }])
  })

  it('the same title and another due date is a choice, asked once, never overwritten', async () => {
    const w = await world([[alpha({ due_on: '2026-12-24T08:00:00Z' })]])
    const local = await create('milestones', { project: w.project.id, title: 'Alpha', dueOn: '2027-01-15' })
    await w.read()
    await w.read()
    expect(await w.mine()).toMatchObject([{ id: local.id, dueOn: '2027-01-15' }])
    expect((await w.view()).milestones[local.id]!.fields).toEqual({ dueOn: { state: 'conflict', local: '2027-01-15', remote: '2026-12-24' } })
    expect(await M.resolveMilestone(payload, local.id, 'dueOn', 'mine')).toEqual({ ok: true })
    await w.read()
    expect((await w.view()).milestones[local.id]!.fields).toMatchObject({ dueOn: { state: 'local' } })
    expect(await M.resolveMilestone(payload, local.id, 'dueOn', 'theirs')).toEqual({ ok: true })
    await w.read()
    expect(await w.mine()).toMatchObject([{ dueOn: '2026-12-24' }])
    expect((await w.view()).milestones[local.id]!.fields).toEqual({})
  })

  it('a rename there onto another milestone’s title is a conflict, not a merge; two of one title are told', async () => {
    const w = await world([[alpha(), alpha({ number: 5, title: 'Beta' })]])
    await w.read()
    const [a, b] = await w.mine()
    w.repos[0]!.milestones = [alpha({ title: 'Beta' }), alpha({ number: 5, title: 'Beta' })]
    await w.read()
    expect(await w.mine()).toMatchObject([{ id: a!.id, title: 'Alpha' }, { id: b!.id, title: 'Beta' }])
    expect((await w.view()).milestones[a!.id]!.fields.title).toMatchObject({ state: 'conflict', remote: 'Beta' })
    expect(await M.resolveMilestone(payload, a!.id, 'title', 'theirs')).toEqual({ ok: false, why: 'title-taken' })
    w.repos[0]!.milestones = [alpha(), alpha({ number: 5, title: 'Beta' }), alpha({ number: 6, title: 'beta' })]
    await w.read()
    expect(await w.mine()).toHaveLength(2)
    expect((await w.view()).milestones[b!.id]!.clashes).toEqual([`${w.repos[0]!.fullName} #6`])
    w.repos[0]!.milestones = [alpha(), alpha({ number: 5, title: 'Beta' }), alpha({ number: 6, title: 'Gamma' })]
    await w.read()
    expect((await w.mine()).map((m) => m.title)).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect((await w.view()).milestones[b!.id]!.clashes).toEqual([])
  })
})

describe('changes on both sides', () => {
  it('an edit here stays in GameGrid; one there comes in; on both, the person chooses', async () => {
    const w = await world([[alpha({ description: 'one', due_on: '2026-12-24T08:00:00Z' })]])
    await w.read()
    const id = (await w.mine())[0]!.id
    await update('milestones', id, { description: 'mine' })
    w.repos[0]!.milestones = [alpha({ description: 'one', due_on: '2026-12-31T08:00:00Z' })]
    await w.read()
    expect(await w.mine()).toMatchObject([{ description: 'mine', dueOn: '2026-12-31' }])
    expect((await w.view()).milestones[id]!.fields).toEqual({ description: { state: 'local', local: 'mine', remote: 'one' } })
    w.repos[0]!.milestones = [alpha({ description: 'theirs', due_on: '2026-12-31T08:00:00Z' })]
    await w.read()
    expect((await w.view()).milestones[id]!.fields.description).toEqual({ state: 'conflict', local: 'mine', remote: 'theirs' })
    expect(await w.mine()).toMatchObject([{ description: 'mine' }])
    await M.resolveMilestone(payload, id, 'description', 'theirs')
    expect(await w.mine()).toMatchObject([{ description: 'theirs' }])
    expect(w.writer.requests).toEqual([])
  })

  it('a request cannot set the entries itself', async () => {
    const w = await world([[alpha()]])
    await w.read()
    const m = (await w.mine())[0]!
    await payload.update({ collection: 'milestones', id: m.id, data: { remote: [] } as never, depth: 0, overrideAccess: false } as never)
    expect((await w.mine())[0]!.remote).toEqual(m.remote)
  })
})

describe('closed, deleted, removed', () => {
  it('closed shows as closed and tasks keep it; deleted keeps the milestone and its tasks, marked', async () => {
    const w = await world([[alpha()]])
    await w.read()
    const id = (await w.mine())[0]!.id
    const task = await create('tasks', { project: w.project.id, title: 'T', milestone: id })
    w.repos[0]!.milestones = [alpha({ state: 'closed' })]
    await w.read()
    expect(await w.mine()).toMatchObject([{ state: 'closed' }])
    w.repos[0]!.milestones = []
    await w.read()
    expect(await w.mine()).toHaveLength(1)
    expect((await find('tasks', { id: { equals: task.id } }))[0]!.milestone).toBe(id)
    expect((await w.view()).milestones[id]).toMatchObject({ source: null, gone: true, repos: [] })
    w.repos[0]!.milestones = [alpha()]
    await w.read()
    expect((await w.view()).milestones[id]).toMatchObject({ source: { number: 4 }, gone: false })
  })

  it('absent from a list that was not read whole counts for nothing', async () => {
    const w = await world([[alpha(), alpha({ number: 5, title: 'Beta' })]])
    await w.read()
    const [a] = await w.mine()
    w.deps.provider.milestoneList = async () => ({ items: [], complete: false })
    await w.read()
    expect((await w.view()).milestones[a!.id]!.gone).toBe(false)
  })

  it('a repository removed, or a disconnect, drops the entries and nothing else', async () => {
    const w = await world([[alpha()], [alpha({ number: 9 })]])
    await w.read()
    const id = (await w.mine())[0]!.id
    const task = await create('tasks', { project: w.project.id, title: 'T', milestone: id })
    expect((await w.view()).milestones[id]!.repos).toHaveLength(2)
    await E.setRepos(payload, w.conn.id, [{ fullName: w.repos[1]!.fullName, repoId: w.repos[1]!.id }])
    expect((await w.view()).milestones[id]).toMatchObject({ source: { repo: w.repos[1]!.fullName, number: 9 }, repos: [w.repos[1]!.fullName] })
    await E.disconnect(payload, w.conn.id)
    expect(await w.mine()).toMatchObject([{ title: 'Alpha', remote: [] }])
    expect((await find('tasks', { id: { equals: task.id } }))[0]!.milestone).toBe(id)
  })
})

describe('several repositories', () => {
  it('one milestone, an entry each; the first repository is the source, the other’s values never come in', async () => {
    const w = await world([[alpha({ due_on: '2026-12-24T08:00:00Z' })], [alpha({ number: 9, due_on: '2027-06-01T08:00:00Z', description: 'other' })]])
    await w.read()
    expect(await w.mine()).toMatchObject([{ title: 'Alpha', dueOn: '2026-12-24', description: null }])
    const v = (await w.view()).milestones[(await w.mine())[0]!.id]!
    expect(v).toMatchObject({ source: { repo: w.repos[0]!.fullName, number: 4 }, fields: {} })
    expect(v.repos).toEqual(w.repos.map((r) => r.fullName))
  })
})

describe('on a task', () => {
  async function linked() {
    const w = await world([[alpha()]])
    await E.syncConnection(w.deps, w.conn.id)
    const task = await create('tasks', { project: w.project.id, title: 'Walk' })
    await E.linkTask(w.deps, { connectionId: w.conn.id, taskId: task.id, ref: '#1', dryRun: false })
    await w.read()
    const view = async () => {
      const link = (await find('task-links', { task: { equals: task.id } }))[0]!
      return W.syncView(payload, w.deps.writer, link, (await find('remote-items', { id: { equals: Number(link.remoteItem) } }))[0] as never)
    }
    return { ...w, task, view, issue: w.repos[0]!.issues[0]!, milestone: (await w.mine())[0]! }
  }

  it('goes by its number, also after a rename here; the mirror says which, with no list read for it', async () => {
    const w = await linked()
    await update('milestones', w.milestone.id, { title: 'My name for it' })
    await update('tasks', w.task.id, { milestone: w.milestone.id })
    expect((await w.view()).pending).toEqual(['milestone'])
    w.deps.provider.milestones = async () => {
      throw new Error('not asked')
    }
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['milestone'], held: [] })
    expect(w.issue.milestone).toBe('Alpha')
    expect((await w.view()).pending).toEqual([])
  })

  it('a rename there changes no task; an issue’s milestone comes in as the same one', async () => {
    const w = await linked()
    Object.assign(w.issue, { milestone: 'Alpha', updated_at: '2026-12-02T11:00:00Z' })
    await E.refreshItem(w.deps, w.conn.id, w.repos[0]!.fullName, 1)
    expect((await find('tasks', { id: { equals: w.task.id } }))[0]!.milestone).toBe(w.milestone.id)
    w.repos[0]!.milestones = [alpha({ title: 'Vertical slice' })]
    await w.read()
    expect((await w.view()).fields.milestone).toMatchObject({ state: 'same', remote: 'Vertical slice' })
    expect(await w.mine()).toHaveLength(1)
  })

  it('a local-only milestone is still looked up at Send, and held when GitHub has none', async () => {
    const w = await linked()
    const own = await create('milestones', { project: w.project.id, title: 'Only here' })
    await update('tasks', w.task.id, { milestone: own.id, title: 'Run' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'], held: [{ field: 'milestone', why: 'only-here' }] })
  })
})

describe('the choice route', () => {
  it('takes only a field and a choice, from this app’s own page', async () => {
    const H = await import('@/tasks/httpSync')
    const w = await world([[alpha({ due_on: '2026-12-24T08:00:00Z' })]])
    const local = await create('milestones', { project: w.project.id, title: 'Alpha', dueOn: '2027-01-15' })
    await w.read()
    const BASE = 'http://127.0.0.1:3000'
    const post = (body: unknown, origin = BASE) => H.handleResolveMilestone(payload, String(local.id), new Request(`${BASE}/x`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) }))
    expect((await post({ field: 'remote', choice: 'theirs' })).status).toBe(400)
    expect((await post({ field: 'dueOn', choice: 'theirs' }, 'https://evil.example.invalid')).status).toBe(403)
    expect((await post({ field: 'dueOn', choice: 'theirs' })).status).toBe(200)
    expect(await w.mine()).toMatchObject([{ dueOn: '2026-12-24' }])
  })
})
