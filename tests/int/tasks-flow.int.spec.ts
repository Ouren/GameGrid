/**
 * Review-to-task, my tasks, milestone progress and the /runtime task routes
 * (docs/contracts/tasks-t1.md §2-3, decisions A, B, G, H).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { boot, mkAsset, mkFiles, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-flow-')
let payload: Payload
let model: typeof import('@/model')
let Q: typeof import('@/tasks/query')
let H: typeof import('@/tasks/http')
let A: typeof import('@/tasks/actions')
beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
  Q = await import('@/tasks/query')
  H = await import('@/tasks/http')
  A = await import('@/tasks/actions')
})
afterAll(async () => {
  await payload?.destroy?.()
})

let n = 0
type Doc = Record<string, unknown> & { id: number }
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const get = async (collection: string, id: number) => (await payload.findByID({ collection, id, depth: 0 } as never)) as unknown as Doc
const tasksFor = async (version: number) =>
  ((await payload.find({ collection: 'tasks', where: { version: { equals: version } }, sort: 'id', limit: 0, pagination: false, depth: 0 })).docs as unknown as Doc[])
const mkProfile = () => create('profiles', { name: `flow ${++n} ${Date.now()}` })

async function freshVersion() {
  const asset = await mkAsset(payload, `Hero${++n}`)
  const files = await mkFiles(payload, 1)
  const version = await mkVersion(payload, asset.id, [files[0].id])
  return { asset: asset as unknown as Doc, file: files[0] as unknown as Doc, version: version as unknown as Doc }
}

describe('review-to-task', () => {
  it('creates one linked task for a needs-changes review with createTask, one paragraph per note line', async () => {
    const { asset, version, file } = await freshVersion()
    const publisher = await mkProfile()
    const reviewer = await mkProfile()
    await create('publishes', { version: version.id, file: file.id, profile: publisher.id, publishedAt: new Date().toISOString(), checksumAtPublish: 'sha256:x' })
    const r = await model.setReviewStatus(payload, version.id, 'needs-changes', { note: 'Shoulders too wide\n\n  Fix the elbow  ', profileId: reviewer.id, createTask: true })
    expect(r.changed).toBe(true)
    expect(r.taskId).toBeTruthy()
    const [task] = await tasksFor(version.id)
    expect(task.id).toBe(r.taskId)
    const projectId = typeof asset.project === 'object' ? (asset.project as Doc).id : asset.project
    expect(task).toMatchObject({ title: `Changes: ${asset.name} v1`, asset: asset.id, version: version.id, project: projectId, assignees: [publisher.id], status: 'todo' })
    expect(task.description).toEqual({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Shoulders too wide' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Fix the elbow' }] },
      ],
    })
    const log = (await payload.find({ collection: 'task-events', where: { task: { equals: Number(task.ref ?? task.id) } }, depth: 0 } as never)).docs as unknown as Doc[]
    expect(log[0]).toMatchObject({ field: 'create', profile: reviewer.id })
  })

  it('creates nothing without createTask, and nothing on a no-op', async () => {
    const { version } = await freshVersion()
    await model.setReviewStatus(payload, version.id, 'needs-changes', { note: 'no task please' })
    expect(await tasksFor(version.id)).toHaveLength(0)
    const again = await model.setReviewStatus(payload, version.id, 'needs-changes', { note: 'no task please', createTask: true })
    expect(again).toEqual({ changed: false, status: 'needs-changes' })
    expect(await tasksFor(version.id)).toHaveLength(0)
  })

  it('has no assignee when the version was never published, and no description without a note', async () => {
    const { version } = await freshVersion()
    const r = await model.setReviewStatus(payload, version.id, 'needs-changes', { createTask: true })
    const task = await get('tasks', r.taskId as number)
    expect(task.assignees ?? []).toEqual([])
    expect(task.description ?? null).toBeNull()
  })

  it('returns the open linked tasks on approval and closes none', async () => {
    const { version } = await freshVersion()
    const r = await model.setReviewStatus(payload, version.id, 'needs-changes', { note: 'redo', createTask: true })
    const p = (await get('tasks', r.taskId as number)).project
    const done = await create('tasks', { project: p, title: 'already done', version: version.id, status: 'done' })
    const ok = await model.setReviewStatus(payload, version.id, 'approved')
    expect(ok.openLinkedTasks).toEqual([r.taskId])
    expect((await get('tasks', r.taskId as number)).status).toBe('todo')
    expect((await get('tasks', done.id)).status).toBe('done')
  })

  it('rolls the review back when the task cannot be created (same transaction)', async () => {
    const { version } = await freshVersion()
    const holder = payload as unknown as { create: typeof payload.create }
    const orig = holder.create.bind(payload)
    holder.create = ((args: { collection: string }) => {
      if (args.collection === 'tasks') throw new Error('task store unavailable')
      return orig(args as never)
    }) as typeof payload.create
    try {
      await expect(model.setReviewStatus(payload, version.id, 'needs-changes', { note: 'x', createTask: true })).rejects.toThrow('task store unavailable')
    } finally {
      holder.create = orig as typeof payload.create
    }
    expect((await get('versions', version.id)).reviewStatus).toBe('pending')
    expect(await model.reviewHistory(payload, version.id)).toEqual([])
    expect(await tasksFor(version.id)).toHaveLength(0)
  })
})

describe('my tasks and milestone progress', () => {
  it('buckets by calendar day: overdue before today, due soon today to today + 6, done left out', async () => {
    const me = await mkProfile()
    const p = await create('projects', { name: `mine-${++n}` })
    const today = '2026-03-01' // a month boundary on purpose: Feb 28 is yesterday
    const mk = (title: string, dueDate: string | null, status = 'todo') => create('tasks', { project: p.id, title, dueDate, status, assignees: [me.id] })
    await mk('yesterday', '2026-02-28')
    await mk('today', today)
    await mk('in six days', '2026-03-07')
    await mk('in seven days', '2026-03-08')
    await mk('done late', '2026-02-01', 'done')
    await mk('blocked, no date', null, 'blocked')
    await create('tasks', { project: p.id, title: 'not mine', dueDate: today })
    const b = await Q.myTasks(payload, me.id, today, p.id)
    const titles = (k: keyof typeof b) => b[k].tasks.map((t) => t.title)
    expect(titles('overdue')).toEqual(['yesterday'])
    expect(titles('dueSoon')).toEqual(['today', 'in six days'])
    expect(b.open.count).toBe(5)
    expect(titles('blocked')).toEqual(['blocked, no date'])
  })

  it("reports a milestone's progress and its overdue tasks", async () => {
    const p = await create('projects', { name: `ms-${++n}` })
    const m = await create('milestones', { project: p.id, title: 'Alpha', dueOn: '2026-05-01' })
    await create('tasks', { project: p.id, title: 'a', milestone: m.id, status: 'done' })
    await create('tasks', { project: p.id, title: 'b', milestone: m.id, dueDate: '2026-04-01' })
    await create('tasks', { project: p.id, title: 'c', milestone: m.id })
    const prog = await Q.milestoneProgress(payload, m.id, '2026-04-15')
    expect(prog).toMatchObject({ title: 'Alpha', dueOn: '2026-05-01', state: 'open', total: 3, done: 1 })
    expect(prog?.overdue.tasks.map((t) => t.title)).toEqual(['b'])
    expect(await Q.milestoneProgress(payload, 999999, '2026-04-15')).toBeNull()
  })
})

describe('the /runtime task routes', () => {
  const base = 'http://127.0.0.1:3000'
  const post = (path: string, body: unknown, origin: string | null = base) =>
    new Request(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body) })
  const getReq = (path: string) => new Request(`${base}${path}`)
  // Route replies are loose JSON; the assertions below say what each must hold.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = async (r: Response) => ({ status: r.status, json: (await r.json()) as Record<string, any> })

  it('validates query parameters and pages with a cursor', async () => {
    const p = await create('projects', { name: `q-${++n}` })
    for (let i = 0; i < 5; i++) await create('tasks', { project: p.id, title: `q${i}`, status: i % 2 ? 'done' : 'todo' })
    expect((await body(await H.handleQueryTasks(payload, getReq('/runtime/tasks/query')))).status).toBe(400)
    expect((await body(await H.handleQueryTasks(payload, getReq('/runtime/tasks/query?project=999999')))).status).toBe(404)
    expect((await body(await H.handleQueryTasks(payload, getReq(`/runtime/tasks/query?project=${p.id}&filter=nope`)))).status).toBe(400)
    expect((await body(await H.handleQueryTasks(payload, getReq(`/runtime/tasks/query?project=${p.id}&sort=owner`)))).status).toBe(400)
    expect((await body(await H.handleQueryTasks(payload, getReq(`/runtime/tasks/query?project=${p.id}&limit=201`)))).status).toBe(400)
    expect((await body(await H.handleQueryTasks(payload, getReq(`/runtime/tasks/query?project=${p.id}&cursor=zzz`)))).status).toBe(400)
    const filter = encodeURIComponent(JSON.stringify({ mode: 'all', clauses: [{ field: 'status', op: 'is', value: 'todo' }] }))
    const first = await body(await H.handleQueryTasks(payload, getReq(`/runtime/tasks/query?project=${p.id}&filter=${filter}&sort=title&limit=2&group=status`)))
    expect(first.status).toBe(200)
    expect(first.json.rows.map((r: { title: string }) => r.title)).toEqual(['q0', 'q2'])
    expect(first.json.groups).toEqual([{ key: 'todo', count: 3 }])
    const second = await body(await H.handleQueryTasks(payload, getReq(`/runtime/tasks/query?project=${p.id}&filter=${filter}&sort=title&limit=2&cursor=${first.json.nextCursor}`)))
    expect(second.json.rows.map((r: { title: string }) => r.title)).toEqual(['q4'])
    expect(second.json.nextCursor).toBeNull()
  })

  it('moves a task: same origin only, checks the body, keeps other assignees, 409 on a stale board', async () => {
    const p = await create('projects', { name: `mv-${++n}` })
    const [a, b, c] = [await mkProfile(), await mkProfile(), await mkProfile()]
    const other = await create('milestones', { project: (await create('projects', { name: `other-${++n}` })).id, title: 'Theirs' })
    const t = await create('tasks', { project: p.id, title: 'card', assignees: [a.id, b.id] })
    expect((await H.handleMoveTask(payload, String(t.id), post(`/runtime/tasks/${t.id}/move`, { field: 'status', value: 'done' }, null))).status).toBe(403)
    expect((await H.handleMoveTask(payload, String(t.id), post(`/runtime/tasks/${t.id}/move`, { field: 'owner', value: 'x' }))).status).toBe(400)
    expect((await H.handleMoveTask(payload, String(t.id), post(`/runtime/tasks/${t.id}/move`, { field: 'status', value: 'later' }))).status).toBe(400)
    expect((await H.handleMoveTask(payload, '999999', post('/runtime/tasks/999999/move', { field: 'status', value: 'done' }))).status).toBe(404)
    const moved = await body(await H.handleMoveTask(payload, String(t.id), post(`/runtime/tasks/${t.id}/move`, { field: 'assignee', from: a.id, value: c.id })))
    expect(moved.status).toBe(200)
    expect(moved.json.doc.assignees).toEqual([b.id, c.id])
    const toUnassigned = await body(await H.handleMoveTask(payload, String(t.id), post(`/runtime/tasks/${t.id}/move`, { field: 'assignee', from: b.id, value: null })))
    expect(toUnassigned.json.doc.assignees).toEqual([c.id])
    const bad = await body(await H.handleMoveTask(payload, String(t.id), post(`/runtime/tasks/${t.id}/move`, { field: 'milestone', value: other.id })))
    expect(bad.status).toBe(400)
    expect(bad.json.error).toMatch(/milestone must belong/)
    const stale = await body(await H.handleMoveTask(payload, String(t.id), post(`/runtime/tasks/${t.id}/move`, { field: 'priority', value: 'high', expectedUpdatedAt: '2000-01-01T00:00:00.000Z' })))
    expect(stale.status).toBe(409)
    expect(stale.json.current.id).toBe(t.id)
    const fresh = await get('tasks', t.id)
    const ok = await body(await H.handleMoveTask(payload, String(t.id), post(`/runtime/tasks/${t.id}/move`, { field: 'priority', value: 'high', expectedUpdatedAt: fresh.updatedAt })))
    expect(ok.json.doc.priority).toBe('high')
  })

  it('parses move bodies strictly', () => {
    expect(() => A.parseMove(null)).toThrow(A.MoveError)
    expect(() => A.parseMove({ field: 'assignee', value: 'bob' })).toThrow(/id or null/)
    expect(() => A.parseMove({ field: 'assignee', value: 3, from: 'x' })).toThrow(/from/)
    expect(A.parseMove({ field: 'milestone', value: null })).toEqual({ field: 'milestone', value: null })
    expect(A.parseMove({ field: 'assignee', value: '7', from: 2 })).toEqual({ field: 'assignee', value: 7, from: 2 })
  })

  it('serves my tasks and milestone progress, with 404 for an unknown milestone', async () => {
    expect((await H.handleMyTasks(payload, getReq('/runtime/tasks/mine'))).status).toBe(200)
    expect((await H.handleMyTasks(payload, getReq('/runtime/tasks/mine?project=abc'))).status).toBe(400)
    expect((await H.handleMilestoneProgress(payload, '999999')).status).toBe(404)
    expect((await H.handleMilestoneProgress(payload, 'x')).status).toBe(404)
  })
})

describe('task settings', () => {
  it('defaults review-to-task on and keeps other settings when saving', async () => {
    const p = await create('projects', { name: `set-${++n}`, settings: { naming: { keep: true }, audits: { afterScan: ['x'] } } })
    expect(A.taskSettings(p as { settings?: unknown })).toEqual({ reviewToTask: true })
    expect(await A.setTaskSettings(payload, p.id, { reviewToTask: false })).toEqual({ reviewToTask: false })
    const after = await get('projects', p.id)
    expect(after.settings).toEqual({ naming: { keep: true }, audits: { afterScan: ['x'] }, tasks: { reviewToTask: false } })
  })
})
