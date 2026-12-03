/**
 * A version on GitHub (owner's answers, 2026-12-03): each linked issue holds the version's name in a
 * "Version" Issue Field and its review in "Art Review". The review is the version's: changing it marks every
 * linked task as having an unsent change, and Send carries it. GitHub's value comes back as the issue's and
 * never changes the review. The version page lists the linked tasks and suggests approving when they are
 * all done. Against the fake GitHub and the fake of main's writer. No network.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FakeGithubBroker, type MockRepo } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, mkAsset, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-versions-github-')
let payload: Payload
let W: typeof import('@/tasks/sync/writes')
let E: typeof import('@/tasks/sync/engine')
let P: typeof import('@/tasks/providers/github')
let GW: typeof import('@/tasks/providers/githubWriter')
let M: typeof import('@/model')
let V: typeof import('@/tasks/sync/versionTasks')
let Hy: typeof import('@/tasks/sync/hybrid')
let View: typeof import('@/components/tasks/github/githubTasksView')
beforeAll(async () => {
  payload = await boot()
  W = await import('@/tasks/sync/writes')
  E = await import('@/tasks/sync/engine')
  P = await import('@/tasks/providers/github')
  GW = await import('@/tasks/providers/githubWriter')
  M = await import('@/model')
  V = await import('@/tasks/sync/versionTasks')
  Hy = await import('@/tasks/sync/hybrid')
  View = await import('@/components/tasks/github/githubTasksView')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const find = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id', overrideAccess: true } as never)).docs as unknown as Doc[]
const get = async (collection: string, id: number) => (await find(collection, { id: { equals: id } }))[0]!
const update = (collection: string, id: number, data: Record<string, unknown>) => payload.update({ collection, id, data, depth: 0, overrideAccess: true } as never)
let n = 0
let clock = Date.parse('2026-12-03T10:00:00Z')
const tick = () => new Date((clock += 60_000)).toISOString()

/** The owner's two new Issue Fields, as GitHub defines them. */
const FIELDS = [
  { id: 31, name: 'Version', data_type: 'text' as const },
  { id: 32, name: 'Art Review', data_type: 'single_select' as const, options: [{ id: 1, name: 'Pending' }, { id: 2, name: 'Needs changes' }, { id: 3, name: 'Approved' }] },
]

/** A version of asset "Grunt", and a task of it linked to issue #1, in step: Version "Grunt v1", Art Review Pending. */
async function world(fields: typeof FIELDS | [] = FIELDS) {
  const k = ++n
  const repoName = `fake-org/versions${k}`
  const repoId = 9400 + k
  const broker = new FakeGithubBroker()
  broker.issueFields = fields
  const repo: MockRepo = broker.addRepo(repoName, repoId, [{ number: 1, title: 'Fix the grunt', body: '', labels: [], assignees: [], updated_at: tick(), fields: { '31': 'Grunt v1', '32': 'Pending' } }])
  const writer = new FakeGithubWriter(broker)
  writer.granted.add(repoId)
  const asset = (await mkAsset(payload, 'Grunt')) as unknown as Doc
  const project = Number(typeof asset.project === 'object' && asset.project ? (asset.project as Doc).id : asset.project)
  const version = (await mkVersion(payload, asset.id, [])) as unknown as Doc
  const conn = (await payload.create({ collection: 'task-connections', data: { project, provider: 'github', accountId: 'github-app:default', mode: 'two-way', repos: [{ fullName: repoName, repoId }] }, depth: 0, overrideAccess: true } as never)) as unknown as Doc
  const task = (await payload.create({ collection: 'tasks', data: { project, title: 'Fix the grunt', asset: asset.id, version: version.id }, depth: 0, overrideAccess: true } as never)) as unknown as Doc
  const deps = { payload, provider: P.createGithubProvider({ broker }), writer: { ...GW.createGithubTaskWriter(writer), customFields: true }, accounts: () => broker.accounts() }
  await E.readFieldDefs(deps, conn, true)
  expect((await E.linkTask(deps, { connectionId: conn.id, taskId: task.id, ref: '#1', dryRun: false })).linked).toBe(true)
  const sync = () => E.refreshItem(deps, conn.id, repoName, 1)
  await sync()
  const issue1 = () => repo.issues[0]!
  const view = async () => {
    const link = (await find('task-links', { task: { equals: task.id } }))[0]!
    return W.syncView(payload, deps.writer, link, await get('remote-items', Number(link.remoteItem)))
  }
  const review = (status: 'pending' | 'needs-changes' | 'approved') => M.setReviewStatus(payload, String(version.id), status, {})
  return { repoName, broker, writer, asset, project, version, conn, task, deps, sync, issue1, view, review }
}

describe('a version’s review on its linked issues', () => {
  it('a review change marks the linked task unsent; Send carries it to Art Review, never by itself', async () => {
    const w = await world()
    expect((await w.view()).pending).toEqual([])
    await w.review('approved')
    const v = await w.view()
    expect(v.pending).toEqual(['artReview'])
    expect(v.fields.artReview).toMatchObject({ local: 'Approved', remote: 'Pending', state: 'changed' })
    // Nothing went by itself.
    expect(w.issue1().fields?.['32']).toBe('Pending')
    const sent = await W.sendTask(w.deps, w.task.id)
    expect(sent.kind).toBe('sent')
    expect(w.issue1().fields?.['32']).toBe('Approved')
    expect((await w.view()).pending).toEqual([])
  })

  it('GitHub’s value comes back as the issue’s and never changes the review; Use GitHub’s keeps the review too', async () => {
    const w = await world()
    Object.assign(w.issue1(), { fields: { '31': 'Grunt v1', '32': 'Needs changes' }, updated_at: tick() })
    await w.sync()
    expect((await get('versions', w.version.id)).reviewStatus).toBe('pending')
    let v = await w.view()
    expect(v.fields.artReview).toMatchObject({ local: 'Pending', remote: 'Needs changes', state: 'same' })
    expect(v.pending).toEqual([])

    // Both sides change it: the usual choice on the task.
    await w.review('approved')
    Object.assign(w.issue1(), { fields: { '31': 'Grunt v1', '32': 'Pending' }, updated_at: tick() })
    await w.sync()
    v = await w.view()
    expect(v.conflicts).toEqual(['artReview'])
    expect(await W.resolveConflict(w.deps, w.task.id, 'artReview', 'theirs')).toEqual({ ok: true })
    v = await w.view()
    expect(v.conflicts).toEqual([])
    expect(v.pending).toEqual([])
    expect((await get('versions', w.version.id)).reviewStatus).toBe('approved')
  })

  it('the Version field follows the task’s version, and a name GameGrid has moves it back', async () => {
    const w = await world()
    const v2 = (await mkVersion(payload, w.asset.id, [])) as unknown as Doc
    await update('tasks', w.task.id, { version: v2.id })
    expect((await w.view()).fields.version).toMatchObject({ state: 'changed', remote: 'Grunt v1' })
    await W.sendTask(w.deps, w.task.id)
    expect(w.issue1().fields?.['31']).toBe('Grunt v2')
    Object.assign(w.issue1(), { fields: { ...w.issue1().fields, '31': 'Grunt v1' }, updated_at: tick() })
    await w.sync()
    expect(Number((await get('tasks', w.task.id)).version)).toBe(w.version.id)
  })

  it('a Version taken from GitHub moves the task, and the new version’s review is then sent', async () => {
    const w = await world()
    const v2 = (await mkVersion(payload, w.asset.id, [])) as unknown as Doc
    const v3 = (await mkVersion(payload, w.asset.id, [])) as unknown as Doc
    await M.setReviewStatus(payload, String(v2.id), 'approved', {})
    await update('tasks', w.task.id, { version: v2.id })
    expect((await W.sendTask(w.deps, w.task.id)).kind).toBe('sent')
    expect(w.issue1().fields).toMatchObject({ '31': 'Grunt v2', '32': 'Approved' })
    expect((await w.view()).pending).toEqual([])

    // GitHub moves the issue to v3, which is still Pending.
    Object.assign(w.issue1(), { fields: { ...w.issue1().fields, '31': 'Grunt v3' }, updated_at: tick() })
    await w.sync()
    expect(Number((await get('tasks', w.task.id)).version)).toBe(v3.id)
    const v = await w.view()
    expect(v.pending).toEqual(['artReview'])
    expect(v.fields.artReview).toMatchObject({ local: 'Pending', remote: 'Approved', state: 'changed' })
    expect(v.fields.version).toMatchObject({ state: 'same' })
    expect((await W.sendTask(w.deps, w.task.id)).kind).toBe('sent')
    expect(w.issue1().fields).toMatchObject({ '31': 'Grunt v3', '32': 'Pending' })
    expect((await get('versions', v2.id)).reviewStatus).toBe('approved')
  })
})

describe('the version page’s linked tasks', () => {
  it('lists each task with its issue and Send state, and suggests approving once every one is done', async () => {
    const w = await world()
    let out = (await V.versionTasks(payload, w.deps.writer, w.version.id))!
    expect(out.tasks).toEqual([expect.objectContaining({ id: w.task.id, status: 'todo', issue: expect.objectContaining({ label: `${w.repoName}#1`, number: 1, state: 'open' }), send: { pending: [], held: [], conflicts: [] } })])
    expect(out.suggestApprove).toBe(false)
    expect(out.github).toEqual({ fields: { version: { name: 'Version', state: 'ok' }, artReview: { name: 'Art Review', state: 'ok' } } })
    await update('tasks', w.task.id, { status: 'done' })
    out = (await V.versionTasks(payload, w.deps.writer, w.version.id))!
    expect(out.suggestApprove).toBe(true)
    expect(out.tasks[0]!.send!.pending).toEqual(['status'])
    // Approved: no more suggestion, and the linked issue's review is an unsent change of the task.
    await w.review('approved')
    out = (await V.versionTasks(payload, w.deps.writer, w.version.id))!
    expect(out.suggestApprove).toBe(false)
    expect(out.tasks[0]!.send!.pending).toEqual(['status', 'artReview'])
  })

  it('suggests nothing while any linked task is open, or when every one was cancelled', () => {
    expect(V.suggestsApprove('pending', [])).toBe(false)
    expect(V.suggestsApprove('pending', ['done', 'todo'])).toBe(false)
    expect(V.suggestsApprove('pending', ['cancelled'])).toBe(false)
    expect(V.suggestsApprove('needs-changes', ['done', 'cancelled'])).toBe(false)
    expect(V.suggestsApprove('needs-changes', ['done', 'done'])).toBe(true)
    expect(V.suggestsApprove('pending', ['done'])).toBe(true)
    expect(V.suggestsApprove('approved', ['done'])).toBe(false)
  })

  it('a review task not on GitHub yet offers Create on GitHub; nothing is created by itself', async () => {
    const w = await world()
    const r = await M.setReviewStatus(payload, String(w.version.id), 'needs-changes', { note: 'Arms too long', createTask: true })
    const out = (await V.versionTasks(payload, w.deps.writer, w.version.id))!
    const made = out.tasks.find((t) => t.id === r.taskId)!
    expect(made).toMatchObject({ issue: null, send: null, canCreate: true })
    expect(w.writer.requests).toEqual([])
  })
})

describe('Settings names a missing Version or Art Review field', () => {
  it('says which fields GitHub lacks, and the page says so on its linked tasks', async () => {
    const w = await world([])
    const conn = await get('task-connections', w.conn.id)
    const status = Hy.issueFieldsStatus(conn)
    expect(status.read).toBe(true)
    expect(status.missing).toEqual(expect.arrayContaining(['version', 'artReview']))
    const text = View.missingIssueFieldsText(status)!
    expect(text).toContain('“Version”')
    expect(text).toContain('“Art Review”')
    const out = (await V.versionTasks(payload, w.deps.writer, w.version.id))!
    expect(out.github).toEqual({ fields: { version: { name: 'Version', state: 'no-field' }, artReview: { name: 'Art Review', state: 'no-field' } } })
    await w.review('approved')
    expect((await w.view()).fields.artReview).toMatchObject({ state: 'local-only', note: 'no-field' })
  })

  it('a field of the name with the wrong type is named with both types', () => {
    const text = View.missingIssueFieldsText({ read: true, missing: [], wrong: [{ field: 'artReview', name: 'Art Review', is: 'text', needs: 'single_select' }] })
    expect(text).toBe('GitHub’s “Art Review” field is text; GameGrid needs a single select, so it stays in GameGrid.')
    expect(View.missingIssueFieldsText({ read: false, missing: [], wrong: [] })).toBeNull()
  })
})

describe('the version page’s words', () => {
  it('says each task’s issue and Send state, and what GitHub holds', async () => {
    const T = await import('@/components/app/versionTasksView')
    const row = { id: 1, title: 'Fix', status: 'todo', canCreate: false, issue: { label: 'studio/game#3', url: '', number: 3, state: 'open', missing: false }, send: { pending: [], held: [], conflicts: [] } }
    expect(T.issueText(row)).toBe('studio/game#3, open')
    expect(T.sendStateText(row)).toEqual({ text: 'Up to date', attention: false })
    expect(T.sendStateText({ ...row, send: { pending: ['artReview', 'status'], held: ['version'], conflicts: [] } }).text).toBe('2 changes not sent (Art Review, Status); held: Version. Send from the task.')
    expect(T.sendStateText({ ...row, send: { pending: [], held: [], conflicts: ['artReview'] } })).toEqual({ text: 'Changed on both sides: Art Review. Choose on the task.', attention: true })
    expect(T.issueText({ ...row, issue: null, send: null })).toBe('Not on GitHub')
    expect(T.githubHoldsText(null)).toBeNull()
    const holds = T.githubHoldsText({ fields: { version: { name: 'Version', state: 'ok' }, artReview: { name: 'Art Review', state: 'no-field' } } })!
    expect(holds.text).toContain('the “Version” field')
    expect(holds.problems).toEqual(['GitHub has no “Art Review” issue field, so it stays in GameGrid.'])
  })
})
