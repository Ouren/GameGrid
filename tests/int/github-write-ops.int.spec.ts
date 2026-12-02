/**
 * The GitHub issue-write contract (src/github/writeOps.ts; docs/integrations/github-two-way-sync.md
 * revision 7, §4) and the fake of main's writer the server tests use (tests/helpers/fakeGithubWriter.ts).
 * Nothing here reaches the network.
 */
import { describe, expect, it } from 'vitest'

import { envelope, envelopeHash, fieldOf, matchesExpected, normalState, NOT_SENT_REASONS, parseWriteRequest, WRITE_OPS, type FieldValue, type WriteRequest } from '@/github/writeOps'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'

const ctx = { apiBase: 'https://api.github.com', accountUserId: 1001 }

/** An `expected` of the op's own field, for tests of the request's shape. */
function placeholder(op: WriteRequest['op']): FieldValue | null {
  const f = fieldOf(op)
  if (f === null) return null
  if (f === 'state') return { state: 'open', stateReason: null }
  if (f === 'labels' || f === 'assignees') return { [f]: [] } as unknown as FieldValue
  return { [f]: '' } as unknown as FieldValue
}
const req = (op: WriteRequest['op'], args: Record<string, unknown>): WriteRequest => ({ accountId: 'github-app:default', op, args, expected: placeholder(op) }) as WriteRequest
const withExpected = (r: WriteRequest, expected: FieldValue | null) => ({ ...r, expected }) as WriteRequest

describe('the closed set of operations', () => {
  it('is create, title, body, state, label and assignee adds and removes, and one update of several: nothing else', () => {
    expect([...WRITE_OPS].sort()).toEqual(['issue.assignees.add', 'issue.assignees.remove', 'issue.create', 'issue.labels.add', 'issue.labels.remove', 'issue.setBody', 'issue.setState', 'issue.setTitle', 'issue.update'])
  })
  it('an update carries its fields’ values as GitHub held them, and changes something', () => {
    const args = { repoId: 1, number: 2, title: 'x', milestone: 4, labelsAdd: ['bug'], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }
    const ok = { accountId: 'a', op: 'issue.update', args, expected: { snapshot: { title: 'old', milestone: null, labels: [] } } }
    expect(parseWriteRequest(ok).op).toBe('issue.update')
    expect(() => parseWriteRequest({ ...ok, expected: { snapshot: { title: 'old' } } })).toThrow() // milestone and labels missing
    expect(() => parseWriteRequest({ ...ok, args: { repoId: 1, number: 2, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }, expected: { snapshot: {} } })).toThrow() // nothing changes
    expect(() => parseWriteRequest({ ...ok, args: { ...args, title: 'a​b' } })).toThrow() // hidden characters
    expect(() => parseWriteRequest({ ...req('issue.setTitle', { repoId: 1, number: 2, title: 'x' }), expected: { snapshot: { title: 'old' } } })).toThrow()
  })
  it('refuses comments, milestones and Projects as unknown ops, and unknown keys', () => {
    for (const op of ['issue.comment.create', 'issue.setMilestone', 'project.item.add', 'project.item.setField', 'project.item.move', 'issue.delete']) {
      expect(() => parseWriteRequest({ ...req('issue.setTitle', { repoId: 1, number: 2, title: 'x' }), op }), op).toThrow()
    }
    expect(() => parseWriteRequest(req('issue.setTitle', { repoId: 1, number: 2, title: 'x', body: 'smuggled' }))).toThrow()
    expect(() => parseWriteRequest({ ...req('issue.setTitle', { repoId: 1, number: 2, title: 'x' }), key: 'old-outbox-key' })).toThrow()
    expect(() => parseWriteRequest(req('issue.create', { repoId: 1, title: 't', body: '', labels: [], assignees: [], milestone: 3 }))).toThrow()
  })
  it('refuses control, bidi and zero-width characters, and multi-line titles', () => {
    for (const bad of ['a\u0007b', 'a‮b', 'a​b', 'a﻿b', 'two\nlines']) expect(() => parseWriteRequest(req('issue.setTitle', { repoId: 1, number: 2, title: bad })), JSON.stringify(bad)).toThrow()
    expect(parseWriteRequest(req('issue.setBody', { repoId: 1, number: 2, body: 'tabs\tand\nnewlines are fine 😀' })).op).toBe('issue.setBody')
  })
  it("refuses the label names '.' and '..' (Czar A3), and bad logins", () => {
    for (const label of ['.', '..', '', 'x'.repeat(51)]) expect(() => parseWriteRequest(req('issue.labels.add', { repoId: 1, number: 2, label }))).toThrow()
    for (const login of ['-ada', 'ada-', 'a--b', 'a'.repeat(40), 'ad a']) expect(() => parseWriteRequest(req('issue.assignees.add', { repoId: 1, number: 2, login }))).toThrow()
  })
  it('caps titles at 256 and bodies at 65,536', () => {
    expect(() => parseWriteRequest(req('issue.setTitle', { repoId: 1, number: 2, title: 'x'.repeat(257) }))).toThrow()
    expect(() => parseWriteRequest(req('issue.setBody', { repoId: 1, number: 2, body: 'x'.repeat(65_537) }))).toThrow()
  })
  it('a close needs a reason and a reopen none', () => {
    expect(() => parseWriteRequest(req('issue.setState', { repoId: 1, number: 2, state: 'closed', stateReason: null }))).toThrow()
    expect(() => parseWriteRequest(req('issue.setState', { repoId: 1, number: 2, state: 'open', stateReason: 'completed' }))).toThrow()
  })
  it('not_sent reasons are one closed list', () => {
    expect([...NOT_SENT_REASONS].sort()).toEqual(['busy', 'cancelled', 'expired', 'invalid', 'label-gone', 'locked', 'moved', 'no-grant', 'no-permission', 'not-found', 'offline', 'rate-limited', 'signed-out', 'stopped'])
  })
})

describe('expected: the value the person edited from', () => {
  it('is required, of the op’s own field, and null only for a create', () => {
    const t = req('issue.setTitle', { repoId: 1, number: 2, title: 'x' })
    const { expected: _gone, ...noExpected } = t
    expect(() => parseWriteRequest(noExpected)).toThrow()
    expect(() => parseWriteRequest(withExpected(t, null))).toThrow()
    expect(() => parseWriteRequest(withExpected(t, { body: 'x' }))).toThrow()
    const create = req('issue.create', { repoId: 1, title: 't', body: '', labels: [], assignees: [] })
    expect(() => parseWriteRequest(withExpected(create, { title: 't' }))).toThrow()
    expect(parseWriteRequest(create).expected).toBeNull()
  })
  it('GitHub’s own text is taken as it is: CRLF, bidi and zero-width characters pass in expected, never in args', () => {
    const raw = 'line\r\nnext ‮​'
    expect(parseWriteRequest(withExpected(req('issue.setBody', { repoId: 1, number: 2, body: 'mine' }), { body: raw })).expected).toEqual({ body: raw })
    expect(() => parseWriteRequest(req('issue.setBody', { repoId: 1, number: 2, body: raw }))).toThrow()
  })
  it('state reads are normalised: reopened is plain open, a closed issue with no reason is completed', () => {
    expect(normalState('open', 'reopened')).toEqual({ state: 'open', stateReason: null })
    expect(normalState('closed', null)).toEqual({ state: 'closed', stateReason: 'completed' })
    expect(normalState('closed', 'duplicate')).toEqual({ state: 'closed', stateReason: 'duplicate' })
  })
  it('a label or assignee change compares only its own element, case-folded', () => {
    const add = withExpected(req('issue.labels.add', { repoId: 77, number: 1, label: 'art' }), { labels: ['Bug'] })
    expect(matchesExpected(add, { labels: ['Bug', 'ui'] })).toBe(true)
    expect(matchesExpected(add, { labels: [] })).toBe(true)
    expect(matchesExpected(add, { labels: ['ART'] })).toBe(false)
    const assign = withExpected(req('issue.assignees.add', { repoId: 77, number: 1, login: 'bo' }), { assignees: ['ada'] })
    expect(matchesExpected(assign, { assignees: ['Bo'] })).toBe(false)
  })
  it('text compares raw: a CRLF body differs from the LF one', () => {
    expect(matchesExpected(withExpected(req('issue.setBody', { repoId: 77, number: 1, body: 'x' }), { body: 'one\ntwo' }), { body: 'one\r\ntwo' })).toBe(false)
  })
})

describe('the canonical envelope main’s window is drawn from', () => {
  it('differs when the op differs over the same arguments', () => {
    const add = req('issue.labels.add', { repoId: 1, number: 2, label: 'bug' })
    expect(envelopeHash(add, ctx)).not.toBe(envelopeHash({ ...add, op: 'issue.labels.remove' }, ctx))
    const title = req('issue.setTitle', { repoId: 1, number: 2, title: 'x' })
    expect(envelopeHash(title, ctx)).not.toBe(envelopeHash({ ...title, op: 'issue.setBody', args: { repoId: 1, number: 2, body: 'x' } } as WriteRequest, ctx))
  })
  it('differs for another issue or account', () => {
    const t = req('issue.setTitle', { repoId: 1, number: 2, title: 'x' })
    expect(envelopeHash(t, ctx)).not.toBe(envelopeHash({ ...t, args: { ...t.args, number: 3 } } as WriteRequest, ctx))
    expect(envelopeHash(t, ctx)).not.toBe(envelopeHash(t, { ...ctx, accountUserId: 2002 }))
  })
  it('is the same text whatever the key order, and names a create as a new issue', () => {
    const a = req('issue.setState', { repoId: 1, number: 2, state: 'open', stateReason: null })
    const b = { ...a, args: { stateReason: null, state: 'open', number: 2, repoId: 1 } } as WriteRequest
    expect(envelope(a, ctx)).toBe(envelope(b, ctx))
    expect(envelope(req('issue.create', { repoId: 1, title: 't', body: '', labels: [], assignees: [] }), ctx)).toContain('"issue":"new"')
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
  const send = (w: FakeGithubWriter, r: WriteRequest) => w.write({ ...r, expected: w.read(r) })

  it('creates an issue: sent, with its number and no before', async () => {
    const { repo, writer } = setup()
    const out = await writer.write(req('issue.create', { repoId: 77, title: 'New', body: 'b', labels: ['art'], assignees: ['ada'] }))
    expect(out).toMatchObject({ kind: 'sent', applied: { number: 2, labels: ['art'], assignees: ['ada'] }, before: null })
    expect(repo.issues).toHaveLength(2)
  })
  it('a sent update carries main’s read just before the write as before, and what GitHub holds now', async () => {
    const { writer } = setup()
    expect(await send(writer, req('issue.setBody', { repoId: 77, number: 1, body: 'mine' }))).toMatchObject({ kind: 'sent', applied: { body: 'mine' }, before: { body: 'one\r\ntwo' } })
  })
  it('a known conflict is answered at once, without a window', async () => {
    const { repo, writer } = setup()
    const r = req('issue.setTitle', { repoId: 77, number: 1, title: 'Mine' })
    const stale = { ...r, expected: writer.read(r) }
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
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 1, title: 'Mine' }))).toEqual({ kind: 'conflict', current: { title: 'Theirs' } })
    expect(repo.issues[0]!.title).toBe('Theirs')
  })
  it('the gap that remains: a change after main’s last read is replaced; before is main’s read', async () => {
    const { repo, writer } = setup()
    writer.afterMainRead = () => {
      repo.issues[0]!.title = 'Theirs, a moment too late'
    }
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 1, title: 'Mine' }))).toMatchObject({ kind: 'sent', applied: { title: 'Mine' }, before: { title: 'Walk' } })
  })
  it('Cancel, and a window left 10 minutes, send nothing', async () => {
    const { writer } = setup()
    writer.decide = 'cancel'
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 1, title: 'Mine' }))).toEqual({ kind: 'not_sent', reason: 'cancelled' })
    writer.decide = 'expire'
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 1, title: 'Mine' }))).toEqual({ kind: 'not_sent', reason: 'expired' })
    expect(writer.log).toHaveLength(0)
  })
  it('writes only to granted repos: the repo grant is the whole limit', async () => {
    const { writer } = setup()
    await writer.revoke('github-app:default', 77)
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 1, title: 'Mine' }))).toEqual({ kind: 'not_sent', reason: 'no-grant' })
  })
  it('without push access, labels and assignees are silently dropped', async () => {
    const { repo, writer } = setup()
    repo.noPush = true
    expect(await send(writer, req('issue.labels.add', { repoId: 77, number: 1, label: 'art' }))).toMatchObject({ kind: 'sent', applied: { labels: ['Bug'] } })
  })
  it('never creates a label; removing a label already gone is success', async () => {
    const { writer } = setup()
    expect(await send(writer, req('issue.labels.add', { repoId: 77, number: 1, label: 'brand-new' }))).toEqual({ kind: 'not_sent', reason: 'label-gone' })
    expect(await send(writer, req('issue.labels.remove', { repoId: 77, number: 1, label: 'art' }))).toMatchObject({ kind: 'sent', applied: { labels: ['Bug'] } })
  })
  it('a lost answer is unknown, with main’s read after it: landed or not', async () => {
    const { repo, writer } = setup()
    writer.forced.push('lost-landed', 'lost-unsent')
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 1, title: 'Landed' }))).toEqual({ kind: 'unknown', current: { title: 'Landed' } })
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 1, title: 'Lost' }))).toEqual({ kind: 'unknown', current: { title: 'Landed' } })
    expect(repo.issues[0]!.title).toBe('Landed')
  })
  it('refuses pull requests, gone issues and moved ones', async () => {
    const { repo, writer } = setup()
    repo.issues.push(
      { number: 9, title: 'PR', pull: true, updated_at: '2026-11-01T00:00:00Z' },
      { number: 10, title: 'gone', fate: 'gone', updated_at: '2026-11-01T00:00:00Z' },
      { number: 11, title: 'moved', fate: 'moved', updated_at: '2026-11-01T00:00:00Z' },
    )
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 9, title: 'x' }))).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 10, title: 'x' }))).toEqual({ kind: 'not_sent', reason: 'not-found' })
    expect(await send(writer, req('issue.setTitle', { repoId: 77, number: 11, title: 'x' }))).toEqual({ kind: 'not_sent', reason: 'moved' })
  })
})
