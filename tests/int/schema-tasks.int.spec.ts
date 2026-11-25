/**
 * The task-tracking data layer (docs/contracts/tasks-t1.md §1 and the lead's decisions): fields,
 * names unique in any case, the append-only change log, what deleting does, and the one exception
 * to "only the author may change a note".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { boot, mkAsset, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-schema-')
let payload: Payload
beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

let n = 0
type Doc = Record<string, unknown> & { id: number }
const create = async (collection: string, data: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  (await payload.create({ collection, data, depth: 0, ...over } as never)) as unknown as Doc
const get = async (collection: string, id: number) => (await payload.findByID({ collection, id, depth: 0 } as never)) as unknown as Doc
const update = async (collection: string, id: number, data: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  (await payload.update({ collection, id, data, depth: 0, ...over } as never)) as unknown as Doc
const remove = (collection: string, id: number) => payload.delete({ collection, id } as never)
const mkProject = () => create('projects', { name: `tp-${++n}-${Date.now()}` })
const mkProfile = (name: string) => create('profiles', { name })
const mkTask = async (data: Record<string, unknown> = {}) => create('tasks', { project: (await mkProject()).id, title: `t${++n}`, ...data })
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

describe('task fields', () => {
  it('stores every new field, with defaults', async () => {
    const task = await mkTask()
    expect(task).toMatchObject({ status: 'todo', priority: 'none' })
    const project = Number(task.project)
    const who = await mkProfile(`f-${++n}`)
    const label = await create('task-labels', { project, name: 'art' })
    const milestone = await create('milestones', { project, title: 'm1', dueOn: '2026-02-28' })
    const saved = await update('tasks', task.id, { assignees: [who.id], labels: [label.id], milestone: milestone.id, priority: 'high', dueDate: '2026-03-01', description: doc('hello there') })
    expect(saved).toMatchObject({ assignees: [who.id], labels: [label.id], milestone: milestone.id, priority: 'high', dueDate: '2026-03-01', files: [] })
    expect(String(saved.descriptionText)).toContain('hello there')
    expect(label.color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(milestone.state).toBe('open')
  })

  it('does not let a request write owner or the derived search text', async () => {
    const project = await mkProject()
    const task = await create('tasks', { project: project.id, title: 'x', owner: 'Mallory', descriptionText: 'planted' }, { overrideAccess: false })
    expect(task.owner ?? null).toBeNull()
    expect(String(task.descriptionText ?? '')).not.toContain('planted')
    // An owner written before this change is kept.
    const old = await create('tasks', { project: project.id, title: 'y', owner: 'Sam' })
    await update('tasks', old.id, { owner: 'Mallory', status: 'done' }, { overrideAccess: false })
    expect((await get('tasks', old.id)).owner).toBe('Sam')
  })

  it('caps assignees', async () => {
    const task = await mkTask()
    const ids: number[] = []
    for (let i = 0; i < 21; i++) ids.push((await mkProfile(`cap-${++n}`)).id)
    await expect(update('tasks', task.id, { assignees: ids })).rejects.toThrow()
    expect((await update('tasks', task.id, { assignees: ids.slice(0, 20) })).assignees).toHaveLength(20)
  })
})

describe('milestone titles and label names', () => {
  for (const [collection, field, key] of [['milestones', 'title', 'titleKey'], ['task-labels', 'name', 'nameKey']] as const) {
    it(`${collection}: unique per project in any case, Unicode included, free in another project`, async () => {
      const [a, b] = [await mkProject(), await mkProject()]
      const first = await create(collection, { project: a.id, [field]: '  Éclair Sprint ', [key]: 'planted' })
      expect(first[field]).toBe('Éclair Sprint')
      expect((await get(collection, first.id))[key]).toBe('éclair sprint')
      for (const same of ['éclair sprint', 'ÉCLAIR SPRINT', 'Éclair Sprint', ' éclair sprint']) {
        await expect(create(collection, { project: a.id, [field]: same }), same).rejects.toThrow()
      }
      await expect(create(collection, { project: b.id, [field]: 'éclair sprint' })).resolves.toBeTruthy()
      // A request cannot sidestep the rule by sending its own key.
      const other = await create(collection, { project: a.id, [field]: 'other' })
      await expect(update(collection, other.id, { [field]: 'ÉCLAIR sprint', [key]: 'unique-i-promise' })).rejects.toThrow()
    })
  }

  it('is held by the database too', async () => {
    const project = await mkProject()
    await create('task-labels', { project: project.id, name: 'one' })
    const client = (payload.db as unknown as { client: { execute(q: string): Promise<unknown> } }).client
    await expect(client.execute(`INSERT INTO task_labels (project_id, name, name_key) VALUES (${project.id}, 'ONE', 'one')`)).rejects.toThrow(/UNIQUE/i)
  })

  it('refuses days that do not exist and colours that are not colours', async () => {
    const project = await mkProject()
    for (const dueOn of ['2026-02-30', '2026-13-01', '01/02/2026', '2026-02-01T00:00:00Z']) {
      await expect(create('milestones', { project: project.id, title: `d${++n}`, dueOn }), dueOn).rejects.toThrow()
      await expect(mkTask({ dueDate: dueOn }), dueOn).rejects.toThrow()
    }
    await expect(create('task-labels', { project: project.id, name: 'c', color: 'red' })).rejects.toThrow()
  })
})

describe('deleting what a task points at', () => {
  it('leaves the task, without its milestone, label, assignee or file', async () => {
    const task = await mkTask()
    const project = Number(task.project)
    const who = await mkProfile(`gone-${++n}`)
    const label = await create('task-labels', { project, name: 'temp' })
    const milestone = await create('milestones', { project, title: 'temp' })
    await update('tasks', task.id, { assignees: [who.id], labels: [label.id], milestone: milestone.id })
    await remove('milestones', milestone.id)
    await remove('task-labels', label.id)
    await remove('profiles', who.id)
    const after = await get('tasks', task.id)
    expect(after.milestone ?? null).toBeNull()
    expect(after).toMatchObject({ labels: [], assignees: [] })
  })
})

describe('the change log', () => {
  it('cannot be rewritten or removed, even by the server, nor written over REST', async () => {
    const row = await create('task-events', { task: 12345, taskTitle: 'gone', at: new Date().toISOString(), field: 'status', from: 'todo', to: 'done' })
    await expect(update('task-events', row.id, { to: 'blocked' })).rejects.toThrow()
    await expect(remove('task-events', row.id)).rejects.toThrow()
    await expect(create('task-events', { task: 1, at: 'x', field: 'status' }, { overrideAccess: false })).rejects.toThrow()
    expect((await get('task-events', row.id)).to).toBe('done')
  })

  it('outlives its task', async () => {
    const task = await mkTask({ title: 'short-lived' })
    await remove('tasks', task.id)
    const left = (await payload.find({ collection: 'task-events', where: { task: { equals: task.ref } }, limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[]
    expect(left.map((e) => e.field)).toContain('delete')
    expect(left.every((e) => e.taskTitle === 'short-lived')).toBe(true)
  })
})

describe('a task ref', () => {
  const logOf = async (ref: number) =>
    (await payload.find({ collection: 'task-events' as never, where: { task: { equals: ref } } as never, sort: 'id', limit: 0, pagination: false, depth: 0 })).docs as unknown as Doc[]

  it('is new even when the newest task was deleted and its row id comes back', async () => {
    const doomed = await mkTask({ title: 'doomed' })
    await update('tasks', doomed.id, { status: 'blocked' })
    await remove('tasks', doomed.id)
    const next = await mkTask({ title: 'next' })
    expect(Number(next.ref)).toBeGreaterThan(Number(doomed.ref))
    expect((await logOf(Number(next.ref))).map((e) => e.taskTitle)).toEqual(['next'])
    expect((await logOf(Number(doomed.ref))).every((e) => e.taskTitle === 'doomed')).toBe(true)
  })

  it('cannot be chosen or changed by a request or by server code', async () => {
    const project = await mkProject()
    const a = await create('tasks', { project: project.id, title: 'a', ref: 999_999 })
    const b = await create('tasks', { project: project.id, title: 'b', ref: Number(a.ref) }, { overrideAccess: false })
    expect(Number(b.ref)).toBe(Number(a.ref) + 1)
    await update('tasks', a.id, { ref: 424242, status: 'done' })
    await update('tasks', a.id, { ref: 424242 }, { overrideAccess: false })
    expect((await get('tasks', a.id)).ref).toBe(a.ref)
  })

  it('is distinct for tasks created at once', async () => {
    const project = await mkProject()
    const made = await Promise.all(Array.from({ length: 20 }, (_, i) => create('tasks', { project: project.id, title: `burst ${i}` })))
    const refs = made.map((t) => Number(t.ref)).sort((x, y) => x - y)
    expect(new Set(refs).size).toBe(20)
    expect(refs[19] - refs[0], 'no gaps either').toBe(19)
  }, 60_000)

  it('is given back by a create that fails', async () => {
    const before = Number((await mkTask()).ref)
    await expect(mkTask({ dueDate: '2026-02-30' })).rejects.toThrow()
    expect(Number((await mkTask()).ref)).toBe(before + 1)
  })
})

describe('deleting a project', () => {
  it('is refused while it has tasks, milestones or labels, and names them', async () => {
    const project = await mkProject()
    const task = await create('tasks', { project: project.id, title: 'a' })
    const milestone = await create('milestones', { project: project.id, title: 'm' })
    const label = await create('task-labels', { project: project.id, name: 'l' })
    await expect(remove('projects', project.id)).rejects.toThrow(/1 task, 1 milestone, 1 label/)
    await remove('tasks', task.id)
    await expect(remove('projects', project.id)).rejects.toThrow(/1 milestone, 1 label/)
    await remove('milestones', milestone.id)
    await remove('task-labels', label.id)
    await expect(remove('projects', project.id)).resolves.toBeTruthy()
  })
})

describe('comments on a task', () => {
  const note = (taskId: number, profile: number) => create('notes', { body: doc('said'), target: { relationTo: 'tasks', value: taskId }, profile })
  const cookieFor = async (profile: number): Promise<string> => (await import('@/profiles')).profileCookie(profile).split(';')[0]

  it("tombstones every comment when the task is deleted, another person's included", async () => {
    const [me, them] = [await mkProfile(`me-${++n}`), await mkProfile(`them-${++n}`)]
    const task = await mkTask()
    const top = await note(task.id, them.id)
    const reply = await create('notes', { body: doc('answered'), parent: top.id, profile: me.id })
    const headers = new Headers({ cookie: await cookieFor(me.id) })
    await payload.delete({ collection: 'tasks', id: task.id, req: { headers } } as never)
    for (const id of [top.id, reply.id]) {
      const after = await get('notes', id)
      expect(after.deleted, `note ${id}`).toBe(true)
      expect(JSON.stringify(after.body)).not.toMatch(/said|answered/)
    }
  })

  it('lets only the server-set context through, and only for a tombstone', async () => {
    const [me, them] = [await mkProfile(`a-${++n}`), await mkProfile(`b-${++n}`)]
    const theirs = await note((await mkTask()).id, them.id)
    const headers = new Headers({ cookie: await cookieFor(me.id) })
    const attempt = (data: Record<string, unknown>, context: Record<string, unknown>) =>
      payload.update({ collection: 'notes', id: theirs.id, data, req: { headers }, context } as never)
    await expect(attempt({ deleted: true }, {})).rejects.toThrow(/Only the author/)
    await expect(attempt({ deleted: true }, { ggTaskDelete: 'true' })).rejects.toThrow(/Only the author/)
    await expect(attempt({ body: doc('rewritten') }, { ggTaskDelete: true })).rejects.toThrow(/Only the author/)
    await expect(attempt({ deleted: false, body: doc('rewritten') }, { ggTaskDelete: true })).rejects.toThrow(/Only the author/)
    await expect(attempt({ deleted: true }, { ggTaskDelete: true })).resolves.toBeTruthy()
  })

  it('cannot be triggered by a REST request, whatever its body, query or headers say', async () => {
    const { PATCH } = await import('@/app/(payload)/api/[...slug]/route')
    const [me, them] = [await mkProfile(`c-${++n}`), await mkProfile(`d-${++n}`)]
    const theirs = await note((await mkTask()).id, them.id)
    const cookie = await cookieFor(me.id)
    const attempts: [string, Record<string, unknown>, Record<string, string>][] = [
      ['', { deleted: true }, {}],
      ['', { deleted: true, context: { ggTaskDelete: true }, ggTaskDelete: true, req: { context: { ggTaskDelete: true } } }, {}],
      ['?context[ggTaskDelete]=true&ggTaskDelete=true', { deleted: true }, {}],
      ['', { deleted: true }, { ggtaskdelete: 'true', context: '{"ggTaskDelete":true}', 'x-payload-context': '{"ggTaskDelete":true}' }],
    ]
    for (const [query, body, extra] of attempts) {
      const res = await PATCH(
        new Request(`http://127.0.0.1:3000/api/notes/${theirs.id}${query}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie, origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000', ...extra },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ slug: ['notes', String(theirs.id)] }) },
      )
      const text = JSON.stringify(await res.json())
      expect(res.status, `${query} ${JSON.stringify(body)} ${JSON.stringify(extra)} ${text}`).toBeGreaterThanOrEqual(400)
      expect(text).toMatch(/Only the author/)
    }
    expect((await get('notes', theirs.id)).deleted ?? false).toBe(false)
  })

  it('can be about an asset as before, and a thread still needs a target', async () => {
    const asset = await mkAsset(payload, `noted-${++n}`)
    await expect(create('notes', { body: doc('a'), target: { relationTo: 'assets', value: asset.id } })).resolves.toBeTruthy()
    await expect(create('notes', { body: doc('a') })).rejects.toThrow(/an asset, a version or a task/)
  })
})
