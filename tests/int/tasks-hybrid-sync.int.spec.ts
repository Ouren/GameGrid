/**
 * One task, one issue (docs/integrations/github-hybrid-tasks.md): local edits at any time, sync by
 * state, a per-field conflict, and Send as one request in one window. Against the fake GitHub (reads)
 * and the fake of main's writer. No network.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FakeGithubBroker, type MockIssue, type MockRepo } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-hybrid-')
let payload: Payload
let W: typeof import('@/tasks/sync/writes')
let E: typeof import('@/tasks/sync/engine')
let P: typeof import('@/tasks/providers/github')
let GW: typeof import('@/tasks/providers/githubWriter')
beforeAll(async () => {
  payload = await boot()
  W = await import('@/tasks/sync/writes')
  E = await import('@/tasks/sync/engine')
  P = await import('@/tasks/providers/github')
  GW = await import('@/tasks/providers/githubWriter')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0, overrideAccess: true } as never)) as unknown as Doc
const find = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id', overrideAccess: true } as never)).docs as unknown as Doc[]
const get = async (collection: string, id: number) => (await find(collection, { id: { equals: id } }))[0]!
const update = (collection: string, id: number, data: Record<string, unknown>) => payload.update({ collection, id, data, depth: 0, overrideAccess: true } as never)
let n = 0
let clock = Date.parse('2026-12-02T10:00:00Z')
const tick = () => new Date((clock += 60_000)).toISOString()

/** A linked task and its issue, as a person sees them: in step. */
async function world(issue: Partial<MockIssue> = {}) {
  const k = ++n
  const repoName = `fake-org/hybrid${k}`
  const repoId = 9300 + k
  const broker = new FakeGithubBroker()
  const repo: MockRepo = broker.addRepo(repoName, repoId, [{ number: 1, title: 'Walk', body: 'one', labels: [], assignees: [], updated_at: tick(), ...issue }])
  repo.labels = ['bug', 'art']
  repo.milestones = [{ number: 4, title: 'Alpha' }]
  repo.assignable = ['ada-gh', 'zed']
  const writer = new FakeGithubWriter(broker)
  writer.granted.add(repoId)
  const project = await create('projects', { name: `hybrid-${k}-${Date.now()}` })
  const ada = await create('profiles', { name: `Ada ${k}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', mode: 'two-way', repos: [{ fullName: repoName, repoId }], loginMap: [{ login: 'ada-gh', profile: ada.id }] })
  const task = await create('tasks', { project: project.id, title: 'Local' })
  const deps = { payload, provider: P.createGithubProvider({ broker }), writer: GW.createGithubTaskWriter(writer), accounts: () => broker.accounts() }
  expect((await E.linkTask(deps, { connectionId: conn.id, taskId: task.id, ref: '#1', dryRun: false })).linked).toBe(true)
  const sync = () => E.refreshItem(deps, conn.id, repoName, 1)
  await sync()
  const issue1 = () => repo.issues[0]!
  const view = async () => {
    const link = (await find('task-links', { task: { equals: task.id } }))[0]!
    return W.syncView(payload, deps.writer, link, await get('remote-items', Number(link.remoteItem)))
  }
  return { k, broker, repo, repoName, repoId, writer, project, ada, conn, task, deps, sync, issue1, view }
}
const changeOnGithub = (i: MockIssue, change: Partial<MockIssue>) => Object.assign(i, change, { updated_at: tick() })

describe('one task, one issue: local edits and sync by state', () => {
  it('a linked task is edited here at any time; the edit is unsent, and a sync keeps it', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    expect((await w.view()).fields).toEqual([{ field: 'title', state: 'unsent', mine: 'Run', theirs: 'Walk' }])
    changeOnGithub(w.issue1(), { body: 'two' })
    await w.sync()
    const task = await get('tasks', w.task.id)
    expect(task.title).toBe('Run') // kept
    expect(JSON.stringify(task.description)).toContain('two') // GitHub's change came in
    expect((await w.view()).fields.map((f) => f.field)).toEqual(['title'])
  })

  it('a change made only on GitHub comes in: the task follows', async () => {
    const w = await world()
    changeOnGithub(w.issue1(), { title: 'Walk faster', state: 'closed', state_reason: 'completed', labels: ['bug'], assignees: ['ada-gh'], milestone: 'Alpha' })
    await w.sync()
    const task = await get('tasks', w.task.id)
    expect(task).toMatchObject({ title: 'Walk faster', status: 'done', assignees: [w.ada.id] })
    expect((await get('task-labels', (task.labels as number[])[0]!)).name).toBe('bug')
    expect((await get('milestones', Number(task.milestone))).title).toBe('Alpha')
    expect((await w.view()).fields).toEqual([])
  })

  it('changed on both sides: a conflict. Theirs takes GitHub’s; mine keeps the task’s as unsent', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    changeOnGithub(w.issue1(), { title: 'Jog' })
    await w.sync()
    expect((await get('tasks', w.task.id)).title).toBe('Run')
    expect((await w.view()).fields).toEqual([{ field: 'title', state: 'conflict', mine: 'Run', theirs: 'Jog' }])
    expect(await W.resolveConflict(w.deps, w.task.id, 'title', 'mine')).toEqual({ ok: true })
    expect((await w.view()).fields).toEqual([{ field: 'title', state: 'unsent', mine: 'Run', theirs: 'Jog' }])

    const v = await world()
    await update('tasks', v.task.id, { title: 'Run' })
    changeOnGithub(v.issue1(), { title: 'Jog' })
    await v.sync()
    await W.resolveConflict(v.deps, v.task.id, 'title', 'theirs')
    expect((await get('tasks', v.task.id)).title).toBe('Jog')
    expect((await v.view()).fields).toEqual([])
  })

  it('the same change made on both sides is agreement, not a conflict', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    changeOnGithub(w.issue1(), { title: 'Run' })
    await w.sync()
    expect((await w.view()).fields).toEqual([])
  })
})

describe('Send: every unsent change in one window', () => {
  it('title, state, labels (one made by GitHub), assignee and milestone go together; GitHub holds them, and nothing is left', async () => {
    const w = await world()
    const brandNew = await create('task-labels', { project: w.project.id, name: 'needs-art' })
    const bug = await create('task-labels', { project: w.project.id, name: 'bug' })
    const alpha = await create('milestones', { project: w.project.id, title: 'Alpha' })
    await update('tasks', w.task.id, { title: 'Run', status: 'done', labels: [bug.id, brandNew.id], assignees: [w.ada.id], milestone: alpha.id })
    expect((await w.view()).fields.map((f) => f.field)).toEqual(['title', 'state', 'assignees', 'labels', 'milestone'])
    const answer = await W.sendTask(w.deps, w.task.id)
    expect(answer).toMatchObject({ kind: 'sent', sent: ['title', 'state', 'assignees', 'labels', 'milestone'], held: [] })
    expect(w.writer.windows).toBe(1)
    expect(w.issue1()).toMatchObject({ title: 'Run', state: 'closed', state_reason: 'completed', assignees: ['ada-gh'], milestone: 'Alpha' })
    expect(w.issue1().labels).toEqual(['bug', 'needs-art'])
    expect((await w.view()).fields).toEqual([])
  })

  it('a milestone the repository lacks stays here, marked; the rest goes', async () => {
    const w = await world()
    const beta = await create('milestones', { project: w.project.id, title: 'Beta' })
    await update('tasks', w.task.id, { title: 'Run', milestone: beta.id })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'], held: [{ field: 'milestone', why: 'only-here' }] })
    expect(w.issue1().milestone ?? null).toBeNull()
  })

  it('a conflict is held while the rest goes; Cancel sends nothing and keeps everything unsent', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run', status: 'done' })
    changeOnGithub(w.issue1(), { title: 'Jog' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['state'], held: [{ field: 'title', why: 'conflict' }] })
    expect(w.issue1()).toMatchObject({ title: 'Jog', state: 'closed' })

    const v = await world()
    await update('tasks', v.task.id, { title: 'Run' })
    v.writer.decide = 'cancel'
    expect(await W.sendTask(v.deps, v.task.id)).toMatchObject({ kind: 'not-sent', reason: 'cancelled' })
    expect(v.issue1().title).toBe('Walk')
    expect((await v.view()).fields.map((f) => f.field)).toEqual(['title'])
  })

  it('a lost answer is read again: what landed is in step, what didn’t is still unsent; nothing is sent again by itself', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    w.writer.forced.push('lost-landed')
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'unknown' })
    expect(w.writer.log).toHaveLength(1)
    expect((await w.view()).fields).toEqual([])

    const v = await world()
    await update('tasks', v.task.id, { title: 'Run' })
    v.writer.forced.push('lost-unsent')
    expect(await W.sendTask(v.deps, v.task.id)).toMatchObject({ kind: 'unknown' })
    expect(v.writer.log).toHaveLength(0)
    expect((await v.view()).fields.map((f) => f.field)).toEqual(['title'])
  })

  it('offline: nothing is sent, and the edit stays unsent', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    w.broker.forced.push({ throw: 'network' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'not-sent', reason: 'offline' })
    expect(w.writer.windows).toBe(0)
    expect((await w.view()).fields.map((f) => f.field)).toEqual(['title'])
  })

  it('nothing to send: no window', async () => {
    const w = await world()
    expect(await W.sendTask(w.deps, w.task.id)).toEqual({ kind: 'nothing', held: [] })
    expect(w.writer.windows).toBe(0)
  })
})

describe('links from before one task, one issue', () => {
  it('fields already in step stay quiet; labels that differ on both sides ask the person', async () => {
    const w = await world({ labels: ['bug'] })
    // As a 1.0 link: an old base, and labels the task never had from GitHub.
    const link = (await find('task-links', { task: { equals: w.task.id } }))[0]!
    const art = await create('task-labels', { project: w.project.id, name: 'art' })
    await update('task-links', link.id, { base: { title: 'Walk' } })
    await update('tasks', w.task.id, { labels: [art.id] })
    await w.sync()
    expect((await w.view()).fields).toEqual([{ field: 'labels', state: 'conflict', mine: ['art'], theirs: ['bug'] }])
  })
})
