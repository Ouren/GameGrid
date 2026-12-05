/**
 * Task 3 backend (docs/superpowers/plans/2026-12-04-online-first-tasks-files-ux.md):
 * - Project `defaultConnection` + `defaultRepo` migration up/down and cleanup on disconnect/setRepos
 * - `resolveDefaultCreateTarget` (single unambiguous repo vs multiple repos requiring explicit default)
 * - Offline `pendingCreates` retention (`queued: true` -> `QueryRow.sync.state === 'pending-create'`)
 * - Clean retry once back online without `anyway: true`, while `cancelled` still clears the marker
 * - Multi-connection `createIssue` routing and `handleListConnections` metadata
 */
import { sql } from '@payloadcms/db-sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { down as defaultDown, up as defaultUp } from '@/migrations/20261205_040000_project_default_tracker'
import type { TaskProvider, TaskWriter, TrackerOutcome } from '@/tasks/providers/types'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-default-tracker-')
let payload: Payload
let W: typeof import('@/tasks/sync/writes')
let E: typeof import('@/tasks/sync/engine')
let Q: typeof import('@/tasks/query')
let H: typeof import('@/tasks/httpSync')

beforeAll(async () => {
  payload = await boot()
  W = await import('@/tasks/sync/writes')
  E = await import('@/tasks/sync/engine')
  Q = await import('@/tasks/query')
  H = await import('@/tasks/httpSync')
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection: collection as never, data: data as never, depth: 0, overrideAccess: true })) as unknown as Doc
const get = async (collection: string, id: number) =>
  (await payload.findByID({ collection: collection as never, id, depth: 0, overrideAccess: true })) as unknown as Doc

const REPO_A = 'example-owner/example-repo'
const REPO_B = 'example-owner/example-repo-two'

function stubDeps(nextOutcome: () => TrackerOutcome) {
  let nextNum = 40
  const createdItems = new Map<string, { number: number; title: string; repo: string }>()
  const calls: { repo: string; title: string }[] = []

  const provider: TaskProvider = {
    id: 'github',
    async changes() {
      return { notModified: false, items: [], cursor: {}, more: false }
    },
    async listRepos() {
      return []
    },
    async resolveRepo() {
      return { missing: true }
    },
    async get(_accountId, repo, number) {
      const hit = createdItems.get(`${repo}#${number}`)
      if (!hit) return { missing: true as const, reason: 'not_found' as const }
      return {
        item: {
          remoteId: `I_${number}`,
          repo,
          number,
          kind: 'issue',
          state: 'open',
          stateReason: null,
          title: hit.title,
          bodyMarkdown: '',
          labels: [],
          assignees: [],
          milestone: null,
          url: `https://github.com/${repo}/issues/${number}`,
          remoteUpdatedAt: '2026-12-05T00:00:00.000Z',
        },
        raw: { title: hit.title, body: '', state: 'open', stateReason: null, labels: [], assignees: [], milestone: null },
      }
    },
  }

  const writer: TaskWriter = {
    customFields: false,
    issueUrl: (repo, n) => (n !== undefined ? `https://github.com/${repo}/issues/${n}` : `https://github.com/${repo}/issues`),
    async grants() {
      return { stopped: false, repoIds: [101, 102] }
    },
    async requestGrant() {
      return { granted: true }
    },
    async revoke() {},
    async create(target, input) {
      calls.push({ repo: target.repo, title: input.title })
      const out = nextOutcome()
      if (out.kind === 'saved') {
        const number = out.number ?? ++nextNum
        createdItems.set(`${target.repo}#${number}`, { number, title: input.title, repo: target.repo })
        return { ...out, number }
      }
      return out
    },
    async send() {
      return { kind: 'saved', before: null }
    },
  }

  return { deps: { payload, provider, writer }, calls }
}

describe('project default tracker & offline pending-create backend (Plan 2, Task 3)', () => {
  it('resolves default create targets unambiguously and cleans up on setRepos / disconnect (Review Focus 2)', async () => {
    const project = await create('projects', { name: `def-target-${Date.now()}` })
    expect(await W.resolveDefaultCreateTarget(payload, project.id)).toBeNull()

    // Single two-way connection with one granted repo auto-selects even without explicit default.
    const conn1 = await create('task-connections', {
      project: project.id,
      provider: 'github',
      accountId: 'acct-1',
      mode: 'two-way',
      repos: [{ fullName: REPO_A, repoId: 101 }],
    })
    expect(await W.resolveDefaultCreateTarget(payload, project.id)).toEqual({
      connectionId: conn1.id,
      kind: 'github',
      repo: REPO_A,
    })

    // Adding a second repo makes it ambiguous -> returns null until a default is chosen.
    await E.setRepos(payload, conn1.id, [
      { fullName: REPO_A, repoId: 101 },
      { fullName: REPO_B, repoId: 102 },
    ])
    expect(await W.resolveDefaultCreateTarget(payload, project.id)).toBeNull()

    // Setting explicit project defaultConnection + defaultRepo resolves directly.
    await payload.update({
      collection: 'projects',
      id: project.id,
      data: { defaultConnection: conn1.id, defaultRepo: REPO_B } as never,
      depth: 0,
    })
    expect(await W.resolveDefaultCreateTarget(payload, project.id)).toEqual({
      connectionId: conn1.id,
      kind: 'github',
      repo: REPO_B,
    })

    // GET /runtime/task-connections?project= exposes defaultConnection and defaultRepo alongside connections.
    const listRes = await H.handleListConnections(
      payload,
      new Request(`http://127.0.0.1:3000/runtime/task-connections?project=${project.id}`),
    )
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as { connections: unknown[]; defaultConnection: number | null; defaultRepo: string | null }
    expect(listBody.defaultConnection).toBe(conn1.id)
    expect(listBody.defaultRepo).toBe(REPO_B)

    // Removing the default repo via setRepos clears defaultRepo on the project.
    await E.setRepos(payload, conn1.id, [{ fullName: REPO_A, repoId: 101 }])
    expect((await get('projects', project.id)).defaultRepo).toBeNull()

    // Disconnecting the default connection clears defaultConnection + defaultRepo.
    await payload.update({
      collection: 'projects',
      id: project.id,
      data: { defaultConnection: conn1.id, defaultRepo: REPO_A } as never,
      depth: 0,
    })
    await E.disconnect(payload, conn1.id)
    const afterDisc = await get('projects', project.id)
    expect(afterDisc.defaultConnection).toBeNull()
    expect(afterDisc.defaultRepo).toBeNull()
  }, 60_000)

  it('keeps pending-create queued when offline, surfaces it in queryTasks, and retries cleanly without anyway (Review Focus 1)', async () => {
    const project = await create('projects', { name: `offline-create-${Date.now()}` })
    const conn = await create('task-connections', {
      project: project.id,
      provider: 'github',
      accountId: 'acct-off',
      mode: 'two-way',
      repos: [{ fullName: REPO_A, repoId: 101 }],
    })
    await payload.update({
      collection: 'projects',
      id: project.id,
      data: { defaultConnection: conn.id, defaultRepo: REPO_A } as never,
      depth: 0,
    })

    let outcome: TrackerOutcome = { kind: 'not_sent', reason: 'offline' }
    const { deps, calls } = stubDeps(() => outcome)

    // Just-created local task; createIssue falls back to project defaultRepo when repo is omitted.
    const task = await create('tasks', { project: project.id, title: 'Created while offline' })
    const offlineAnswer = await W.createIssue(deps, task.id)
    expect(offlineAnswer).toEqual({ kind: 'not-sent', reason: 'offline' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({ repo: REPO_A, title: 'Created while offline' })

    // Marker stays with queued: true, and queryTasks reports state: 'pending-create'.
    const pending = (await get('task-connections', conn.id)).pendingCreates as { task: number; repo: string; queued?: boolean }[]
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ task: task.id, repo: REPO_A, queued: true })

    const page = await Q.queryTasks(payload, {
      project: project.id,
      filter: { mode: 'all', clauses: [] },
      ctx: { today: '2026-12-05', me: null },
      sort: 'id',
      limit: 20,
    })
    expect(page.rows[0]?.sync).toEqual({
      kind: 'github',
      ref: '',
      state: 'pending-create',
      url: `https://github.com/${REPO_A}/issues`,
    })

    // Back online: retry succeeds cleanly WITHOUT needing { anyway: true }, links the task, and clears pendingCreates.
    outcome = { kind: 'saved', before: null, number: 77 }
    const onlineAnswer = await W.createIssue(deps, task.id, REPO_A)
    expect(onlineAnswer).toMatchObject({ kind: 'saved', issue: { number: 77 } })
    expect((await get('task-connections', conn.id)).pendingCreates).toEqual([])

    // User cancellation still clears pendingCreates (no stuck queued marker).
    const cancelledTask = await create('tasks', { project: project.id, title: 'User cancelled' })
    outcome = { kind: 'not_sent', reason: 'cancelled' }
    expect(await W.createIssue(deps, cancelledTask.id, REPO_A)).toEqual({ kind: 'not-sent', reason: 'cancelled' })
    expect((await get('task-connections', conn.id)).pendingCreates).toEqual([])
  }, 60_000)

  it('migrates projects.default_connection and default_repo down and back up cleanly', async () => {
    type Db = { run(q: unknown): Promise<unknown>; all<T = Record<string, unknown>>(q: unknown): Promise<T[]> }
    const db = (payload.db as unknown as { drizzle: Db }).drizzle
    const cols = async () => (await db.all<{ name: string }>(sql`SELECT name FROM pragma_table_info('projects')`)).map((c) => c.name)
    const runStep = async (step: (args: never) => Promise<void>) => {
      const txId = (await payload.db.beginTransaction())!
      const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
      await step({ db: session.db, payload, req: {} } as never)
      await payload.db.commitTransaction(txId)
    }

    expect(await cols()).toEqual(expect.arrayContaining(['default_connection', 'default_repo']))
    await runStep(defaultDown)
    expect(await cols()).not.toContain('default_connection')
    expect(await cols()).not.toContain('default_repo')
    await runStep(defaultUp)
    expect(await cols()).toEqual(expect.arrayContaining(['default_connection', 'default_repo']))
  }, 60_000)
})
