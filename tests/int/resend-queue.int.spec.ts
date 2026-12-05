/**
 * Plan 3, Task 4 (docs/superpowers/plans/2026-12-04-github-depth.md):
 * Persisted offline resend queue:
 * - Send while offline enqueues in `task-connections.pendingSends` and surfaces `queuedResend: true` on syncView & QueryRow.sync
 * - Back online: scheduler tick / `drainResends` offers 1 send through main's window and fake writer records 1 send
 * - Remote changed while offline: `matchesSnapshot` fails -> entry skipped, mirror refreshed, task shows conflict ("Needs a choice"), never forced
 * - Simulated restart (rebuilding runtime from the same DB): queue persists and sends once, not twice (Review Focus 2)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { createGithubBudget } from '@/github/budget'
import { createGithubProvider } from '@/tasks/providers/github'
import { createGithubTaskWriter } from '@/tasks/providers/githubWriter'
import { createTaskSyncScheduler } from '@/tasks/sync/scheduler'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-resend-queue-')
let payload: Payload
let W: typeof import('@/tasks/sync/writes')
let RQ: typeof import('@/tasks/sync/resendQueue')
let Q: typeof import('@/tasks/query')
let HY: typeof import('@/tasks/sync/hybrid')

beforeAll(async () => {
  payload = await boot()
  W = await import('@/tasks/sync/writes')
  RQ = await import('@/tasks/sync/resendQueue')
  Q = await import('@/tasks/query')
  HY = await import('@/tasks/sync/hybrid')
})
afterAll(async () => {
  RQ?.setResendQueueDeps(undefined)
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection: collection as never, data: data as never, depth: 0, overrideAccess: true })) as unknown as Doc
const get = async (collection: string, id: number) =>
  (await payload.findByID({ collection: collection as never, id, depth: 0, overrideAccess: true })) as unknown as Doc

const REPO = 'example-owner/example-repo'

async function setupWorld(suffix: string, initialTitle = 'Original title') {
  const broker = new FakeGithubBroker()
  const repo = broker.addRepo(REPO, 701, [
    { number: 1, title: initialTitle, body: '', state: 'open', labels: [], assignees: [], updated_at: '2026-12-05T00:00:00.000Z' },
  ])
  const fakeWriter = new FakeGithubWriter(broker)
  fakeWriter.granted.add(701)
  const provider = createGithubProvider({ broker, budget: createGithubBudget() })
  const writer = createGithubTaskWriter(fakeWriter)

  const project = await create('projects', { name: `rq-${suffix}-${Date.now()}` })
  const conn = await create('task-connections', {
    project: project.id,
    provider: 'github',
    accountId: 'github-app:default',
    mode: 'two-way',
    repos: [{ fullName: REPO, repoId: 701 }],
  })
  const item = await create('remote-items', {
    connection: conn.id,
    remoteId: `I_rq_${suffix}_1`,
    repo: REPO,
    number: 1,
    kind: 'issue',
    state: 'open',
    title: initialTitle,
    bodyMarkdown: '',
    labels: [],
    assignees: [],
    url: `https://github.com/${REPO}/issues/1`,
    remoteUpdatedAt: '2026-12-05T00:00:00.000Z',
  })
  const task = await create('tasks', { project: project.id, title: initialTitle, status: 'todo' })
  const ctx = await HY.contextFor(payload, undefined, conn, task)
  const base = {
    v: 2,
    local: Object.fromEntries(HY.SYNC_FIELDS.filter((f) => !HY.availability(f, item, ctx)).map((f) => [f, HY.localKey(f, task, ctx, item)])),
    remote: Object.fromEntries(HY.SYNC_FIELDS.filter((f) => !HY.availability(f, item, ctx)).map((f) => [f, HY.remoteKey(f, item, ctx)])),
  }
  const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id, base, syncState: 'linked' })

  const deps = { payload, provider, writer, accounts: () => broker.accounts() }
  RQ.setResendQueueDeps(deps)
  return { broker, repo, fakeWriter, provider, writer, project, conn, item, task, link, deps }
}

describe('persisted offline resend queue (Plan 3, Task 4)', () => {
  it('enqueues on offline send, surfaces queuedResend, and drains once when back online', async () => {
    const w = await setupWorld('online')
    await payload.update({ collection: 'tasks', id: w.task.id, data: { title: 'Edited offline' }, depth: 0 })

    // Offline during Send -> returns not-sent: 'offline' and persists in pendingSends
    w.broker.forced.push({ throw: 'network' })
    const res = await W.sendTask(w.deps, w.task.id)
    expect(res).toMatchObject({ kind: 'not-sent', reason: 'offline' })
    expect(RQ.pendingSendsOf(await get('task-connections', w.conn.id))).toHaveLength(1)

    // Exposed on syncView and QueryRow.sync for TrackerCard / SyncBadge
    const view = await W.syncView(payload, w.writer, w.link, w.item)
    expect(view.queuedResend).toBe(true)
    const page = await Q.queryTasks(payload, {
      project: w.project.id,
      filter: { mode: 'all', clauses: [] },
      ctx: { today: '2026-12-05', me: null },
      sort: 'id',
      limit: 10,
    })
    expect(page.rows[0]?.sync).toMatchObject({ state: 'unsent', queuedResend: true })

    // Back online: drainResends offers 1 and fakeWriter records 1 send
    const drained = await RQ.drainResends(w.conn.id)
    expect(drained).toEqual({ offered: 1, skipped: 0 })
    expect(w.fakeWriter.log).toHaveLength(1)
    expect(w.repo.issues[0]?.title).toBe('Edited offline')
    expect(RQ.pendingSendsOf(await get('task-connections', w.conn.id))).toEqual([])
  }, 60_000)

  it('skips when remote changed while offline so task surfaces as conflict ("Needs a choice")', async () => {
    const w = await setupWorld('conflict')
    await payload.update({ collection: 'tasks', id: w.task.id, data: { title: 'Local offline edit' }, depth: 0 })

    // Enqueue while offline
    w.broker.forced.push({ throw: 'network' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'not-sent', reason: 'offline' })

    // Someone edits the issue remotely while we are offline
    w.repo.issues[0]!.title = 'Remote concurrent edit'
    w.repo.issues[0]!.updated_at = '2026-12-05T03:00:00.000Z'

    // Drain sees snapshot mismatch -> skips without calling writer.send, leaves conflict for user choice
    const drained = await RQ.drainResends(w.conn.id)
    expect(drained).toEqual({ offered: 0, skipped: 1 })
    expect(w.fakeWriter.log).toHaveLength(0)
    expect(RQ.pendingSendsOf(await get('task-connections', w.conn.id))).toEqual([])

    const page = await Q.queryTasks(payload, {
      project: w.project.id,
      filter: { mode: 'all', clauses: [] },
      ctx: { today: '2026-12-05', me: null },
      sort: 'id',
      limit: 10,
    })
    expect(page.rows[0]?.sync?.state).toBe('conflict')
  }, 60_000)

  it('persists across a simulated runtime restart and drains via scheduler tick once, not twice (Review Focus 2)', async () => {
    const w = await setupWorld('restart')
    await payload.update({ collection: 'tasks', id: w.task.id, data: { title: 'Survives restart' }, depth: 0 })

    // Explicit enqueueResend (simulating queued before app shut down)
    await RQ.enqueueResend(w.conn.id, w.task.id, RQ.snapshotForItem(w.item))
    // Enqueueing same task again deduplicates
    await RQ.enqueueResend(w.conn.id, w.task.id, RQ.snapshotForItem(w.item))
    expect(RQ.pendingSendsOf(await get('task-connections', w.conn.id))).toHaveLength(1)

    // Simulate app restart: clear runtime slot and construct a brand-new provider, writer, and scheduler from the same DB
    RQ.setResendQueueDeps(undefined)
    const freshFakeWriter = new FakeGithubWriter(w.broker)
    freshFakeWriter.granted.add(701)
    const freshProvider = createGithubProvider({ broker: w.broker, budget: createGithubBudget() })
    const freshWriter = createGithubTaskWriter(freshFakeWriter)
    const scheduler = createTaskSyncScheduler({
      payload,
      provider: freshProvider,
      accounts: () => w.broker.accounts(),
      writer: freshWriter,
      budget: createGithubBudget(),
    })

    // First online tick drains the persisted queue once
    await scheduler.syncNow(w.conn.id)
    expect(freshFakeWriter.log).toHaveLength(1)
    expect(w.repo.issues[0]?.title).toBe('Survives restart')
    expect(RQ.pendingSendsOf(await get('task-connections', w.conn.id))).toEqual([])

    // Second tick does NOT send again
    await scheduler.syncNow(w.conn.id)
    expect(freshFakeWriter.log).toHaveLength(1)
  }, 60_000)
})
