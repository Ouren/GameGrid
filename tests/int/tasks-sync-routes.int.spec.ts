/**
 * The T2 routes (docs/contracts/tasks-t2.md §7) over the fake broker: connections, the repo picker,
 * Sync now, mirror search, import, link with preview, unlink, the task's GitHub view, same-origin on
 * writes, and 503 before a broker is set up. No network.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-sync-routes-')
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
let n = 0
const base = 'http://127.0.0.1:3000'
const ACC = 'github-app:default'
const later = (min: number) => new Date(Date.UTC(2026, 10, 1, 10, min)).toISOString().replace('.000', '')
const send = (method: string, path: string, body?: unknown, origin: string | null = base) =>
  new Request(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const getReq = (path: string) => new Request(`${base}${path}`)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const out = async (r: Response) => ({ status: r.status, json: (await r.json()) as Record<string, any> })
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc

function install(issues: Parameters<FakeGithubBroker['addRepo']>[2] = []) {
  const broker = new FakeGithubBroker()
  const repo = `studio-${++n}/game`
  broker.addRepo(repo, 500 + n, issues)
  const provider = P.createGithubProvider({ broker })
  RT.setTaskSyncRuntime({ provider, accounts: () => broker.accounts() })
  return { broker, repo, repoId: 500 + n }
}

describe('before the broker is set up', () => {
  it('GitHub-facing routes answer 503, and mirror-only reads still work', async () => {
    const project = await create('projects', { name: `nort-${++n}` })
    expect((await H.handleListRepos(payload, getReq('/runtime/task-connections/repos?account=x'))).status).toBe(503)
    const created = await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos: [] }))
    expect(created.status).toBe(503)
    expect((await out(await H.handleListConnections(payload, getReq(`/runtime/task-connections?project=${project.id}`)))).json.connections).toEqual([])
  })
})

describe('connections', () => {
  it('creates, lists, updates and disconnects; refuses cross-origin, bad input and a second connection', async () => {
    const { repo, repoId } = install()
    const project = await create('projects', { name: `conn-${++n}` })
    const profile = await create('profiles', { name: `p${n}` })
    expect((await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos: [] }, null))).status).toBe(403)
    expect((await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos: [{ fullName: '../x', repoId: 1 }] }))).status).toBe(400)
    expect((await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: 'nobody', repos: [] }))).status).toBe(404)
    const made = await out(await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos: [{ fullName: repo, repoId }] })))
    expect(made.status).toBe(201)
    expect(made.json.connection).toMatchObject({ provider: 'github', mode: 'read', repos: [{ fullName: repo, repoId }] })
    expect(made.json.connection.cursor).toBeUndefined()
    expect((await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos: [] }))).status).toBe(409)
    const id = made.json.connection.id
    const patched = await out(await H.handleUpdateConnection(payload, String(id), send('PATCH', `/runtime/task-connections/${id}`, { pollSec: 600, loginMap: [{ login: 'octo-cat', profile: profile.id }] })))
    expect(patched.json.connection).toMatchObject({ pollSec: 600, loginMap: [{ login: 'octo-cat', profile: profile.id }] })
    expect((await H.handleUpdateConnection(payload, String(id), send('PATCH', `/runtime/task-connections/${id}`, { pollSec: 5 }))).status).toBe(400)
    expect((await H.handleUpdateConnection(payload, String(id), send('PATCH', `/runtime/task-connections/${id}`, { loginMap: [{ login: 'bad login!', profile: profile.id }] }))).status).toBe(400)
    expect((await out(await H.handleListConnections(payload, getReq(`/runtime/task-connections?project=${project.id}`)))).json.connections).toHaveLength(1)
    expect((await out(await H.handleDeleteConnection(payload, String(id), send('DELETE', `/runtime/task-connections/${id}`)))).json).toEqual({ unlinked: 0 })
    expect((await H.handleDeleteConnection(payload, String(id), send('DELETE', `/runtime/task-connections/${id}`))).status).toBe(404)
  })

  it('lists the repos the installation can reach', async () => {
    const { repo } = install()
    const r = await out(await H.handleListRepos(payload, getReq(`/runtime/task-connections/repos?account=${ACC}`)))
    expect(r.json.repos.map((x: { fullName: string }) => x.fullName)).toContain(repo)
  })
})

describe('sync, search, import, link', () => {
  async function connected(issues: Parameters<FakeGithubBroker['addRepo']>[2]) {
    const env = install(issues)
    const project = await create('projects', { name: `flow-${++n}` })
    const made = await out(await H.handleCreateConnection(payload, send('POST', '/runtime/task-connections', { project: project.id, accountId: ACC, repos: [{ fullName: env.repo, repoId: env.repoId }] })))
    const id = made.json.connection.id as number
    const synced = await out(await H.handleSyncNow(payload, String(id), send('POST', `/runtime/task-connections/${id}/sync`)))
    expect(synced.json.result.state).toBe('idle')
    return { ...env, project, id }
  }

  it('searches the mirror by number, text, label and kind, with a cursor', async () => {
    const { id } = await connected([
      { number: 1, title: 'Walk cycle 100%', labels: ['anim'], updated_at: later(1) },
      { number: 2, title: 'Shader_glow', labels: ['vfx'], updated_at: later(2) },
      { number: 3, title: 'A PR', pull: true, updated_at: later(3) },
    ])
    const search = async (qs: string) => (await out(await H.handleSearchItems(payload, String(id), getReq(`/runtime/task-connections/${id}/items?${qs}`)))).json
    expect((await search('q=%232')).rows.map((r: { number: number }) => r.number)).toEqual([2])
    expect((await search('q=100%25')).rows.map((r: { number: number }) => r.number)).toEqual([1]) // % is literal
    expect((await search('q=_')).rows.map((r: { number: number }) => r.number)).toEqual([2]) // _ is literal
    expect((await search('label=ANIM')).rows.map((r: { number: number }) => r.number)).toEqual([1])
    expect((await search('kind=pull')).rows.map((r: { number: number }) => r.number)).toEqual([3])
    const page1 = await search('limit=2')
    expect(page1.rows).toHaveLength(2)
    const page2 = await search(`limit=2&cursor=${page1.nextCursor}`)
    expect(page2.rows).toHaveLength(1)
    expect(page2.nextCursor).toBeNull()
    expect((await H.handleSearchItems(payload, String(id), getReq(`/runtime/task-connections/${id}/items?limit=500`))).status).toBe(400)
  })

  it('imports with a dry run first, then links show in the search and the task view', async () => {
    const { id } = await connected([
      { number: 1, title: 'Bug one', labels: ['bug'], body: '**Steps** to reproduce\n\n<script>x</script>', updated_at: later(1) },
      { number: 2, title: 'Bug two', labels: ['bug'], updated_at: later(2) },
      { number: 3, title: 'Fixes', pull: true, body: 'Fixes #1', updated_at: later(3) },
    ])
    const dry = await out(await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: { labels: ['bug'] }, dryRun: true })))
    expect(dry.json).toMatchObject({ count: 2, skippedLinked: 0, capped: false })
    expect((await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: { state: 'sideways' }, dryRun: true }))).status).toBe(400)
    const real = await out(await H.handleImport(payload, String(id), send('POST', `/runtime/task-connections/${id}/import`, { filter: { labels: ['bug'] }, dryRun: false })))
    expect(real.json.created).toBe(2)
    const rows = (await out(await H.handleSearchItems(payload, String(id), getReq(`/runtime/task-connections/${id}/items?q=Bug`)))).json.rows
    expect(rows.every((r: { linkedTask: number | null }) => r.linkedTask !== null)).toBe(true)
    const taskId = rows.find((r: { number: number }) => r.number === 1).linkedTask as number
    const view = await out(await H.handleTaskGithub(payload, String(taskId)))
    expect(view.json.item).toMatchObject({ number: 1, state: 'open', labels: ['bug'] })
    // The body is a note document: raw HTML in it is plain text, never an HTML node.
    expect(JSON.stringify(view.json.item.body)).not.toContain('"type":"html"')
    expect(JSON.stringify(view.json.item.body)).toContain('<script>x</script>')
    expect(view.json.pulls.map((p: { number: number; closes: boolean }) => [p.number, p.closes])).toEqual([[3, true]])
    expect(view.json.willClose).toEqual([expect.stringMatching(/#3$/)])
  })

  it('links with a preview that writes nothing, then for real; unlinks; checks the body', async () => {
    const { id, project } = await connected([{ number: 7, title: 'Remote title', updated_at: later(1) }])
    const task = await create('tasks', { project: project.id, title: 'Local title' })
    const path = `/runtime/tasks/${task.id}/link`
    expect((await H.handleLink(payload, String(task.id), send('POST', path, { connection: id, ref: '#7' }))).status).toBe(400) // dryRun is required
    const preview = await out(await H.handleLink(payload, String(task.id), send('POST', path, { connection: id, ref: '#7', dryRun: true })))
    expect(preview.json).toMatchObject({ linked: false, changes: [{ field: 'title', from: 'Local title', to: 'Remote title' }] })
    expect((await out(await H.handleTaskGithub(payload, String(task.id)))).json.link).toBeNull()
    const done = await out(await H.handleLink(payload, String(task.id), send('POST', path, { connection: id, ref: '#7', dryRun: false })))
    expect(done.json).toMatchObject({ linked: true })
    expect((await out(await H.handleLink(payload, String(task.id), send('POST', path, { connection: id, ref: '#7', dryRun: true })))).status).toBe(409)
    expect((await out(await H.handleTaskGithub(payload, String(task.id)))).json.link.syncState).toBe('linked')
    expect((await out(await H.handleUnlink(payload, String(task.id), send('POST', `/runtime/tasks/${task.id}/unlink`)))).json).toEqual({ unlinked: true })
    expect((await out(await H.handleTaskGithub(payload, String(task.id)))).json.link).toBeNull()
    expect((await H.handleUnlink(payload, String(task.id), send('POST', `/runtime/tasks/${task.id}/unlink`, undefined, null))).status).toBe(403)
  })

  it('turns provider failures into safe messages', async () => {
    const { broker, id } = await connected([{ number: 1, title: 'x', updated_at: later(1) }])
    broker.forced.push({ throw: 'unauthorized' })
    const r = await out(await H.handleListRepos(payload, getReq(`/runtime/task-connections/repos?account=${ACC}`)))
    expect(r).toEqual({ status: 409, json: { error: 'Sign in to GitHub again.' } })
    broker.forced.push({ status: 403, headers: { 'retry-after': '20' }, limited: 'secondary' })
    expect((await H.handleListRepos(payload, getReq(`/runtime/task-connections/repos?account=${ACC}`))).status).toBe(429)
    void id
  })
})
