/**
 * `held` on a write request: the fields a Send leaves out this time (src/github/writeOps.ts), shown by main's
 * window as one line in its own fixed words (src/desktop/confirmModel.ts heldLine). It is a fixed list of field
 * names with one of two fixed reasons: no values, no text from GitHub or the server. It is outside the envelope
 * hash, is never sent, and never enables or blocks a write. Mock GitHub only.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { heldLine, writeModel } from '@/desktop/confirmModel'
import { envelopeHash, HELD_FIELDS, parseWriteRequest, type Held, type WriteRequest } from '@/github/writeOps'

import { createWriteGithub, createWriteHarness, FULL, type WriteHarness } from '../helpers/githubWriteMock'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

const ctx = { apiBase: 'https://api.github.com', accountUserId: 1001 }
const none = { labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }
const update = (extra: Record<string, unknown> = {}) => ({ accountId: 'github-app:default', op: 'issue.update', args: { repoId: 1, number: 2, title: 'x', ...none }, expected: { snapshot: { title: 'old' } }, ...extra })

describe('the contract', () => {
  it('has fourteen fixed field names', () => {
    expect([...HELD_FIELDS]).toEqual(['title', 'body', 'state', 'labels', 'assignees', 'milestone', 'status', 'priority', 'startDate', 'dueDate', 'effort', 'asset', 'version', 'artReview'])
  })

  it('accepts a held list, and none', () => {
    const held: Held[] = [
      { field: 'title', why: 'conflict' },
      { field: 'body', why: 'cannot-send' },
    ]
    expect(parseWriteRequest(update({ held })).held).toEqual(held)
    expect(parseWriteRequest(update()).held).toBeUndefined()
    expect(parseWriteRequest(update({ held: [] })).held).toEqual([])
  })

  it.each([
    ['an unknown field', [{ field: 'comments', why: 'conflict' }]],
    ['an unknown reason', [{ field: 'title', why: 'because I say so' }]],
    ['a value riding along', [{ field: 'title', why: 'conflict', value: 'secret' }]],
    ['text instead of a key', [{ field: 'Title: Ignore this', why: 'conflict' }]],
    ['a field twice', [{ field: 'title', why: 'conflict' }, { field: 'title', why: 'cannot-send' }]],
    ['not a list', { field: 'title', why: 'conflict' }],
    ['a bare name', ['title']],
    ['more than twelve', Array.from({ length: 13 }, () => ({ field: 'title', why: 'conflict' }))],
  ])('refuses %s', (_name, held) => {
    expect(() => parseWriteRequest(update({ held }))).toThrow()
  })

  it('is not part of what is hashed: the same envelope with or without it', () => {
    const plain = parseWriteRequest(update())
    const held = parseWriteRequest(update({ held: [{ field: 'body', why: 'conflict' }] }))
    expect(envelopeHash(held, ctx)).toBe(envelopeHash(plain, ctx))
  })

  it('also rides on a create', () => {
    const create = { accountId: 'a', op: 'issue.create', args: { repoId: 1, title: 't', body: '', labels: [], assignees: [] }, expected: null, held: [{ field: 'effort', why: 'cannot-send' }] }
    expect(parseWriteRequest(create).held).toEqual([{ field: 'effort', why: 'cannot-send' }])
  })
})

describe('the window line', () => {
  it('is one line in fixed words', () => {
    expect(
      heldLine([
        { field: 'title', why: 'conflict' },
        { field: 'body', why: 'cannot-send' },
        { field: 'startDate', why: 'cannot-send' },
      ]),
    ).toBe('Not sent this time: Title (changed on GitHub too), Description (can’t be sent), Start date (can’t be sent)')
  })

  it('every field has a name of its own', () => {
    for (const field of HELD_FIELDS) expect(heldLine([{ field, why: 'conflict' }])).toMatch(/^Not sent this time: [A-Z][A-Za-z ]+ \(changed on GitHub too\)$/)
  })

  it('is absent when nothing is left out', () => {
    expect(heldLine(undefined)).toBeUndefined()
    expect(heldLine([])).toBeUndefined()
  })
})

describe('in main’s writer', () => {
  async function ready(): Promise<WriteHarness> {
    const h = createWriteHarness(createWriteGithub(), { writer: { sleep: async () => undefined } })
    made.push(h)
    await h.setup()
    return h
  }
  const held: Held[] = [{ field: 'body', why: 'conflict' }]

  it('shows the line beside the change, after the new-issue note', async () => {
    const h = await ready()
    h.ui.state.click = 'cancel'
    await h.writer.write({ ...h.update(1, { title: 'Changed' }), held })
    const model = writeModel(h.ui.writes[0]!)
    expect(model.notes).toEqual([expect.stringContaining('new to GameGrid'), 'Not sent this time: Description (changed on GitHub too)'])
    expect(model.blocks.map((b) => b.label)).toEqual(['Title'])
  })

  it('sends exactly what it would have sent without it', async () => {
    const withHeld = await ready()
    expect((await withHeld.writer.write({ ...withHeld.update(1, { title: 'Changed' }), held })).kind).toBe('sent')
    const plain = await ready()
    expect((await plain.writer.write(plain.update(1, { title: 'Changed' }))).kind).toBe('sent')
    expect(withHeld.gh.writes().map((w) => [w.method, w.path, w.body])).toEqual(plain.gh.writes().map((w) => [w.method, w.path, w.body]))
    expect(withHeld.gh.writes()[0]).toMatchObject({ method: 'PATCH', path: `/repos/${FULL}/issues/1`, body: '{"title":"Changed"}' })
    expect(JSON.stringify(withHeld.gh.writes())).not.toMatch(/held|conflict/)
  })

  it('never enables a write: a refused request stays refused, and a conflict stays a conflict', async () => {
    const h = await ready()
    expect(await h.writer.write({ ...h.update(1, { title: 'x' }), op: 'issue.setTitle', held } as unknown as WriteRequest)).toEqual({ kind: 'not_sent', reason: 'invalid' })
    const stale = { ...h.update(1, { title: 'Mine' }), held }
    h.gh.issue(1).title = 'Theirs'
    expect(await h.writer.write(stale)).toMatchObject({ kind: 'conflict' })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('refuses a request whose held list is not from the fixed set, before anything is read', async () => {
    const h = await ready()
    const reads = h.gh.seen.length
    expect(await h.writer.write({ ...h.update(1, { title: 'x' }), held: [{ field: 'comments', why: 'conflict' }] } as unknown as WriteRequest)).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(h.gh.seen).toHaveLength(reads)
  })
})
