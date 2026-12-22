/**
 * The shell's sync summary (GET /runtime/tasks/sync-summary): its counts equal what the `sync:` filter shows on
 * /tasks, it is kept in memory until the project's rows change, it reads only (no tracker, no write), and the
 * engine's link writes announce `taskSync` with the project id only. Also: the stream's source status payload
 * (counts, never unreadable folders) and the status store applying it in place.
 */
import fs from 'node:fs'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { boot, tempDb } from '../helpers/reviewFixtures'
import type { RuntimeEvent } from '@/runtime/events'

tempDb('gg-sync-summary-')
let payload: Payload
let Q: typeof import('@/tasks/query')
let HY: typeof import('@/tasks/sync/hybrid')
let S: typeof import('@/app/(frontend)/runtime/tasks/sync-summary/summary')
let E: typeof import('@/tasks/sync/engine')
let EV: typeof import('@/runtime/events')
let GET: (req: Request) => Promise<Response>

beforeAll(async () => {
  payload = await boot()
  Q = await import('@/tasks/query')
  HY = await import('@/tasks/sync/hybrid')
  S = await import('@/app/(frontend)/runtime/tasks/sync-summary/summary')
  E = await import('@/tasks/sync/engine')
  EV = await import('@/runtime/events')
  GET = (await import('@/app/(frontend)/runtime/tasks/sync-summary/route')).GET
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection: collection as never, data: data as never, depth: 0, overrideAccess: true })) as unknown as Doc

const REPO = 'example-owner/example-repo'
let n = 100

async function agreedBase(conn: Doc, task: Doc, item: Doc) {
  const ctx = await HY.contextFor(payload, undefined, conn, task)
  const local: Record<string, string> = {}
  const remote: Record<string, string> = {}
  for (const f of HY.SYNC_FIELDS) {
    if (HY.availability(f, item, ctx)) continue
    local[f] = HY.localKey(f, task, ctx, item)
    remote[f] = HY.remoteKey(f, item, ctx)
  }
  return { v: 2, local, remote }
}

/** A task linked to a new issue, in step at first. */
async function linked(projectId: number, conn: Doc, title: string, extra: Record<string, unknown> = {}) {
  const num = ++n
  const task = await create('tasks', { project: projectId, title, status: 'todo' })
  const item = await create('remote-items', {
    connection: conn.id,
    remoteId: `I_${num}`,
    repo: REPO,
    number: num,
    kind: 'issue',
    state: 'open',
    title,
    bodyMarkdown: '',
    labels: [],
    assignees: [],
    url: `https://example.test/${num}`,
    ...extra,
  })
  const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id, base: await agreedBase(conn, task, item), syncState: extra.missing ? 'remote-missing' : 'linked' })
  return { task, item, link }
}

async function fixture() {
  const project = await create('projects', { name: `summary-${Date.now()}-${n}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'acct-1', mode: 'two-way', repos: [{ fullName: REPO, repoId: 101 }] })
  await create('tasks', { project: project.id, title: 'Local only' })
  await linked(project.id, conn, 'In step')
  const unsentA = await linked(project.id, conn, 'Unsent A')
  await payload.update({ collection: 'tasks', id: unsentA.task.id, data: { title: 'Unsent A, edited' }, depth: 0 })
  const unsentB = await linked(project.id, conn, 'Unsent B')
  await payload.update({ collection: 'tasks', id: unsentB.task.id, data: { title: 'Unsent B, edited' }, depth: 0 })
  const conflict = await linked(project.id, conn, 'Both moved')
  await payload.update({ collection: 'tasks', id: conflict.task.id, data: { title: 'Mine' }, depth: 0 })
  await payload.update({ collection: 'remote-items' as never, id: conflict.item.id, data: { title: 'Theirs' } as never, depth: 0, overrideAccess: true })
  await linked(project.id, conn, 'Gone', { missing: true })
  const pending = await create('tasks', { project: project.id, title: 'Queued create', status: 'todo' })
  await payload.update({
    collection: 'task-connections' as never,
    id: conn.id,
    data: {
      pendingCreates: [{ task: pending.id, repo: REPO, at: '2026-12-05T00:00:00.000Z', queued: true }],
      pendingSends: [{ task: unsentA.task.id, at: '2026-12-05T00:00:00.000Z' }],
    } as never,
    depth: 0,
    overrideAccess: true,
  })
  return { project, conn, unsentA, unsentB, conflict }
}

const ctx = { today: '2026-12-05', me: null }
const filterCount = async (project: number, value: 'unsent' | 'conflict' | 'remote-missing' | 'pending-create') =>
  (await Q.queryTasks(payload, { project, filter: { mode: 'all', clauses: [{ field: 'sync', op: 'is', value }] }, ctx, sort: 'id', limit: 200 })).total

async function filterCounts(project: number) {
  return {
    unsent: await filterCount(project, 'unsent'),
    conflict: await filterCount(project, 'conflict'),
    remoteMissing: await filterCount(project, 'remote-missing'),
    pendingCreate: await filterCount(project, 'pending-create'),
  }
}

const withoutQueued = (s: import('@/app/(frontend)/runtime/tasks/sync-summary/summary').TaskSyncSummary) => ({
  unsent: s.unsent,
  conflict: s.conflict,
  remoteMissing: s.remoteMissing,
  pendingCreate: s.pendingCreate,
})

describe('sync summary', () => {
  it('counts exactly what the sync: filter shows, plus the queued Sends', async () => {
    const { project } = await fixture()
    S.clearSyncSummaryCache()
    const summary = await S.taskSyncSummary(payload, project.id)
    expect(summary).toEqual({ unsent: 2, conflict: 1, remoteMissing: 1, pendingCreate: 1, queuedResend: 1 })
    expect(withoutQueued(summary)).toEqual(await filterCounts(project.id))
  })

  it('is kept until the project rows change, then worked out again and still agrees with the filter', async () => {
    const { project, unsentB, conflict } = await fixture()
    S.clearSyncSummaryCache()
    const first = await S.taskSyncSummary(payload, project.id)
    const computes = S.syncSummaryComputeCount()
    expect(await S.taskSyncSummary(payload, project.id)).toEqual(first)
    expect(await S.taskSyncSummary(payload, project.id)).toEqual(first)
    expect(S.syncSummaryComputeCount()).toBe(computes)

    // Back in step: the task's title equals the issue's again.
    await payload.update({ collection: 'tasks', id: unsentB.task.id, data: { title: 'Unsent B' }, depth: 0 })
    const second = await S.taskSyncSummary(payload, project.id)
    expect(S.syncSummaryComputeCount()).toBe(computes + 1)
    expect(second.unsent).toBe(first.unsent - 1)
    expect(withoutQueued(second)).toEqual(await filterCounts(project.id))

    // A mirror row changing (the issue now agrees with the task) changes it too.
    await payload.update({ collection: 'remote-items' as never, id: conflict.item.id, data: { title: 'Mine' } as never, depth: 0, overrideAccess: true })
    const third = await S.taskSyncSummary(payload, project.id)
    expect(S.syncSummaryComputeCount()).toBe(computes + 2)
    expect(withoutQueued(third)).toEqual(await filterCounts(project.id))
  })

  it('keeps cached summary across 304 lastPolledAt/cursor updates and invalidates on state or pendingSends', async () => {
    const { project, conn, unsentA } = await fixture()
    S.clearSyncSummaryCache()
    const first = await S.taskSyncSummary(payload, project.id)
    const computes = S.syncSummaryComputeCount()

    // No-op 304 poll updating lastPolledAt and cursor must remain a cache hit.
    await payload.update({
      collection: 'task-connections' as never,
      id: conn.id,
      data: { lastPolledAt: '2026-12-22T01:00:00.000Z', cursor: { [REPO]: { etag: '"abc"', readAt: '2026-12-22T01:00:00.000Z' } } } as never,
      depth: 0,
      overrideAccess: true,
    })
    expect(await S.taskSyncSummary(payload, project.id)).toEqual(first)
    expect(S.syncSummaryComputeCount()).toBe(computes)

    // Connection state change must invalidate.
    await payload.update({
      collection: 'task-connections' as never,
      id: conn.id,
      data: { state: 'paused' } as never,
      depth: 0,
      overrideAccess: true,
    })
    const paused = await S.taskSyncSummary(payload, project.id)
    expect(S.syncSummaryComputeCount()).toBe(computes + 1)
    expect(paused.connectionAttention).toBe('paused')

    // pendingSends change must invalidate.
    await payload.update({
      collection: 'task-connections' as never,
      id: conn.id,
      data: { pendingSends: [{ task: unsentA.task.id, at: '2026-12-22T01:00:00.000Z' }, { task: 99999, at: '2026-12-22T01:00:00.000Z' }] } as never,
      depth: 0,
      overrideAccess: true,
    })
    await S.taskSyncSummary(payload, project.id)
    expect(S.syncSummaryComputeCount()).toBe(computes + 2)
  })

  it('a project with no links is all zero and other projects do not leak in', async () => {
    await fixture()
    const empty = await create('projects', { name: `empty-${Date.now()}` })
    await create('tasks', { project: empty.id, title: 'Just local' })
    expect(await S.taskSyncSummary(payload, empty.id)).toEqual(S.EMPTY_SYNC_SUMMARY)
  })

  it('the route answers no-store JSON, reads only, and refuses a bad project', async () => {
    const { project } = await fixture()
    S.clearSyncSummaryCache()
    const before = await S.syncSummarySignature(payload, project.id)
    const res = await GET(new Request(`http://127.0.0.1:3000/runtime/tasks/sync-summary?project=${project.id}`))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({ project: project.id, unsent: 2, conflict: 1, remoteMissing: 1, pendingCreate: 1, queuedResend: 1 })
    // Nothing it depends on was written.
    expect(await S.syncSummarySignature(payload, project.id)).toBe(before)

    expect((await GET(new Request('http://127.0.0.1:3000/runtime/tasks/sync-summary?project=abc'))).status).toBe(400)
    expect((await GET(new Request('http://127.0.0.1:3000/runtime/tasks/sync-summary?project=999999'))).status).toBe(404)
    // Without a project: the first one, read only.
    const fallback = await GET(new Request('http://127.0.0.1:3000/runtime/tasks/sync-summary'))
    expect(fallback.status).toBe(200)
    expect(typeof ((await fallback.json()) as { project: unknown }).project).toBe('number')
  })

  it('an unlink announces taskSync with the project id only', async () => {
    const { project, conflict } = await fixture()
    const seen: RuntimeEvent[] = []
    const off = EV.subscribeRuntimeEvents((e) => {
      if (e.name === 'taskSync') seen.push(e)
    })
    try {
      expect(await E.unlinkTask(payload, conflict.task.id)).toEqual({ unlinked: true })
    } finally {
      off()
    }
    expect(seen.length).toBeGreaterThan(0)
    for (const e of seen) expect(e.data).toEqual({ sourceId: '*', projectId: project.id })
  })
})

describe('the shell sync lines', () => {
  it('say nothing when all is in step, and link each state to its filter', async () => {
    const { shellSyncLines } = await import('@/components/app/TaskSyncShellIndicator')
    expect(shellSyncLines(null)).toEqual([])
    expect(shellSyncLines({ unsent: 0, conflict: 0, remoteMissing: 3, pendingCreate: 0, queuedResend: 0 })).toEqual([])
    const lines = shellSyncLines({ unsent: 2, conflict: 1, remoteMissing: 0, pendingCreate: 0, queuedResend: 1 })
    expect(lines.map((l) => [l.key, l.href])).toEqual([
      ['conflict', `/tasks?c=${encodeURIComponent('sync:is:conflict')}`],
      ['unsent', `/tasks?c=${encodeURIComponent('sync:is:unsent')}`],
      ['queued-resend', undefined],
    ])
    expect(lines[1]!.text).toBe('2 tasks with unsent changes')
  })

  it('wires the yellow-and-black warning icon into TaskSyncShellIndicator and protects its authored colors in CSS', () => {
    const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
    const svg = read('src/components/app/icons/warning.svg')
    expect(svg).toContain('#f5c518')
    expect(svg).toContain('#111111')

    const indicator = read('src/components/app/TaskSyncShellIndicator.tsx')
    expect(indicator).toContain('<GameIcon name="warning"')

    const css = read('src/app/(frontend)/styles.css')
    const idx = css.indexOf("[data-icon='warning']")
    expect(idx).toBeGreaterThan(-1)
    const block = css.slice(idx, css.indexOf('}', idx) + 1)
    expect(css).toContain(":root[data-mantine-color-scheme] .gg-icon[data-icon='warning']")
    expect(css).toContain(":root:is([data-gg-theme='classic'], [data-gg-theme='tournament']) .gg-side[data-side-region='sidebar'] .gg-icon[data-icon='warning']")
    expect(block).toContain('filter: none;')
    expect(block).toContain('mix-blend-mode: normal;')
    expect(block).toContain('opacity: 1;')
  })
})

describe('live source status over the stream', () => {
  it('carries the progress counts and never the last scan report', () => {
    const data = EV.sourceStatusEventData('7', {
      state: 'watching',
      phase: 'analyzing',
      pendingAnalysis: 3,
      filesSeen: 40,
      filesTotal: 50,
      analysisDone: 2,
      analysisTotal: 5,
      revision: 4,
      ...({ lastReconcile: { unreadableFolders: ['secret/folder'] } } as object),
    } as Parameters<typeof EV.sourceStatusEventData>[1])
    expect(data).toEqual({ sourceId: '7', state: 'watching', phase: 'analyzing', pendingAnalysis: 3, filesSeen: 40, filesTotal: 50, analysisDone: 2, analysisTotal: 5, revision: 4 })
    expect(JSON.stringify(data)).not.toContain('secret')
  })

  it('moves a known row in place, and asks for the full read only on a change of state, a finish or a new source', async () => {
    const { applySourceStatusEvent } = await import('@/components/app/RuntimeStatusProvider')
    const list = [{ id: '1', state: 'watching', phase: 'analyzing' as const, pendingAnalysis: 5, analysisDone: 0, analysisTotal: 5, revision: 2, lastReconcile: { unreadableFolders: ['a'] } }]
    const moved = applySourceStatusEvent(list, { sourceId: '1', state: 'watching', phase: 'analyzing', pendingAnalysis: 3, analysisDone: 2, analysisTotal: 5, revision: 2 })
    expect(moved.read).toBe(false)
    expect(moved.sources[0]).toMatchObject({ pendingAnalysis: 3, analysisDone: 2, lastReconcile: { unreadableFolders: ['a'] } })
    expect(list[0]!.analysisDone).toBe(0) // not changed in place: a new list for React

    expect(applySourceStatusEvent(moved.sources, { sourceId: '1', state: 'watching', phase: 'analyzing', pendingAnalysis: 3, analysisDone: 2, analysisTotal: 5, revision: 2 }).sources).toBe(moved.sources)
    expect(applySourceStatusEvent(moved.sources, { sourceId: '1', state: 'watching', phase: 'idle', pendingAnalysis: 0 }).read).toBe(true)
    expect(applySourceStatusEvent(moved.sources, { sourceId: '1', state: 'offline', phase: 'analyzing' }).read).toBe(true)
    expect(applySourceStatusEvent(moved.sources, { sourceId: '2', state: 'watching', phase: 'idle' }).read).toBe(true)
  })
})
