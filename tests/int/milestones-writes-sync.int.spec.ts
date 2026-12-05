/**
 * Milestone writes sync engine and HTTP routes (docs/integrations/comments-sync.md §"Milestones: the write side"):
 * explicit create/update/delete, multi-repo defaults, unsure-create resolution, and task "Send milestone first" hint.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FakeGithubBroker, type MockRepo } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-milestones-writes-sync-')
let payload: Payload
let P: typeof import('@/tasks/providers/github')
let GW: typeof import('@/tasks/providers/githubWriter')
let E: typeof import('@/tasks/sync/engine')
let M: typeof import('@/tasks/sync/milestones')
let W: typeof import('@/tasks/sync/writes')
let H: typeof import('@/tasks/httpSync')
let RT: typeof import('@/tasks/sync/runtime')

beforeAll(async () => {
  payload = await boot()
  P = await import('@/tasks/providers/github')
  GW = await import('@/tasks/providers/githubWriter')
  E = await import('@/tasks/sync/engine')
  M = await import('@/tasks/sync/milestones')
  W = await import('@/tasks/sync/writes')
  H = await import('@/tasks/httpSync')
  RT = await import('@/tasks/sync/runtime')
})

afterAll(async () => {
  RT?.setTaskSyncRuntime(undefined)
  await payload?.destroy?.()
})

type Doc = Record<string, unknown> & { id: number }
type RemoteMs = NonNullable<MockRepo['milestones']>[number]
let seq = 0
const ACC = 'github-app:default'
const ORIGIN = 'http://localhost:3000'
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection, data, depth: 0, overrideAccess: true } as never)) as unknown as Doc
const get = async (collection: string, id: number) =>
  (await payload.findByID({ collection, id, depth: 0, overrideAccess: true } as never)) as unknown as Doc
const update = async (collection: string, id: number, data: Record<string, unknown>) =>
  (await payload.update({ collection, id, data, depth: 0, overrideAccess: true } as never)) as unknown as Doc
const postReq = (urlPath: string, body?: unknown) =>
  new Request(`${ORIGIN}${urlPath}`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })

async function setupWorld(repoLists: RemoteMs[][]) {
  const k = ++seq
  const broker = new FakeGithubBroker()
  const repos = repoLists.map((milestones, i) => {
    const repo = broker.addRepo(`example-owner-${k}/repo-${i}`, 8000 + k * 10 + i, [
      { number: 1, title: `Issue ${k}-${i}`, body: 'body', updated_at: '2026-12-01T10:00:00Z' },
    ])
    repo.milestones = milestones
    return repo
  })
  const fakeWriter = new FakeGithubWriter(broker)
  for (const r of repos) fakeWriter.granted.add(r.id)
  const provider = P.createGithubProvider({ broker })
  const writer = GW.createGithubTaskWriter(fakeWriter)
  const accounts = () => broker.accounts()
  RT.setTaskSyncRuntime({ provider, writer, accounts })

  const project = await create('projects', { name: `ms-write-proj-${k}` })
  const conn = await create('task-connections', {
    project: project.id,
    provider: 'github',
    accountId: ACC,
    mode: 'two-way',
    repos: repos.map((r) => ({ fullName: r.fullName, repoId: r.id })),
  })
  const deps = { payload, provider, writer, accounts }
  await E.syncConnection(deps, conn.id)
  return { broker, repos, fakeWriter, provider, writer, accounts, project, conn, deps }
}

describe('tracker-neutral guard', () => {
  it('keeps milestoneWrites.ts free of hardcoded github literals', () => {
    const text = fs.readFileSync(path.join(process.cwd(), 'src/tasks/sync/milestoneWrites.ts'), 'utf8')
    expect(text).not.toMatch(/['"]github['"]/)
  })
})

describe('explicit create and task localOnlyMilestone hint', () => {
  it('never creates a milestone implicitly on task Send; offers localOnlyMilestone hint, then sends after explicit milestone create', async () => {
    const w = await setupWorld([[]])
    const repo = w.repos[0]!
    const ms = await create('milestones', {
      project: w.project.id,
      title: 'Vertical Slice',
      description: 'First playable loop',
      dueOn: '2027-01-20',
      state: 'open',
    })
    const task = await create('tasks', { project: w.project.id, title: 'Hero movement' })
    await E.linkTask(w.deps, { taskId: task.id, connectionId: w.conn.id, ref: '#1', dryRun: false })
    await update('tasks', task.id, { milestone: ms.id })

    // Task view surfaces localOnlyMilestone hint with canSend: true.
    const preView = await (await H.handleTaskTracker(payload, String(task.id))).json()
    expect(preView.sync.localOnlyMilestone).toEqual({
      id: ms.id,
      title: 'Vertical Slice',
      repo: repo.fullName,
      canSend: true,
    })

    // Sending the task holds the milestone as 'only-here' and NEVER creates it implicitly.
    const taskSend1 = await W.sendTask(w.deps, task.id)
    expect(taskSend1.kind).toBe('nothing')
    expect(taskSend1.held).toContainEqual({ field: 'milestone', why: 'only-here' })
    expect(taskSend1.localOnlyMilestone).toEqual({ id: ms.id, title: 'Vertical Slice', repo: repo.fullName, canSend: true })
    expect(repo.milestones).toEqual([])
    expect(w.fakeWriter.log).toEqual([])

    // Explicitly send the milestone via POST /runtime/milestones/:id/send.
    const msSendRes = await H.handleMilestoneSend(payload, String(ms.id), postReq(`/runtime/milestones/${ms.id}/send`, {}))
    expect(msSendRes.status).toBe(200)
    const msSend = await msSendRes.json()
    expect(msSend).toEqual({
      kind: 'sent',
      results: [{ repo: repo.fullName, kind: 'sent', action: 'created', number: 1 }],
    })
    expect(repo.milestones).toMatchObject([{ number: 1, title: 'Vertical Slice', description: 'First playable loop', due_on: '2027-01-20T23:59:59Z', state: 'open' }])

    // Now task view clears localOnlyMilestone and task Send attaches milestone #1 to the issue!
    const postView = await (await H.handleTaskTracker(payload, String(task.id))).json()
    expect(postView.sync.localOnlyMilestone).toBeUndefined()
    const taskSend2 = await W.sendTask(w.deps, task.id)
    expect(taskSend2.kind).toBe('sent')
    if (taskSend2.kind === 'sent') expect(taskSend2.sent).toContain('milestone')
    expect(repo.issues[0]!.milestone).toBe('Vertical Slice')
  })
})

describe('multi-repo update defaults, conflict detection, and projectMilestonesView metadata', () => {
  it('updates source repo by default, leaves other repos untouched unless chosen, and handles remote conflicts', async () => {
    const w = await setupWorld([
      [{ number: 10, title: 'Alpha', description: 'Initial', due_on: '2026-12-20T00:00:00Z', state: 'open' }],
      [{ number: 20, title: 'Alpha', description: 'Initial', due_on: '2026-12-20T00:00:00Z', state: 'open' }],
    ])
    await M.syncMilestones(w.deps, w.conn.id, true)
    const view = await M.projectMilestonesView(payload, w.project.id)
    expect(view.trackerName).toBe('GitHub')
    expect(view.canWrite).toBe(true)
    expect(view.grantedRepos).toEqual([w.repos[0]!.fullName, w.repos[1]!.fullName])

    const ms = (await payload.find({ collection: 'milestones', where: { project: { equals: w.project.id } }, depth: 0 })).docs[0] as unknown as Doc
    await update('milestones', ms.id, { description: 'Updated locally', state: 'closed' })

    // Default Send updates ONLY the source repo (repo 0), NOT repo 1.
    const res1 = await (await H.handleMilestoneSend(payload, String(ms.id), postReq(`/runtime/milestones/${ms.id}/send`, {}))).json()
    expect(res1).toEqual({
      kind: 'sent',
      results: [{ repo: w.repos[0]!.fullName, kind: 'sent', action: 'updated', number: 10 }],
    })
    expect(w.repos[0]!.milestones![0]).toMatchObject({ description: 'Updated locally', state: 'closed' })
    expect(w.repos[1]!.milestones![0]).toMatchObject({ description: 'Initial', state: 'open' })

    // Explicitly sending to repo 1 pushes the changes there too.
    const res2 = await (
      await H.handleMilestoneSend(payload, String(ms.id), postReq(`/runtime/milestones/${ms.id}/send`, { repos: [w.repos[1]!.fullName] }))
    ).json()
    expect(res2).toEqual({
      kind: 'sent',
      results: [{ repo: w.repos[1]!.fullName, kind: 'sent', action: 'updated', number: 20 }],
    })
    expect(w.repos[1]!.milestones![0]).toMatchObject({ description: 'Updated locally', state: 'closed' })

    // Remote edit before Send -> conflict refuses write without overwriting GitHub.
    w.repos[0]!.milestones![0]!.description = 'Edited on GitHub'
    await update('milestones', ms.id, { description: 'Edited again locally' })
    const conf = await (await H.handleMilestoneSend(payload, String(ms.id), postReq(`/runtime/milestones/${ms.id}/send`, {}))).json()
    expect(conf.kind).toBe('conflict')
    expect(w.repos[0]!.milestones![0]!.description).toBe('Edited on GitHub')
  })
})

describe('explicit delete choices (local-only, remote-only, also-remote) and unsure-create resolution', () => {
  it('supports local-only, remote-only, and also-remote delete (preserving local when cancelled)', async () => {
    const w = await setupWorld([
      [
        { number: 1, title: 'Keep Remote', state: 'open' },
        { number: 2, title: 'Keep Local', state: 'open' },
        { number: 3, title: 'Delete Both', state: 'open' },
      ],
    ])
    await M.syncMilestones(w.deps, w.conn.id, true)
    const docs = (await payload.find({ collection: 'milestones', where: { project: { equals: w.project.id } }, sort: 'id', depth: 0 })).docs as unknown as Doc[]
    const [m1, m2, m3] = docs

    // 1. local-only: deletes locally, GitHub untouched.
    const d1 = await (await H.handleMilestoneDelete(payload, String(m1!.id), postReq(`/runtime/milestones/${m1!.id}/delete`, { choice: 'local-only' }))).json()
    expect(d1).toEqual({ ok: true, deletedLocal: true, results: [] })
    expect(w.repos[0]!.milestones!.some((m) => m.number === 1)).toBe(true)

    // 2. remote-only: deletes on GitHub, keeps local milestone & tasks intact.
    const t2 = await create('tasks', { project: w.project.id, title: 'Task in m2', milestone: m2!.id })
    const d2 = await (await H.handleMilestoneDelete(payload, String(m2!.id), postReq(`/runtime/milestones/${m2!.id}/delete`, { choice: 'remote-only' }))).json()
    expect(d2).toEqual({
      ok: true,
      deletedLocal: false,
      results: [{ repo: w.repos[0]!.fullName, kind: 'sent', action: 'deleted', number: 2 }],
    })
    expect(w.repos[0]!.milestones!.some((m) => m.number === 2)).toBe(false)
    expect(await get('milestones', m2!.id)).toBeTruthy()
    expect((await get('tasks', t2.id)).milestone).toBe(m2!.id)

    // 3. also-remote cancelled in confirm window: keeps local milestone intact!
    w.fakeWriter.decide = 'cancel'
    const d3Cancel = await (
      await H.handleMilestoneDelete(payload, String(m3!.id), postReq(`/runtime/milestones/${m3!.id}/delete`, { choice: 'also-remote' }))
    ).json()
    expect(d3Cancel).toMatchObject({ ok: false, deletedLocal: false, reason: 'cancelled' })
    expect(await get('milestones', m3!.id)).toBeTruthy()
    expect(w.repos[0]!.milestones!.some((m) => m.number === 3)).toBe(true)

    // 4. also-remote confirmed: deletes on GitHub AND deletes locally.
    w.fakeWriter.decide = 'send'
    const d3Ok = await (
      await H.handleMilestoneDelete(payload, String(m3!.id), postReq(`/runtime/milestones/${m3!.id}/delete`, { choice: 'also-remote' }))
    ).json()
    expect(d3Ok).toEqual({
      ok: true,
      deletedLocal: true,
      results: [{ repo: w.repos[0]!.fullName, kind: 'sent', action: 'deleted', number: 3 }],
    })
    expect(w.repos[0]!.milestones!.some((m) => m.number === 3)).toBe(false)
    await expect(get('milestones', m3!.id)).rejects.toThrow()
  })

  it('marks lost milestone.create as unsure, never auto-retries, and resolves via already-sent or retry', async () => {
    const w = await setupWorld([[]])
    const repo = w.repos[0]!
    const msA = await create('milestones', { project: w.project.id, title: 'Unsure Landed' })
    const msB = await create('milestones', { project: w.project.id, title: 'Unsure Missing' })

    // Lost create that actually landed on GitHub.
    w.fakeWriter.forced.push('lost-landed')
    const rA1 = await (await H.handleMilestoneSend(payload, String(msA.id), postReq(`/runtime/milestones/${msA.id}/send`, {}))).json()
    expect(rA1.kind).toBe('unknown')

    // projectMilestonesView exposes unsureCreates.
    const view = await M.projectMilestonesView(payload, w.project.id)
    expect(view.milestones[msA.id]?.unsureCreates).toHaveLength(1)
    expect(view.milestones[msA.id]?.unsureCreates?.[0]?.repo).toBe(repo.fullName)

    // A second Send does NOT create a duplicate!
    const callsBefore = w.fakeWriter.log.length
    const rA2 = await (await H.handleMilestoneSend(payload, String(msA.id), postReq(`/runtime/milestones/${msA.id}/send`, {}))).json()
    expect(rA2.kind).toBe('unknown')
    expect(w.fakeWriter.log.length).toBe(callsBefore)

    // Resolve as 'already-sent': matches existing remote milestone by title and links without creating a duplicate.
    const resAlready = await H.handleMilestoneResolveUnsure(
      payload,
      String(msA.id),
      postReq(`/runtime/milestones/${msA.id}/resolve-unsure`, { repo: repo.fullName, choice: 'already-sent' }),
    )
    expect(resAlready.status).toBe(200)
    expect(await resAlready.json()).toEqual({ ok: true, matchedNumber: 1 })
    expect(repo.milestones).toHaveLength(1)

    // Lost create that never landed: resolve as 'already-sent' returns 404, 'retry' clears unsure so next Send creates it.
    w.fakeWriter.forced.push('lost-unsent')
    await H.handleMilestoneSend(payload, String(msB.id), postReq(`/runtime/milestones/${msB.id}/send`, {}))
    const notThere = await H.handleMilestoneResolveUnsure(
      payload,
      String(msB.id),
      postReq(`/runtime/milestones/${msB.id}/resolve-unsure`, { repo: repo.fullName, choice: 'already-sent' }),
    )
    expect(notThere.status).toBe(404)

    const retry = await H.handleMilestoneResolveUnsure(
      payload,
      String(msB.id),
      postReq(`/runtime/milestones/${msB.id}/resolve-unsure`, { repo: repo.fullName, choice: 'retry' }),
    )
    expect(retry.status).toBe(200)
    const sentB = await (await H.handleMilestoneSend(payload, String(msB.id), postReq(`/runtime/milestones/${msB.id}/send`, {}))).json()
    expect(sentB).toEqual({
      kind: 'sent',
      results: [{ repo: repo.fullName, kind: 'sent', action: 'created', number: 2 }],
    })
  })
})
