/**
 * GitHub issue writes from the server (src/tasks/sync/writes.ts; docs/integrations/github-two-way-sync.md
 * revision 7) against the fake GitHub (reads) and the fake of main's writer. No network, no real GitHub.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FakeGithubBroker, type MockIssue, type MockRepo } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-github-writes-')
let payload: Payload
let W: typeof import('@/tasks/sync/writes')
let P: typeof import('@/tasks/providers/github')
let GW: typeof import('@/tasks/providers/githubWriter')
beforeAll(async () => {
  payload = await boot()
  W = await import('@/tasks/sync/writes')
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
const get = async (collection: string, id: number) => (await find(collection, { id: { equals: id } }))[0]
let n = 0

async function world(issue: Partial<MockIssue> = {}, opts: { mode?: 'two-way' | 'read'; writer?: boolean } = {}) {
  const k = ++n
  const repoName = `fake-org/writes${k}`
  const repoId = 9100 + k
  const broker = new FakeGithubBroker()
  const repo: MockRepo = broker.addRepo(repoName, repoId, [{ number: 1, title: 'Walk', body: 'one', labels: ['bug'], assignees: [], updated_at: '2026-11-01T00:00:00Z', ...issue }])
  repo.labels = ['bug', 'art']
  const writer = new FakeGithubWriter(broker)
  writer.granted.add(repoId)
  const project = await create('projects', { name: `writes-${k}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', mode: opts.mode ?? 'two-way', repos: [{ fullName: repoName, repoId }] })
  const i = repo.issues[0]!
  const item = await create('remote-items', {
    connection: conn.id,
    remoteId: `I_writes_${k}`,
    repo: repoName,
    number: 1,
    kind: 'issue',
    state: i.state ?? 'open',
    title: i.title,
    bodyMarkdown: i.body ?? '',
    bodyTruncated: false,
    bodyDoc: i.body ? { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: i.body }] }] } : null,
    labels: i.labels ?? [],
    assignees: i.assignees ?? [],
  })
  const task = await create('tasks', { project: project.id, title: i.title })
  const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
  const deps = { payload, provider: P.createGithubProvider({ broker }), ...(opts.writer === false ? {} : { writer: GW.createGithubTaskWriter(writer) }), accounts: () => broker.accounts() }
  return { k, broker, repo, repoName, repoId, writer, project, conn, item, task, link, deps }
}
const sentEvents = async (taskRef: unknown) => find('task-events', { and: [{ task: { equals: taskRef } }, { source: { equals: 'sent' } }] })

describe('saving one field of a linked issue', () => {
  it('a title: sent, the task follows GitHub, and GitHub’s old value is kept in the change log', async () => {
    const w = await world()
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'saved', github: { title: { kind: 'text', text: 'Run' } } })
    expect(w.repo.issues[0]!.title).toBe('Run')
    expect((await get('tasks', w.task.id)).title).toBe('Run')
    expect((await get('remote-items', w.item.id)).title).toBe('Run')
    expect((await sentEvents(w.task.ref)).at(-1)).toMatchObject({ field: 'remote:title', from: { value: { title: 'Walk' } } })
  })

  it('GitHub changed since the edit began: a conflict with both values, no window, nothing sent', async () => {
    const w = await world()
    w.repo.issues[0]!.title = 'Sprint'
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'conflict', field: 'title', mine: { kind: 'text', text: 'Run' }, github: { kind: 'text', text: 'Sprint' } })
    expect(w.writer.windows).toBe(0)
    expect(w.writer.log).toHaveLength(0)
  })

  it('GitHub changed while main’s window was open: main’s last read refuses it as a conflict', async () => {
    const w = await world()
    w.writer.afterWindow = () => {
      w.repo.issues[0]!.title = 'Sprint'
    }
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toMatchObject({ kind: 'conflict', github: { kind: 'text', text: 'Sprint' } })
    expect(w.repo.issues[0]!.title).toBe('Sprint')
  })

  it('Cancel, an expired window, edits off, or no writer: nothing sent and the task unchanged', async () => {
    const w = await world()
    w.writer.decide = 'cancel'
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'not-sent', reason: 'cancelled' })
    w.writer.decide = 'expire'
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'not-sent', reason: 'expired' })
    const off = await world({}, { mode: 'read' })
    expect(await W.saveField(off.deps, off.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'not-sent', reason: 'no-grant' })
    const none = await world({}, { writer: false })
    expect(await W.saveField(none.deps, none.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'not-sent', reason: 'stopped' })
    expect((await get('tasks', w.task.id)).title).toBe('Walk')
    expect(w.writer.log).toHaveLength(0)
  })

  it('a label add GitHub drops (no push access) is saved as partly applied, with what GitHub holds', async () => {
    const w = await world()
    w.repo.noPush = true
    expect(await W.saveField(w.deps, w.task.id, { field: 'labels', element: 'art', present: true, began: false })).toEqual({ kind: 'saved', github: { labels: { kind: 'present', present: false } }, partly: ['labels'] })
  })

  it('an assignee is added and removed; another label changing meanwhile is no conflict', async () => {
    const w = await world()
    w.writer.afterWindow = () => {
      w.repo.issues[0]!.labels = []
    }
    expect(await W.saveField(w.deps, w.task.id, { field: 'labels', element: 'art', present: true, began: false })).toMatchObject({ kind: 'saved' })
    w.writer.afterWindow = undefined
    expect(await W.saveField(w.deps, w.task.id, { field: 'assignees', element: 'ada', present: true, began: false })).toMatchObject({ kind: 'saved' })
    expect(await W.saveField(w.deps, w.task.id, { field: 'assignees', element: 'ada', present: false, began: true })).toMatchObject({ kind: 'saved' })
    expect(w.repo.issues[0]).toMatchObject({ labels: ['art'], assignees: [] })
  })

  it('state: close as not planned', async () => {
    const w = await world()
    expect(await W.saveField(w.deps, w.task.id, { field: 'state', value: 'closed', reason: 'not_planned', began: { state: 'open', stateReason: null } })).toMatchObject({ kind: 'saved' })
    expect(w.repo.issues[0]).toMatchObject({ state: 'closed', state_reason: 'not_planned' })
  })

  it('a description: sent as GameGrid’s own Markdown; one not read in full is never editable here', async () => {
    const w = await world()
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] }
    expect(await W.saveField(w.deps, w.task.id, { field: 'body', value: doc as never, began: W.bodyHash('one') })).toMatchObject({ kind: 'saved' })
    expect(w.repo.issues[0]!.body).toBe('two')
    const cut = await world()
    await payload.update({ collection: 'remote-items', id: cut.item.id, data: { bodyTruncated: true }, depth: 0, overrideAccess: true } as never)
    expect(await W.saveField(cut.deps, cut.task.id, { field: 'body', value: doc as never, began: W.bodyHash('one') })).toEqual({ kind: 'not-sent', reason: 'invalid' })
    expect(cut.writer.windows).toBe(0)
  })

  it('a lost answer: the task shows what GitHub holds now, the person’s value is kept, nothing resent', async () => {
    const w = await world()
    w.writer.forced.push('lost-landed')
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'unknown', github: { kind: 'text', text: 'Run' } })
    expect((await get('tasks', w.task.id)).title).toBe('Run')
    expect((await sentEvents(w.task.ref)).at(-1)).toMatchObject({ field: 'remote:title:unsure', to: { value: { kind: 'text', text: 'Run' } } })
    expect(w.writer.log).toHaveLength(1)
  })
})

describe('while main’s window is open, the task can change', () => {
  it('deleted: the write still settles, nothing is recorded on a missing task, nothing is re-linked', async () => {
    const w = await world()
    let gone: Promise<unknown> | undefined
    w.writer.afterWindow = () => {
      gone = payload.delete({ collection: 'tasks', id: w.task.id, overrideAccess: true } as never)
    }
    const answer = await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })
    await gone
    expect(answer.kind).toBe('saved')
    expect(await find('tasks', { id: { equals: w.task.id } })).toHaveLength(0)
    expect(await find('task-links', { task: { equals: w.task.id } })).toHaveLength(0)
  })

  it('moved to another project: it was unlinked by the move, and the result is not applied to it', async () => {
    const w = await world()
    const elsewhere = await create('projects', { name: `writes-to-${w.k}-${Date.now()}` })
    let moved: Promise<unknown> | undefined
    w.writer.afterWindow = () => {
      moved = payload.update({ collection: 'tasks', id: w.task.id, data: { project: elsewhere.id }, overrideAccess: true } as never)
    }
    await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })
    await moved
    expect(await find('task-links', { task: { equals: w.task.id } })).toHaveLength(0)
    expect((await get('tasks', w.task.id)).title).toBe('Walk')
  })

  it('unlinked: the result is not applied to the task, and it isn’t linked again', async () => {
    const w = await world()
    let gone: Promise<unknown> | undefined
    w.writer.afterWindow = () => {
      gone = payload.delete({ collection: 'task-links', id: w.link.id, overrideAccess: true } as never)
    }
    await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })
    await gone
    expect(await find('task-links', { task: { equals: w.task.id } })).toHaveLength(0)
    expect((await get('tasks', w.task.id)).title).toBe('Walk')
  })

  it('disconnected during a create: the new issue is never lost, it is named in the answer and the task’s change log', async () => {
    const w = await world()
    const fresh = await create('tasks', { project: w.project.id, title: 'Brand new' })
    let gone: Promise<unknown> | undefined
    w.writer.afterWindow = () => {
      gone = payload.delete({ collection: 'task-connections', id: w.conn.id, overrideAccess: true } as never)
    }
    const answer = await W.createIssue(w.deps, fresh.id, w.repoName)
    await gone
    expect(answer).toMatchObject({ kind: 'saved', issue: { number: 2, url: `https://github.com/${w.repoName}/issues/2` } })
    expect((await sentEvents(fresh.ref)).at(-1)).toMatchObject({ field: 'remote-created', to: { repo: w.repoName, number: 2 } })
  })
})

describe('creating an issue from a task', () => {
  it('creates it, links it, and clears the marker', async () => {
    const w = await world()
    const t = await create('tasks', { project: w.project.id, title: 'Brand new' })
    expect(await W.createIssue(w.deps, t.id, w.repoName)).toMatchObject({ kind: 'saved', issue: { number: 2 } })
    const link = (await find('task-links', { task: { equals: t.id } }))[0]
    expect((await get('remote-items', Number(link.remoteItem))).number).toBe(2)
    expect((await get('task-connections', w.conn.id)).pendingCreates).toEqual([])
  })

  it('a lost answer keeps the marker: the next Create warns "may already exist" until Create anyway', async () => {
    const w = await world()
    const t = await create('tasks', { project: w.project.id, title: 'Maybe made' })
    w.writer.forced.push('lost-landed')
    const lost = await W.createIssue(w.deps, t.id, w.repoName)
    expect(lost).toEqual({ kind: 'unknown', create: { issuesUrl: `https://github.com/${w.repoName}/issues` } })
    expect(await W.createIssue(w.deps, t.id, w.repoName)).toEqual(lost)
    expect(w.writer.log).toHaveLength(1)
    expect(await W.createIssue(w.deps, t.id, w.repoName, { anyway: true })).toMatchObject({ kind: 'saved' })
    expect(w.writer.log).toHaveLength(2)
  })
})

describe('Use GitHub’s, the people picker and the setup check (UX/UI’s gaps)', () => {
  it('Use GitHub’s keeps the person’s value in the change log and the task takes GitHub’s', async () => {
    const w = await world()
    w.repo.issues[0]!.title = 'Sprint'
    expect(await W.useRemote(w.deps, w.task.id, 'title', undefined, { kind: 'text', text: 'Run' })).toEqual({ kind: 'saved', github: {} })
    expect((await get('tasks', w.task.id)).title).toBe('Sprint')
    expect((await sentEvents(w.task.ref)).at(-1)).toMatchObject({ field: 'remote:title:mine-kept', to: { value: { kind: 'text', text: 'Run' } } })
  })

  it('the provider reads visibility and push access, the assignable people (capped), and the App’s Issues permission', async () => {
    const w = await world()
    w.repo.visibility = 'public'
    w.repo.assignable = ['ada', 'bo', 'cy']
    const p = w.deps.provider
    expect(await p.repoInfo!('github-app:default', w.repoName)).toEqual({ visibility: 'public', push: true })
    w.repo.noPush = true
    expect(await p.repoInfo!('github-app:default', w.repoName)).toEqual({ visibility: 'public', push: false })
    expect(await p.assignees!('github-app:default', w.repoName, 500)).toEqual({ logins: ['ada', 'bo', 'cy'], capped: false })
    expect(await p.assignees!('github-app:default', w.repoName, 2)).toEqual({ logins: ['ada', 'bo'], capped: true })
    expect(await p.appCanWriteIssues!('github-app:default')).toBe(true)
    w.broker.issuesPermission = 'read'
    expect(await p.appCanWriteIssues!('github-app:default')).toBe(false)
  })

  it('the people list puts matched profiles first', async () => {
    const H = await import('@/tasks/httpSync')
    const R = await import('@/tasks/sync/runtime')
    const w = await world()
    w.repo.assignable = ['zed', 'ada']
    const profile = await create('profiles', { name: `Ada ${w.k}` })
    await payload.update({ collection: 'task-connections', id: w.conn.id, data: { loginMap: [{ login: 'zed', profile: profile.id }] }, depth: 0, overrideAccess: true } as never)
    R.setTaskSyncRuntime({ provider: w.deps.provider, accounts: w.deps.accounts, writer: GW.createGithubTaskWriter(w.writer) })
    try {
      const res = await H.handleAssignable(payload, String(w.conn.id), new Request(`http://127.0.0.1:3000/runtime/task-connections/${w.conn.id}/assignable?repo=${w.repoName}`, { headers: { 'sec-fetch-site': 'same-origin' } }))
      expect(await res.json()).toMatchObject({ people: [{ login: 'zed', profile: { id: profile.id, name: `Ada ${w.k}` } }, { login: 'ada' }], capped: false })
    } finally {
      R.setTaskSyncRuntime(undefined)
    }
  })
})

describe('turning edits on and off', () => {
  it('on: only main’s grant turns it on; off: revoked repo by repo, except one another connection still uses', async () => {
    const w = await world({}, { mode: 'read' })
    w.writer.granted.clear()
    w.writer.decide = 'cancel'
    expect(await W.setEdits(w.deps, w.conn.id, true)).toEqual({ on: false, granted: false })
    expect((await get('task-connections', w.conn.id)).mode).toBe('read')
    w.writer.decide = 'send'
    expect(await W.setEdits(w.deps, w.conn.id, true)).toEqual({ on: true, granted: true })
    expect((await get('task-connections', w.conn.id)).mode).toBe('two-way')
    // Another project's connection, same account, edits on, using the same repo.
    const other = await create('projects', { name: `writes-other-${w.k}-${Date.now()}` })
    await create('task-connections', { project: other.id, provider: 'github', accountId: 'github-app:default', mode: 'two-way', repos: [{ fullName: w.repoName, repoId: w.repoId }] })
    expect(await W.setEdits(w.deps, w.conn.id, false)).toEqual({ on: false })
    expect(w.writer.granted.has(w.repoId)).toBe(true) // still used: kept
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'not-sent', reason: 'no-grant' }) // refused here anyway
  })
})

describe('the review of 5cfa0b9', () => {
  const engine = () => import('@/tasks/sync/engine')
  const syncDeps = (w: Awaited<ReturnType<typeof world>>) => ({ payload, provider: w.deps.provider, accounts: w.deps.accounts })

  it('a create whose read afterwards fails keeps a marker with its number; the next sync links it, and Create never sends twice', async () => {
    const w = await world()
    const t = await create('tasks', { project: w.project.id, title: 'Made, then offline' })
    w.writer.afterMainRead = () => {
      w.broker.forced.push({ throw: 'network' }, { throw: 'network' }, { throw: 'network' })
    }
    expect(await W.createIssue(w.deps, t.id, w.repoName)).toMatchObject({ kind: 'saved', issue: { number: 2 } })
    w.writer.afterMainRead = undefined
    w.broker.forced = []
    expect(await find('task-links', { task: { equals: t.id } })).toEqual([])
    expect((await get('task-connections', w.conn.id)).pendingCreates).toMatchObject([{ task: t.id, repo: w.repoName, number: 2 }])
    // Create again: links what exists, and sends nothing.
    const again = await create('tasks', { project: w.project.id, title: 'Made, then offline 2' })
    w.writer.afterMainRead = () => {
      w.broker.forced.push({ throw: 'network' }, { throw: 'network' }, { throw: 'network' })
    }
    await W.createIssue(w.deps, again.id, w.repoName)
    w.writer.afterMainRead = undefined
    w.broker.forced = []
    const writes = w.writer.log.length
    expect(await W.createIssue(w.deps, again.id, w.repoName)).toMatchObject({ kind: 'saved', issue: { number: 3 } })
    expect(w.writer.log).toHaveLength(writes)
    expect(await find('task-links', { task: { equals: again.id } })).toHaveLength(1)
    // The sync finishes the first.
    const E = await engine()
    await E.syncConnection(syncDeps(w), w.conn.id)
    const link = (await find('task-links', { task: { equals: t.id } }))[0]
    expect((await get('remote-items', Number(link!.remoteItem))).number).toBe(2)
    expect((await get('task-connections', w.conn.id)).pendingCreates).toEqual([])
  })

  it('a description GitHub now holds past what GameGrid reads in full is never overwritten (Send mine after a conflict)', async () => {
    const w = await world()
    const long = 'x'.repeat(70_000)
    w.repo.issues[0]!.body = long
    w.repo.issues[0]!.updated_at = '2026-11-02T00:00:00Z'
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'mine' }] }] }
    // Edited from what the conflict prompt showed: the description as GameGrid read it, cut.
    expect(await W.saveField(w.deps, w.task.id, { field: 'body', value: doc as never, began: W.bodyHash(long.slice(0, 65_536)) })).toEqual({ kind: 'not-sent', reason: 'too-long' })
    expect(w.writer.windows).toBe(0)
    expect(w.repo.issues[0]!.body).toBe(long)
    expect(W.bodyEditable(await get('remote-items', w.item.id))).toMatchObject({ ok: false })
  })

  it('a repo added while edits are on is never written until main grants it', async () => {
    const w = await world()
    await payload.update({ collection: 'task-connections', id: w.conn.id, data: { repos: [{ fullName: w.repoName, repoId: w.repoId, noGrant: true }] }, depth: 0, overrideAccess: true } as never)
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toEqual({ kind: 'not-sent', reason: 'no-grant' })
    const t = await create('tasks', { project: w.project.id, title: 'New here' })
    expect(await W.createIssue(w.deps, t.id, w.repoName)).toEqual({ kind: 'not-sent', reason: 'no-grant' })
    expect(w.writer.windows).toBe(0)
    w.writer.decide = 'cancel'
    expect(await W.grantAdded(w.deps, w.conn.id, [w.repoId])).toEqual({ granted: false })
    expect((await get('task-connections', w.conn.id)).repos).toEqual([{ fullName: w.repoName, repoId: w.repoId, noGrant: true }])
    w.writer.decide = 'send'
    expect(await W.grantAdded(w.deps, w.conn.id, [w.repoId])).toEqual({ granted: true })
    expect((await get('task-connections', w.conn.id)).repos).toEqual([{ fullName: w.repoName, repoId: w.repoId }])
    expect(await W.saveField(w.deps, w.task.id, { field: 'title', value: 'Run', began: 'Walk' })).toMatchObject({ kind: 'saved' })
  })

  it('a linked description stored before 1.1 (flagged) is read again in full; one over the limit is asked for once a day, not every pass', async () => {
    const w = await world()
    await payload.update({ collection: 'remote-items', id: w.item.id, data: { bodyTruncated: true, remoteId: `I_${w.repoId}_1` }, depth: 0, overrideAccess: true } as never)
    expect(W.bodyEditable(await get('remote-items', w.item.id))).toEqual({ ok: false, why: 'not-read-yet' })
    const E = await engine()
    await E.rereadIfNeeded(syncDeps(w), w.conn.id)
    expect((await get('remote-items', w.item.id)).bodyTruncated).toBe(false)
    expect(W.bodyEditable(await get('remote-items', w.item.id))).toEqual({ ok: true })

    const big = await world()
    big.repo.issues[0]!.body = 'y'.repeat(70_000)
    await payload.update({ collection: 'remote-items', id: big.item.id, data: { bodyTruncated: true, remoteId: `I_${big.repoId}_1` }, depth: 0, overrideAccess: true } as never)
    await E.rereadIfNeeded(syncDeps(big), big.conn.id)
    expect((await get('remote-items', big.item.id)).bodyTruncated).toBe(true)
    const calls = big.broker.calls.length
    await E.rereadIfNeeded(syncDeps(big), big.conn.id)
    expect(big.broker.calls).toHaveLength(calls)
  })

  it('edits off: the next sync reads nothing again', async () => {
    const w = await world({}, { mode: 'read' })
    await payload.update({ collection: 'remote-items', id: w.item.id, data: { bodyTruncated: true, remoteId: `I_${w.repoId}_1` }, depth: 0, overrideAccess: true } as never)
    const E = await engine()
    await E.rereadIfNeeded(syncDeps(w), w.conn.id)
    expect((await get('remote-items', w.item.id)).bodyTruncated).toBe(true)
  })
})

describe('the last round on 9459542', () => {
  const engine = () => import('@/tasks/sync/engine')

  it('A: a created issue deleted before it was linked frees the task: Create says so and clears the marker, the sync does too, and a new create can go', async () => {
    const w = await world()
    const t = await create('tasks', { project: w.project.id, title: 'Made, then deleted' })
    await payload.update({ collection: 'task-connections', id: w.conn.id, data: { pendingCreates: [{ task: t.id, repo: w.repoName, at: '2026-11-30T00:00:00Z', number: 7 }] }, depth: 0, overrideAccess: true } as never)
    // #7 isn't on GitHub (deleted or transferred): the next Create says so and sends nothing.
    expect(await W.createIssue(w.deps, t.id, w.repoName)).toEqual({ kind: 'not-sent', reason: 'not-found' })
    expect(w.writer.log).toHaveLength(0)
    expect((await get('task-connections', w.conn.id)).pendingCreates).toEqual([])
    expect(await W.createIssue(w.deps, t.id, w.repoName)).toMatchObject({ kind: 'saved', issue: { number: 2 } })
    expect(w.writer.log).toHaveLength(1)
    // The sync clears such a marker by itself.
    const u = await create('tasks', { project: w.project.id, title: 'Also deleted' })
    await payload.update({ collection: 'task-connections', id: w.conn.id, data: { pendingCreates: [{ task: u.id, repo: w.repoName, at: '2026-11-30T00:00:00Z', number: 8 }] }, depth: 0, overrideAccess: true } as never)
    const E = await engine()
    await E.syncConnection({ payload, provider: w.deps.provider, accounts: w.deps.accounts }, w.conn.id)
    expect((await get('task-connections', w.conn.id)).pendingCreates).toEqual([])
  })

  it('B: a description over the limit is "cut", never "not read yet", and a save of it is GameGrid’s own refusal', async () => {
    const w = await world()
    w.repo.issues[0]!.body = 'z'.repeat(70_000)
    w.repo.issues[0]!.updated_at = '2026-11-02T00:00:00Z'
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'mine' }] }] }
    expect(await W.saveField(w.deps, w.task.id, { field: 'body', value: doc as never, began: W.bodyHash('z'.repeat(65_536)) })).toEqual({ kind: 'not-sent', reason: 'too-long' })
    expect(W.bodyEditable(await get('remote-items', w.item.id))).toEqual({ ok: false, why: 'cut' })
  })

  it('C: turning edits on keeps a repo added and a rename made while the grant window was open', async () => {
    const w = await world({}, { mode: 'read' })
    w.writer.granted.clear()
    const added = { fullName: `${w.repoName}-art`, repoId: w.repoId + 500, noGrant: true }
    const realGrant = w.writer.requestGrant.bind(w.writer)
    w.writer.requestGrant = async (accountId: string, repoIds: number[]) => {
      // While main's window is open: the repo is renamed by a sync, and another is added.
      await payload.update({ collection: 'task-connections', id: w.conn.id, data: { repos: [{ fullName: `${w.repoName}-renamed`, repoId: w.repoId }, added] }, depth: 0, overrideAccess: true } as never)
      return realGrant(accountId, repoIds)
    }
    expect(await W.setEdits(w.deps, w.conn.id, true)).toEqual({ on: true, granted: true })
    const conn = await get('task-connections', w.conn.id)
    expect(conn.mode).toBe('two-way')
    expect(conn.repos).toEqual([{ fullName: `${w.repoName}-renamed`, repoId: w.repoId }, added])
  })
})

describe('D: a repo added while edits are on, in Settings and on the page', () => {
  it('is marked until granted; Create says "no grant" when no repo is granted; "Allow edits for this repo" grants it alone', async () => {
    const H = await import('@/tasks/httpSync')
    const R = await import('@/tasks/sync/runtime')
    const w = await world()
    const base = 'http://127.0.0.1:3000'
    const patch = (body: unknown) => H.handleUpdateConnection(payload, String(w.conn.id), new Request(`${base}/runtime/task-connections/${w.conn.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) }))
    const view = async (taskId: number) => (await (await H.handleTaskGithub(payload, String(taskId))).json()) as { writes: { canWrite: unknown; repos?: string[] } }
    const added = { fullName: `${w.repoName}-art`, repoId: w.repoId + 700 }
    R.setTaskSyncRuntime({ provider: w.deps.provider, accounts: w.deps.accounts, writer: GW.createGithubTaskWriter(w.writer) })
    try {
      // Added while edits are on; the person cancels main's window.
      w.writer.decide = 'cancel'
      const res = await patch({ repos: [{ fullName: w.repoName, repoId: w.repoId }, added] })
      expect(await res.json()).toMatchObject({ addedGranted: false, connection: { repos: [{ fullName: w.repoName, repoId: w.repoId }, { ...added, noGrant: true }] } })
      const unlinked = await create('tasks', { project: w.project.id, title: 'Not on GitHub yet' })
      expect((await view(unlinked.id)).writes).toMatchObject({ canWrite: { ok: true }, repos: [w.repoName] })
      // With no repo granted, Create is not offered.
      await payload.update({ collection: 'task-connections', id: w.conn.id, data: { repos: [{ fullName: w.repoName, repoId: w.repoId, noGrant: true }, { ...added, noGrant: true }] }, depth: 0, overrideAccess: true } as never)
      expect((await view(unlinked.id)).writes).toMatchObject({ canWrite: { ok: false, why: 'no-grant' }, repos: [] })
      // "Allow edits for this repo": main's window for that repo alone.
      w.writer.decide = 'send'
      const allowed = await (await patch({ allowRepo: added.repoId })).json()
      expect(allowed).toMatchObject({ addedGranted: true, connection: { repos: [{ fullName: w.repoName, repoId: w.repoId, noGrant: true }, added] } })
      expect(w.writer.granted.has(added.repoId)).toBe(true)
      // A repo that isn't waiting for a grant is refused.
      expect((await patch({ allowRepo: added.repoId })).status).toBe(409)
    } finally {
      R.setTaskSyncRuntime(undefined)
    }
  })
})

describe('the shared layer names no tracker (docs/integrations/adding-a-tracker.md)', () => {
  it('writes.ts and the screens’ types import no GitHub module: only the TaskWriter and TaskProvider interfaces', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    for (const f of ['src/tasks/sync/writes.ts', 'src/tasks/sync/screenTypes.ts']) {
      const src = fs.readFileSync(path.join(process.cwd(), f), 'utf8')
      const imports = [...src.matchAll(/^import[^'\n]*'([^']+)'/gm)].map((m) => m[1])
      expect(imports.filter((i) => /github/i.test(i)), f).toEqual([])
    }
  })
})
