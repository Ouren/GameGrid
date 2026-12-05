/**
 * Main-process milestone writes, writeOps validation, confirmModel rendering, content checks,
 * and broker GET allowlist (docs/integrations/comments-sync.md §"Milestones: the write side").
 */
import { describe, expect, it } from 'vitest'

import { writeModel } from '@/desktop/confirmModel'
import { checkContent } from '@/desktop/githubContent'
import type { WriteView } from '@/desktop/githubWrites'
import { envelope, matchesMilestoneSnapshot, parseWriteRequest } from '@/github/writeOps'
import { createWriteGithub, createWriteHarness, FULL, ID, REPO_ID } from '../helpers/githubWriteMock'
import { FAKE_OWNER, FAKE_REPO } from '../helpers/fixturesGit'

describe('milestone writeOps validation and envelopes', () => {
  it('validates milestone.create, milestone.update, and milestone.delete and rejects invalid shapes', () => {
    const createReq = parseWriteRequest({
      accountId: ID,
      op: 'milestone.create',
      args: { repoId: REPO_ID, title: 'Vertical Slice', description: 'Playable loop', dueOn: '2026-12-31', state: 'open' },
      expected: null,
    })
    expect(createReq.op).toBe('milestone.create')

    const updateReq = parseWriteRequest({
      accountId: ID,
      op: 'milestone.update',
      args: { repoId: REPO_ID, number: 3, title: 'Alpha 2', dueOn: null, state: 'closed' },
      expected: { milestone: { title: 'Alpha', dueOn: '2026-12-24', state: 'open' } },
    })
    expect(updateReq.op).toBe('milestone.update')

    const deleteReq = parseWriteRequest({
      accountId: ID,
      op: 'milestone.delete',
      args: { repoId: REPO_ID, number: 3 },
      expected: { milestone: { title: 'Alpha' } },
    })
    expect(deleteReq.op).toBe('milestone.delete')

    const ctx = { apiBase: 'https://api.github.com', accountUserId: 1 }
    expect(envelope(createReq, ctx)).not.toBe(envelope(updateReq, ctx))
    expect(envelope(updateReq, ctx)).not.toBe(envelope(deleteReq, ctx))

    // Rejects empty update, invalid calendar date, hidden chars, missing expected fields, non-null create expected.
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'milestone.update', args: { repoId: REPO_ID, number: 3 }, expected: { milestone: {} } }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'milestone.create', args: { repoId: REPO_ID, title: 'Bad date', dueOn: '2026-02-30' }, expected: null }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'milestone.create', args: { repoId: REPO_ID, title: 'Bad\u200Btitle' }, expected: null }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'milestone.create', args: { repoId: REPO_ID, title: 'X' }, expected: { milestone: { title: 'X' } } }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'milestone.update', args: { repoId: REPO_ID, number: 3, title: 'Next' }, expected: { milestone: {} } }),
    ).toThrow()
    expect(() =>
      parseWriteRequest({ accountId: ID, op: 'milestone.delete', args: { repoId: REPO_ID, number: 3 }, expected: null }),
    ).toThrow()

    expect(matchesMilestoneSnapshot(['description', 'dueOn'], { description: null, dueOn: '2026-12-24' }, { description: '', dueOn: '2026-12-24' })).toBe(true)
    expect(matchesMilestoneSnapshot(['dueOn'], { dueOn: '2026-12-24' }, { dueOn: '2026-12-25' })).toBe(false)
  })
})

describe('confirmModel for milestone operations', () => {
  const baseView = (over: Partial<WriteView>): WriteView => ({
    accountId: ID,
    login: 'test-user',
    repo: { id: REPO_ID, fullName: FULL, visibility: 'private', ownerType: 'Organization' },
    op: 'milestone.create',
    args: { repoId: REPO_ID, title: 'Gold' },
    issue: null,
    current: null,
    newToGameGrid: false,
    warnings: [],
    envelope: 'env',
    ...over,
  })

  it('renders Create, Update (with description line diff), and Delete milestone models', () => {
    const createM = writeModel(
      baseView({
        op: 'milestone.create',
        args: { repoId: REPO_ID, title: 'Gold', description: 'Ship build', dueOn: '2027-01-15', state: 'open' },
      }),
    )
    expect(createM.operation).toBe('Create a milestone')
    expect(createM.target).toBe('New milestone')
    expect(createM.blocks.map((b) => [b.label, b.text])).toEqual([
      ['Title', 'Gold'],
      ['Description', 'Ship build'],
      ['Due date', '2027-01-15'],
      ['State', 'Open'],
    ])

    const updateM = writeModel(
      baseView({
        op: 'milestone.update',
        args: { repoId: REPO_ID, number: 3, description: 'line 1\nline 2 updated', state: 'closed' },
        milestone: { number: 3, title: 'Alpha', state: 'open' },
        current: { description: 'line 1\nline 2', state: 'open' },
      }),
    )
    expect(updateM.operation).toBe('Update the milestone')
    expect(updateM.target).toBe('Milestone #3 (open)')
    expect(updateM.githubTitle).toBe('Alpha')
    expect(updateM.blocks[0]!.diff).toEqual([
      { sign: ' ', text: 'line 1' },
      { sign: '-', text: 'line 2' },
      { sign: '+', text: 'line 2 updated' },
    ])
    expect(updateM.blocks[1]).toMatchObject({ label: 'State', text: 'Closed', current: 'Open' })

    const deleteM = writeModel(
      baseView({
        op: 'milestone.delete',
        args: { repoId: REPO_ID, number: 3 },
        milestone: { number: 3, title: 'Alpha', state: 'open' },
        current: { title: 'Alpha', description: 'First milestone', dueOn: '2026-12-24', state: 'open' },
      }),
    )
    expect(deleteM.operation).toBe('Delete a milestone')
    expect(deleteM.target).toBe('Milestone #3 (open)')
    expect(deleteM.blocks[0]).toMatchObject({ label: 'Milestone to delete', text: 'Alpha' })
  })
})

describe('broker GET allowlist for single milestone', () => {
  it('allows GET /repos/:owner/:repo/milestones/:number', async () => {
    const gh = createWriteGithub()
    const h = createWriteHarness(gh)
    const res = await h.broker.request({ accountId: ID, method: 'GET', path: `/repos/${FAKE_OWNER}/${FAKE_REPO}/milestones/3` })
    expect(res.status).toBe(200)
    expect((res.json as { title: string }).title).toBe('Alpha')
  })
})

describe('main-process GithubWriter milestone operations', () => {
  it('creates, updates, and deletes milestones with real content checks, date normalization, and audit logs', async () => {
    const gh = createWriteGithub()
    const h = createWriteHarness(gh, { writer: { contentCheck: async (r) => checkContent(r) } })
    await h.setup()

    // Content check refuses HTML / images in milestone description.
    const htmlBlocked = await h.writer.write({
      accountId: ID,
      op: 'milestone.create',
      args: { repoId: REPO_ID, title: 'Bad', description: '<script>x</script>' },
      expected: null,
    })
    expect(htmlBlocked).toEqual({ kind: 'not_sent', reason: 'invalid' })

    // Create with @mention warning passes content check, sends ISO due_on, reads back YYYY-MM-DD.
    const created = await h.writer.write({
      accountId: ID,
      op: 'milestone.create',
      args: { repoId: REPO_ID, title: 'Gamma', description: 'Review with @ada', dueOn: '2027-02-01', state: 'open' },
      expected: null,
    })
    expect(created.kind).toBe('sent')
    if (created.kind !== 'sent') throw new Error('expected sent')
    expect(created.applied).toMatchObject({
      milestoneNumber: 5,
      milestoneTitle: 'Gamma',
      milestoneDescription: 'Review with @ada',
      milestoneDueOn: '2027-02-01',
      milestoneState: 'open',
    })
    expect(h.ui.writes[0]!.warnings.some((w) => w.includes('@ada'))).toBe(true)

    // Update milestone #3 succeeds and normalizes due_on.
    const updated = await h.writer.write({
      accountId: ID,
      op: 'milestone.update',
      args: { repoId: REPO_ID, number: 3, title: 'Alpha Final', dueOn: '2026-12-31', state: 'closed' },
      expected: { milestone: { title: 'Alpha', dueOn: '2026-12-24', state: 'open' } },
    })
    expect(updated.kind).toBe('sent')
    if (updated.kind === 'sent') {
      expect(updated.applied).toMatchObject({ milestoneNumber: 3, milestoneTitle: 'Alpha Final', milestoneDueOn: '2026-12-31', milestoneState: 'closed' })
    }

    // Delete milestone #3 succeeds.
    const deleted = await h.writer.write({
      accountId: ID,
      op: 'milestone.delete',
      args: { repoId: REPO_ID, number: 3 },
      expected: { milestone: { title: 'Alpha Final' } },
    })
    expect(deleted.kind).toBe('sent')
    if (deleted.kind === 'sent') expect(deleted.applied).toMatchObject({ milestoneNumber: 3, deleted: true })
    expect(gh.repo.milestones.some((m) => m.number === 3)).toBe(false)

    const ops = h.auditLines().map((l) => `${l.op}:${l.phase}:${l.status}`)
    expect(ops).toContain('milestone.create:result:sent')
    expect(ops).toContain('milestone.update:result:sent')
    expect(ops).toContain('milestone.delete:result:sent')
  })

  it('refuses conflicts on update/delete, handles missing milestone, and re-reads by title on lost create', async () => {
    const gh = createWriteGithub()
    const h = createWriteHarness(gh, { writer: { contentCheck: async (r) => checkContent(r) } })
    await h.setup()

    // Stale expected snapshot on update -> conflict without opening confirm window.
    const conflict = await h.writer.write({
      accountId: ID,
      op: 'milestone.update',
      args: { repoId: REPO_ID, number: 3, title: 'Renamed' },
      expected: { milestone: { title: 'Wrong Old Title' } },
    })
    expect(conflict).toEqual({ kind: 'conflict', current: { title: 'Alpha' } })
    expect(h.ui.writes).toHaveLength(0)

    // Stale expected title on delete -> conflict.
    const delConflict = await h.writer.write({
      accountId: ID,
      op: 'milestone.delete',
      args: { repoId: REPO_ID, number: 3 },
      expected: { milestone: { title: 'Old Name' } },
    })
    expect(delConflict.kind).toBe('conflict')

    // Missing milestone -> not-found.
    const missing = await h.writer.write({
      accountId: ID,
      op: 'milestone.delete',
      args: { repoId: REPO_ID, number: 999 },
      expected: { milestone: { title: 'Nope' } },
    })
    expect(missing).toEqual({ kind: 'not_sent', reason: 'not-found' })

    // Lost create (server lands it then returns 500): afterLost lists milestones & matches by title.
    gh.onWrite((r) => {
      gh.route(r) // create landed on mock GitHub
      return new Response('boom', { status: 500 })
    })
    const lostCreate = await h.writer.write({
      accountId: ID,
      op: 'milestone.create',
      args: { repoId: REPO_ID, title: 'Delta', dueOn: '2027-03-01' },
      expected: null,
    })
    expect(lostCreate).toEqual({
      kind: 'unknown',
      current: { title: 'Delta', description: null, dueOn: '2027-03-01', state: 'open' },
    })
  })
})
