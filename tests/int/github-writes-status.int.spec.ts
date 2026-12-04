/**
 * GitHub's built-in issue status in main's writes (public preview, API version 2026-03-10): the open steps only
 * (src/github/writeOps.ts ISSUE_STATUSES), read in main's own reads and the broker's two issue routes, sent as a
 * PATCH of its own after everything else on an update (in the POST body on a create), shown in the window as a
 * line of its own, and read back: a status GitHub ignored or refused is `statusUnsent`, never the whole Send.
 * Mock GitHub only.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { writeModel } from '@/desktop/confirmModel'
import { ISSUE_STATUSES, parseWriteRequest } from '@/github/writeOps'

import { createWriteGithub, createWriteHarness, FULL, ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'
import { json } from '../helpers/fixturesGit'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

const slept: number[] = []
async function ready(opts: HarnessOptions = {}): Promise<WriteHarness> {
  slept.length = 0
  const h = createWriteHarness(createWriteGithub(), { ...opts, writer: { sleep: async (ms: number) => void slept.push(ms), ...opts.writer } })
  made.push(h)
  await h.setup()
  return h
}
const none = { labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }
const rawUpdate = (args: Record<string, unknown>, snapshot: Record<string, unknown> = { status: 'Backlog' }) => ({ accountId: 'a', op: 'issue.update', args: { repoId: 1, number: 2, ...none, ...args }, expected: { snapshot } })
const patches = (h: WriteHarness) => h.gh.writes().filter((w) => w.method === 'PATCH')

describe('the contract', () => {
  it('has the four open steps, and no closing one', () => {
    expect([...ISSUE_STATUSES]).toEqual(['Backlog', 'Todo', 'In progress', 'In review'])
  })

  it('an update may carry only a status, and its snapshot must say what the status was', () => {
    expect(parseWriteRequest(rawUpdate({ status: 'In review' })).op).toBe('issue.update')
    expect(parseWriteRequest(rawUpdate({ status: 'In review' }, { status: null })).op).toBe('issue.update')
    expect(() => parseWriteRequest(rawUpdate({ status: 'In review' }, {}))).toThrow()
  })

  it.each(['Done', 'Not planned', 'Duplicate', 'in review', 'Blocked', ''])('refuses %j: only the open steps are sent', (status) => {
    expect(() => parseWriteRequest(rawUpdate({ status }))).toThrow()
  })

  it('refuses a status together with a close, and allows one with a reopen', () => {
    const close = { state: { state: 'closed', stateReason: 'completed' } }
    expect(() => parseWriteRequest(rawUpdate({ ...close, status: 'In review' }, { state: { state: 'open', stateReason: null }, status: 'Backlog' }))).toThrow()
    const reopen = { state: { state: 'open', stateReason: null } }
    expect(parseWriteRequest(rawUpdate({ ...reopen, status: 'In review' }, { state: { state: 'closed', stateReason: 'completed' }, status: 'Done' })).op).toBe('issue.update')
  })

  it('a create may carry one', () => {
    const create = { accountId: 'a', op: 'issue.create', args: { repoId: 1, title: 't', body: '', labels: [], assignees: [], status: 'Todo' }, expected: null }
    expect(parseWriteRequest(create).op).toBe('issue.create')
    expect(() => parseWriteRequest({ ...create, args: { ...create.args, status: 'Done' } })).toThrow()
  })
})

describe('an update with a status', () => {
  it('sends it as one PATCH on the newer API version, and reads it back', async () => {
    const h = await ready()
    const out = await h.writer.write(h.update(1, { status: 'In review' }))
    expect(out).toMatchObject({ kind: 'sent', applied: { status: 'In review' } })
    expect(out.kind === 'sent' && out.applied.statusUnsent).toBeFalsy()
    expect(h.gh.writes().map((w) => [w.method, w.body, w.headers['x-github-api-version']])).toEqual([['PATCH', '{"status":"In review"}', '2026-03-10']])
  })

  it('reads the issue on the newer version, so its status is there', async () => {
    const h = await ready()
    h.ui.state.click = 'cancel'
    await h.writer.write(h.update(1, { status: 'Todo' }))
    const reads = h.gh.seen.filter((r) => r.method === 'GET' && r.path === `/repos/${FULL}/issues/1`)
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every((r) => r.headers['x-github-api-version'] === '2026-03-10')).toBe(true)
  })

  it('shows it as a line of its own: what it is now, and what it becomes', async () => {
    const h = await ready()
    h.gh.issue(1).status = 'Backlog'
    h.ui.state.click = 'cancel'
    await h.writer.write(h.update(1, { status: 'In review' }))
    const model = writeModel(h.ui.writes[0]!)
    expect(model.blocks).toHaveLength(1)
    expect(model.blocks[0]).toMatchObject({ label: 'Status', text: 'In review', current: 'Backlog' })
  })

  it('goes last and alone, after the other changes, so a refusal can never hold them back', async () => {
    const h = await ready()
    const out = await h.writer.write(h.update(1, { title: 'New title', labelsAdd: ['art'], status: 'In progress' }))
    expect(out).toMatchObject({ kind: 'sent', applied: { title: 'New title', status: 'In progress' } })
    expect(h.gh.writes().map((w) => [w.method, w.path.slice(`/repos/${FULL}`.length), w.body, w.headers['x-github-api-version']])).toEqual([
      ['PATCH', '/issues/1', '{"title":"New title"}', '2022-11-28'],
      ['POST', '/issues/1/labels', '{"labels":["art"]}', '2022-11-28'],
      ['PATCH', '/issues/1', '{"status":"In progress"}', '2026-03-10'],
    ])
    expect(slept).toEqual([1000, 1000])
  })

  it('a reopen and a status are two calls, the reopen first, shown as two changes', async () => {
    const h = await ready()
    h.gh.issue(2).state = 'closed'
    h.gh.issue(2).state_reason = 'completed'
    h.ui.state.click = 'cancel'
    const request = h.update(2, { state: { state: 'open', stateReason: null }, status: 'In review' })
    await h.writer.write(request)
    expect(writeModel(h.ui.writes[0]!).blocks.map((b) => [b.label, b.text])).toEqual([
      ['State', 'Open'],
      ['Status', 'In review'],
    ])
    h.ui.state.click = 'send'
    expect(await h.writer.write(request)).toMatchObject({ kind: 'sent', applied: { state: 'open', status: 'In review' } })
    expect(patches(h).map((w) => w.body)).toEqual(['{"state":"open"}', '{"status":"In review"}'])
  })

  it('is a conflict when the status changed on GitHub since the person read it', async () => {
    const h = await ready()
    const request = h.update(1, { status: 'In review' })
    h.gh.issue(1).status = 'Todo'
    expect(await h.writer.write(request)).toMatchObject({ kind: 'conflict', current: { status: 'Todo' } })
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('a status GitHub did not take is only unsent', () => {
  it('ignored (no statuses in this repository): the rest is sent, the status is unsent', async () => {
    const h = await ready()
    h.gh.repo.statuses = false
    const out = await h.writer.write(h.update(1, { title: 'New title', status: 'In review' }))
    expect(out).toMatchObject({ kind: 'sent', applied: { title: 'New title', statusUnsent: true } })
    expect(h.gh.issue(1).title).toBe('New title')
  })

  it('refused after the first call: the first call stands, the status is unsent, not the whole Send', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'PATCH' && (r.body ?? '').includes('"status"') ? json({ message: 'Validation Failed' }, { status: 422 }) : undefined))
    const out = await h.writer.write(h.update(1, { title: 'New title', status: 'In review' }))
    expect(out).toMatchObject({ kind: 'sent', applied: { title: 'New title', statusUnsent: true } })
    expect(h.gh.issue(1).title).toBe('New title')
  })

  it('refused on its own (nothing else to send): not sent, as any refused write', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'PATCH' ? json({ message: 'Validation Failed' }, { status: 422 }) : undefined))
    expect(await h.writer.write(h.update(1, { status: 'In review' }))).toEqual({ kind: 'not_sent', reason: 'invalid' })
  })

  it('a Send with nothing left to send is "nothing", not a refused value, and asks GitHub for nothing', async () => {
    const logged: string[] = []
    const h = await ready({ writer: { log: (l: string) => void logged.push(l) } } as HarnessOptions)
    const out = await h.writer.write(h.update(1, {}))
    expect(out).toEqual({ kind: 'not_sent', reason: 'nothing' })
    expect(logged).toEqual(['github write not sent: nothing to send: the update holds no change'])
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('an answer lost after it landed: the read says it did, so nothing is unsent', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => {
      if (r.method !== 'PATCH' || !(r.body ?? '').includes('"status"')) return undefined
      h.gh.route(r)
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
    })
    const out = await h.writer.write(h.update(1, { title: 'New title', status: 'In review' }))
    expect(out).toMatchObject({ kind: 'sent', applied: { title: 'New title', status: 'In review' } })
    expect(out.kind === 'sent' && out.applied.statusUnsent).toBeFalsy()
  })

  it('an answer lost before it landed: unsent', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => {
      if (r.method === 'PATCH' && (r.body ?? '').includes('"status"')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
      return undefined
    })
    expect(await h.writer.write(h.update(1, { title: 'New title', status: 'In review' }))).toMatchObject({ kind: 'sent', applied: { title: 'New title', statusUnsent: true } })
  })
})

describe('a create with a status', () => {
  const create = (h: WriteHarness, status: string) => h.req('issue.create', { title: 'T', body: '', labels: [], assignees: [], status })

  it('carries it in the POST, on the newer version, and reads it back', async () => {
    const h = await ready()
    const out = await h.writer.write(create(h, 'Todo'))
    expect(out).toMatchObject({ kind: 'sent', applied: { status: 'Todo' } })
    expect(h.gh.writes().map((w) => [w.method, JSON.parse(w.body!).status, w.headers['x-github-api-version']])).toEqual([['POST', 'Todo', '2026-03-10']])
  })

  it('shows it in the window', async () => {
    const h = await ready()
    h.ui.state.click = 'cancel'
    await h.writer.write(create(h, 'In progress'))
    expect(writeModel(h.ui.writes[0]!).blocks.map((b) => [b.label, b.text])).toContainEqual(['Status', 'In progress'])
  })

  it('dropped by GitHub: the issue exists, the status is unsent', async () => {
    const h = await ready()
    h.gh.repo.statuses = false
    const out = await h.writer.write(create(h, 'Todo'))
    expect(out).toMatchObject({ kind: 'sent', applied: { number: 10, statusUnsent: true } })
  })

  it('"Backlog" on a create needs nothing from GitHub: it is the default', async () => {
    const h = await ready()
    const out = await h.writer.write(create(h, 'Backlog'))
    expect(out).toMatchObject({ kind: 'sent', applied: { status: 'Backlog' } })
    expect(out.kind === 'sent' && out.applied.statusUnsent).toBeFalsy()
  })
})

describe('the broker reads an issue and the issue list on the newer version', () => {
  const get = (h: WriteHarness, path: string) => h.broker.request({ accountId: ID, method: 'GET', path })
  const versionOf = (h: WriteHarness, path: string) => h.gh.seen.filter((r) => r.path === path).map((r) => r.headers['x-github-api-version'])

  it.each([`/repos/${FULL}/issues/1`, `/repos/${FULL}/issues`, '/repositories/77/issues/1', '/repositories/77/issues'])('%s', async (path) => {
    const h = await ready()
    await get(h, path).catch(() => undefined)
    expect(versionOf(h, path)).toEqual(['2026-03-10'])
  })

  it('and nothing else on it', async () => {
    const h = await ready()
    for (const path of ['/user', `/repos/${FULL}/labels`, `/repos/${FULL}/issues/1/comments`, `/repos/${FULL}/milestones`]) {
      await get(h, path).catch(() => undefined)
      const versions = versionOf(h, path)
      expect(versions.length).toBeGreaterThan(0)
      expect(new Set(versions)).toEqual(new Set(['2022-11-28']))
    }
  })
})
