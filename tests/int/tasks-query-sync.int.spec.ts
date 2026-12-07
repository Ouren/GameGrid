/**
 * Task 1 (docs/superpowers/plans/2026-12-04-online-first-tasks-files-ux.md):
 * Every task query row carries its tracker `sync` summary computed in one batched SQL join via
 * `hybrid.ts`'s `assess()`, with Option B `sync` filter clauses and constant query count per page.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-query-sync-')
let payload: Payload
let Q: typeof import('@/tasks/query')
let H: typeof import('@/tasks/http')
let HY: typeof import('@/tasks/sync/hybrid')

beforeAll(async () => {
  payload = await boot()
  Q = await import('@/tasks/query')
  H = await import('@/tasks/http')
  HY = await import('@/tasks/sync/hybrid')
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection: collection as never, data: data as never, depth: 0, overrideAccess: true })) as unknown as Doc

const REPO = 'example-owner/example-repo'
const issueUrl = (n: number) => `https://github.com/${REPO}/issues/${n}`

/** Builds an agreed v2 base for a task + remote item using hybrid.ts's exact localKey/remoteKey. */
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

describe('task query sync summary (Plan 2, Task 1)', () => {
  it('returns exact sync states for local, in-step, unsent, conflict, remote-missing, pending-create, and non-numeric refs', async () => {
    const project = await create('projects', { name: `sync-summary-${Date.now()}` })
    const conn = await create('task-connections', {
      project: project.id,
      provider: 'github',
      accountId: 'acct-1',
      mode: 'two-way',
      repos: [{ fullName: REPO, repoId: 101 }],
    })

    // 1. Purely local task
    const localTask = await create('tasks', { project: project.id, title: 'Local only' })

    // 2. Linked & in-step
    const inStepTask = await create('tasks', { project: project.id, title: 'In step issue', status: 'todo' })
    const inStepItem = await create('remote-items', {
      connection: conn.id,
      remoteId: 'I_step',
      repo: REPO,
      number: 12,
      kind: 'issue',
      state: 'open',
      title: 'In step issue',
      bodyMarkdown: '',
      labels: [],
      assignees: [],
      url: issueUrl(12),
    })
    await create('task-links', {
      task: inStepTask.id,
      connection: conn.id,
      remoteItem: inStepItem.id,
      base: await agreedBase(conn, inStepTask, inStepItem),
      syncState: 'linked',
    })

    // 3. Linked with unsent local edit
    const unsentTask = await create('tasks', { project: project.id, title: 'Before local edit', status: 'todo' })
    const unsentItem = await create('remote-items', {
      connection: conn.id,
      remoteId: 'I_unsent',
      repo: REPO,
      number: 13,
      kind: 'issue',
      state: 'open',
      title: 'Before local edit',
      bodyMarkdown: '',
      labels: [],
      assignees: [],
      url: issueUrl(13),
    })
    await create('task-links', {
      task: unsentTask.id,
      connection: conn.id,
      remoteItem: unsentItem.id,
      base: await agreedBase(conn, unsentTask, unsentItem),
      syncState: 'linked',
    })
    await payload.update({ collection: 'tasks', id: unsentTask.id, data: { title: 'Edited locally' }, depth: 0 })

    // 4. Linked with conflict (both local and remote moved away from base)
    const conflictTask = await create('tasks', { project: project.id, title: 'Original title', status: 'todo' })
    const conflictItem = await create('remote-items', {
      connection: conn.id,
      remoteId: 'I_conflict',
      repo: REPO,
      number: 14,
      kind: 'issue',
      state: 'open',
      title: 'Original title',
      bodyMarkdown: '',
      labels: [],
      assignees: [],
      url: issueUrl(14),
    })
    const conflictBase = await agreedBase(conn, conflictTask, conflictItem)
    await create('task-links', {
      task: conflictTask.id,
      connection: conn.id,
      remoteItem: conflictItem.id,
      base: conflictBase,
      syncState: 'linked',
    })
    await payload.update({ collection: 'tasks', id: conflictTask.id, data: { title: 'My version' }, depth: 0 })
    await payload.update({ collection: 'remote-items' as never, id: conflictItem.id, data: { title: 'Their version' } as never, depth: 0, overrideAccess: true })

    // 5. Linked with remote-missing
    const missingTask = await create('tasks', { project: project.id, title: 'Deleted remotely', status: 'todo' })
    const missingItem = await create('remote-items', {
      connection: conn.id,
      remoteId: 'I_missing',
      repo: REPO,
      number: 15,
      kind: 'issue',
      state: 'open',
      title: 'Deleted remotely',
      bodyMarkdown: '',
      labels: [],
      assignees: [],
      url: issueUrl(15),
      missing: true,
    })
    await create('task-links', {
      task: missingTask.id,
      connection: conn.id,
      remoteItem: missingItem.id,
      base: await agreedBase(conn, missingTask, missingItem),
      syncState: 'remote-missing',
    })

    // 6. Unlinked task queued for create (offline pending-create)
    const pendingTask = await create('tasks', { project: project.id, title: 'Queued while offline', status: 'todo' })
    await payload.update({
      collection: 'task-connections' as never,
      id: conn.id,
      data: { pendingCreates: [{ task: pendingTask.id, repo: REPO, at: '2026-12-05T00:00:00.000Z', queued: true }] } as never,
      depth: 0,
      overrideAccess: true,
    })

    // 7. Non-numeric tracker ref (GitLab / self-hosted with remoteKey)
    const gitlabConn = await create('task-connections', {
      project: project.id,
      provider: 'gitlab',
      instanceUrl: 'https://git.example.test',
      accountId: 'gl-acct-1',
      mode: 'read',
      repos: [{ fullName: 'studio/sub/game', repoId: 202 }],
    })
    const gitlabTask = await create('tasks', { project: project.id, title: 'GitLab issue', status: 'todo' })
    const gitlabItem = await create('remote-items', {
      connection: gitlabConn.id,
      remoteId: 'GL_7',
      repo: 'studio/sub/game',
      number: 7,
      remoteKey: 'GAME-7',
      kind: 'issue',
      state: 'open',
      title: 'GitLab issue',
      bodyMarkdown: '',
      labels: [],
      assignees: [],
      url: 'https://git.example.test/studio/sub/game/-/issues/7',
    })
    await create('task-links', {
      task: gitlabTask.id,
      connection: gitlabConn.id,
      remoteItem: gitlabItem.id,
      base: await agreedBase(gitlabConn, gitlabTask, gitlabItem),
      syncState: 'linked',
    })

    const res = await Q.queryTasks(payload, {
      project: project.id,
      filter: { mode: 'all', clauses: [] },
      ctx: { today: '2026-12-05', me: null },
      sort: 'id',
      limit: 50,
    })
    const byId = new Map(res.rows.map((r) => [r.id, r.sync]))

    expect(byId.get(localTask.id)).toBeNull()
    expect(byId.get(inStepTask.id)).toEqual({ kind: 'github', ref: '#12', state: 'in-step', url: issueUrl(12) })
    expect(byId.get(unsentTask.id)).toEqual({ kind: 'github', ref: '#13', state: 'unsent', url: issueUrl(13) })
    expect(byId.get(conflictTask.id)).toEqual({ kind: 'github', ref: '#14', state: 'conflict', url: issueUrl(14) })
    expect(byId.get(missingTask.id)).toEqual({ kind: 'github', ref: '#15', state: 'remote-missing', url: issueUrl(15) })
    expect(byId.get(pendingTask.id)).toEqual({
      kind: 'github',
      ref: '',
      state: 'pending-create',
      url: `https://github.com/${REPO}/issues`,
    })
    expect(byId.get(gitlabTask.id)).toEqual({
      kind: 'gitlab',
      ref: 'GAME-7',
      state: 'in-step',
      url: 'https://git.example.test/studio/sub/game/-/issues/7',
    })

    // HTTP route /runtime/tasks/query forwards the exact same sync summary on every row.
    const httpRes = await H.handleQueryTasks(
      payload,
      new Request(`http://127.0.0.1:3000/runtime/tasks/query?project=${project.id}&sort=id&limit=50`),
    )
    expect(httpRes.status).toBe(200)
    const body = (await httpRes.json()) as { rows: { id: number; sync: unknown }[] }
    expect(new Map(body.rows.map((r) => [r.id, r.sync]))).toEqual(byId)

    // Option B sync filter clauses (used by quick chips "Not sent" and "Needs a choice")
    const idsFor = async (filter: import('@/tasks/taskFilter').TaskFilterGroup) =>
      (await Q.queryTasks(payload, { project: project.id, filter, ctx: { today: '2026-12-05', me: null }, sort: 'id', limit: 50 })).rows.map((r) => r.id)

    expect(await idsFor({ mode: 'all', clauses: [{ field: 'sync', op: 'is', value: 'unsent' }] })).toEqual([unsentTask.id])
    expect(await idsFor({ mode: 'all', clauses: [{ field: 'sync', op: 'is', value: 'conflict' }] })).toEqual([conflictTask.id])
    expect(await idsFor({ mode: 'all', clauses: [{ field: 'sync', op: 'is', value: 'pending-create' }] })).toEqual([pendingTask.id])
    expect(await idsFor({ mode: 'all', clauses: [{ field: 'sync', op: 'is', value: 'local' }] })).toEqual([localTask.id])
    expect(await idsFor({ mode: 'any', clauses: [{ field: 'sync', op: 'is', value: 'unsent' }, { field: 'sync', op: 'is', value: 'conflict' }] })).toEqual([unsentTask.id, conflictTask.id])
    expect(
      await idsFor({
        mode: 'any',
        clauses: [
          { field: 'sync', op: 'is', value: 'unsent' },
          { field: 'sync', op: 'is', value: 'conflict' },
        ],
        search: 'Edited',
      }),
    ).toEqual([unsentTask.id])
  }, 60_000)

  it('uses a constant number of SQL queries per page regardless of row count (Review Focus 3)', async () => {
    const project = await create('projects', { name: `sync-perf-${Date.now()}` })
    const conn = await create('task-connections', {
      project: project.id,
      provider: 'github',
      accountId: 'acct-perf',
      mode: 'two-way',
      repos: [{ fullName: REPO, repoId: 303 }],
    })
    for (let i = 1; i <= 50; i++) {
      const t = await create('tasks', { project: project.id, title: `Linked task ${i}`, status: 'todo' })
      const item = await create('remote-items', {
        connection: conn.id,
        remoteId: `I_perf_${i}`,
        repo: REPO,
        number: i,
        kind: 'issue',
        state: 'open',
        title: `Linked task ${i}`,
        bodyMarkdown: '',
        labels: [],
        assignees: [],
        url: issueUrl(i),
      })
      await create('task-links', {
        task: t.id,
        connection: conn.id,
        remoteItem: item.id,
        base: { v: 2, local: { title: `Linked task ${i}` }, remote: { title: `Linked task ${i}` } },
        syncState: 'linked',
      })
    }

    const drizzle = (payload.db as unknown as { drizzle: { all: (...args: unknown[]) => Promise<unknown[]> } }).drizzle
    const spy = vi.spyOn(drizzle, 'all')
    try {
      spy.mockClear()
      const smallPage = await Q.queryTasks(payload, {
        project: project.id,
        filter: { mode: 'all', clauses: [] },
        ctx: { today: '2026-12-05', me: null },
        sort: 'id',
        limit: 4,
      })
      const queriesFor4 = spy.mock.calls.length
      expect(smallPage.rows).toHaveLength(4)
      expect(smallPage.rows.every((r) => r.sync?.state === 'in-step')).toBe(true)

      spy.mockClear()
      const bigPage = await Q.queryTasks(payload, {
        project: project.id,
        filter: { mode: 'all', clauses: [] },
        ctx: { today: '2026-12-05', me: null },
        sort: 'id',
        limit: 50,
      })
      const queriesFor50 = spy.mock.calls.length
      expect(bigPage.rows).toHaveLength(50)
      expect(bigPage.rows.every((r) => r.sync?.state === 'in-step')).toBe(true)

      // Constant query count: 50 linked rows uses the exact same SQL statements as 4 linked rows (no N+1).
      expect(queriesFor50).toBe(queriesFor4)
      // Specifically: page + count + hydrate (1 joined row query + 1 rels query + 1 fileCounts query) = 5 total statements.
      expect(queriesFor50).toBeLessThanOrEqual(5)
    } finally {
      spy.mockRestore()
    }
  }, 60_000)
})
