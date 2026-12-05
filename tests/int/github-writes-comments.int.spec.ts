/**
 * Main-process comment writes, writeOps validation, confirmModel rendering, content checks,
 * and broker GET allowlist for comments & issue history (docs/integrations/comments-sync.md).
 */
import { describe, expect, it } from 'vitest'

import { checkContent } from '@/desktop/githubContent'
import { writeModel } from '@/desktop/confirmModel'
import type { WriteView } from '@/desktop/githubWrites'
import { envelope, matchesCommentSnapshot, parseWriteRequest } from '@/github/writeOps'
import { createWriteGithub, createWriteHarness, FULL, ID, REPO_ID } from '../helpers/githubWriteMock'
import { FAKE_OWNER, FAKE_REPO, json } from '../helpers/fixturesGit'

describe('comment writeOps validation and envelopes', () => {
  it('validates comment.create, comment.update, and comment.delete and rejects invalid shapes', () => {
    const createReq = parseWriteRequest({
      accountId: ID,
      op: 'comment.create',
      args: { repoId: REPO_ID, number: 1, body: 'Hello issue' },
      expected: null,
    })
    expect(createReq.op).toBe('comment.create')

    const updateReq = parseWriteRequest({
      accountId: ID,
      op: 'comment.update',
      args: { repoId: REPO_ID, number: 1, commentId: 501, body: 'Updated body' },
      expected: { comment: { body: 'my original comment' } },
    })
    expect(updateReq.op).toBe('comment.update')

    const deleteReq = parseWriteRequest({
      accountId: ID,
      op: 'comment.delete',
      args: { repoId: REPO_ID, number: 1, commentId: 501 },
      expected: { comment: { body: 'my original comment' } },
    })
    expect(deleteReq.op).toBe('comment.delete')

    // Distinct envelopes for distinct ops and commentIds.
    const ctx = { apiBase: 'https://api.github.com', accountUserId: 1 }
    expect(envelope(createReq, ctx)).not.toBe(envelope(updateReq, ctx))
    expect(envelope(updateReq, ctx)).not.toBe(envelope(deleteReq, ctx))

    // Rejects empty body, > 65536 body, hidden characters, missing/wrong expected.
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'comment.create', args: { repoId: REPO_ID, number: 1, body: '' }, expected: null }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'comment.create', args: { repoId: REPO_ID, number: 1, body: 'a'.repeat(65_537) }, expected: null }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'comment.create', args: { repoId: REPO_ID, number: 1, body: 'hi\u200Bthere' }, expected: null }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'comment.create', args: { repoId: REPO_ID, number: 1, body: 'hi' }, expected: { comment: { body: 'x' } } }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'comment.update', args: { repoId: REPO_ID, number: 1, commentId: 501, body: 'hi' }, expected: null }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'comment.delete', args: { repoId: REPO_ID, number: 1, commentId: 501 }, expected: null }),
    ).toThrow()

    expect(matchesCommentSnapshot({ body: 'a' }, { body: 'a' })).toBe(true)
    expect(matchesCommentSnapshot({ body: 'a' }, { body: 'b' })).toBe(false)
  })
})

describe('confirmModel for comment operations', () => {
  const baseView = (over: Partial<WriteView>): WriteView => ({
    accountId: ID,
    login: 'test-user',
    repo: { id: REPO_ID, fullName: FULL, visibility: 'private', ownerType: 'Organization' },
    op: 'comment.create',
    args: { repoId: REPO_ID, number: 1, body: 'New comment' },
    issue: { number: 1, title: 'Issue 1', state: 'open' },
    current: null,
    newToGameGrid: false,
    warnings: [],
    envelope: 'env',
    ...over,
  })

  it('renders Add, Edit (with line diff), and Delete comment models', () => {
    const add = writeModel(baseView({ op: 'comment.create', args: { repoId: REPO_ID, number: 1, body: 'Hello @ada' }, warnings: ['Mentions @ada (notifies them on GitHub).'] }))
    expect(add.operation).toBe('Add a comment')
    expect(add.target).toBe('Issue #1 (open)')
    expect(add.blocks).toHaveLength(1)
    expect(add.blocks[0]).toMatchObject({ label: 'Comment', text: 'Hello @ada' })
    expect(add.warnings).toEqual(['Mentions @ada (notifies them on GitHub).'])

    const edit = writeModel(
      baseView({
        op: 'comment.update',
        args: { repoId: REPO_ID, number: 1, commentId: 501, body: 'line 1\nline 2 edited' },
        current: { body: 'line 1\nline 2' },
      }),
    )
    expect(edit.operation).toBe('Edit a comment')
    expect(edit.blocks[0]!.current).toBe('line 1\nline 2')
    expect(edit.blocks[0]!.diff).toEqual([
      { sign: ' ', text: 'line 1' },
      { sign: '-', text: 'line 2' },
      { sign: '+', text: 'line 2 edited' },
    ])

    const del = writeModel(
      baseView({
        op: 'comment.delete',
        args: { repoId: REPO_ID, number: 1, commentId: 501 },
        current: { body: 'comment to remove' },
      }),
    )
    expect(del.operation).toBe('Delete a comment')
    expect(del.blocks).toHaveLength(1)
    expect(del.blocks[0]).toMatchObject({ label: 'Comment to delete', text: 'comment to remove' })
  })
})

describe('broker GET allowlist for comments and issue events', () => {
  it('allows GET /issues/:n/events and /issues/comments/:id and still refuses non-GET or code routes', async () => {
    const gh = createWriteGithub()
    gh.intercepts.push((r) => {
      if (r.method === 'GET' && r.path === `/repos/${FULL}/issues/1/events`) {
        return json([{ id: 1, event: 'labeled', actor: { login: 'ada' }, created_at: '2026-12-01T10:00:00Z', label: { name: 'bug' } }])
      }
      return undefined
    })
    const h = createWriteHarness(gh)
    const ev = await h.broker.request({ accountId: ID, method: 'GET', path: `/repos/${FAKE_OWNER}/${FAKE_REPO}/issues/1/events` })
    expect(ev.status).toBe(200)
    expect(Array.isArray(ev.json)).toBe(true)

    const cm = await h.broker.request({ accountId: ID, method: 'GET', path: `/repos/${FAKE_OWNER}/${FAKE_REPO}/issues/comments/501` })
    expect(cm.status).toBe(200)
    expect((cm.json as { id: number }).id).toBe(501)

    await expect(h.broker.request({ accountId: ID, method: 'GET', path: `/repos/${FAKE_OWNER}/${FAKE_REPO}/contents/README.md` })).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('main-process GithubWriter comment operations', () => {
  it('creates, updates, and deletes own comments with real content checks, warnings, and audit logs', async () => {
    const gh = createWriteGithub()
    const h = createWriteHarness(gh, { writer: { contentCheck: async (r) => checkContent(r) } })
    await h.setup()

    // Create with @mention warning passes content check and surfaces warning in confirm window.
    const created = await h.writer.write({
      accountId: ID,
      op: 'comment.create',
      args: { repoId: REPO_ID, number: 1, body: 'Looks great @ada, see #2' },
      expected: null,
    })
    expect(created.kind).toBe('sent')
    if (created.kind !== 'sent') throw new Error('expected sent')
    expect(created.applied.commentId).toBeGreaterThan(500)
    expect(created.applied.commentBody).toBe('Looks great @ada, see #2')
    expect(h.ui.writes[0]!.warnings.some((w) => w.includes('@ada'))).toBe(true)
    expect(h.ui.writes[0]!.warnings.some((w) => w.includes('#2'))).toBe(true)

    // Content check refuses raw HTML and images on comment create/update.
    const htmlBlocked = await h.writer.write({
      accountId: ID,
      op: 'comment.create',
      args: { repoId: REPO_ID, number: 1, body: '<script>alert(1)</script>' },
      expected: null,
    })
    expect(htmlBlocked).toEqual({ kind: 'not_sent', reason: 'invalid' })

    const imgBlocked = await h.writer.write({
      accountId: ID,
      op: 'comment.update',
      args: { repoId: REPO_ID, number: 1, commentId: 501, body: '![alt](https://example.invalid/a.png)' },
      expected: { comment: { body: 'my original comment' } },
    })
    expect(imgBlocked).toEqual({ kind: 'not_sent', reason: 'invalid' })

    // Update own comment succeeds.
    const updated = await h.writer.write({
      accountId: ID,
      op: 'comment.update',
      args: { repoId: REPO_ID, number: 1, commentId: 501, body: 'edited comment body' },
      expected: { comment: { body: 'my original comment' } },
    })
    expect(updated.kind).toBe('sent')
    if (updated.kind === 'sent') expect(updated.applied.commentBody).toBe('edited comment body')

    // Delete own comment succeeds.
    const deleted = await h.writer.write({
      accountId: ID,
      op: 'comment.delete',
      args: { repoId: REPO_ID, number: 1, commentId: 501 },
      expected: { comment: { body: 'edited comment body' } },
    })
    expect(deleted.kind).toBe('sent')
    if (deleted.kind === 'sent') expect(deleted.applied.deleted).toBe(true)
    expect(gh.repo.comments.some((c) => c.id === 501)).toBe(false)

    // Audit recorded intent + result for each sent op.
    const ops = h.auditLines().map((l) => `${l.op}:${l.phase}:${l.status}`)
    expect(ops).toContain('comment.create:result:sent')
    expect(ops).toContain('comment.update:result:sent')
    expect(ops).toContain('comment.delete:result:sent')
  })

  it('enforces conflict detection, ownership guard, PR exclusion, locked issue, and lost-answer safety', async () => {
    const gh = createWriteGithub()
    const h = createWriteHarness(gh, { writer: { contentCheck: async (r) => checkContent(r) } })
    await h.setup()

    // Editing another user's comment (#502) is refused without opening a window.
    const otherEdit = await h.writer.write({
      accountId: ID,
      op: 'comment.update',
      args: { repoId: REPO_ID, number: 1, commentId: 502, body: 'hijack' },
      expected: { comment: { body: 'someone elses comment' } },
    })
    expect(otherEdit).toEqual({ kind: 'not_sent', reason: 'no-permission' })
    expect(h.ui.writes).toHaveLength(0)

    // Deleting another user's comment (#502) is refused without opening a window.
    const otherDel = await h.writer.write({
      accountId: ID,
      op: 'comment.delete',
      args: { repoId: REPO_ID, number: 1, commentId: 502 },
      expected: { comment: { body: 'someone elses comment' } },
    })
    expect(otherDel).toEqual({ kind: 'not_sent', reason: 'no-permission' })
    expect(h.ui.writes).toHaveLength(0)

    // Stale expected body returns conflict with current comment body.
    const conflict = await h.writer.write({
      accountId: ID,
      op: 'comment.update',
      args: { repoId: REPO_ID, number: 1, commentId: 501, body: 'new text' },
      expected: { comment: { body: 'stale expected body' } },
    })
    expect(conflict).toEqual({ kind: 'conflict', current: { body: 'my original comment' } })

    // Commenting on a pull request (#9) is refused as invalid.
    const prComment = await h.writer.write({
      accountId: ID,
      op: 'comment.create',
      args: { repoId: REPO_ID, number: 9, body: 'not allowed on PR' },
      expected: null,
    })
    expect(prComment).toEqual({ kind: 'not_sent', reason: 'invalid' })

    // Missing comment returns not-found.
    const missing = await h.writer.write({
      accountId: ID,
      op: 'comment.delete',
      args: { repoId: REPO_ID, number: 1, commentId: 9999 },
      expected: { comment: { body: 'gone' } },
    })
    expect(missing).toEqual({ kind: 'not_sent', reason: 'not-found' })

    // Locked issue returns locked.
    gh.issue(2).locked = true
    const locked = await h.writer.write({
      accountId: ID,
      op: 'comment.create',
      args: { repoId: REPO_ID, number: 2, body: 'hello locked' },
      expected: null,
    })
    expect(locked).toEqual({ kind: 'not_sent', reason: 'locked' })

    // Lost 500 response on comment.update returns unknown with current body, never not_sent.
    gh.onWrite(() => new Response('boom', { status: 500 }))
    const lost = await h.writer.write({
      accountId: ID,
      op: 'comment.update',
      args: { repoId: REPO_ID, number: 1, commentId: 501, body: 'maybe landed' },
      expected: { comment: { body: 'my original comment' } },
    })
    expect(lost).toEqual({ kind: 'unknown', current: { body: 'my original comment' } })
  })
})
