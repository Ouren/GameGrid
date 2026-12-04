/**
 * The Send plan (src/tasks/sync/sendPlan.ts) as tables of task, item and base: what the preview shows,
 * what Send and Create carry, and what they hold back. Pure: no Payload, no writer.
 */
import { describe, expect, it } from 'vitest'

import { changesFor, planCreate, planLinked, sendVerdict, type LinkedInput, type RepoMilestones } from '@/tasks/sync/sendPlan'
import type { SyncBase, SyncContext } from '@/tasks/sync/hybrid'
import type { RawIssueFields } from '@/tasks/providers/types'

type Doc = Record<string, unknown> & { id: number }

const PRIORITY = { id: 11, name: 'Priority', type: 'single_select' as const, options: ['High', 'Low'] }
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

function ctx(over: Partial<SyncContext> = {}): SyncContext {
  return {
    loginOf: new Map([[1, 'ana']]),
    profileOf: new Map([['ana', 1]]),
    profileName: new Map([[1, 'Ana']]),
    labelNames: new Map(),
    milestoneTitle: null,
    milestoneIn: () => undefined,
    conn: { id: 1, loginMap: [{ login: 'ana', profile: 1 }, { login: 'ben', profile: 2 }], repos: [{ fullName: 'studio/game', repoId: 5 }] },
    assetName: null,
    versionName: null,
    reviewStatus: null,
    defs: { priority: PRIORITY },
    wrong: {},
    defsRead: true,
    ...over,
  }
}
const task = (over: Record<string, unknown> = {}): Doc => ({ id: 1, title: 'Old', description: null, status: 'todo', assignees: [], labels: [], priority: 'none', ...over })
const item = (over: Record<string, unknown> = {}): Doc => ({
  id: 9,
  repo: 'studio/game',
  number: 3,
  kind: 'issue',
  state: 'open',
  stateReason: null,
  title: 'Old',
  bodyMarkdown: '',
  bodyDoc: null,
  bodyTruncated: false,
  assignees: [],
  labels: [],
  milestone: null,
  fieldValues: {},
  ...over,
})
/** Both sides last agreed on the title "Old" and an open issue. */
const BASE: SyncBase = { v: 2, local: { title: 'Old', status: 'open' }, remote: { title: 'Old', status: 'open' } }
const raw = (over: Partial<RawIssueFields> = {}): RawIssueFields => ({ title: 'Old', body: '', state: 'open', stateReason: null, labels: [], assignees: [], ...over })
const input = (t: Doc, i: Doc, c = ctx(), caps: { customFields?: boolean; milestones?: RepoMilestones } = {}): LinkedInput => ({
  base: BASE,
  task: t,
  item: i,
  ctx: c,
  caps: { customFields: caps.customFields ?? false, milestones: caps.milestones ?? null },
})

describe('sendVerdict: one answer for the preview, Send and Create', () => {
  it.each([
    ['off', true, undefined, 'no-grant'],
    ['on', false, undefined, 'no-grant'],
    ['stopped', true, undefined, 'stopped'],
    ['unknown', true, undefined, 'grant-unknown'],
    ['on', true, { missing: 'gone' }, 'not-found'],
    ['on', true, { kind: 'pull' }, 'invalid'],
    ['on', true, { kind: 'issue' }, null],
    ['on', true, undefined, null],
  ] as const)('edits %s, granted %s, item %j: %s', (edits, granted, it2, want) => {
    expect(sendVerdict(edits, granted, it2 as Record<string, unknown> | undefined)).toBe(want)
  })
})

describe('planLinked: what Send carries and holds, and what the page shows', () => {
  const rows: { name: string; in: LinkedInput; sending: string[]; held: { field: string; why: string }[]; views?: Record<string, string> }[] = [
    { name: 'a title changed here goes', in: input(task({ title: 'Mine' }), item()), sending: ['title'], held: [], views: { title: 'changed' } },
    { name: 'a title changed on both sides is a conflict', in: input(task({ title: 'Mine' }), item({ title: 'Theirs' })), sending: [], held: [{ field: 'title', why: 'conflict' }], views: { title: 'conflict' } },
    { name: 'a title changed there only comes in', in: input(task(), item({ title: 'Theirs' })), sending: [], held: [], views: { title: 'same' } },
    { name: 'custom values wait for the writer', in: input(task({ priority: 'high' }), item()), sending: [], held: [{ field: 'priority', why: 'not-yet' }], views: { priority: 'changed' } },
    { name: 'custom values go once the writer sends them', in: input(task({ priority: 'high' }), item(), ctx(), { customFields: true }), sending: ['priority'], held: [] },
    { name: 'a value with no option is held', in: input(task({ priority: 'urgent' }), item(), ctx(), { customFields: true }), sending: [], held: [{ field: 'priority', why: 'no-option' }] },
    { name: 'a field the tracker lacks has no tracker side', in: input(task({ priority: 'high' }), item(), ctx({ defs: {} }), { customFields: true }), sending: [], held: [], views: { priority: 'local-only' } },
    { name: 'a description not read in full is held', in: input(task({ description: doc('Notes') }), item({ bodyTruncated: true })), sending: [], held: [{ field: 'description', why: 'not-read-yet' }] },
    { name: 'a description that reads in full goes', in: input(task({ description: doc('Notes') }), item()), sending: ['description'], held: [] },
    { name: 'a milestone whose repository list is unknown goes, pending the list', in: input(task(), item(), ctx({ milestoneTitle: 'Alpha' })), sending: ['milestone'], held: [] },
    { name: 'a milestone the repository lacks stays here', in: input(task(), item(), ctx({ milestoneTitle: 'Alpha' }), { milestones: [{ title: 'Beta', id: 2 }] }), sending: [], held: [{ field: 'milestone', why: 'only-here' }] },
    { name: 'a milestone the repository has goes', in: input(task(), item(), ctx({ milestoneTitle: 'Alpha' }), { milestones: [{ title: 'alpha', id: 4 }] }), sending: ['milestone'], held: [] },
    { name: 'closing goes', in: input(task({ status: 'done' }), item()), sending: ['status'], held: [] },
  ]
  it.each(rows)('$name', (row) => {
    const plan = planLinked(row.in)
    expect(plan.sending).toEqual(row.sending)
    expect(plan.held).toEqual(row.held)
    for (const [f, view] of Object.entries(row.views ?? {})) expect(plan.fields[f as 'title'].view, f).toBe(view)
    // The preview and Send can't disagree: a changed field is either sent or held, with the held reason as its note.
    for (const [f, p] of Object.entries(plan.fields)) {
      if (p.view !== 'changed') expect(p.sends, f).toBe(false)
      const held = plan.held.find((h) => h.field === f && h.why !== 'conflict')
      if (p.view === 'changed') expect(p.sends !== !!held, f).toBe(true)
      if (held) expect(p.note, f).toBe(held.why)
    }
  })

  it('says when Send must read the milestones first, and not otherwise', () => {
    expect(planLinked(input(task(), item(), ctx({ milestoneTitle: 'Alpha' }))).needsMilestones).toBe(true)
    expect(planLinked(input(task(), item(), ctx({ milestoneTitle: 'Alpha' }), { milestones: [] })).needsMilestones).toBe(false)
    const known = ctx({ milestoneTitle: 'Alpha', milestoneIn: () => ({ title: 'Alpha (there)', number: 7 }) as never })
    expect(planLinked(input(task(), item(), known)).needsMilestones).toBe(false)
  })

  it('keeps the step of open work here when the issue has none', () => {
    const plan = planLinked(input(task({ status: 'in-progress' }), item()))
    expect(plan.fields.status).toEqual({ view: 'local-only', note: 'no-status', sends: false })
  })
})

describe('Version and Art Review: the version’s name and its review, on each linked issue', () => {
  const VERSION = { id: 21, name: 'Version', type: 'text' as const, options: [] }
  const REVIEW = { id: 22, name: 'art review', type: 'single_select' as const, options: ['PENDING', 'Needs changes', 'Approved'] }
  const vctx = (over: Partial<SyncContext> = {}) => ctx({ defs: { version: VERSION, artReview: REVIEW }, versionName: 'Grunt v1', reviewStatus: 'pending', ...over })
  const values = (version: string | null, review: string | null) => ({ '21': { value: version }, '22': { value: review } })
  /** Both sides last agreed: version "Grunt v1", review Pending. */
  const agreed: SyncBase = { v: 2, local: { title: 'Old', status: 'open', version: 'grunt v1', artReview: 'pending' }, remote: { title: 'Old', status: 'open', version: 'grunt v1', artReview: 'pending' } }
  const at = (t: Doc, i: Doc, c: SyncContext, customFields = true): LinkedInput => ({ base: agreed, task: t, item: i, ctx: c, caps: { customFields, milestones: null } })
  const row = item({ fieldValues: values('Grunt v1', 'PENDING') })

  it.each([
    { name: 'a review changed on the version is an unsent change of the task', in: at(task(), row, vctx({ reviewStatus: 'approved' })), sending: ['artReview'], held: [], view: { artReview: 'changed' } },
    { name: 'it waits for the Issue Field writes switch, shown but not sent', in: at(task(), row, vctx({ reviewStatus: 'approved' }), false), sending: [], held: [{ field: 'artReview', why: 'not-yet' }], view: { artReview: 'changed' } },
    { name: 'a review GitHub has no option for is held', in: at(task(), row, vctx({ reviewStatus: 'approved', defs: { version: VERSION, artReview: { ...REVIEW, options: ['Pending'] } } })), sending: [], held: [{ field: 'artReview', why: 'no-option' }], view: {} },
    { name: 'no Art Review field: it stays here', in: at(task(), row, vctx({ reviewStatus: 'approved', defs: { version: VERSION } })), sending: [], held: [], view: { artReview: 'local-only' } },
    { name: 'GitHub changed the review only: shown, never taken, nothing to send', in: at(task(), item({ fieldValues: values('Grunt v1', 'Approved') }), vctx()), sending: [], held: [], view: { artReview: 'same' } },
    { name: 'both changed the review differently: a conflict', in: at(task(), item({ fieldValues: values('Grunt v1', 'Approved') }), vctx({ reviewStatus: 'needs-changes' })), sending: [], held: [{ field: 'artReview', why: 'conflict' }], view: { artReview: 'conflict' } },
    { name: 'the task moved to another version: the Version field goes', in: at(task(), row, vctx({ versionName: 'Grunt v2' })), sending: ['version'], held: [], view: { version: 'changed' } },
    { name: 'a version name main would refuse (over 256 characters) is held, never cut short', in: at(task(), row, vctx({ versionName: `${'G'.repeat(260)} v2` })), sending: [], held: [{ field: 'version', why: 'cut' }], view: { version: 'changed' } },
    { name: 'no Version field: it stays here', in: at(task(), row, vctx({ versionName: 'Grunt v2', defs: { artReview: REVIEW } })), sending: [], held: [], view: { version: 'local-only' } },
  ])('$name', ({ in: i, sending, held, view }) => {
    const plan = planLinked(i)
    expect(plan.sending).toEqual(sending)
    expect(plan.held).toEqual(held)
    for (const [f, v] of Object.entries(view)) expect(plan.fields[f as 'title'].view, f).toBe(v)
  })

  it('writes the option as GitHub names it (matched without case), and the version as text', () => {
    const i = at(task(), item({ fieldValues: values('Grunt v1', 'Approved') }), vctx({ reviewStatus: 'pending', versionName: 'Grunt v2' }))
    // GitHub's review changed and ours didn't: only the version goes.
    expect(changesFor(planLinked(i), i, raw()).fields).toEqual([{ fieldId: 21, value: 'Grunt v2' }])
    // Approved on both sides, then set back to Pending here: the review goes, as GitHub names it.
    const j = at(task(), item({ fieldValues: values('Grunt v1', 'Approved') }), vctx({ reviewStatus: 'pending', versionName: 'Grunt v1' }))
    const back: LinkedInput = { ...j, base: { local: { ...agreed.local, artReview: 'approved' }, remote: { ...agreed.remote, artReview: 'approved' }, v: agreed.v } }
    expect(changesFor(planLinked(back), back, raw()).fields).toEqual([{ fieldId: 22, value: 'PENDING' }])
  })

  it('a field of the name with the wrong type says so', () => {
    const wrong = vctx({ reviewStatus: 'approved', defs: { version: VERSION }, wrong: { artReview: { name: 'Art Review', is: 'text', needs: 'single_select' } } })
    expect(planLinked(at(task(), row, wrong)).fields.artReview).toMatchObject({ view: 'local-only', note: 'wrong-type' })
  })
})

describe('changesFor: the writes a plan makes', () => {
  const changes = (i: LinkedInput, r = raw()) => changesFor(planLinked(i), i, r)

  it('writes the title, and nothing for a field it holds', () => {
    expect(changes(input(task({ title: 'Mine', priority: 'high' }), item()))).toEqual({ title: 'Mine', labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] })
  })

  it('closes Done as completed and Cancelled as not planned, and reopens', () => {
    expect(changes(input(task({ status: 'done' }), item())).state).toEqual({ value: 'closed', reason: 'completed' })
    expect(changes(input(task({ status: 'cancelled' }), item())).state).toEqual({ value: 'closed', reason: 'not_planned' })
    const closed = item({ state: 'closed', stateReason: 'completed' })
    const back: LinkedInput = { ...input(task(), closed), base: { v: 2, local: { status: 'closed:completed' }, remote: { status: 'closed:completed' } } }
    expect(changes(back, raw({ state: 'closed', stateReason: 'completed' })).state).toEqual({ value: 'open' })
  })

  it('adds and removes only matched logins', () => {
    const c = changes(input(task({ assignees: [1] }), item({ assignees: ['zoe'] })), raw({ assignees: ['zoe'] }))
    expect(c.assigneesAdd).toEqual(['ana'])
    expect(c.assigneesRemove).toEqual([])
  })

  it('sets a milestone by the id the repository list gives', () => {
    const i = input(task(), item(), ctx({ milestoneTitle: 'Alpha' }), { milestones: [{ title: 'alpha', id: 4 }] })
    expect(changes(i).milestone).toEqual({ title: 'alpha', id: 4 })
    expect(() => changes(input(task(), item(), ctx({ milestoneTitle: 'Alpha' })))).toThrow(/milestones known/)
  })

  it('sends custom values the writer can carry', () => {
    expect(changes(input(task({ priority: 'low' }), item(), ctx(), { customFields: true })).fields).toEqual([{ fieldId: 11, value: 'Low' }])
  })

  it('moves the blocked label with the status while the status is read', () => {
    const read = item({ statusName: 'In progress', statusCategory: 'started', labels: ['Blocked'] })
    const leaving: LinkedInput = { ...input(task({ status: 'done' }), read), base: { v: 2, step: true, local: { status: 'open:blocked' }, remote: { status: 'open:blocked' } } }
    expect(changes(leaving, raw({ labels: ['Blocked'], status: 'In progress' })).labelsRemove).toEqual(['Blocked'])
  })
})

describe('planCreate: exactly what Create sends', () => {
  const labelled = ctx({ labelNames: new Map([[1, 'art'], [2, 'blocked']]) })

  it('sends the step and custom values the plan lists, and says so in `sending`', () => {
    const plan = planCreate(task({ title: 'New', description: doc('Body'), status: 'in-review', assignees: [1, 3], labels: [1, 2], priority: 'high' }), labelled, { customFields: true })
    expect(plan.sending).toEqual(['title', 'description', 'status', 'assignees', 'labels', 'priority'])
    expect(plan.create).toMatchObject({ title: 'New', assignees: ['ana'], labels: ['art'], custom: [{ fieldId: 11, value: 'High' }], step: 'In review' })
  })

  it('holds custom values until the writer sends them', () => {
    const plan = planCreate(task({ priority: 'high' }), ctx(), { customFields: false })
    expect(plan.sending).not.toContain('priority')
    expect(plan.create.custom).toEqual([])
    expect(plan.fields.priority).toEqual({ view: 'same', note: 'not-yet', sends: false })
  })

  it('sends the blocked label only for a Blocked task, and never a milestone or a close', () => {
    expect(planCreate(task({ status: 'blocked', labels: [1, 2] }), labelled, { customFields: false }).create).toMatchObject({ labels: ['art', 'blocked'], step: 'In progress' })
    const done = planCreate(task({ status: 'done' }), ctx({ milestoneTitle: 'Alpha' }), { customFields: false })
    expect(done.sending).toEqual(['title'])
    expect(done.create.step).toBeUndefined()
    expect(done.fields.milestone).toEqual({ view: 'local-only', note: 'only-here', sends: false })
  })

  it('leaves out an empty description and unmatched assignees', () => {
    const plan = planCreate(task({ assignees: [3] }), ctx(), { customFields: false })
    expect(plan.sending).toEqual(['title', 'status'])
    expect(plan.create.assignees).toEqual([])
  })
})
