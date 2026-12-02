/**
 * issue.update in main's writer (src/desktop/githubWrites.ts; design: docs/integrations/
 * github-hybrid-tasks.md): every unsent change of one issue, confirmed once in main's window and
 * sent as several GitHub calls in a fixed order. A mock GitHub only: no network, no Electron.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { writeModel } from '@/desktop/confirmModel'
import { normalState, type IssueSnapshot, type WriteRequest } from '@/github/writeOps'

import { signedInAccount } from '../helpers/githubBroker'
import { json } from '../helpers/fixturesGit'
import { createWriteGithub, createWriteHarness, FULL, ID, REPO_ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'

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

interface Change {
  title?: string
  body?: string
  state?: { state: 'open' | 'closed'; stateReason: 'completed' | 'not_planned' | null }
  milestone?: number | null
  labelsAdd?: string[]
  labelsRemove?: string[]
  assigneesAdd?: string[]
  assigneesRemove?: string[]
  fields?: { fieldId: number; value: string | number | null }[]
}

/** As the server builds it: what GameGrid read when the edit began, for exactly the fields it changes. */
function update(h: WriteHarness, number: number, change: Change, snapshot?: IssueSnapshot): WriteRequest {
  const args = { repoId: REPO_ID, number, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [], ...change }
  const i = h.gh.issue(number)
  const expected: IssueSnapshot = {}
  if (args.title !== undefined) expected.title = i.title
  if (args.body !== undefined) expected.body = i.body
  if (args.state !== undefined) expected.state = normalState(i.state, i.state_reason) as IssueSnapshot['state']
  if (args.milestone !== undefined) expected.milestone = i.milestone === null ? null : (h.gh.repo.milestones.find((m) => m.number === i.milestone)?.title ?? null)
  if (args.labelsAdd.length || args.labelsRemove.length) expected.labels = [...i.labels]
  if (args.assigneesAdd.length || args.assigneesRemove.length) expected.assignees = [...i.assignees]
  if (args.fields?.length) expected.fields = Object.fromEntries(args.fields.map((f) => [String(f.fieldId), i.fields?.[String(f.fieldId)] ?? null]))
  return { accountId: ID, op: 'issue.update', args, expected: { snapshot: { ...expected, ...snapshot } } } as WriteRequest
}
const no = (reason: string) => ({ kind: 'not_sent', reason })

const everything: Change = {
  title: 'New title',
  state: { state: 'closed', stateReason: 'not_planned' },
  milestone: 4,
  labelsAdd: ['art'],
  labelsRemove: ['bug'],
  assigneesAdd: ['bo'],
  assigneesRemove: ['ada'],
}

describe('one confirmation, several calls', () => {
  it('sends the fields first, then labels, then people, once each and in that order', async () => {
    const h = await ready()
    const out = await h.writer.write(update(h, 1, everything))
    expect(out).toMatchObject({
      kind: 'sent',
      applied: { number: 1, title: 'New title', state: 'closed', labels: ['art'], assignees: ['bo'] },
      before: { title: 'Issue 1', state: { state: 'open', stateReason: null }, milestone: null, labels: ['bug'], assignees: ['ada'] },
    })
    expect(h.ui.writes).toHaveLength(1)
    expect(h.gh.writes().map((w) => [w.method, w.path.slice(`/repos/${FULL}`.length), w.body === undefined ? undefined : JSON.parse(w.body)])).toEqual([
      ['PATCH', '/issues/1', { title: 'New title', state: 'closed', state_reason: 'not_planned', milestone: 4 }],
      ['POST', '/issues/1/labels', { labels: ['art'] }],
      ['DELETE', '/issues/1/labels/bug', undefined],
      ['POST', '/issues/1/assignees', { assignees: ['bo'] }],
      ['DELETE', '/issues/1/assignees', { assignees: ['ada'] }],
    ])
    expect(h.gh.issue(1)).toMatchObject({ title: 'New title', state: 'closed', milestone: 4, labels: ['art'], assignees: ['bo'] })
  })

  it('leaves a gap between calls, and sends the body only when it is changed', async () => {
    const h = await ready()
    await h.writer.write(update(h, 1, { body: 'a new body', labelsAdd: ['art'] }))
    expect(slept).toEqual([1000])
    expect(JSON.parse(h.gh.writes()[0]!.body!)).toEqual({ body: 'a new body' })
  })

  it('a change of one kind only makes one call', async () => {
    const h = await ready()
    expect((await h.writer.write(update(h, 1, { assigneesAdd: ['bo'] }))).kind).toBe('sent')
    expect(h.gh.writes()).toHaveLength(1)
    expect(slept).toEqual([])
  })

  it('clears a milestone with null', async () => {
    const h = await ready()
    h.gh.issue(1).milestone = 3
    expect((await h.writer.write(update(h, 1, { milestone: null }))).kind).toBe('sent')
    expect(JSON.parse(h.gh.writes()[0]!.body!)).toEqual({ milestone: null })
    expect(h.gh.issue(1).milestone).toBeNull()
  })

  it('logs one intent and one result, with no text', async () => {
    const h = await ready()
    await h.writer.write(update(h, 1, { title: 'a private paragraph', labelsAdd: ['art'] }))
    expect(h.auditLines().map((l) => [l.phase, l.op])).toEqual([
      ['intent', 'issue.update'],
      ['result', 'issue.update'],
    ])
    expect(JSON.stringify(h.auditLines())).not.toMatch(/private paragraph/)
  })
})

describe('what the window shows', () => {
  it("is main's own reads: each field, the milestone's title, and which labels are new", async () => {
    const h = await ready()
    await h.writer.write(update(h, 1, { ...everything, labelsAdd: ['art', 'brand-new', 'BUG'], labelsRemove: [] }))
    const view = h.ui.writes[0]!
    expect(view).toMatchObject({
      op: 'issue.update',
      issue: { number: 1, title: 'Issue 1', state: 'open' },
      milestoneTitle: 'Beta',
      newLabels: ['brand-new'],
      current: { title: 'Issue 1', state: { state: 'open', stateReason: null }, milestone: null, labels: ['bug'], assignees: ['ada'] },
    })
  })

  it('is listed block by block', async () => {
    const h = await ready()
    await h.writer.write(update(h, 1, { ...everything, body: 'one\ntwo', labelsAdd: ['art', 'brand-new'] }))
    const model = writeModel(h.ui.writes[0]!)
    expect(model.operation).toBe('Update the issue')
    expect(model.blocks.map((b) => [b.label, b.text, b.current])).toEqual([
      ['Title', 'New title', 'Issue 1'],
      ['Description', 'one\ntwo', 'old body'],
      ['State', 'Closed as not planned', 'Open'],
      ['Milestone', 'Beta', 'none'],
      ['Labels', '+ art\n+ brand-new (new label)\n- bug', 'bug'],
      ['Assignees', '+ bo\n- ada', 'ada'],
    ])
    expect(model.blocks[1]!.diff).toBeDefined()
  })

  it('shows a cleared milestone as none, and a new issue label as new', async () => {
    const h = await ready()
    h.gh.issue(1).milestone = 3
    await h.writer.write(update(h, 1, { milestone: null }))
    expect(writeModel(h.ui.writes[0]!).blocks).toEqual([expect.objectContaining({ label: 'Milestone', text: 'none', current: 'Alpha' })])
    await h.writer.write(h.req('issue.create', { title: 'Made', body: '', labels: ['art', 'brand-new'], assignees: [] }))
    expect(writeModel(h.ui.writes[1]!).blocks.map((b) => [b.label, b.text])).toContainEqual(['Labels', 'art\nbrand-new (new label)'])
  })
})

describe('labels', () => {
  it('a name the repo lacks is created by the add, and the window said so', async () => {
    const h = await ready()
    expect((await h.writer.write(update(h, 1, { labelsAdd: ['brand-new'] }))).kind).toBe('sent')
    expect(h.gh.repo.labels).toContain('brand-new')
    expect(h.gh.issue(1).labels).toEqual(['bug', 'brand-new'])
  })

  it('a name in another case is the existing label, not a new one', async () => {
    const h = await ready()
    await h.writer.write(update(h, 1, { labelsAdd: ['ART'] }))
    expect(h.ui.writes[0]!.newLabels).toEqual([])
    expect(h.gh.issue(1).labels).toEqual(['bug', 'art'])
  })

  it('a new issue with an unknown label creates it too', async () => {
    const h = await ready()
    const out = await h.writer.write(h.req('issue.create', { title: 'Made', body: '', labels: ['brand-new'], assignees: [] }))
    expect(out.kind).toBe('sent')
    expect(h.ui.writes[0]!.newLabels).toEqual(['brand-new'])
    expect(h.gh.repo.labels).toContain('brand-new')
  })

  it('a single label add still refuses a name the repo lacks', async () => {
    const h = await ready()
    expect(await h.writer.write(h.req('issue.labels.add', { number: 1, label: 'nope' }))).toEqual(no('label-gone'))
  })

  it('removing a label that is already gone is done, and the rest is sent', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'DELETE' && r.path.endsWith('/labels/bug') ? json({}, { status: 404 }) : undefined))
    const out = await h.writer.write(update(h, 1, { labelsRemove: ['bug'], assigneesAdd: ['bo'] }))
    expect(out.kind).toBe('sent')
    expect(h.gh.writes().map((w) => w.method)).toEqual(['DELETE', 'POST'])
  })
})

describe('refused before the window', () => {
  it.each([
    ['a milestone the repo does not have', { milestone: 99 }],
    ['a person who cannot be assigned', { assigneesAdd: ['stranger'] }],
    ['an Issue Field the owner does not have', { fields: [{ fieldId: 1, value: 'x' }] }],
  ])('%s', async (_name, change) => {
    const h = await ready()
    expect(await h.writer.write(update(h, 1, change))).toEqual(no('invalid'))
    expect(h.ui.writes).toHaveLength(0)
    expect(h.gh.writes()).toHaveLength(0)
  })

  it.each([
    ['a label added and removed', 1, { labelsAdd: ['art'], labelsRemove: ['art'] }],
    ['a label twice', 1, { labelsAdd: ['art', 'ART'] }],
    ['nothing at all', 1, {}],
    ['a hidden character', 1, { title: `a${String.fromCodePoint(0x1bca0)}b` }],
    ['a pull request', 9, { title: 'x' }],
  ])('%s', async (_name, number, change) => {
    const h = await ready()
    expect(await h.writer.write(update(h, number, change))).toEqual(no('invalid'))
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('with the default content check, for text and label names, but not for the rest', async () => {
    const h = await ready({ allowText: false })
    expect(await h.writer.write(update(h, 1, { title: 'x' }))).toEqual(no('invalid'))
    expect(await h.writer.write(update(h, 1, { labelsAdd: ['art'] }))).toEqual(no('invalid'))
    expect(await h.writer.write(update(h, 1, { labelsRemove: ['bug'] }))).toEqual(no('invalid'))
    expect((await h.writer.write(update(h, 1, { assigneesAdd: ['bo'], state: { state: 'closed', stateReason: 'completed' } }))).kind).toBe('sent')
  })
})

describe('GitHub changed what the person edited from', () => {
  it("is a conflict with main's read of exactly those fields, and nothing is sent", async () => {
    const h = await ready()
    const r = update(h, 1, { title: 'Mine', labelsAdd: ['art'] })
    h.gh.issue(1).title = 'Theirs'
    expect(await h.writer.write(r)).toEqual({ kind: 'conflict', current: { title: 'Theirs', labels: ['bug'] } })
    expect(h.ui.writes).toHaveLength(0)
  })

  it('compares only the labels and people it touches', async () => {
    const h = await ready()
    h.ui.state.beforeClick = () => void (h.gh.issue(1).labels.push('other'), h.gh.issue(1).assignees.push('bo'))
    expect((await h.writer.write(update(h, 1, { labelsAdd: ['art'], assigneesRemove: ['ada'] }))).kind).toBe('sent')
  })

  it('is a conflict when a touched label changes while the window is open', async () => {
    const h = await ready()
    h.ui.state.beforeClick = () => void h.gh.issue(1).labels.push('art')
    const out = await h.writer.write(update(h, 1, { labelsAdd: ['art'] }))
    expect(out).toEqual({ kind: 'conflict', current: { labels: ['bug', 'art'] } })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('does not look at fields it does not change', async () => {
    const h = await ready()
    h.ui.state.beforeClick = () => void (h.gh.issue(1).title = 'Theirs')
    expect((await h.writer.write(update(h, 1, { labelsAdd: ['art'] }))).kind).toBe('sent')
  })
})

describe('when a call fails part way', () => {
  it('the first call failing for good sends nothing else and is not sent', async () => {
    const h = await ready()
    h.gh.onWrite(() => json({ message: 'secret detail' }, { status: 422 }))
    expect(await h.writer.write(update(h, 1, everything))).toEqual(no('invalid'))
    expect(h.gh.writes()).toHaveLength(1)
  })

  it("a later call failing after the first landed is unknown, with main's read, and nothing is resent", async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'POST' && r.path.endsWith('/labels') ? json({}, { status: 500 }) : undefined))
    const out = await h.writer.write(update(h, 1, everything))
    expect(out).toMatchObject({ kind: 'unknown', current: { title: 'New title', state: { state: 'closed', stateReason: 'not_planned' }, labels: ['bug'] } })
    expect(h.gh.writes().map((w) => w.method)).toEqual(['PATCH', 'POST'])
  })

  it.each([403, 404, 422])('a %i on a later call is unknown, not a refusal', async (status) => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'POST' && r.path.endsWith('/assignees') ? json({}, { status }) : undefined))
    expect((await h.writer.write(update(h, 1, { title: 'T', assigneesAdd: ['bo'] }))).kind).toBe('unknown')
  })

  it('a lost answer on the first call is unknown, and the rest is not sent', async () => {
    const h = await ready()
    h.gh.onWrite((r) => {
      h.gh.route(r)
      throw new Error('reset')
    })
    expect((await h.writer.write(update(h, 1, everything))).kind).toBe('unknown')
    expect(h.gh.writes()).toHaveLength(1)
  })

  it('a refused connection on the first call is offline and nothing landed', async () => {
    const h = await ready()
    h.gh.onWrite(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    })
    expect(await h.writer.write(update(h, 1, everything))).toEqual(no('offline'))
  })

  it('a rate limit on a later call is unknown, and the wait is remembered', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'POST' && r.path.endsWith('/labels') ? json({}, { status: 429, headers: { 'retry-after': '120' } }) : undefined))
    expect((await h.writer.write(update(h, 1, everything))).kind).toBe('unknown')
    expect(await h.writer.write(update(h, 1, { assigneesAdd: ['bo'] }))).toMatchObject(no('rate-limited'))
  })

  it('a 401 in the middle renews the sign-in, and the rest and the read-back use the new token', async () => {
    const h = await ready({ account: signedInAccount({ accessToken: 'old-access-value', refreshToken: 'old-refresh-value', expiresAt: '2027-01-01T00:00:00Z' }) })
    let refused = false
    h.gh.intercepts.push((r) => {
      if (!refused && r.method === 'POST' && r.path.endsWith('/labels')) {
        refused = true
        return json({}, { status: 401 })
      }
      return undefined
    })
    const out = await h.writer.write(update(h, 1, { title: 'New title', labelsAdd: ['art'], assigneesAdd: ['bo'] }))
    expect(out).toMatchObject({ kind: 'sent', applied: { title: 'New title', labels: ['bug', 'art'], assignees: ['ada', 'bo'] } })
    expect(out.kind === 'sent' && out.applied.unverified).toBeFalsy()
    const calls = h.gh.seen.filter((r) => r.path.startsWith(`/repos/${FULL}/issues/1`) && r.method !== 'GET')
    expect(calls.map((r) => [r.method, r.path.slice(`/repos/${FULL}`.length), r.headers.authorization])).toEqual([
      ['PATCH', '/issues/1', 'Bearer old-access-value'],
      ['POST', '/issues/1/labels', 'Bearer old-access-value'],
      ['POST', '/issues/1/labels', 'Bearer new-access-value'],
      ['POST', '/issues/1/assignees', 'Bearer new-access-value'],
    ])
    // The read-back, last of all, too.
    expect(h.gh.seen.at(-1)).toMatchObject({ method: 'GET', headers: { authorization: 'Bearer new-access-value' } })
  })

  it('a 401 on a later call is unknown: the sign-in could not be renewed', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'POST' && r.path.endsWith('/labels') ? json({}, { status: 401 }) : undefined))
    expect((await h.writer.write(update(h, 1, everything))).kind).toBe('unknown')
    expect(h.gh.writes().map((w) => w.method)).toEqual(['PATCH', 'POST'])
  })
})
