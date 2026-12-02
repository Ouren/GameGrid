/**
 * Deleting a profile marks it (src/profiles/remove.ts): hidden from every choice, its name kept for history,
 * nothing left waiting to be sent to GitHub. No network.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { down, up } from '@/migrations/20261202_230000_profiles_deleted'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { FakeGithubWriter } from '../helpers/fakeGithubWriter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-profile-remove-')
let payload: Payload
let R: typeof import('@/profiles/remove')
let Pr: typeof import('@/profiles')
let E: typeof import('@/tasks/sync/engine')
let W: typeof import('@/tasks/sync/writes')
let P: typeof import('@/tasks/providers/github')
let GW: typeof import('@/tasks/providers/githubWriter')
beforeAll(async () => {
  payload = await boot()
  R = await import('@/profiles/remove')
  Pr = await import('@/profiles')
  E = await import('@/tasks/sync/engine')
  W = await import('@/tasks/sync/writes')
  P = await import('@/tasks/providers/github')
  GW = await import('@/tasks/providers/githubWriter')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0, overrideAccess: true } as never)) as unknown as Doc
const find = async (collection: string, where: Record<string, unknown>) => (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id', overrideAccess: true } as never)).docs as unknown as Doc[]
const update = (collection: string, id: number, data: Record<string, unknown>) => payload.update({ collection, id, data, depth: 0, overrideAccess: true } as never)
const one = async (collection: string, id: number) => (await find(collection, { id: { equals: id } }))[0]!
let n = 0
const person = (name = `Person ${++n}`) => create('profiles', { name })

describe('the profile itself', () => {
  it('is marked, not removed: hidden from the lists, its name kept for its notes, its preferences cleared', async () => {
    await person()
    const gone = await create('profiles', { name: 'Ada', preferences: { currentProject: 7 }, recentItems: [{ kind: 'file', id: 1, at: 'x' }] })
    const project = await create('projects', { name: `notes-${Date.now()}` })
    const task = await create('tasks', { project: project.id, title: 'T', assignees: [gone.id] })
    const note = await create('notes', { profile: gone.id, target: { relationTo: 'tasks', value: task.id }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }] } })
    expect(await R.profileUsage(payload, gone.id)).toEqual({ tasks: 1, notes: 1, reviews: 0, publishes: 0, taskEvents: 0 })
    expect(await R.removeProfile(payload, gone.id)).toEqual({ ok: true })
    expect(await R.profileUsage(payload, gone.id)).toMatchObject({ tasks: 0, notes: 1 })
    const row = await one('profiles', gone.id)
    expect(row).toMatchObject({ name: 'Ada', recentItems: [], deletedAt: expect.any(String) })
    expect(JSON.stringify(row.preferences)).not.toContain('"currentProject":7')
    expect((await one('notes', note.id)).profile).toBe(gone.id)
    expect((await Pr.listProfiles(payload)).map((p) => p.id)).not.toContain(gone.id)
    expect(await R.removeProfile(payload, gone.id)).toEqual({ ok: false, why: 'not-found' })
  })

  it('a name is unique only among the profiles in use', async () => {
    await person()
    const first = await person('Same name')
    await expect(create('profiles', { name: 'Same name' })).rejects.toBeTruthy()
    await R.removeProfile(payload, first.id)
    const second = await person('Same name')
    await R.removeProfile(payload, second.id)
    await person('Same name')
    const other = await person()
    await expect(update('profiles', other.id, { name: 'Same name' })).rejects.toBeTruthy()
    await expect(update('profiles', other.id, { color: '#12ab34' })).resolves.toBeTruthy()
  })

  it('a deleted one is not the profile in use, and can’t be changed, revived or removed by a request', async () => {
    await person()
    const gone = await person()
    const req = new Request('http://localhost/x', { headers: { cookie: `gg_profile=${gone.id}` } })
    expect((await Pr.getCurrentProfile(req, payload)).id).toBe(gone.id)
    await R.removeProfile(payload, gone.id)
    expect((await Pr.getCurrentProfile(req, payload)).id).not.toBe(gone.id)
    await expect(update('profiles', gone.id, { name: 'Back' })).rejects.toBeTruthy()
    const rest = { depth: 0, overrideAccess: false } as const
    const living = await person()
    await payload.update({ collection: 'profiles', id: living.id, data: { deletedAt: 'now' } as never, ...rest })
    expect((await one('profiles', living.id)).deletedAt ?? null).toBeNull()
    await expect(payload.delete({ collection: 'profiles', id: living.id, ...rest })).rejects.toBeTruthy()
  })
})

describe('the last one in use', () => {
  it('can’t be deleted, however many deleted ones there are', async () => {
    const keep = await person()
    for (const p of await Pr.listProfiles(payload)) if (Number(p.id) !== keep.id) expect(await R.removeProfile(payload, Number(p.id))).toEqual({ ok: true })
    expect(await R.removeProfile(payload, keep.id)).toEqual({ ok: false, why: 'last' })
    expect((await Pr.listProfiles(payload)).map((p) => p.id)).toEqual([keep.id])
    await expect(payload.delete({ collection: 'profiles', id: keep.id })).rejects.toBeTruthy()
  })
})

describe('tasks and reviews', () => {
  it('its tasks lose it and say who took it off; it can’t be assigned or matched again', async () => {
    const by = await person()
    const gone = await person()
    const other = await person()
    const project = await create('projects', { name: `p-${Date.now()}` })
    const task = await create('tasks', { project: project.id, title: 'T', assignees: [gone.id, other.id] })
    await R.removeProfile(payload, gone.id, by.id)
    expect((await one('tasks', task.id)).assignees).toEqual([other.id])
    const events = await find('task-events', { and: [{ task: { equals: Number(task.ref) } }, { field: { equals: 'assignees' } }] })
    expect(events.at(-1)).toMatchObject({ profile: by.id })
    await expect(update('tasks', task.id, { assignees: [other.id, gone.id] })).rejects.toBeTruthy()
    const options = (await import('@/components/app/loadTaskDetail')).loadTaskOptions
    const o = await options(payload, project.id)
    expect(o.profiles.map((p) => p.id)).not.toContain(gone.id)
    expect(o.formerProfiles!.map((p) => p.id)).toContain(gone.id)
  })
})

describe('a profile matched to a GitHub user', () => {
  async function linked() {
    const ada = await person()
    await person()
    const k = ++n
    const broker = new FakeGithubBroker()
    const repo = broker.addRepo(`fake-org/profile${k}`, 9500 + k, [{ number: 1, title: 'Walk', assignees: ['ada-gh'], labels: [], updated_at: '2026-12-02T10:00:00Z' }])
    const writer = new FakeGithubWriter(broker)
    writer.granted.add(repo.id)
    const project = await create('projects', { name: `profile-${k}` })
    const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', mode: 'two-way', repos: [{ fullName: repo.fullName, repoId: repo.id }], loginMap: [{ login: 'Ada-GH', profile: ada.id }] })
    const deps = { payload, provider: P.createGithubProvider({ broker }), writer: GW.createGithubTaskWriter(writer), accounts: () => broker.accounts() }
    const task = await create('tasks', { project: project.id, title: 'Walk' })
    await E.linkTask(deps, { connectionId: conn.id, taskId: task.id, ref: '#1', dryRun: false })
    await E.refreshItem(deps, conn.id, repo.fullName, 1)
    expect((await one('tasks', task.id)).assignees).toEqual([ada.id])
    const view = async () => {
      const link = (await find('task-links', { task: { equals: task.id } }))[0]!
      return W.syncView(payload, deps.writer, link, (await one('remote-items', Number(link.remoteItem))) as never)
    }
    return { ada, broker, repo, conn, deps, task, view, issue: repo.issues[0]! }
  }

  it('loses its match; nothing waits to be sent, and GitHub keeps its assignee', async () => {
    const w = await linked()
    await R.removeProfile(payload, w.ada.id)
    expect((await one('task-connections', w.conn.id)).loginMap).toEqual([])
    expect((await one('tasks', w.task.id)).assignees ?? []).toEqual([])
    expect(await w.view()).toMatchObject({ pending: [], conflicts: [] })
    await update('tasks', w.task.id, { title: 'Run' })
    expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'] })
    expect(w.issue.assignees).toEqual(['ada-gh'])
  })

  it('that GitHub user matched to another profile later comes in as assigned, never as a removal to send', async () => {
    const w = await linked()
    const bea = await person()
    await R.removeProfile(payload, w.ada.id)
    // Before any sync has run in between.
    await update('task-connections', w.conn.id, { loginMap: [{ login: 'ada-gh', profile: bea.id }] })
    expect((await w.view()).pending).toEqual([])
    await E.refreshItem(w.deps, w.conn.id, w.repo.fullName, 1)
    expect((await one('tasks', w.task.id)).assignees).toEqual([bea.id])
    expect(w.issue.assignees).toEqual(['ada-gh'])
  })

  it('matched to someone else in Settings, in one step or two, it comes in as assigned, never as a removal to send', async () => {
    const H = await import('@/tasks/httpSync')
    const BASE = 'http://127.0.0.1:3000'
    for (const steps of [[true], [false, true]]) {
      const w = await linked()
      const bea = await person()
      for (const matched of steps) {
        const loginMap = matched ? [{ login: 'ada-gh', profile: bea.id }] : []
        const res = await H.handleUpdateConnection(payload, String(w.conn.id), new Request(`${BASE}/x`, { method: 'PATCH', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ loginMap }) }))
        expect(res.status).toBe(200)
        expect((await w.view()).pending).toEqual([])
      }
      await update('tasks', w.task.id, { title: 'Run' })
      expect(await W.sendTask(w.deps, w.task.id)).toMatchObject({ kind: 'sent', sent: ['title'] })
      expect(w.issue.assignees).toEqual(['ada-gh'])
      expect([...((await one('tasks', w.task.id)).assignees as number[])].sort()).toEqual([w.ada.id, bea.id].sort())
    }
  })

  it('saving the same matches again, in another spelling, forgets nothing', async () => {
    const H = await import('@/tasks/httpSync')
    const BASE = 'http://127.0.0.1:3000'
    const w = await linked()
    await update('tasks', w.task.id, { assignees: [] })
    expect((await w.view()).pending).toEqual(['assignees'])
    await H.handleUpdateConnection(payload, String(w.conn.id), new Request(`${BASE}/x`, { method: 'PATCH', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ loginMap: [{ login: 'ada-gh', profile: w.ada.id }] }) }))
    expect((await w.view()).pending).toEqual(['assignees'])
  })

  it('a match with a deleted profile is refused', async () => {
    const w = await linked()
    await R.removeProfile(payload, w.ada.id)
    const H = await import('@/tasks/httpSync')
    const res = await H.handleUpdateConnection(payload, String(w.conn.id), new Request('http://127.0.0.1:3000/x', { method: 'PATCH', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000' }, body: JSON.stringify({ loginMap: [{ login: 'ada-gh', profile: w.ada.id }] }) }))
    expect(res.status).toBe(400)
  })
})

describe('the route', () => {
  const BASE = 'http://localhost:3000'
  it('marks it, moves the cookie off a deleted profile in use, and refuses other origins, unknown ids and the last one', async () => {
    const { handleRemoveProfile } = await import('@/profiles/http')
    const stay = await person()
    const gone = await person()
    const call = (id: string, origin = BASE, cookie = gone.id) => handleRemoveProfile(payload, id, new Request(`${BASE}/x`, { method: 'POST', headers: { origin, host: 'localhost:3000', cookie: `gg_profile=${cookie}` } }), Pr.getCurrentProfile)
    expect((await call(String(gone.id), 'https://evil.example.invalid')).status).toBe(403)
    expect((await call('abc')).status).toBe(400)
    expect((await call('999999')).status).toBe(404)
    const ok = await call(String(gone.id))
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie')).not.toContain(`gg_profile=${gone.id};`)
    for (const p of await Pr.listProfiles(payload)) if (Number(p.id) !== stay.id) await R.removeProfile(payload, Number(p.id))
    expect((await call(String(stay.id))).status).toBe(409)
  })
})

describe('the migration', () => {
  type Db = { run(q: unknown): Promise<unknown>; all<T = Record<string, unknown>>(q: unknown): Promise<T[]> }
  const migrate = async (step: (args: never) => Promise<void>) => {
    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    await step({ db: session!.db, payload, req: {} } as never)
    await payload.db.commitTransaction(txId)
  }
  it('rolls back with every profile kept under a name of its own, and goes up again', async () => {
    await person('Twin keeper')
    const a = await person('Twin')
    await R.removeProfile(payload, a.id)
    const b = await person('Twin')
    const db = (payload.db as unknown as { drizzle: Db }).drizzle
    const names = async () => (await db.all<{ id: number; name: string }>(sql`SELECT id, name FROM profiles WHERE id IN (${a.id}, ${b.id}) ORDER BY id`)).map((p) => p.name)
    await migrate(down)
    expect(await names()).toEqual([`Twin (deleted ${a.id})`, 'Twin'])
    await migrate(up)
    expect(await names()).toEqual([`Twin (deleted ${a.id})`, 'Twin'])
    await expect(db.run(sql`INSERT INTO profiles (name) VALUES ('Twin')`)).rejects.toBeTruthy()
  })
})
