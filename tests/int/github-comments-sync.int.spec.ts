/**
 * Two-way GitHub issue comments sync, read-only issue history, and HTTP comment action routes
 * (docs/integrations/comments-sync.md). Covers every spec requirement end-to-end against real SQLite.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { githubDescriptor } from '@/tasks/providers/tracker'
import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-github-comments-sync-')
let payload: Payload
let P: typeof import('@/tasks/providers/github')
let GW: typeof import('@/tasks/providers/githubWriter')
let E: typeof import('@/tasks/sync/engine')
let W: typeof import('@/tasks/sync/writes')
let C: typeof import('@/tasks/sync/comments')
let H: typeof import('@/tasks/httpSync')
let RT: typeof import('@/tasks/sync/runtime')

beforeAll(async () => {
  payload = await boot()
  P = await import('@/tasks/providers/github')
  GW = await import('@/tasks/providers/githubWriter')
  E = await import('@/tasks/sync/engine')
  W = await import('@/tasks/sync/writes')
  C = await import('@/tasks/sync/comments')
  H = await import('@/tasks/httpSync')
  RT = await import('@/tasks/sync/runtime')
})

afterAll(async () => {
  RT?.setTaskSyncRuntime(undefined)
  await payload?.destroy?.()
})

type Doc = Record<string, unknown> & { id: number }
let seq = 0
const ACC = 'github-app:default'
const ORIGIN = 'http://localhost:3000'
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const get = async (collection: string, id: number) =>
  (await payload.findByID({ collection, id, depth: 0 } as never)) as unknown as Doc
const update = async (collection: string, id: number, data: Record<string, unknown>) =>
  (await payload.update({ collection, id, data, depth: 0 } as never)) as unknown as Doc
const all = async (collection: string, where: Record<string, unknown> = {}) =>
  ((await payload.find({ collection, where, limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[])
const noteDoc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const postReq = (urlPath: string, body: unknown) =>
  new Request(`${ORIGIN}${urlPath}`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

async function setupLinked(opts: {
  loginMap?: { login: string; profile: number }[]
  comments?: NonNullable<import('../helpers/fakeGithubBroker').MockRepo['comments']>
  events?: NonNullable<import('../helpers/fakeGithubBroker').MockIssue['events']>
  signedInLogin?: string
} = {}) {
  const n = ++seq
  const repo = `example-owner-${n}/example-repo`
  const repoId = 500 + n
  const broker = new FakeGithubBroker()
  if (opts.signedInLogin) broker.accountList[0]!.login = opts.signedInLogin
  const mockRepo = broker.addRepo(repo, repoId, [
    { number: 1, title: `Issue ${n}`, body: 'issue body', updated_at: '2026-12-01T10:00:00Z', events: opts.events },
    { number: 2, title: `PR ${n}`, pull: true, body: 'pr body', updated_at: '2026-12-01T10:01:00Z' },
  ])
  if (opts.comments) mockRepo.comments = opts.comments
  const fakeWriter = new FakeGithubWriter(broker)
  fakeWriter.granted.add(repoId)
  const provider = P.createGithubProvider({ broker })
  const writer = GW.createGithubTaskWriter(fakeWriter)
  const accounts = () => broker.accounts()
  RT.setTaskSyncRuntime({ provider, writer, accounts })

  const project = await create('projects', { name: `comments-proj-${n}` })
  const conn = await create('task-connections', {
    project: project.id,
    provider: 'github',
    accountId: ACC,
    mode: 'two-way',
    repos: [{ fullName: repo, repoId }],
    loginMap: opts.loginMap ?? [],
  })
  await E.syncConnection({ payload, provider, accounts }, conn.id)
  const task = await create('tasks', { project: project.id, title: `Task ${n}` })
  await E.linkTask({ payload, provider, accounts }, { taskId: task.id, connectionId: conn.id, ref: '#1', dryRun: false })
  const link = (await all('task-links', { task: { equals: task.id } }))[0]!
  return { broker, mockRepo, fakeWriter, provider, writer, accounts, project, conn, task, link, repo, repoId }
}

describe('tracker capability & tracker-neutral guard', () => {
  it('enables githubDescriptor.capabilities.comments and keeps comments.ts free of hardcoded github literals', () => {
    expect(githubDescriptor.capabilities.comments).toBe(true)
    const text = fs.readFileSync(path.join(process.cwd(), 'src/tasks/sync/comments.ts'), 'utf8')
    expect(text).not.toMatch(/['"]github['"]/)
  })
})

describe('incoming comments sync, author mapping, PR exclusion, and 404/410 reconcile', () => {
  it('syncs linked issue comments, excludes PR comments, maps authors, and keeps unmatched/other/unmappable read-only', async () => {
    const me = await create('profiles', { name: 'Tester' })
    const s = await setupLinked({
      signedInLogin: 'tester',
      loginMap: [{ login: 'tester', profile: me.id }],
      comments: [
        { id: 101, issueNumber: 1, body: 'My synced comment', author: 'tester', created_at: '2026-12-01T11:00:00Z', updated_at: '2026-12-01T11:00:00Z' },
        { id: 102, issueNumber: 1, body: 'Comment from teammate', author: 'octo-peer', created_at: '2026-12-01T11:05:00Z', updated_at: '2026-12-01T11:05:00Z' },
        { id: 103, issueNumber: 1, body: '<table><tr><td>raw html</td></tr></table>', author: 'tester', created_at: '2026-12-01T11:10:00Z', updated_at: '2026-12-01T11:10:00Z' },
        { id: 104, issueNumber: 1, body: 'x'.repeat(65_600), author: 'tester', created_at: '2026-12-01T11:15:00Z', updated_at: '2026-12-01T11:15:00Z' },
        { id: 105, issueNumber: 2, pull: true, body: 'PR comment must be excluded', author: 'tester', created_at: '2026-12-01T11:20:00Z', updated_at: '2026-12-01T11:20:00Z' },
      ],
    })

    await E.syncConnection({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id)

    const notes = await all('notes', { and: [{ 'target.relationTo': { equals: 'tasks' } }, { 'target.value': { equals: s.task.id } }] })
    expect(notes).toHaveLength(4) // #105 PR comment excluded!

    const rows = await all('task-link-comments', { link: { equals: s.link.id } })
    expect(rows.map((r) => r.remoteId).sort()).toEqual(['101', '102', '103', '104'])

    // Mapped author got local profile; unmatched author kept profile null (never misattributed).
    const row101 = rows.find((r) => r.remoteId === '101')!
    const row102 = rows.find((r) => r.remoteId === '102')!
    expect((await get('notes', Number(row101.note))).profile).toBe(me.id)
    expect((await get('notes', Number(row102.note))).profile ?? null).toBeNull()
    expect(row102.remoteAuthor).toBe('octo-peer')

    // View classifies each comment accurately.
    const resp = await H.handleTaskTracker(payload, String(s.task.id))
    expect(resp.status).toBe(200)
    const body = await resp.json()
    const byRemote = new Map<string, Record<string, unknown>>(
      (body.sync.comments as Record<string, unknown>[]).map((c) => [String(c.remoteId), c]),
    )
    expect(byRemote.get('101')).toMatchObject({ state: 'in-step', readOnly: false, matchedProfileId: me.id })
    expect(byRemote.get('102')).toMatchObject({ state: 'read-only', readOnly: true, heldWhy: 'other-author', remoteAuthor: 'octo-peer', matchedProfileId: null })
    expect(byRemote.get('103')).toMatchObject({ state: 'read-only', readOnly: true, heldWhy: 'unmappable' })
    expect(byRemote.get('104')).toMatchObject({ state: 'read-only', readOnly: true, heldWhy: 'truncated' })

    // Reconcile marks 404/410 remote deletions as goneOnRemote: true while preserving local note.
    s.mockRepo.comments!.find((c) => c.id === 101)!.fate = 'gone'
    const rec = await E.reconcile({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id, 50, { all: true })
    expect(rec.failed).toBe(0)
    const afterRow101 = await get('task-link-comments', row101.id)
    expect(afterRow101.goneOnRemote).toBe(true)
    expect(await get('notes', Number(row101.note))).toBeTruthy()
  })
})

describe('opt-in outgoing comments, replies ordering, caps, profile/length holds, and unsure-create', () => {
  it('defaults local notes to opt-in false, sends opted-in notes & replies in order, enforces 10-per-Send cap, and holds other-profile/too-long', async () => {
    const me = await create('profiles', { name: 'MeAuthor' })
    const other = await create('profiles', { name: 'OtherLocalProfile' })
    const s = await setupLinked({
      signedInLogin: 'tester',
      loginMap: [{ login: 'tester', profile: me.id }],
    })

    // Un-opted local note is NOT sent.
    const localOnly = await create('notes', { body: noteDoc('stays local'), target: { relationTo: 'tasks', value: s.task.id }, profile: me.id })
    const firstSend = await W.sendTask({ payload, provider: s.provider, writer: s.writer, accounts: s.accounts }, s.task.id, { profileId: me.id })
    expect(firstSend.kind).toBe('nothing')
    expect(s.fakeWriter.log).toHaveLength(0)

    // Note written under another local profile is held even if opted in.
    const otherNote = await create('notes', { body: noteDoc('from another profile'), target: { relationTo: 'tasks', value: s.task.id }, profile: other.id })
    await H.handleCommentOptIn(payload, String(s.task.id), postReq(`/runtime/tasks/${s.task.id}/tracker/comments/opt-in`, { noteId: otherNote.id, optIn: true }))

    // Create 11 opted-in notes (including a reply to note #1) -> first 10 send in chronological order, 11th held.
    const createdNotes: Doc[] = []
    for (let i = 1; i <= 11; i++) {
      const parent = i === 2 ? createdNotes[0]!.id : undefined
      const n = await create('notes', {
        body: noteDoc(`Comment ${i}`),
        target: { relationTo: 'tasks', value: s.task.id },
        ...(parent ? { parent } : {}),
        profile: me.id,
      })
      createdNotes.push(n)
      const optRes = await H.handleCommentOptIn(payload, String(s.task.id), postReq(`/runtime/tasks/${s.task.id}/tracker/comments/opt-in`, { noteId: n.id, optIn: true }))
      expect(optRes.status).toBe(200)
    }

    // Check view before Send: 10 pending, 2 held (other-author + over-send-cap), localOnly stays local.
    const preView = await (await H.handleTaskTracker(payload, String(s.task.id))).json()
    expect(preView.sync.pendingComments).toBe(10)
    expect(preView.sync.heldComments).toBe(2)
    expect(preView.sync.comments.find((c: { noteId: number }) => c.noteId === localOnly.id).state).toBe('local')
    expect(preView.sync.comments.find((c: { noteId: number }) => c.noteId === otherNote.id)).toMatchObject({ state: 'held', heldWhy: 'other-author' })
    expect(preView.sync.comments.find((c: { noteId: number }) => c.noteId === createdNotes[10]!.id)).toMatchObject({ state: 'held', heldWhy: 'over-send-cap' })

    // Send: creates exactly 10 comments in chronological order (reply #2 right after #1).
    const sent = await W.sendTask({ payload, provider: s.provider, writer: s.writer, accounts: s.accounts }, s.task.id, { profileId: me.id })
    expect(sent.kind).toBe('sent')
    expect(sent.comments).toMatchObject({ created: 10, updated: 0, deleted: 0, held: 2 })
    expect((s.mockRepo.comments ?? []).map((c) => c.body)).toEqual([
      'Comment 1',
      'Comment 2',
      'Comment 3',
      'Comment 4',
      'Comment 5',
      'Comment 6',
      'Comment 7',
      'Comment 8',
      'Comment 9',
      'Comment 10',
    ])

    // Already-synced comment cannot be opted out (409).
    const unoptSynced = await H.handleCommentOptIn(
      payload,
      String(s.task.id),
      postReq(`/runtime/tasks/${s.task.id}/tracker/comments/opt-in`, { noteId: createdNotes[0]!.id, optIn: false }),
    )
    expect(unoptSynced.status).toBe(409)

    // 11th comment sends on the next Send — force lost-unsent to test unsureCreate (never auto-resent).
    s.fakeWriter.forced.push('lost-unsent')
    const unsureSend = await W.sendTask({ payload, provider: s.provider, writer: s.writer, accounts: s.accounts }, s.task.id, { profileId: me.id })
    expect(unsureSend.kind).toBe('unknown')
    expect(unsureSend.comments).toMatchObject({ unsure: 1 })
    const afterUnsure = await (await H.handleTaskTracker(payload, String(s.task.id))).json()
    expect(afterUnsure.sync.comments.find((c: { noteId: number }) => c.noteId === createdNotes[10]!.id).state).toBe('unsure-create')

    // Subsequent Send does NOT auto-resend the unsure comment.
    const noAutoRetry = await W.sendTask({ payload, provider: s.provider, writer: s.writer, accounts: s.accounts }, s.task.id, { profileId: me.id })
    expect(noAutoRetry.kind).toBe('nothing')

    // User resolves unsure -> 'retry', then next Send creates it!
    const retryRes = await H.handleCommentResolve(
      payload,
      String(s.task.id),
      postReq(`/runtime/tasks/${s.task.id}/tracker/comments/resolve`, { noteId: createdNotes[10]!.id, choice: 'retry' }),
    )
    expect(retryRes.status).toBe(200)
    const sent11 = await W.sendTask({ payload, provider: s.provider, writer: s.writer, accounts: s.accounts }, s.task.id, { profileId: me.id })
    expect(sent11.kind).toBe('sent')
    expect(sent11.comments?.created).toBe(1)
  })
})

describe('edit-both conflict, delete choices, and issue history lifecycle', () => {
  it('detects both-sides comment conflict and resolves mine vs theirs', async () => {
    const me = await create('profiles', { name: 'ConflictUser' })
    const s = await setupLinked({
      signedInLogin: 'tester',
      loginMap: [{ login: 'tester', profile: me.id }],
      comments: [
        { id: 201, issueNumber: 1, body: 'v1 original', author: 'tester', created_at: '2026-12-01T11:00:00Z', updated_at: '2026-12-01T11:00:00Z' },
        { id: 202, issueNumber: 1, body: 'v1 second', author: 'tester', created_at: '2026-12-01T11:01:00Z', updated_at: '2026-12-01T11:01:00Z' },
      ],
    })
    await E.syncConnection({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id)

    const rows = await all('task-link-comments', { link: { equals: s.link.id } })
    const n201 = Number(rows.find((r) => r.remoteId === '201')!.note)
    const n202 = Number(rows.find((r) => r.remoteId === '202')!.note)

    // Edit both locally AND remotely.
    await update('notes', n201, { body: noteDoc('local edit 201') })
    await update('notes', n202, { body: noteDoc('local edit 202') })
    s.mockRepo.comments!.find((c) => c.id === 201)!.body = 'remote edit 201'
    s.mockRepo.comments!.find((c) => c.id === 201)!.updated_at = '2026-12-01T12:00:00Z'
    s.mockRepo.comments!.find((c) => c.id === 202)!.body = 'remote edit 202'
    s.mockRepo.comments!.find((c) => c.id === 202)!.updated_at = '2026-12-01T12:00:00Z'

    await E.syncConnection({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id)

    const view = await (await H.handleTaskTracker(payload, String(s.task.id))).json()
    expect(view.sync.comments.find((c: { noteId: number }) => c.noteId === n201)).toMatchObject({ state: 'conflict', remoteBodyText: 'remote edit 201' })
    expect(view.sync.comments.find((c: { noteId: number }) => c.noteId === n202)).toMatchObject({ state: 'conflict', remoteBodyText: 'remote edit 202' })

    // Resolve #201 as 'mine' -> next Send pushes 'local edit 201'.
    await H.handleCommentResolve(payload, String(s.task.id), postReq(`/runtime/tasks/${s.task.id}/tracker/comments/resolve`, { noteId: n201, choice: 'mine' }))
    // Resolve #202 as 'theirs' -> local note becomes 'remote edit 202'.
    await H.handleCommentResolve(payload, String(s.task.id), postReq(`/runtime/tasks/${s.task.id}/tracker/comments/resolve`, { noteId: n202, choice: 'theirs' }))

    const sent = await W.sendTask({ payload, provider: s.provider, writer: s.writer, accounts: s.accounts }, s.task.id, { profileId: me.id })
    expect(sent.kind).toBe('sent')
    expect(sent.comments).toMatchObject({ updated: 1 })
    expect(s.mockRepo.comments!.find((c) => c.id === 201)!.body).toBe('local edit 201')
    expect(C.noteBodyToMarkdown((await get('notes', n202)).body)).toBe('remote edit 202')
  })

  it('supports delete local-only vs also-remote (both hard-deleted and tombstoned with replies)', async () => {
    const me = await create('profiles', { name: 'DeleteUser' })
    const s = await setupLinked({
      signedInLogin: 'tester',
      loginMap: [{ login: 'tester', profile: me.id }],
      comments: [
        { id: 301, issueNumber: 1, body: 'delete local only', author: 'tester', created_at: '2026-12-01T11:00:00Z', updated_at: '2026-12-01T11:00:00Z' },
        { id: 302, issueNumber: 1, body: 'delete also remote no replies', author: 'tester', created_at: '2026-12-01T11:01:00Z', updated_at: '2026-12-01T11:01:00Z' },
        { id: 303, issueNumber: 1, body: 'delete also remote with reply', author: 'tester', created_at: '2026-12-01T11:02:00Z', updated_at: '2026-12-01T11:02:00Z' },
      ],
    })
    await E.syncConnection({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id)
    const rows = await all('task-link-comments', { link: { equals: s.link.id } })
    const n301 = Number(rows.find((r) => r.remoteId === '301')!.note)
    const n302 = Number(rows.find((r) => r.remoteId === '302')!.note)
    const n303 = Number(rows.find((r) => r.remoteId === '303')!.note)
    // Add a reply under n303 so it must be tombstoned rather than hard-deleted.
    await create('notes', { body: noteDoc('reply keeping thread'), parent: n303, target: { relationTo: 'tasks', value: s.task.id }, profile: me.id })

    // 301: local-only -> removed locally, untouched on GitHub.
    const d1 = await (await H.handleCommentDelete(payload, String(s.task.id), postReq(`/runtime/tasks/${s.task.id}/tracker/comments/delete`, { noteId: n301, choice: 'local-only' }))).json()
    expect(d1).toEqual({ ok: true, tombstoned: false, deleteOnRemote: false })

    // 302: also-remote (no replies) -> note hard-deleted, task_link_comments row survives with note=null and deleteOnGithub=true.
    const d2 = await (await H.handleCommentDelete(payload, String(s.task.id), postReq(`/runtime/tasks/${s.task.id}/tracker/comments/delete`, { noteId: n302, choice: 'also-remote' }))).json()
    expect(d2).toEqual({ ok: true, tombstoned: false, deleteOnRemote: true })

    // 303: also-remote (has reply) -> note tombstoned, deleteOnGithub=true.
    const d3 = await (await H.handleCommentDelete(payload, String(s.task.id), postReq(`/runtime/tasks/${s.task.id}/tracker/comments/delete`, { noteId: n303, choice: 'also-remote' }))).json()
    expect(d3).toEqual({ ok: true, tombstoned: true, deleteOnRemote: true })
    expect((await get('notes', n303)).deleted).toBe(true)

    // Next Send deletes 302 and 303 on GitHub, leaves 301 intact!
    const sent = await W.sendTask({ payload, provider: s.provider, writer: s.writer, accounts: s.accounts }, s.task.id, { profileId: me.id })
    expect(sent.kind).toBe('sent')
    expect(sent.comments).toMatchObject({ deleted: 2 })
    expect(s.mockRepo.comments!.find((c) => c.id === 301)!.fate).toBeUndefined()
    expect(s.mockRepo.comments!.find((c) => c.id === 302)!.fate).toBe('not_found')
    expect(s.mockRepo.comments!.find((c) => c.id === 303)!.fate).toBe('not_found')
  })

  it('caps issue history at newest 200 events and clears history (while preserving local notes) on unlink', async () => {
    const manyEvents = Array.from({ length: 240 }, (_, i) => ({
      id: i + 1,
      event: i % 2 === 0 ? 'labeled' : 'assigned',
      actor: 'octo',
      created_at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
      ...(i % 2 === 0 ? { label: { name: `lbl-${i + 1}` } } : { assignee: { login: 'ada' } }),
    }))
    const s = await setupLinked({
      events: manyEvents,
      comments: [{ id: 401, issueNumber: 1, body: 'note survives unlink', author: 'tester', created_at: '2026-12-01T11:00:00Z', updated_at: '2026-12-01T11:00:00Z' }],
    })
    await E.syncConnection({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id)

    const view = await (await H.handleTaskTracker(payload, String(s.task.id))).json()
    expect(view.sync.history).toHaveLength(200)
    // Kept the NEWEST 200 (ids 41..240).
    expect(view.sync.history[0].id).toBe('41')
    expect(view.sync.history[199].id).toBe('240')

    // Unlink: history is cleared on remote-items, task-link-comments cascade away, local notes stay!
    const itemId = Number(s.link.remoteItem)
    await E.unlinkTask(payload, s.task.id)
    const afterItem = await get('remote-items', itemId)
    expect(afterItem.events ?? null).toBeNull()
    expect(afterItem.eventsEtag ?? null).toBeNull()
    expect(await all('task-link-comments', { link: { equals: s.link.id } })).toHaveLength(0)
    const notesAfter = await all('notes', { and: [{ 'target.relationTo': { equals: 'tasks' } }, { 'target.value': { equals: s.task.id } }] })
    expect(notesAfter).toHaveLength(1)
  })

  it('populates pre-existing GitHub comments immediately on linkTask, importItems, and GET /runtime/tasks/:id/tracker (throttled)', async () => {
    C.clearIssueCommentsCooldown()
    const n = ++seq
    const repo = `example-owner-${n}/example-repo`
    const repoId = 500 + n
    const broker = new FakeGithubBroker()
    const mockRepo = broker.addRepo(repo, repoId, [
      { number: 1, title: 'Link target', body: 'body 1', updated_at: '2026-12-01T10:00:00Z' },
      { number: 2, title: 'Import target', body: 'body 2', updated_at: '2026-12-01T10:01:00Z' },
    ])
    mockRepo.comments = [
      { id: 501, issueNumber: 1, body: 'Old comment before cursor', author: 'octo', created_at: '2026-12-01T11:00:00Z', updated_at: '2026-12-01T11:00:00Z' },
      { id: 502, issueNumber: 2, body: 'Imported issue comment', author: 'octo', created_at: '2026-12-01T11:05:00Z', updated_at: '2026-12-01T11:05:00Z' },
    ]
    const fakeWriter = new FakeGithubWriter(broker)
    fakeWriter.granted.add(repoId)
    const provider = P.createGithubProvider({ broker })
    const writer = GW.createGithubTaskWriter(fakeWriter)
    const accounts = () => broker.accounts()
    RT.setTaskSyncRuntime({ provider, writer, accounts })

    const project = await create('projects', { name: `hydrate-proj-${n}` })
    const conn = await create('task-connections', {
      project: project.id,
      provider: 'github',
      accountId: ACC,
      mode: 'two-way',
      repos: [{ fullName: repo, repoId }],
      // Cursor newer than pre-existing comments to prove per-issue hydration ignores repo commentsSince gap
      syncState: { cursors: { [repo]: { commentsSince: '2026-12-10T00:00:00Z' } } },
    })
    await E.syncConnection({ payload, provider, accounts }, conn.id)

    // 1. linkTask hydrates existing issue comments right away
    const t1 = await create('tasks', { project: project.id, title: 'Manual link task' })
    await E.linkTask({ payload, provider, accounts }, { taskId: t1.id, connectionId: conn.id, ref: '#1', dryRun: false })
    const t1Notes = await all('notes', { and: [{ 'target.relationTo': { equals: 'tasks' } }, { 'target.value': { equals: t1.id } }] })
    expect(t1Notes).toHaveLength(1)

    // 2. importItems hydrates existing issue comments right away
    const imp = await E.importItems({ payload, provider, accounts }, conn.id, { repo }, false)
    expect(imp.created).toBe(1)
    const allTasks = await all('tasks', { project: { equals: project.id } })
    const importedTask = allTasks.find((t) => t.id !== t1.id)!
    const t2Notes = await all('notes', { and: [{ 'target.relationTo': { equals: 'tasks' } }, { 'target.value': { equals: importedTask.id } }] })
    expect(t2Notes).toHaveLength(1)

    // 3. Opening task page (handleTaskTracker) fetches new remote comments after cooldown, throttles inside cooldown
    mockRepo.comments.push({
      id: 503,
      issueNumber: 1,
      body: 'Comment added after link',
      author: 'octo',
      created_at: '2026-12-12T12:00:00Z',
      updated_at: '2026-12-12T12:00:00Z',
    })
    const throttledView = await (await H.handleTaskTracker(payload, String(t1.id))).json()
    expect(throttledView.sync.comments).toHaveLength(1)

    C.clearIssueCommentsCooldown()
    const freshView = await (await H.handleTaskTracker(payload, String(t1.id))).json()
    expect(freshView.sync.comments).toHaveLength(2)
    expect((await all('notes', { and: [{ 'target.relationTo': { equals: 'tasks' } }, { 'target.value': { equals: t1.id } }] }))).toHaveLength(2)
  })

  it('skips provider.history on steady-state 304 passes and refreshes only changed linked issues', async () => {
    const s = await setupLinked({
      events: [{ id: 1, event: 'labeled', actor: 'octo', created_at: '2026-12-01T10:00:00Z', label: { name: 'bug' } }],
    })
    const historyCalls: number[] = []
    const origHistory = s.provider.history!.bind(s.provider)
    s.provider.history = async (acct, repo, num, opts) => {
      historyCalls.push(num)
      return origHistory(acct, repo, num, opts)
    }

    // First sync populates history for issue #1
    await E.syncConnection({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id)
    expect(historyCalls).toEqual([1])

    // Steady-state 304 pass: 0 history HTTP calls
    historyCalls.length = 0
    await E.syncConnection({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id)
    expect(historyCalls).toEqual([])

    // Updating issue #1 triggers history refresh for #1 only
    s.mockRepo.issues[0]!.title = 'Updated title'
    s.mockRepo.issues[0]!.updated_at = '2026-12-02T12:00:00Z'
    await E.syncConnection({ payload, provider: s.provider, accounts: s.accounts }, s.conn.id)
    expect(historyCalls).toEqual([1])
  })
})
