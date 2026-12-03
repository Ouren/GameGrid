/**
 * Reproduction (owner's report, 2026-12-03): "When I change GitHub repos, the Tasks do not sync."
 * Over the routes and the fake broker: change a connection's repositories, then see what comes in,
 * what is unlinked, and what the person is told. No network.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-repo-change-')
let payload: Payload
let H: typeof import('@/tasks/httpSync')
let P: typeof import('@/tasks/providers/github')
let RT: typeof import('@/tasks/sync/runtime')
beforeAll(async () => {
  payload = await boot()
  H = await import('@/tasks/httpSync')
  P = await import('@/tasks/providers/github')
  RT = await import('@/tasks/sync/runtime')
})
afterEach(() => RT.setTaskSyncRuntime(undefined))
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = Record<string, unknown> & { id: number }
const base = 'http://127.0.0.1:3000'
const ACC = 'github-app:default'
const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString().replace('.000', '')
const send = (method: string, path: string, body?: unknown) =>
  new Request(`${base}${path}`, { method, headers: { 'content-type': 'application/json', origin: base }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const out = async (r: Response) => ({ status: r.status, json: (await r.json()) as Record<string, any> })
const all = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[]

describe('changing a connection’s repositories', () => {
  it('reproduces: nothing is read until a pass or Sync now, and new issues never become tasks by themselves', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/old-game', 701, [{ number: 1, title: 'Old bug', updated_at: at(1) }])
    broker.addRepo('studio/new-game', 702, [
      { number: 1, title: 'New bug', updated_at: at(2) },
      { number: 2, title: 'New feature', updated_at: at(3) },
    ])
    RT.setTaskSyncRuntime({ provider: P.createGithubProvider({ broker }), accounts: () => broker.accounts() })
    const project = (await payload.create({ collection: 'projects', data: { name: `repo-change-${Date.now()}` }, depth: 0 } as never)) as unknown as Doc
    const id = (await out(await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos: [{ fullName: 'studio/old-game', repoId: 701 }] })))).json.connection.id as number
    await H.handleSyncNow(payload, String(id), send('POST', `/runtime/task-connections/${id}/sync`))
    await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: {}, dryRun: false }))
    const oldTask = (await all('tasks', { project: { equals: project.id } }))[0]!
    expect(oldTask.title).toBe('Old bug')
    expect(await all('task-links', { task: { equals: oldTask.id } })).toHaveLength(1)
    const reads = () => broker.calls.filter((c) => c.includes('/repos/studio/new-game/issues')).length

    // The person switches the project to the other repository.
    const saved = await out(await H.handleUpdateConnection(payload, String(id), send('PATCH', `/runtime/task-connections/${id}`, { repos: [{ fullName: 'studio/new-game', repoId: 702 }] })))
    expect(saved.status).toBe(200)
    // 1. The old repository's task is unlinked and kept; its mirror rows go. The answer counts it.
    expect(saved.json.unlinked).toBe(1)
    expect(await all('task-links', { task: { equals: oldTask.id } })).toHaveLength(0)
    expect((await all('tasks', { id: { equals: oldTask.id } }))[0]!.title).toBe('Old bug')
    // 2. Saving reads nothing: the new repository is unread, and "Last checked" still names the old pass.
    expect(reads()).toBe(0)
    expect(await all('remote-items', { connection: { equals: id } })).toHaveLength(0)
    expect(saved.json.connection.lastPolledAt).not.toBeNull()
    // 3. The import offered now finds nothing: it reads only the mirror.
    const before = await out(await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: {}, dryRun: true })))
    expect(before.json.count).toBe(0)

    // Sync now reads the new repository into the mirror...
    await H.handleSyncNow(payload, String(id), send('POST', `/runtime/task-connections/${id}/sync`))
    expect(reads()).toBeGreaterThan(0)
    expect((await all('remote-items', { connection: { equals: id } })).map((i) => i.title).sort()).toEqual(['New bug', 'New feature'])
    // 4. ...but no task: the project's tasks are still only the old, now local, one. Import is a separate step.
    expect((await all('tasks', { project: { equals: project.id } })).map((t) => t.title)).toEqual(['Old bug'])
    const after = await out(await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: {}, dryRun: true })))
    expect(after.json.count).toBe(2)
  })

  it('reproduces: one repository failing is told only as a count, never which one', async () => {
    const broker = new FakeGithubBroker()
    broker.addRepo('studio/works', 711, [{ number: 1, title: 'Fine', updated_at: at(1) }])
    // studio/gone is in the list but the fake GitHub doesn't have it: its read fails.
    RT.setTaskSyncRuntime({ provider: P.createGithubProvider({ broker }), accounts: () => broker.accounts() })
    const project = (await payload.create({ collection: 'projects', data: { name: `repo-fail-${Date.now()}` }, depth: 0 } as never)) as unknown as Doc
    const id = (await out(await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos: [{ fullName: 'studio/works', repoId: 711 }, { fullName: 'studio/gone', repoId: 712 }] })))).json.connection.id as number
    const synced = await out(await H.handleSyncNow(payload, String(id), send('POST', `/runtime/task-connections/${id}/sync`)))
    // The route's answer names the repository, but the connection the page keeps says only "1 of 2".
    expect(synced.json.result.repoErrors).toHaveProperty(['studio/gone'])
    expect(synced.json.connection.lastError).toBe('1 of 2 repos failed')
    expect(Object.keys(synced.json.connection)).not.toContain('cursor')
    expect(synced.json.connection.repos.every((r: Record<string, unknown>) => !('lastSyncedAt' in r) && !('error' in r))).toBe(true)
  })
})
