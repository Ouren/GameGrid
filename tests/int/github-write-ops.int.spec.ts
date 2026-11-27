/**
 * The GitHub write contract (src/github/writeOps.ts; docs/integrations/github-two-way-sync.md §7.1,
 * §7.6) and the fake writer the outbox tests use (tests/helpers/fakeGithubWriter.ts). Nothing here
 * reaches the network.
 */
import { describe, expect, it } from 'vitest'

import { envelope, envelopeHash, parseWriteRequest, STANDING_KINDS, WRITE_OPS, type WriteRequest } from '@/github/writeOps'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'

const ctx = { apiBase: 'https://api.github.com', accountUserId: 1001 }
let n = 0
const key = () => `key-${String(++n).padStart(8, '0')}`
const req = (op: WriteRequest['op'], args: Record<string, unknown>): WriteRequest => ({ accountId: 'github-app:default', key: key(), op, args }) as WriteRequest

describe('the closed set of operations', () => {
  it('has no delete, archive, transfer, lock, comment edit or label creation', () => {
    for (const op of WRITE_OPS) expect(op).not.toMatch(/delete|archive|transfer|lock|comment\.(edit|update|delete)|labels\.create|milestone\.create/i)
  })
  it('refuses an unknown op, unknown keys, and a bad key', () => {
    expect(() => parseWriteRequest({ ...req('issue.setTitle', { repoId: 1, number: 2, title: 'x' }), op: 'issue.delete' })).toThrow()
    expect(() => parseWriteRequest(req('issue.setTitle', { repoId: 1, number: 2, title: 'x', body: 'smuggled' }))).toThrow()
    expect(() => parseWriteRequest({ ...req('issue.setTitle', { repoId: 1, number: 2, title: 'x' }), key: 'short' })).toThrow()
    expect(() => parseWriteRequest({ ...req('issue.setTitle', { repoId: 1, number: 2, title: 'x' }), extra: 1 })).toThrow()
  })
  it('refuses control, bidi and zero-width characters, and multi-line titles', () => {
    for (const bad of ['a\u0007b', 'a\u202eb', 'a\u200bb', 'a\ufeffb', 'two\nlines']) expect(() => parseWriteRequest(req('issue.setTitle', { repoId: 1, number: 2, title: bad })), JSON.stringify(bad)).toThrow()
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
  it('Project fields take an option, an iteration or a date: never text or a number', () => {
    const base = { projectId: 'PVT_abcd', itemId: 'PVTI_abcd', fieldId: 'PVTF_abcd' }
    expect(() => parseWriteRequest(req('project.item.setField', { ...base, value: { text: 'C:\\Users\\x' } }))).toThrow()
    expect(() => parseWriteRequest(req('project.item.setField', { ...base, value: { number: 3 } }))).toThrow()
    expect(parseWriteRequest(req('project.item.setField', { ...base, value: { singleSelectOptionId: 'opt_1234' } })).op).toBe('project.item.setField')
  })
})

describe('the canonical envelope an approval binds (Czar B1)', () => {
  it('differs when the op differs over the same arguments', () => {
    const comment = req('issue.comment.create', { repoId: 1, number: 2, body: 'agreed' })
    const setBody = { ...comment, op: 'issue.setBody' as const }
    expect(envelopeHash(comment, ctx)).not.toBe(envelopeHash(setBody, ctx))
    const add = req('issue.labels.add', { repoId: 1, number: 2, label: 'bug' })
    expect(envelopeHash(add, ctx)).not.toBe(envelopeHash({ ...add, op: 'issue.labels.remove' }, ctx))
  })
  it('differs for afterId null (to the top) and an item id, and for another issue or account', () => {
    const top = req('project.item.move', { projectId: 'PVT_abcd', itemId: 'PVTI_abcd', afterId: null })
    expect(envelopeHash(top, ctx)).not.toBe(envelopeHash({ ...top, args: { ...top.args, afterId: 'PVTI_efgh' } } as WriteRequest, ctx))
    const t = req('issue.setTitle', { repoId: 1, number: 2, title: 'x' })
    expect(envelopeHash(t, ctx)).not.toBe(envelopeHash({ ...t, args: { ...t.args, number: 3 } } as WriteRequest, ctx))
    expect(envelopeHash(t, ctx)).not.toBe(envelopeHash(t, { ...ctx, accountUserId: 2002 }))
  })
  it('is the same text whatever the key order, and names a create as a new issue', () => {
    const a = req('issue.setMilestone', { repoId: 1, number: 2, milestone: null })
    const b = { ...a, args: { milestone: null, number: 2, repoId: 1 } } as WriteRequest
    expect(envelope(a, ctx)).toBe(envelope(b, ctx))
    expect(envelope(req('issue.create', { repoId: 1, title: 't', body: '', labels: [], assignees: [], milestone: null }), ctx)).toContain('"issue":"new"')
  })
  it('standing approvals cover no removal, no free text and no comment or create', () => {
    for (const op of ['issue.labels.remove', 'issue.assignees.remove', 'issue.setTitle', 'issue.setBody', 'issue.comment.create', 'issue.create', 'issue.setState'] as const) expect(STANDING_KINDS.has(op), op).toBe(false)
  })
})

describe('the fake writer', () => {
  const setup = () => {
    const broker = new FakeGithubBroker()
    const repo = broker.addRepo('fake-org/game', 77, [{ number: 1, title: 'Walk', labels: ['bug'], updated_at: '2026-11-01T00:00:00Z' }])
    repo.labels = ['bug', 'art']
    repo.milestones = [{ number: 3, title: 'Alpha' }]
    return { broker, repo, writer: new FakeGithubWriter(broker) }
  }
  it('creates an issue and reports what was applied; the same key twice is refused', async () => {
    const { repo, writer } = setup()
    const r = req('issue.create', { repoId: 77, title: 'New', body: 'b', labels: ['art'], assignees: ['ada'], milestone: 3 })
    expect(await writer.write(r)).toMatchObject({ kind: 'sent', applied: { number: 2, labels: ['art'], assignees: ['ada'], milestone: 3 } })
    expect(await writer.write(r)).toEqual({ kind: 'refused', reason: 'key-seen' })
    expect(repo.issues).toHaveLength(2)
    expect(writer.log.filter((l) => l.op === 'issue.create')).toHaveLength(1)
  })
  it('without push access, labels, milestone and assignees are silently dropped', async () => {
    const { repo, writer } = setup()
    repo.noPush = true
    const out = await writer.write(req('issue.create', { repoId: 77, title: 'New', body: '', labels: ['art'], assignees: ['ada'], milestone: 3 }))
    expect(out).toMatchObject({ kind: 'sent', applied: { labels: [], assignees: [], milestone: null } })
    expect(await writer.write(req('issue.labels.add', { repoId: 77, number: 1, label: 'art' }))).toMatchObject({ kind: 'sent', applied: { labels: ['bug'] } })
  })
  it('never creates a label; removing a label already gone is success', async () => {
    const { writer } = setup()
    expect(await writer.write(req('issue.labels.add', { repoId: 77, number: 1, label: 'brand-new' }))).toEqual({ kind: 'refused', reason: 'label-gone' })
    expect(await writer.write(req('issue.labels.remove', { repoId: 77, number: 1, label: 'art' }))).toMatchObject({ kind: 'sent', applied: { labels: ['bug'] } })
  })
  it('a comment to a locked issue is not sent, as locked', async () => {
    const { repo, writer } = setup()
    repo.locked = [1]
    expect(await writer.write(req('issue.comment.create', { repoId: 77, number: 1, body: 'hi' }))).toEqual({ kind: 'not_sent', error: 'locked' })
  })
  it('an assignee GitHub will not take is skipped silently', async () => {
    const { repo, writer } = setup()
    repo.assignable = ['ada']
    expect(await writer.write(req('issue.assignees.add', { repoId: 77, number: 1, login: 'bo' }))).toMatchObject({ kind: 'sent', applied: { assignees: [] } })
  })
  it('unknown outcomes: one that landed, and one that did not; status(key) tells them apart', async () => {
    const { repo, writer } = setup()
    writer.forced.push('unknown-landed', 'unknown-lost')
    const landed = req('issue.setTitle', { repoId: 77, number: 1, title: 'Landed' })
    const lost = req('issue.setTitle', { repoId: 77, number: 1, title: 'Lost' })
    expect(await writer.write(landed)).toEqual({ kind: 'unknown_outcome' })
    expect(await writer.write(lost)).toEqual({ kind: 'unknown_outcome' })
    expect(repo.issues[0].title).toBe('Landed')
    expect((await writer.status(landed.key)).kind).toBe('sent')
    expect((await writer.status(lost.key)).kind).toBe('unknown')
    expect(await writer.write(lost)).toEqual({ kind: 'refused', reason: 'key-seen' }) // never sent twice under one key
  })
  it('refuses pull requests, gone issues and moved ones', async () => {
    const { repo, writer } = setup()
    repo.issues.push(
      { number: 9, title: 'PR', pull: true, updated_at: '2026-11-01T00:00:00Z' },
      { number: 10, title: 'gone', fate: 'gone', updated_at: '2026-11-01T00:00:00Z' },
      { number: 11, title: 'moved', fate: 'moved', updated_at: '2026-11-01T00:00:00Z' },
    )
    expect(await writer.write(req('issue.setTitle', { repoId: 77, number: 9, title: 'x' }))).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(await writer.write(req('issue.setTitle', { repoId: 77, number: 10, title: 'x' }))).toEqual({ kind: 'not_sent', error: 'gone' })
    expect(await writer.write(req('issue.setTitle', { repoId: 77, number: 11, title: 'x' }))).toEqual({ kind: 'moved' })
  })
})
