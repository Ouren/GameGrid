/**
 * The GitHub issue-write contract (src/github/writeOps.ts; docs/integrations/github-two-way-sync.md
 * revision 7, §4) and the fake of main's writer the server tests use (tests/helpers/fakeGithubWriter.ts).
 * Two operations: create, and one update of several fields. Nothing here reaches the network.
 */
import { describe, expect, it } from 'vitest'

import { envelope, envelopeHash, matchesSnapshot, normalState, NOT_SENT_REASONS, parseWriteRequest, WRITE_OPS, type IssueSnapshot, type WriteArgs, type WriteRequest } from '@/github/writeOps'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'

const ctx = { apiBase: 'https://api.github.com', accountUserId: 1001 }
const ACCOUNT = 'github-app:default'
const none = { labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }

/** An update of the fields in `args`, with `snapshot` as what the person edited from. */
const upd = (args: Record<string, unknown>, snapshot: IssueSnapshot = {}): WriteRequest => ({ accountId: ACCOUNT, op: 'issue.update', args: { repoId: 1, number: 2, ...none, ...args }, expected: { snapshot } }) as WriteRequest
/** The snapshot an update of title or body (or whatever `args` names) needs: every field it changes. */
const edited = (args: Record<string, unknown>): WriteRequest => {
  const snapshot: IssueSnapshot = {}
  if ('title' in args) snapshot.title = 'old'
  if ('body' in args) snapshot.body = 'old'
  if ('state' in args) snapshot.state = { state: 'open', stateReason: null }
  if ('labelsAdd' in args || 'labelsRemove' in args) snapshot.labels = []
  if ('assigneesAdd' in args || 'assigneesRemove' in args) snapshot.assignees = []
  return upd(args, snapshot)
}
const create = (args: Record<string, unknown> = {}): WriteRequest => ({ accountId: ACCOUNT, op: 'issue.create', args: { repoId: 1, title: 't', body: '', labels: [], assignees: [], ...args }, expected: null }) as WriteRequest

describe('the closed set of operations', () => {
  it('is issue create/update, comment create/update/delete, and milestone create/update/delete: nothing else', () => {
    expect([...WRITE_OPS].sort()).toEqual([
      'comment.create',
      'comment.delete',
      'comment.update',
      'issue.create',
      'issue.update',
      'milestone.create',
      'milestone.delete',
      'milestone.update',
    ])
  })
  it('an update carries its fields’ values as GitHub held them, and changes something', () => {
    const args = { repoId: 1, number: 2, title: 'x', milestone: 4, labelsAdd: ['bug'], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }
    const ok = { accountId: 'a', op: 'issue.update', args, expected: { snapshot: { title: 'old', milestone: null, labels: [] } } }
    expect(parseWriteRequest(ok).op).toBe('issue.update')
    expect(() => parseWriteRequest({ ...ok, expected: { snapshot: { title: 'old' } } })).toThrow() // milestone and labels missing
    expect(() => parseWriteRequest({ ...ok, args: { repoId: 1, number: 2, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }, expected: { snapshot: {} } })).toThrow() // nothing changes
    expect(() => parseWriteRequest({ ...ok, args: { ...args, title: 'a​b' } })).toThrow() // hidden characters
  })
  it('refuses single-field ops, comments, milestones and Projects as unknown ops, and unknown keys', () => {
    for (const op of ['issue.setTitle', 'issue.setBody', 'issue.setState', 'issue.labels.add', 'issue.labels.remove', 'issue.assignees.add', 'issue.assignees.remove', 'issue.comment.create', 'issue.setMilestone', 'project.item.add', 'project.item.setField', 'project.item.move', 'issue.delete']) {
      expect(() => parseWriteRequest({ ...edited({ title: 'x' }), op }), op).toThrow()
    }
    expect(() => parseWriteRequest(edited({ title: 'x', smuggled: 'y' }))).toThrow()
    expect(() => parseWriteRequest({ ...edited({ title: 'x' }), key: 'old-outbox-key' })).toThrow()
    expect(() => parseWriteRequest(create({ milestone: 3 }))).toThrow()
  })
  it('refuses control, bidi and zero-width characters, and multi-line titles', () => {
    for (const bad of ['a\u0007b', 'a‮b', 'a​b', 'a﻿b', 'two\nlines']) expect(() => parseWriteRequest(edited({ title: bad })), JSON.stringify(bad)).toThrow()
    expect(parseWriteRequest(edited({ body: 'tabs\tand\nnewlines are fine 😀' })).op).toBe('issue.update')
  })
  it("refuses the label names '.' and '..' (Czar A3), and bad logins", () => {
    for (const label of ['.', '..', '', 'x'.repeat(51)]) expect(() => parseWriteRequest(edited({ labelsAdd: [label] }))).toThrow()
    for (const login of ['-ada', 'ada-', 'a--b', 'a'.repeat(40), 'ad a']) expect(() => parseWriteRequest(edited({ assigneesAdd: [login] }))).toThrow()
  })
  it('caps titles at 256 and bodies at 65,536', () => {
    expect(() => parseWriteRequest(edited({ title: 'x'.repeat(257) }))).toThrow()
    expect(() => parseWriteRequest(edited({ body: 'x'.repeat(65_537) }))).toThrow()
  })
  it('a close needs a reason and a reopen none', () => {
    expect(() => parseWriteRequest(edited({ state: { state: 'closed', stateReason: null } }))).toThrow()
    expect(() => parseWriteRequest(edited({ state: { state: 'open', stateReason: 'completed' } }))).toThrow()
  })
  it('not_sent reasons are one closed list', () => {
    expect([...NOT_SENT_REASONS].sort()).toEqual(['busy', 'cancelled', 'cooling-down', 'expired', 'invalid', 'label-gone', 'locked', 'moved', 'no-grant', 'no-input', 'no-permission', 'not-found', 'nothing', 'offline', 'rate-limited', 'signed-out', 'stopped'])
  })
})

describe('expected: the values the person edited from', () => {
  it('is required: a snapshot for an update, null only for a create', () => {
    const t = edited({ title: 'x' })
    const { expected: _gone, ...noExpected } = t
    expect(() => parseWriteRequest(noExpected)).toThrow()
    expect(() => parseWriteRequest({ ...t, expected: null })).toThrow()
    expect(() => parseWriteRequest({ ...t, expected: { title: 'x' } })).toThrow() // a bare value is not a snapshot
    expect(() => parseWriteRequest({ ...create(), expected: { snapshot: { title: 't' } } })).toThrow()
    expect(parseWriteRequest(create()).expected).toBeNull()
  })
  it('GitHub’s own text is taken as it is: CRLF, bidi and zero-width characters pass in expected, never in args', () => {
    const raw = 'line\r\nnext ‮​'
    expect(parseWriteRequest(upd({ body: 'mine' }, { body: raw })).expected).toEqual({ snapshot: { body: raw } })
    expect(() => parseWriteRequest(edited({ body: raw }))).toThrow()
  })
  it('state reads are normalised: reopened is plain open, a closed issue with no reason is completed', () => {
    expect(normalState('open', 'reopened')).toEqual({ state: 'open', stateReason: null })
    expect(normalState('closed', null)).toEqual({ state: 'closed', stateReason: 'completed' })
    expect(normalState('closed', 'duplicate')).toEqual({ state: 'closed', stateReason: 'duplicate' })
  })
  it('a label or assignee change compares only its own elements, case-folded', () => {
    const add = parseWriteRequest(upd({ labelsAdd: ['art'] }, { labels: ['Bug'] })).args as WriteArgs<'issue.update'>
    expect(matchesSnapshot(add, { labels: ['Bug'] }, { labels: ['Bug', 'ui'] })).toBe(true)
    expect(matchesSnapshot(add, { labels: ['Bug'] }, { labels: [] })).toBe(true)
    expect(matchesSnapshot(add, { labels: ['Bug'] }, { labels: ['ART'] })).toBe(false)
    const assign = parseWriteRequest(upd({ assigneesAdd: ['bo'] }, { assignees: ['ada'] })).args as WriteArgs<'issue.update'>
    expect(matchesSnapshot(assign, { assignees: ['ada'] }, { assignees: ['Bo'] })).toBe(false)
  })
  it('text compares raw: a CRLF body differs from the LF one', () => {
    const body = parseWriteRequest(upd({ body: 'x' }, { body: 'one\ntwo' })).args as WriteArgs<'issue.update'>
    expect(matchesSnapshot(body, { body: 'one\ntwo' }, { body: 'one\r\ntwo' })).toBe(false)
  })
})

describe('the canonical envelope main’s window is drawn from', () => {
  it('differs when the change differs over the same issue', () => {
    expect(envelopeHash(edited({ title: 'x' }), ctx)).not.toBe(envelopeHash(edited({ body: 'x' }), ctx))
    expect(envelopeHash(edited({ labelsAdd: ['bug'] }), ctx)).not.toBe(envelopeHash(edited({ labelsRemove: ['bug'] }), ctx))
  })
  it('differs for another issue or account', () => {
    const t = edited({ title: 'x' })
    expect(envelopeHash(t, ctx)).not.toBe(envelopeHash({ ...t, args: { ...t.args, number: 3 } } as WriteRequest, ctx))
    expect(envelopeHash(t, ctx)).not.toBe(envelopeHash(t, { ...ctx, accountUserId: 2002 }))
  })
  it('is the same text whatever the key order, and names a create as a new issue', () => {
    const a = edited({ state: { state: 'open', stateReason: null } })
    const b = { ...a, args: { ...none, state: { stateReason: null, state: 'open' }, number: 2, repoId: 1 } } as WriteRequest
    expect(envelope(a, ctx)).toBe(envelope(b, ctx))
    expect(envelope(create(), ctx)).toContain('"issue":"new"')
  })
})

describe('the fake writer (main’s side, as the server tests see it)', () => {
  const setup = () => {
    const broker = new FakeGithubBroker()
    const repo = broker.addRepo('fake-org/game', 77, [{ number: 1, title: 'Walk', body: 'one\r\ntwo', labels: ['Bug'], assignees: [], updated_at: '2026-11-01T00:00:00Z' }])
    repo.labels = ['Bug', 'art', 'ui']
    const writer = new FakeGithubWriter(broker)
    writer.granted.add(77)
    return { repo, writer }
  }
  /** An update of issue `number`, as the server builds it: expected is what GitHub holds now. */
  const change = (w: FakeGithubWriter, args: Record<string, unknown>, number = 1): WriteRequest => {
    const r = upd({ repoId: 77, number, ...args })
    return { ...r, expected: { snapshot: w.snapshot(r) ?? {} } } as WriteRequest
  }
  const send = (w: FakeGithubWriter, args: Record<string, unknown>, number = 1) => w.write(change(w, args, number))

  it('creates an issue: sent, with its number and no before', async () => {
    const { repo, writer } = setup()
    const out = await writer.write(create({ repoId: 77, title: 'New', body: 'b', labels: ['art'], assignees: ['ada'] }))
    expect(out).toMatchObject({ kind: 'sent', applied: { number: 2, labels: ['art'], assignees: ['ada'] }, before: null })
    expect(repo.issues).toHaveLength(2)
  })
  it('a sent update returns what GitHub holds now', async () => {
    const { writer } = setup()
    expect(await send(writer, { body: 'mine' })).toMatchObject({ kind: 'sent', applied: { body: 'mine' } })
  })
  it('a known conflict is answered at once, without a window', async () => {
    const { repo, writer } = setup()
    const stale = change(writer, { title: 'Mine' })
    repo.issues[0]!.title = 'Theirs'
    expect(await writer.write(stale)).toEqual({ kind: 'conflict', current: { title: 'Theirs' } })
    expect(writer.windows).toBe(0)
    expect(writer.log).toHaveLength(0)
  })
  it('a change while the window was open is a conflict at main’s last read; nothing written', async () => {
    const { repo, writer } = setup()
    writer.afterWindow = () => {
      repo.issues[0]!.title = 'Theirs'
    }
    expect(await send(writer, { title: 'Mine' })).toEqual({ kind: 'conflict', current: { title: 'Theirs' } })
    expect(repo.issues[0]!.title).toBe('Theirs')
  })
  it('the gap that remains: a change after main’s last read is replaced', async () => {
    const { repo, writer } = setup()
    writer.afterMainRead = () => {
      repo.issues[0]!.title = 'Theirs, a moment too late'
    }
    expect(await send(writer, { title: 'Mine' })).toMatchObject({ kind: 'sent', applied: { title: 'Mine' } })
  })
  it('Cancel, and a window left 10 minutes, send nothing', async () => {
    const { writer } = setup()
    writer.decide = 'cancel'
    expect(await send(writer, { title: 'Mine' })).toEqual({ kind: 'not_sent', reason: 'cancelled' })
    writer.decide = 'expire'
    expect(await send(writer, { title: 'Mine' })).toEqual({ kind: 'not_sent', reason: 'expired' })
    expect(writer.log).toHaveLength(0)
  })
  it('writes only to granted repos: the repo grant is the whole limit', async () => {
    const { writer } = setup()
    await writer.revoke(ACCOUNT, 77)
    expect(await send(writer, { title: 'Mine' })).toEqual({ kind: 'not_sent', reason: 'no-grant' })
  })
  it('without push access, labels and assignees are silently dropped', async () => {
    const { repo, writer } = setup()
    repo.noPush = true
    expect(await send(writer, { labelsAdd: ['art'] })).toMatchObject({ kind: 'sent', applied: { labels: ['Bug'] } })
  })
  it('a label the repo lacks is created by the update; removing a label already gone is success', async () => {
    const { repo, writer } = setup()
    expect(await send(writer, { labelsAdd: ['brand-new'] })).toMatchObject({ kind: 'sent', applied: { labels: ['Bug', 'brand-new'] } })
    expect(repo.labels).toContain('brand-new')
    expect(await send(writer, { labelsRemove: ['art'] })).toMatchObject({ kind: 'sent', applied: { labels: ['Bug', 'brand-new'] } })
  })
  it('a lost answer is unknown: landed or not, and nothing is resent', async () => {
    const { repo, writer } = setup()
    writer.forced.push('lost-landed', 'lost-unsent')
    expect(await send(writer, { title: 'Landed' })).toEqual({ kind: 'unknown' })
    expect(await send(writer, { title: 'Lost' })).toEqual({ kind: 'unknown' })
    expect(repo.issues[0]!.title).toBe('Landed')
  })
  it('refuses pull requests and gone issues', async () => {
    const { repo, writer } = setup()
    repo.issues.push({ number: 9, title: 'PR', pull: true, updated_at: '2026-11-01T00:00:00Z' }, { number: 10, title: 'gone', fate: 'gone', updated_at: '2026-11-01T00:00:00Z' })
    expect(await send(writer, { title: 'x' }, 9)).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(await send(writer, { title: 'x' }, 10)).toEqual({ kind: 'not_sent', reason: 'not-found' })
  })
})
