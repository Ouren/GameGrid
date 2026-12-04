/**
 * One task, one issue (docs/integrations/github-hybrid-tasks.md): local edits at any time, sync by
 * state, a per-field conflict, Send as one request in one window, and GitHub Issue Fields found by a
 * configurable name. Against the fake GitHub (reads) and the fake of main's writer. No network.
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

/** The owner's five Issue Fields, as GitHub defines them. */
const FIELDS = [
  { id: 11, name: 'Asset', data_type: 'text' as const },
  { id: 13, name: 'Priority', data_type: 'single_select' as const, options: [{ id: 4, name: 'Low' }, { id: 5, name: 'Medium' }, { id: 6, name: 'High' }] },
  { id: 14, name: 'Start date', data_type: 'date' as const },
  { id: 15, name: 'Due date', data_type: 'date' as const },
  { id: 16, name: 'Effort', data_type: 'single_select' as const, options: [{ id: 7, name: 'Small' }, { id: 8, name: 'Large' }] },
]

/** A linked task and its issue, as a person sees them: in step. */
async function world(issue: Partial<MockIssue> = {}, opts: { fields?: typeof FIELDS | null; names?: Record<string, string>; customFields?: boolean; noSync?: boolean } = {}) {
  const k = ++n
  const repoName = `fake-org/hybrid${k}`
  const repoId = 9300 + k
  const broker = new FakeGithubBroker()
  broker.issueFields = opts.fields === undefined ? null : opts.fields
  const repo: MockRepo = broker.addRepo(repoName, repoId, [{ number: 1, title: 'Walk', body: 'one', labels: [], assignees: [], updated_at: tick(), ...issue }])
  repo.labels = ['bug', 'art']
  repo.milestones = [{ number: 4, title: 'Alpha' }]
  repo.assignable = ['ada-gh', 'zed']
  const writer = new FakeGithubWriter(broker)
  writer.granted.add(repoId)
  const project = await create('projects', { name: `hybrid-${k}-${Date.now()}` })
  const ada = await create('profiles', { name: `Ada ${k}` })
  const conn = await create('task-connections', {
    project: project.id,
    provider: 'github',
    accountId: 'github-app:default',
    mode: 'two-way',
    repos: [{ fullName: repoName, repoId }],
    loginMap: [{ login: 'ada-gh', profile: ada.id }],
    ...(opts.names ? { issueFields: { names: opts.names } } : {}),
  })
  const task = await create('tasks', { project: project.id, title: 'Local' })
  // Custom field values go only through a writer that may send them (GitHub's is off until main sends them).
  const deps = { payload, provider: P.createGithubProvider({ broker }), writer: { ...GW.createGithubTaskWriter(writer), customFields: opts.customFields ?? opts.fields !== undefined }, accounts: () => broker.accounts() }
  await E.readFieldDefs(deps, conn, true)
  expect((await E.linkTask(deps, { connectionId: conn.id, taskId: task.id, ref: '#1', dryRun: false })).linked).toBe(true)
  const sync = () => E.refreshItem(deps, conn.id, repoName, 1)
  if (!opts.noSync) await sync()
  const issue1 = () => repo.issues[0]!
  const view = async () => {
    const link = (await find('task-links', { task: { equals: task.id } }))[0]!
    return W.syncView(payload, deps.writer, link, await get('remote-items', Number(link.remoteItem)))
  }
  return { k, broker, repo, repoName, repoId, writer, project, ada, conn, task, deps, sync, issue1, view }
}
const changeOnGithub = (i: MockIssue, change: Partial<MockIssue>) => Object.assign(i, change, { updated_at: tick() })

describe('one task, one issue: local edits and sync by state', () => {
  it('a linked task is edited here at any time; the edit is pending, and a sync keeps it', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    const v = await w.view()
    expect(v.pending).toEqual(['title'])
    expect(v.fields.title).toEqual({ local: 'Run', remote: 'Walk', state: 'changed' })
    expect(v.tracker).toMatchObject({ kind: 'github', label: `${w.repoName}#1`, number: 1 })
    changeOnGithub(w.issue1(), { body: 'two' })
    await w.sync()
    const task = await get('tasks', w.task.id)
    expect(task.title).toBe('Run') // kept
    expect(JSON.stringify(task.description)).toContain('two') // GitHub's change came in
    expect((await w.view()).pending).toEqual(['title'])
  })

  it('a change made only on GitHub comes in: the task follows', async () => {
    const w = await world()
    changeOnGithub(w.issue1(), { title: 'Walk faster', state: 'closed', state_reason: 'completed', labels: ['bug'], assignees: ['ada-gh'], milestone: 'Alpha' })
    await w.sync()
    const task = await get('tasks', w.task.id)
    expect(task).toMatchObject({ title: 'Walk faster', status: 'done', assignees: [w.ada.id] })
    expect((await get('task-labels', (task.labels as number[])[0]!)).name).toBe('bug')
    expect((await get('milestones', Number(task.milestone))).title).toBe('Alpha')
    expect((await w.view()).pending).toEqual([])
  })

  it('changed on both sides: a conflict. Theirs takes GitHub’s; mine keeps the task’s as pending', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    changeOnGithub(w.issue1(), { title: 'Jog' })
    await w.sync()
    expect((await get('tasks', w.task.id)).title).toBe('Run')
    expect((await w.view()).fields.title).toEqual({ local: 'Run', remote: 'Jog', state: 'conflict' })
    expect(await W.resolveConflict(w.deps, w.task.id, 'title', 'mine')).toEqual({ ok: true })
    expect((await w.view()).fields.title?.state).toBe('changed')

    const v = await world()
    await update('tasks', v.task.id, { title: 'Run' })
    changeOnGithub(v.issue1(), { title: 'Jog' })
    await v.sync()
    await W.resolveConflict(v.deps, v.task.id, 'title', 'theirs')
    expect((await get('tasks', v.task.id)).title).toBe('Jog')
    expect((await v.view()).conflicts).toEqual([])
  })

  it('the same change made on both sides is agreement, not a conflict', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    changeOnGithub(w.issue1(), { title: 'Run' })
    await w.sync()
    expect((await w.view()).pending).toEqual([])
  })

  it('cancelled closes as not planned; closed as not planned on GitHub comes in as cancelled', async () => {
    const w = await world()
    await update('tasks', w.task.id, { status: 'cancelled' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.issue1()).toMatchObject({ state: 'closed', state_reason: 'not_planned' })

    const v = await world()
    changeOnGithub(v.issue1(), { state: 'closed', state_reason: 'not_planned' })
    await v.sync()
    expect((await get('tasks', v.task.id)).status).toBe('cancelled')
  })
})

describe('Send: every pending change in one window', () => {
  it('title, status, labels (one made by GitHub), assignee and milestone go together; GitHub holds them, and nothing is left', async () => {
    const w = await world()
    const brandNew = await create('task-labels', { project: w.project.id, name: 'needs-art' })
    const bug = await create('task-labels', { project: w.project.id, name: 'bug' })
    const alpha = await create('milestones', { project: w.project.id, title: 'Alpha' })
    await update('tasks', w.task.id, { title: 'Run', status: 'done', labels: [bug.id, brandNew.id], assignees: [w.ada.id], milestone: alpha.id })
    expect((await w.view()).pending).toEqual(['title', 'status', 'assignees', 'labels', 'milestone'])
    const answer = await W.sendTask(w.deps, w.task.id)
    expect(answer).toMatchObject({ kind: 'sent', sent: ['title', 'status', 'assignees', 'labels', 'milestone'], held: [] })
    expect(w.writer.windows).toBe(1)
    expect(w.issue1()).toMatchObject({ title: 'Run', state: 'closed', state_reason: 'completed', assignees: ['ada-gh'], milestone: 'Alpha' })
    expect(w.issue1().labels).toEqual(['bug', 'needs-art'])
    expect((await w.view()).pending).toEqual([])
  })

  it('a milestone the repository lacks stays here, marked; the rest goes', async () => {
    const w = await world()
    const beta = await create('milestones', { project: w.project.id, title: 'Beta' })
    await update('tasks', w.task.id, { title: 'Run', milestone: beta.id })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'], held: [{ field: 'milestone', why: 'only-here' }] })
    expect(w.issue1().milestone ?? null).toBeNull()
    // Known from that Send: the page's count leaves it out.
    expect((await w.view()).held).toEqual([{ field: 'milestone', why: 'only-here' }])
  })

  it('a conflict is held while the rest goes; Cancel sends nothing and keeps everything pending', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run', status: 'done' })
    changeOnGithub(w.issue1(), { title: 'Jog' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'], held: [{ field: 'title', why: 'conflict' }] })
    expect(w.issue1()).toMatchObject({ title: 'Jog', state: 'closed' })

    const v = await world()
    await update('tasks', v.task.id, { title: 'Run' })
    v.writer.decide = 'cancel'
    expect(await W.sendTask(v.deps, v.task.id)).toMatchObject({ kind: 'not-sent', reason: 'cancelled' })
    expect(v.issue1().title).toBe('Walk')
    expect((await v.view()).pending).toEqual(['title'])
  })

  it('a lost answer is read again: what landed is in step, what didn’t is still pending; nothing is sent again by itself', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    w.writer.forced.push('lost-landed')
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'unknown' })
    expect(w.writer.log).toHaveLength(1)
    expect((await w.view()).pending).toEqual([])

    const v = await world()
    await update('tasks', v.task.id, { title: 'Run' })
    v.writer.forced.push('lost-unsent')
    expect(await W.sendTask(v.deps, v.task.id)).toMatchObject({ kind: 'unknown' })
    expect(v.writer.log).toHaveLength(0)
    expect((await v.view()).pending).toEqual(['title'])
  })

  it('offline: nothing is sent, and the edit stays pending', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    w.broker.forced.push({ throw: 'network' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'not-sent', reason: 'offline' })
    expect(w.writer.windows).toBe(0)
    expect((await w.view()).pending).toEqual(['title'])
  })

  it('the confirmation is told what stays behind, in main’s fixed words; nothing held, nothing said', async () => {
    const w = await world({}, { fields: FIELDS, customFields: false })
    const beta = await create('milestones', { project: w.project.id, title: 'Beta' })
    await update('tasks', w.task.id, { title: 'Mine', status: 'in-progress', priority: 'high', milestone: beta.id, description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'mine' }] }] }, labels: [(await create('task-labels', { project: w.project.id, name: 'art' })).id] })
    changeOnGithub(w.issue1(), { title: 'Theirs', body: 'theirs' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['labels'] })
    expect(w.writer.requests.at(-1)!.held).toEqual([
      { field: 'title', why: 'conflict' },
      { field: 'body', why: 'conflict' },
      { field: 'milestone', why: 'cannot-send' },
      { field: 'priority', why: 'cannot-send' },
    ])

    const v = await world()
    await update('tasks', v.task.id, { title: 'Run' })
    await W.sendTask(v.deps, v.task.id)
    expect(v.writer.requests.at(-1)).not.toHaveProperty('held')

    const x = await world()
    await update('tasks', x.task.id, { status: 'done', title: 'Run' })
    changeOnGithub(x.issue1(), { state: 'closed', state_reason: 'not_planned' })
    expect(await W.sendTask(x.deps, x.task.id)).toMatchObject({ kind: 'sent', sent: ['title'], held: [{ field: 'status', why: 'conflict' }] })
    expect(x.writer.requests.at(-1)!.held).toEqual([{ field: 'state', why: 'conflict' }])
  })

  it('Sends in a row on one task each read GitHub and go: one, then a conflict and Use GitHub’s, then another', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'] })
    await update('tasks', w.task.id, { title: 'Mine' })
    changeOnGithub(w.issue1(), { title: 'Theirs' })
    expect(await W.sendTask(w.deps, w.task.id)).toEqual({ kind: 'conflict', held: [{ field: 'title', why: 'conflict' }] })
    expect(await W.resolveConflict(w.deps, w.task.id, 'title', 'theirs')).toEqual({ ok: true })
    await update('tasks', w.task.id, { title: 'Third', status: 'done' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title', 'status'] })
    expect(w.issue1()).toMatchObject({ title: 'Third', state: 'closed' })
    expect(w.writer.windows).toBe(2)
  })

  it('nothing to send: no window', async () => {
    const w = await world()
    expect(await W.sendTask(w.deps, w.task.id)).toEqual({ kind: 'nothing', held: [] })
    expect(w.writer.windows).toBe(0)
  })
})

describe('GitHub Issue Fields, found by name', () => {
  it('GitHub’s values come in: priority, dates and effort', async () => {
    const w = await world({}, { fields: FIELDS })
    changeOnGithub(w.issue1(), { fields: { '13': 'High', '14': '2026-12-10', '15': '2026-12-20', '16': 'Large' } })
    await w.sync()
    expect(await get('tasks', w.task.id)).toMatchObject({ priority: 'high', startDate: '2026-12-10', dueDate: '2026-12-20', effort: 'Large' })
    const v = await w.view()
    expect(v.pending).toEqual([])
    expect(v.fields.priority).toMatchObject({ local: 'high', remote: 'High', state: 'same', options: ['Low', 'Medium', 'High'] })
  })

  it('the task’s values go in the same Send, as the fields’ own options; the asset by its name only', async () => {
    const w = await world({}, { fields: FIELDS })
    const asset = await create('assets', { project: w.project.id, name: 'Hero rig' })
    await update('tasks', w.task.id, { priority: 'medium', startDate: '2026-12-05', dueDate: '2026-12-31', effort: 'small', asset: asset.id })
    expect((await w.view()).pending).toEqual(['priority', 'startDate', 'dueDate', 'effort', 'asset'])
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', held: [] })
    expect(w.writer.windows).toBe(1)
    expect(w.issue1().fields).toEqual({ '11': 'Hero rig', '13': 'Medium', '14': '2026-12-05', '15': '2026-12-31', '16': 'Small' })
    expect(w.issue1().state ?? 'open').toBe('open')
    expect((await w.view()).pending).toEqual([])
  })

  it('a value the field has no option for is held, marked; the rest goes', async () => {
    const w = await world({}, { fields: FIELDS })
    await update('tasks', w.task.id, { priority: 'urgent', dueDate: '2026-12-31' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['dueDate'], held: [{ field: 'priority', why: 'no-option' }] })
  })

  it('a field the owner doesn’t have stays here, marked; a renamed one is found by its configured name', async () => {
    const without = await world({}, { fields: FIELDS.filter((f) => f.name !== 'Effort') })
    expect((await without.view()).fields.effort).toEqual({ local: null, remote: null, state: 'local-only', note: 'no-field' })

    // Refused (404): GameGrid doesn't know which fields GitHub has, and never says it has none.
    const none = await world({}, { fields: null })
    const v = await none.view()
    for (const f of ['priority', 'startDate', 'dueDate', 'effort', 'asset'] as const) expect(v.fields[f]?.note, f).toBe('fields-not-read')
    // Open and closed still sync; the step has no place there.
    expect(v.fields.status).toMatchObject({ state: 'local-only', note: 'no-status' })

    const renamed = await world({}, { fields: [...FIELDS.filter((f) => f.name !== 'Priority'), { ...FIELDS[1]!, id: 23, name: 'Importance' }], names: { priority: 'Importance' } })
    await update('tasks', renamed.task.id, { priority: 'low' })
    await W.sendTask(renamed.deps, renamed.task.id)
    expect(renamed.issue1().fields?.['23']).toBe('Low')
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
    const v = await w.view()
    expect(v.conflicts).toEqual(['labels'])
    expect(v.fields.labels).toMatchObject({ local: [{ name: 'art' }], remote: ['bug'], state: 'conflict' })
  })
})

describe('an unlinked task: the one button creates the issue', () => {
  it('with its labels (one made by GitHub) and custom field values, and links it', async () => {
    const w = await world({}, { fields: FIELDS })
    const label = await create('task-labels', { project: w.project.id, name: 'brand-new' })
    const t = await create('tasks', { project: w.project.id, title: 'Wall jump', status: 'in-progress', priority: 'high', dueDate: '2026-12-24', labels: [label.id] })
    expect(await W.sendTask(w.deps, t.id, { repo: w.repoName })).toMatchObject({ kind: 'sent', issue: { number: 2 } })
    const made = w.repo.issues.find((i) => i.number === 2)!
    expect(made).toMatchObject({ title: 'Wall jump', labels: ['brand-new'], fields: { '13': 'High', '15': '2026-12-24' } })
    expect(await find('task-links', { task: { equals: t.id } })).toHaveLength(1)
  })
})

describe('the page view of a task not linked yet', () => {
  it('lists what Create would send, marks what stays here, and names the repositories', async () => {
    const H = await import('@/tasks/httpSync')
    const R = await import('@/tasks/sync/runtime')
    const w = await world({}, { fields: FIELDS })
    const beta = await create('milestones', { project: w.project.id, title: 'Beta' })
    const t = await create('tasks', { project: w.project.id, title: 'Wall jump', priority: 'urgent', dueDate: '2026-12-24', milestone: beta.id })
    R.setTaskSyncRuntime({ provider: w.deps.provider, accounts: w.deps.accounts, writer: w.deps.writer })
    try {
      const body = (await (await H.handleTaskGithub(payload, String(t.id))).json()) as { sync: Record<string, unknown> & { fields: Record<string, unknown> } }
      expect(body.sync).toMatchObject({ tracker: null, canSend: { ok: true }, create: { repos: [w.repoName], pending: null } })
      expect(body.sync.pending).toEqual(['title', 'status', 'dueDate'])
      expect(body.sync.fields.priority).toMatchObject({ local: 'urgent', state: 'local-only', note: 'no-option' })
      expect(body.sync.fields.milestone).toMatchObject({ state: 'local-only', note: 'only-here' })
    } finally {
      R.setTaskSyncRuntime(undefined)
    }
  })
})

describe('UX/UI’s findings', () => {
  it('a task just linked starts in step: its first edit is pending, not a conflict', async () => {
    const w = await world({}, { noSync: true })
    await update('tasks', w.task.id, { title: 'Run' })
    expect((await w.view()).fields.title).toEqual({ local: 'Run', remote: 'Walk', state: 'changed' })
  })

  it('Undo on a pending field (theirs) puts GitHub’s value back and clears the mark', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    expect(await W.resolveConflict(w.deps, w.task.id, 'title', 'theirs')).toEqual({ ok: true })
    expect((await get('tasks', w.task.id)).title).toBe('Walk')
    expect((await w.view()).pending).toEqual([])
  })

  it('custom field values wait, marked "not yet", while the writer can’t send them; the rest goes', async () => {
    const w = await world({}, { fields: FIELDS, customFields: false })
    await update('tasks', w.task.id, { title: 'Run', priority: 'high' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'], held: [{ field: 'priority', why: 'not-yet' }] })
    expect(w.issue1().fields ?? {}).toEqual({})
    const v = await w.view()
    expect(v.pending).toEqual(['priority'])
    // Send's count: pending minus what it holds back, for the reason it holds it.
    expect(v.held).toEqual([{ field: 'priority', why: 'not-yet' }])
  })
})

describe('reading Issue Fields leniently (GitHub documents the personal list only loosely)', () => {
  it('a wrapped list is read, and an item of an unknown type is skipped, not fatal', async () => {
    const broker = new FakeGithubBroker()
    const inner = broker.request.bind(broker)
    broker.request = async (r) =>
      r.path.startsWith('/user/issue-fields')
        ? { status: 200, headers: {}, json: { issue_fields: [{ id: 1, name: 'Stage', data_type: 'single_select', options: [{ id: 9, name: 'Todo' }] }, { id: 2, name: 'Sprint', data_type: 'iteration' }] } }
        : inner(r)
    const defs = await P.createGithubProvider({ broker }).issueFieldDefs!('github-app:default')
    expect(defs).toEqual([{ id: 1, name: 'Stage', type: 'single_select', options: ['Todo'] }])
  })
})

describe('review fixes (6faf1b8..5030ba9)', () => {
  it('a Done task created on GitHub stays Done: its status is pending after the link, and the next Send closes the issue', async () => {
    const w = await world({}, { fields: FIELDS })
    const t = await create('tasks', { project: w.project.id, title: 'Shipped', status: 'done' })
    expect(await W.sendTask(w.deps, t.id, { repo: w.repoName })).toMatchObject({ kind: 'sent', issue: { number: 2 } })
    expect((await get('tasks', t.id)).status).toBe('done')
    const link = (await find('task-links', { task: { equals: t.id } }))[0]!
    const view = async () => W.syncView(payload, w.deps.writer, (await find('task-links', { task: { equals: t.id } }))[0]!, await get('remote-items', Number(link.remoteItem)))
    expect((await view()).pending).toContain('status')
    expect(await W.sendTask(w.deps, t.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.repo.issues.find((i) => i.number === 2)).toMatchObject({ state: 'closed', state_reason: 'completed' })
    expect((await get('tasks', t.id)).status).toBe('done')
  })

  it('labels past the task’s 30 stay on GitHub when the task drops one of its own', async () => {
    const names = Array.from({ length: 35 }, (_, i) => `l${String(i).padStart(2, '0')}`)
    const w = await world({ labels: names })
    w.repo.labels = names
    const task = await get('tasks', w.task.id)
    expect((task.labels as number[]).length).toBe(30)
    await update('tasks', w.task.id, { labels: (task.labels as number[]).slice(1) })
    await W.sendTask(w.deps, w.task.id)
    expect(w.issue1().labels).toEqual(names.slice(1))
  })

  it('a failed re-read of Issue Field values after a good Send doesn’t revert the field', async () => {
    const w = await world({}, { fields: FIELDS })
    await update('tasks', w.task.id, { priority: 'high' })
    const inner = w.broker.request.bind(w.broker)
    let reads = 0
    w.broker.request = async (r) => {
      if (/\/issue-field-values$/.test(r.path) && ++reads === 2) throw Object.assign(new Error('network'), { kind: 'network' })
      return inner(r)
    }
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent' })
    expect(reads).toBeGreaterThanOrEqual(2)
    expect(w.issue1().fields?.['13']).toBe('High')
    expect((await get('tasks', w.task.id)).priority).toBe('high')
  })

  it('an unlinked task: nothing shows as changed (no Undo), and pending is only what Create sends', async () => {
    const H = await import('@/tasks/httpSync')
    const R = await import('@/tasks/sync/runtime')
    const w = await world({}, { fields: FIELDS, customFields: false })
    const t = await create('tasks', { project: w.project.id, title: 'Wall jump', status: 'done', priority: 'high' })
    R.setTaskSyncRuntime({ provider: w.deps.provider, accounts: w.deps.accounts, writer: w.deps.writer })
    try {
      const body = (await (await H.handleTaskGithub(payload, String(t.id))).json()) as { sync: { pending: string[]; fields: Record<string, { state: string; note?: string }> } }
      expect(body.sync.pending).toEqual(['title'])
      expect(Object.values(body.sync.fields).filter((f) => f.state === 'changed')).toEqual([])
      expect(body.sync.fields.priority).toMatchObject({ state: 'same', note: 'not-yet' })
    } finally {
      R.setTaskSyncRuntime(undefined)
    }
  })

  it('“Use GitHub’s” on an asset or priority GameGrid has nothing for: refused, and the field stays as it was', async () => {
    const fields = FIELDS.map((f) => (f.id === 13 ? { ...f, options: [...f.options!, { id: 9, name: 'Whenever' }] } : f)) as typeof FIELDS
    const w = await world({}, { fields })
    const asset = await create('assets', { project: w.project.id, name: 'Hero rig' })
    await update('tasks', w.task.id, { asset: asset.id, priority: 'high' })
    changeOnGithub(w.issue1(), { fields: { '11': 'Ghost rig', '13': 'Whenever' } })
    await w.sync()
    for (const f of ['asset', 'priority'] as const) {
      expect(await W.resolveConflict(w.deps, w.task.id, f, 'theirs'), f).toEqual({ ok: false, why: 'no-match' })
      expect((await w.view()).fields[f]?.state, f).not.toBe('same')
    }
    expect(await get('tasks', w.task.id)).toMatchObject({ asset: asset.id, priority: 'high' })
  })
})

describe('reading the Issue Field definitions', () => {
  const stored = async (id: number) => (await get('task-connections', id)).issueFields as { defs?: unknown[]; readAt?: string; error?: unknown }

  it('keeps why a read failed (the kind and the HTTP status) and the last definitions; a read that works clears it', async () => {
    const w = await world({}, { fields: FIELDS })
    const conn = () => get('task-connections', w.conn.id)
    for (const [forced, error] of [
      [{ status: 403 }, { kind: 'forbidden', status: 403 }],
      [{ status: 403, headers: { 'x-accepted-github-permissions': 'issue_fields=read' } }, { kind: 'forbidden', status: 403, needs: 'issue_fields=read' }],
      [{ status: 404 }, { kind: 'not_found', status: 404 }],
      [{ throw: 'refused' }, { kind: 'refused' }],
      [{ throw: 'network' }, { kind: 'network' }],
    ] as const) {
      w.broker.forced.push(forced)
      await E.readFieldDefs(w.deps, await conn(), true)
      const s = await stored(w.conn.id)
      expect(s.error).toEqual({ ...error, at: expect.any(String) })
      expect(s.defs).toHaveLength(FIELDS.length)
    }
    await E.readFieldDefs(w.deps, await conn(), true)
    expect((await stored(w.conn.id)).error).toBeNull()
  })

  it('the first Create of a connection reads them first, so its issue gets the task’s values', async () => {
    const w = await world({}, { fields: FIELDS })
    await update('task-connections', w.conn.id, { issueFields: null })
    const t = await create('tasks', { project: w.project.id, title: 'First', status: 'in-progress', priority: 'medium', dueDate: '2026-12-24' })
    expect(await W.sendTask(w.deps, t.id, { repo: w.repoName })).toMatchObject({ kind: 'sent', issue: { number: 2 } })
    expect(w.repo.issues.find((i) => i.number === 2)!.fields).toEqual({ '13': 'Medium', '15': '2026-12-24' })
  })

  it('a Create answers exactly what it carried: custom values sent, or held when GitHub drops them', async () => {
    const w = await world({}, { fields: FIELDS })
    // Statuses on, so the step lands and only the custom value is in question.
    w.repo.statuses = true
    const t = await create('tasks', { project: w.project.id, title: 'Carried', status: 'todo', priority: 'medium' })
    const answer = await W.sendTask(w.deps, t.id, { repo: w.repoName })
    expect(answer).toMatchObject({ kind: 'sent', held: [] })
    expect((answer as { sent: string[] }).sent).toContain('priority')
    w.repo.fieldsIgnored = true
    const dropped = await W.sendTask(w.deps, (await create('tasks', { project: w.project.id, title: 'Dropped', status: 'todo', priority: 'medium' })).id, { repo: w.repoName })
    expect(dropped).toMatchObject({ kind: 'sent', held: [{ field: 'priority', why: 'not-read' }] })
    expect((dropped as { sent: string[] }).sent).not.toContain('priority')
  })

  it('a pass reads them for a connection that can create issues, linked or not; only Sync now reads within the hour', async () => {
    const w = await world({}, { fields: FIELDS })
    for (const l of await find('task-links', { task: { equals: w.task.id } })) await payload.delete({ collection: 'task-links', id: l.id, overrideAccess: true } as never)
    await update('task-connections', w.conn.id, { issueFields: null })
    let reads = 0
    const inner = w.broker.request.bind(w.broker)
    w.broker.request = async (r) => {
      if (r.path.startsWith('/user/issue-fields')) reads++
      return inner(r)
    }
    await E.syncConnection(w.deps, w.conn.id)
    expect(reads).toBe(1)
    expect((await stored(w.conn.id)).defs).toHaveLength(FIELDS.length)
    await E.syncConnection(w.deps, w.conn.id)
    expect(reads).toBe(1)
    await E.syncConnection(w.deps, w.conn.id, { forceFields: true })
    expect(reads).toBe(2)
  })

  it('Check again reads them and answers why it could not; only the reason leaves the server', async () => {
    const H = await import('@/tasks/httpSync')
    const R = await import('@/tasks/sync/runtime')
    const w = await world({}, { fields: FIELDS })
    R.setTaskSyncRuntime({ provider: w.deps.provider, accounts: w.deps.accounts, writer: w.deps.writer })
    const check = async () => (await (await H.handleWriteCheck(payload, String(w.conn.id), new Request('http://127.0.0.1:3000/x', { headers: { 'sec-fetch-site': 'same-origin' } }))).json()) as { connection: Record<string, unknown> }
    try {
      w.broker.issueFields = null
      const bad = await check()
      expect(bad.connection.fieldsError).toEqual({ kind: 'not_found', status: 404, at: expect.any(String) })
      expect(bad.connection).not.toHaveProperty('issueFields')
      w.broker.issueFields = FIELDS
      expect((await check()).connection.fieldsError).toBeNull()
    } finally {
      R.setTaskSyncRuntime(undefined)
    }
  })
})

describe('an issue the list leaves out, and one that is deleted', () => {
  const row = async (id: number) => {
    const link = (await find('task-links', { task: { equals: id } }))[0]!
    return { link, item: await get('remote-items', Number(link.remoteItem)) }
  }

  it('an empty issue list (a GitHub outage) marks nothing missing, and changes no task', async () => {
    const w = await world()
    const inner = w.broker.request.bind(w.broker)
    w.broker.request = async (r) => (/\/issues\?/.test(r.path) ? { status: 200, headers: {}, json: [] } : inner(r))
    expect((await E.syncConnection(w.deps, w.conn.id)).state).toBe('idle')
    const { link, item } = await row(w.task.id)
    expect(link.syncState).toBe('linked')
    expect(item.missing).toBeFalsy()
    expect((await get('tasks', w.task.id)).title).toBe('Walk')
    expect((await w.view()).canSend).toEqual({ ok: true })
  })

  it('a Send to a deleted issue (410) sends nothing, marks it missing and keeps the task; found again, it is linked again', async () => {
    const w = await world()
    await update('tasks', w.task.id, { title: 'Run' })
    w.issue1().fate = 'gone'
    expect(await W.sendTask(w.deps, w.task.id)).toEqual({ kind: 'not-sent', reason: 'not-found', held: [] })
    expect(w.writer.windows).toBe(0)
    const gone = await row(w.task.id)
    expect(gone.link).toMatchObject({ syncState: 'remote-missing', lastError: 'gone' })
    expect(gone.item.missing).toBe(true)
    expect((await get('tasks', w.task.id)).title).toBe('Run')
    expect((await w.view()).canSend).toEqual({ ok: false, why: 'not-found' })
    delete w.issue1().fate
    await w.sync()
    const back = await row(w.task.id)
    expect(back.link.syncState).toBe('linked')
    expect(back.item.missing).toBeFalsy()
    expect((await w.view()).pending).toEqual(['title'])
  })
})

describe('a GitHub field of a type GameGrid can’t use', () => {
  // Priority a multi-select (as an owner may make it), Due date a text field.
  const WRONG = FIELDS.map((f) => (f.id === 13 ? { ...f, data_type: 'multi_select' as const } : f.id === 15 ? { ...f, data_type: 'text' as const } : f)) as unknown as typeof FIELDS
  const WRONG_PRIORITY = { name: 'Priority', is: 'multi_select', needs: 'single_select' }

  it('a create leaves those fields out and sends the rest', async () => {
    const w = await world({}, { fields: WRONG })
    const t = await create('tasks', { project: w.project.id, title: 'Wall jump', status: 'in-progress', priority: 'high', startDate: '2026-12-05', dueDate: '2026-12-24', effort: 'Small' })
    expect(await W.sendTask(w.deps, t.id, { repo: w.repoName })).toMatchObject({ kind: 'sent', issue: { number: 2 } })
    expect(w.repo.issues.find((i) => i.number === 2)!.fields).toEqual({ '14': '2026-12-05', '16': 'Small' })
  })

  it('a linked Send goes without them, each marked; the status still closes and reopens the issue', async () => {
    const w = await world({}, { fields: WRONG })
    await update('tasks', w.task.id, { title: 'Run', status: 'in-progress', priority: 'high', dueDate: '2026-12-24', effort: 'Small' })
    const v = await w.view()
    expect(v.fields.priority).toMatchObject({ state: 'local-only', note: 'wrong-type', fieldType: WRONG_PRIORITY })
    expect(v.fields.dueDate).toMatchObject({ state: 'local-only', note: 'wrong-type', fieldType: { name: 'Due date', is: 'text', needs: 'date' } })
    expect(v.pending).toEqual(['title', 'effort'])
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title', 'effort'] })
    expect(w.issue1().fields).toEqual({ '16': 'Small' })
    expect(await get('tasks', w.task.id)).toMatchObject({ priority: 'high', dueDate: '2026-12-24' })
    await update('tasks', w.task.id, { status: 'done' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.issue1()).toMatchObject({ state: 'closed', state_reason: 'completed' })
    await update('tasks', w.task.id, { status: 'blocked' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.issue1().state).toBe('open')
    expect((await get('tasks', w.task.id)).status).toBe('blocked')
  })

  it('of two fields with the name, the usable one is used', async () => {
    const w = await world({}, { fields: [WRONG[1]!, { ...FIELDS[1]!, id: 22 }] as typeof FIELDS })
    const t = await create('tasks', { project: w.project.id, title: 'Two priorities', priority: 'high' })
    await W.sendTask(w.deps, t.id, { repo: w.repoName })
    expect(w.repo.issues.find((i) => i.number === 2)!.fields).toEqual({ '22': 'High' })
  })
})

describe('whether edits are allowed is what main grants now', () => {
  const BASE = 'http://127.0.0.1:3000'
  async function routes() {
    const H = await import('@/tasks/httpSync')
    const R = await import('@/tasks/sync/runtime')
    const w = await world()
    R.setTaskSyncRuntime({ provider: w.deps.provider, accounts: w.deps.accounts, writer: w.deps.writer })
    type Conn = { edits: string; mode: string; repos: { repoId: number; noGrant?: true }[] }
    const conn = async () => ((await (await H.handleListConnections(payload, new Request(`${BASE}/x?project=${w.project.id}`))).json()) as { connections: Conn[] }).connections[0]!
    const allow = async (repoId: number) =>
      (await (await H.handleUpdateConnection(payload, String(w.conn.id), new Request(`${BASE}/x`, { method: 'PATCH', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ allowRepo: repoId }) }))).json()) as { connection: Conn; addedGranted?: boolean }
    const github = async (taskId: number) => (await (await H.handleTaskGithub(payload, String(taskId))).json()) as { sync: { canSend: unknown } }
    return { w, conn, allow, github, done: () => R.setTaskSyncRuntime(undefined) }
  }

  it('a sign-out ends it: Settings and the page say so before a click; allowed again in main’s window, Send goes', async () => {
    const { w, conn, allow, github, done } = await routes()
    try {
      expect(await conn()).toMatchObject({ edits: 'on', mode: 'two-way', repos: [{ repoId: w.repoId }] })
      expect((await conn()).repos[0]!.noGrant).toBeUndefined()
      await update('tasks', w.task.id, { title: 'Run' })
      w.writer.granted.clear() // main's sign-out
      expect(await conn()).toMatchObject({ edits: 'on', repos: [{ noGrant: true }] })
      expect((await github(w.task.id)).sync.canSend).toEqual({ ok: false, why: 'no-grant' })
      const unlinked = await create('tasks', { project: w.project.id, title: 'New' })
      expect((await github(unlinked.id)).sync.canSend).toEqual({ ok: false, why: 'no-grant' })
      // Only looked at: nothing was stored, and nothing was granted by itself.
      expect((await get('task-connections', w.conn.id)).repos).toEqual([{ fullName: w.repoName, repoId: w.repoId }])
      expect(w.writer.granted.size).toBe(0)
      expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'not-sent', reason: 'no-grant' })

      w.writer.decide = 'cancel'
      expect((await allow(w.repoId)).addedGranted).toBe(false)
      expect((await conn()).repos[0]!.noGrant).toBe(true)
      w.writer.decide = 'send'
      expect(await allow(w.repoId)).toMatchObject({ addedGranted: true, connection: { edits: 'on' } })
      expect((await github(w.task.id)).sync.canSend).toEqual({ ok: true })
      expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'] })
    } finally {
      done()
    }
  })

  it('of two repos, the one main holds no grant for is marked, and a stored mark stays', async () => {
    const { w, conn, done } = await routes()
    try {
      const repos = [{ fullName: w.repoName, repoId: w.repoId }, { fullName: 'fake-org/other', repoId: 9999 }]
      await update('task-connections', w.conn.id, { repos })
      // Each repo's last read comes too: left out here (toEqual takes an undefined key as missing).
      expect((await conn()).repos.map((r) => ({ ...r, sync: undefined }))).toEqual([repos[0], { ...repos[1], noGrant: true }])
      await update('task-connections', w.conn.id, { repos: [{ ...repos[0], noGrant: true }, repos[1]] })
      expect((await conn()).repos.map((r) => r.noGrant)).toEqual([true, true])
      expect((await get('task-connections', w.conn.id)).repos).toEqual([{ ...repos[0], noGrant: true }, repos[1]])
    } finally {
      done()
    }
  })

  it('when main can’t be asked, nothing says edits are allowed', async () => {
    const { w, conn, github, done } = await routes()
    try {
      w.writer.state = async () => {
        throw new Error('no answer')
      }
      expect((await conn()).edits).toBe('unknown')
      expect((await github(w.task.id)).sync.canSend).toEqual({ ok: false, why: 'grant-unknown' })
      w.writer.state = async () => ({ stopped: true, repoIds: [] })
      expect((await conn()).edits).toBe('stopped')
      expect((await github(w.task.id)).sync.canSend).toEqual({ ok: false, why: 'stopped' })
    } finally {
      done()
    }
  })
})

describe('a description that differs only by spaces that mean nothing', () => {
  const MD = 'test \n\ntest \n\ntest '
  const docs = (texts: string[]) => ({ type: 'doc', content: texts.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) })
  /** The mirror row with its document, as the sync's Markdown worker makes it. */
  async function linked() {
    const { mdastToDoc } = await import('@/tasks/markdown')
    const { parseMarkdown } = await import('@/tasks/markdownParse')
    const w = await world({ body: MD })
    const link = async () => (await find('task-links', { task: { equals: w.task.id } }))[0]!
    const parsed = async (md: string) => update('remote-items', Number((await link()).remoteItem), { bodyMarkdown: md, bodyDoc: mdastToDoc(parseMarkdown(md), md) })
    await parsed(MD)
    return { w, link, parsed, item: async () => get('remote-items', Number((await link()).remoteItem)) }
  }

  it('is the same on both sides, and can be edited and sent', async () => {
    const { w, item } = await linked()
    await update('tasks', w.task.id, { description: docs(['test ', 'test ', 'test ']) })
    expect((await w.view()).fields.description?.state).toBe('same')
    await update('tasks', w.task.id, { description: docs(['test', 'test', 'test']) })
    expect((await w.view()).fields.description?.state).toBe('same')
    expect(W.bodyEditable(await item())).toEqual({ ok: true })
    await update('tasks', w.task.id, { title: 'Run', description: docs(['test', 'changed']) })
    expect((await w.view()).fields.description).toMatchObject({ state: 'changed' })
    expect((await w.view()).held).toEqual([])
  })

  it('a hard break made with spaces still can’t be sent', async () => {
    const { item, parsed } = await linked()
    await parsed('a  \nb')
    expect(W.bodyEditable(await item())).toEqual({ ok: false, why: 'does-not-round-trip' })
  })

  it('an edit pending since before this check is still unsent, not a conflict', async () => {
    const { createHash } = await import('node:crypto')
    const { w, link } = await linked()
    const l = await link()
    const old = `md:${createHash('sha256').update(MD).digest('hex').slice(0, 32)}`
    const base = l.base as { v: 2; local: Record<string, string>; remote: Record<string, string> }
    await update('task-links', l.id, { base: { ...base, local: { ...base.local, description: old }, remote: { ...base.remote, description: old } } })
    await update('tasks', w.task.id, { description: docs(['test', 'changed']) })
    expect((await w.view()).fields.description?.state).toBe('changed')
    await update('tasks', w.task.id, { description: docs(['test', 'test', 'test']) })
    expect((await w.view()).fields.description?.state).toBe('same')
  })
})

describe('GitHub’s built-in status is the step of open work', () => {
  const ST = { Backlog: { name: 'Backlog', category: 'backlog' }, Todo: { name: 'Todo', category: 'planned' }, 'In progress': { name: 'In progress', category: 'started' }, 'In review': { name: 'In review', category: 'started' } }
  /** In step with an issue whose status is `status`, its first read behind it. */
  async function stepped(status: keyof typeof ST, over: Partial<MockIssue> = {}) {
    const w = await world({ status: ST[status], ...over })
    w.repo.statuses = true
    const step = { Backlog: 'backlog', Todo: 'todo', 'In progress': 'in-progress', 'In review': 'in-review' }[status]
    if ((await get('tasks', w.task.id)).status !== step) {
      await update('tasks', w.task.id, { status: step })
      await w.sync()
    }
    expect((await w.view()).fields.status?.state).toBe('same')
    return w
  }
  const statusOf = async (id: number) => (await get('tasks', id)).status

  it.each([
    ['Backlog', 'backlog'],
    ['Todo', 'todo'],
    ['In progress', 'in-progress'],
    ['In review', 'in-review'],
  ] as const)('%s comes in as %s, and goes out again', async (name, status) => {
    const from = name === 'Todo' ? 'In review' : 'Todo'
    const w = await stepped(from)
    changeOnGithub(w.issue1(), { status: ST[name] })
    await w.sync()
    expect(await statusOf(w.task.id)).toBe(status)
    changeOnGithub(w.issue1(), { status: ST[from] })
    await w.sync()
    await update('tasks', w.task.id, { status })
    expect((await w.view()).pending).toEqual(['status'])
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.issue1().status).toEqual(ST[name])
    expect(w.issue1().state ?? 'open').toBe('open')
    expect((await w.view()).pending).toEqual([])
  })

  it('an unknown name counts by its category; a custom one GameGrid can’t place keeps the task’s step, marked', async () => {
    const w = await stepped('Todo')
    changeOnGithub(w.issue1(), { status: { name: 'Doing it', category: 'started' } })
    await w.sync()
    expect(await statusOf(w.task.id)).toBe('in-progress')
    changeOnGithub(w.issue1(), { status: { name: 'Odd', category: 'odd' } })
    await w.sync()
    expect(await statusOf(w.task.id)).toBe('in-progress')
    expect((await w.view()).fields.status).toMatchObject({ state: 'local-only', note: 'no-option' })
  })

  it('a repository with no status: the step stays here and says so; done still closes', async () => {
    const w = await world()
    await update('tasks', w.task.id, { status: 'in-review', title: 'Run' })
    expect((await w.view()).fields.status).toMatchObject({ state: 'local-only', note: 'no-status' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'] })
    await update('tasks', w.task.id, { status: 'done' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.issue1().state).toBe('closed')
  })

  it('the step survives a read without a status', async () => {
    const w = await stepped('Todo')
    const link = async () => (await find('task-links', { task: { equals: w.task.id } }))[0]!
    const item = Number((await link()).remoteItem)
    await update('remote-items', item, { statusName: null, statusCategory: null })
    delete w.issue1().status
    changeOnGithub(w.issue1(), { title: 'Again' })
    await w.sync()
    await update('tasks', w.task.id, { status: 'in-review' })
    changeOnGithub(w.issue1(), { status: ST.Todo })
    await w.sync()
    expect(await statusOf(w.task.id)).toBe('in-review')
    expect((await w.view()).pending).toEqual(['status'])
  })
})

describe('the first read of GitHub’s status, once per link', () => {
  const BACKLOG = { name: 'Backlog', category: 'backlog' }
  const REVIEW = { name: 'In review', category: 'started' }
  /** Linked before statuses were read, with the task's own step; then the issue turns out to have one. */
  async function before(status: string) {
    const w = await world()
    await update('tasks', w.task.id, { status })
    await w.sync()
    return w
  }
  const first = async (w: Awaited<ReturnType<typeof before>>, status: MockIssue['status']) => {
    changeOnGithub(w.issue1(), { status })
    await w.sync()
    return { status: (await get('tasks', w.task.id)).status, view: await w.view(), base: (await find('task-links', { task: { equals: w.task.id } }))[0]!.base as { step?: boolean } }
  }

  it('GitHub’s Backlog moves no task: its step is unsent, and sent when asked', async () => {
    const w = await before('in-progress')
    const got = await first(w, BACKLOG)
    expect(got).toMatchObject({ status: 'in-progress', base: { step: true } })
    expect(got.view.pending).toEqual(['status'])
    await w.sync()
    expect((await w.view()).pending).toEqual(['status'])
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.issue1().status).toEqual({ name: 'In progress', category: 'started' })
  })

  it('setting the task to the step GitHub already holds is in step, not a change to send', async () => {
    const w = await before('in-progress')
    await first(w, BACKLOG)
    expect((await w.view()).pending).toEqual(['status'])
    await update('tasks', w.task.id, { status: 'backlog' })
    const view = await w.view()
    expect(view.pending).toEqual([])
    expect(view.fields.status?.state).toBe('same')
    await w.sync()
    expect((await w.view()).fields.status?.state).toBe('same')
  })

  it('a To do task takes another step; the same step is in step; anything else is a conflict', async () => {
    expect(await first(await before('todo'), REVIEW)).toMatchObject({ status: 'in-review', view: { pending: [], conflicts: [] } })
    expect(await first(await before('in-review'), REVIEW)).toMatchObject({ status: 'in-review', view: { pending: [], conflicts: [] } })
    const c = await first(await before('blocked'), REVIEW)
    expect(c).toMatchObject({ status: 'blocked', view: { conflicts: ['status'] } })
  })

  it('a later Backlog is an ordinary change, also after a reopen on GitHub', async () => {
    const w = await before('in-review')
    await first(w, REVIEW)
    changeOnGithub(w.issue1(), { status: BACKLOG })
    await w.sync()
    expect((await get('tasks', w.task.id)).status).toBe('backlog')
    changeOnGithub(w.issue1(), { state: 'closed', state_reason: 'completed', status: { name: 'Done', category: 'completed' } })
    await w.sync()
    expect((await get('tasks', w.task.id)).status).toBe('done')
    changeOnGithub(w.issue1(), { state: 'open', state_reason: 'reopened', status: BACKLOG })
    await w.sync()
    expect((await get('tasks', w.task.id)).status).toBe('backlog')
  })

  it('closed as a duplicate reads as Cancelled, and a Send never turns it into something else', async () => {
    const w = await world()
    changeOnGithub(w.issue1(), { state: 'closed', state_reason: 'duplicate', status: { name: 'Duplicate', category: 'duplicate' } })
    await w.sync()
    expect((await get('tasks', w.task.id)).status).toBe('cancelled')
    await update('tasks', w.task.id, { title: 'Run' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'] })
    expect(w.issue1().state_reason).toBe('duplicate')
  })
})

describe('Blocked is In progress with the label', () => {
  const PROGRESS = { name: 'In progress', category: 'started' }
  async function blockedWorld() {
    const w = await world({ status: PROGRESS, labels: ['bug'] })
    await update('tasks', w.task.id, { status: 'in-progress' })
    await w.sync()
    return w
  }

  it('goes out as the label only, never as a label edit; done takes it off', async () => {
    const w = await blockedWorld()
    await update('tasks', w.task.id, { status: 'blocked' })
    expect((await w.view()).pending).toEqual(['status'])
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.issue1()).toMatchObject({ status: PROGRESS, labels: ['bug', 'blocked'] })
    expect((await w.view()).pending).toEqual([])
    await update('tasks', w.task.id, { status: 'done' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['status'] })
    expect(w.issue1()).toMatchObject({ state: 'closed', labels: ['bug'] })
  })

  it('comes in by its label, and goes back when GitHub takes it off; the labels field never sees it', async () => {
    const w = await blockedWorld()
    changeOnGithub(w.issue1(), { labels: ['bug', 'Blocked'] })
    await w.sync()
    expect((await get('tasks', w.task.id)).status).toBe('blocked')
    expect((await w.view()).fields.labels).toMatchObject({ state: 'same', remote: ['bug'] })
    changeOnGithub(w.issue1(), { labels: ['bug'] })
    await w.sync()
    expect((await get('tasks', w.task.id)).status).toBe('in-progress')
  })

  it('a task’s own label named blocked stays here, and is said', async () => {
    const w = await blockedWorld()
    const own = await create('task-labels', { project: w.project.id, name: 'Blocked' })
    const task = await get('tasks', w.task.id)
    await update('tasks', w.task.id, { labels: [...(task.labels as number[]), own.id], title: 'Run' })
    const v = await w.view()
    expect(v.pending).toEqual(['title'])
    expect(v.fields.status).toMatchObject({ labelStays: true })
    await W.sendTask(w.deps, w.task.id)
    expect(w.issue1().labels).toEqual(['bug'])
    changeOnGithub(w.issue1(), { labels: ['bug', 'art'] })
    await w.sync()
    expect((await get('tasks', w.task.id)).labels).toContain(own.id)
  })

  it('a conflict about it is a conflict of status only', async () => {
    const w = await blockedWorld()
    await update('tasks', w.task.id, { status: 'in-review' })
    changeOnGithub(w.issue1(), { labels: ['bug', 'blocked'] })
    await w.sync()
    expect((await w.view()).conflicts).toEqual(['status'])
  })
})

describe('a status GitHub doesn’t take', () => {
  it('leaves the rest sent and the step unsent, never the task overwritten; a reopen keeps its step', async () => {
    const w = await world({ status: { name: 'Todo', category: 'planned' } })
    w.repo.statusIgnored = true
    await update('tasks', w.task.id, { status: 'in-review', title: 'Run' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', held: [{ field: 'status', why: 'no-status' }] })
    expect(w.issue1()).toMatchObject({ title: 'Run', status: { name: 'Todo' } })
    expect((await get('tasks', w.task.id)).status).toBe('in-review')
    expect((await w.view()).pending).toEqual(['status'])
    // One pending change, sent again by nothing but a Send.
    const asked = w.writer.requests.length
    await w.sync()
    await E.syncConnection(w.deps, w.conn.id)
    expect(w.writer.requests).toHaveLength(asked)
    expect((await w.view()).pending).toEqual(['status'])

    const c = await world({ state: 'closed', state_reason: 'completed', status: { name: 'Done', category: 'completed' } })
    c.repo.statusIgnored = true
    await update('tasks', c.task.id, { status: 'in-progress' })
    expect(await W.sendTask(c.deps, c.task.id)).toMatchObject({ kind: 'sent', held: [{ field: 'status', why: 'no-status' }] })
    expect(c.issue1().state).toBe('open')
    expect((await get('tasks', c.task.id)).status).toBe('in-progress')
    expect((await c.view()).pending).toEqual(['status'])
  })

  it('a create sends the step with the issue; one GitHub ignores is unsent afterwards', async () => {
    const w = await world()
    w.repo.statuses = true
    const make = async (status: string) => {
      const t = await create('tasks', { project: w.project.id, title: status, status })
      const sent = await W.sendTask(w.deps, t.id, { repo: w.repoName })
      const link = (await find('task-links', { task: { equals: t.id } }))[0]!
      return { sent, issue: w.repo.issues.at(-1)!, status: (await get('tasks', t.id)).status, view: await W.syncView(payload, w.deps.writer, link, await get('remote-items', Number(link.remoteItem))) }
    }
    // `sent` is exactly what the create carried and GitHub took.
    expect(await make('in-review')).toMatchObject({ sent: { kind: 'sent', sent: ['title', 'status'], held: [] }, issue: { status: { name: 'In review' } }, status: 'in-review', view: { pending: [] } })
    expect(await make('blocked')).toMatchObject({ issue: { status: { name: 'In progress' }, labels: ['blocked'] }, status: 'blocked', view: { pending: [] } })
    w.repo.statusIgnored = true
    // A step GitHub didn't take is held, not claimed as sent.
    expect(await make('in-progress')).toMatchObject({ sent: { kind: 'sent', sent: ['title'], held: [{ field: 'status', why: 'no-status' }] }, issue: { status: { name: 'Backlog' } }, status: 'in-progress', view: { pending: ['status'] } })
  })
})

describe('an issue list that carries no status', () => {
  it('a linked issue known to have one is read on its own, so its step still comes in', async () => {
    const w = await world({ status: { name: 'Todo', category: 'planned' } })
    const inner = w.broker.request.bind(w.broker)
    w.broker.request = async (r) => {
      const res = await inner(r)
      if (!/\/issues\?/.test(r.path) || !Array.isArray(res.json)) return res
      return { ...res, json: (res.json as Record<string, unknown>[]).map(({ status: _status, ...rest }) => rest) }
    }
    changeOnGithub(w.issue1(), { status: { name: 'In review', category: 'started' } })
    await E.syncConnection(w.deps, w.conn.id)
    expect((await get('tasks', w.task.id)).status).toBe('in-review')
  })
})
