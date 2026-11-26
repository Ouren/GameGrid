/**
 * Task Tracking's rules (docs/contracts/tasks-t1.md §2 and the lead decisions): validation, limits,
 * labels and milestones, the change log, and deleting a task with someone else's comment.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-rules-')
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
const update = async (collection: string, id: number, data: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  (await payload.update({ collection, id, data, depth: 0, ...over } as never)) as unknown as Doc
const mkProject = () => create('projects', { name: `rp-${++n}-${Date.now()}` })
const mkProfile = (name = `person ${++n}`) => create('profiles', { name })
const mkLabel = (project: number, name = `label ${++n}`) => create('task-labels', { project, name, color: '#3366CC' })
const mkMilestone = (project: number, title = `m ${++n}`) => create('milestones', { project, title })
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
/** Payload wraps hook errors: the message a user sees is in data.errors. */
const refused = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(
    () => null,
    (err: unknown) => err as { message?: string; data?: { errors?: { message?: string }[] } },
  )
  expect(e, `expected a refusal matching ${re}`).toBeTruthy()
  const said = [e?.message, ...(e?.data?.errors ?? []).map((x) => x.message)].join(" | ")
  expect(said).toMatch(re)
}
/** The log of a task, by its lasting ref. */
const events = async (t: Doc | number) => {
  const task = typeof t === 'number' ? t : Number(t.ref ?? t.id)
  return logRows(task)
}
const logRows = async (task: number) =>
  ((await payload.find({ collection: 'task-events', where: { task: { equals: task } }, sort: 'id', limit: 0, pagination: false, depth: 0 } as never)).docs as unknown as Doc[])

describe('validateTask', () => {
  it('trims the title, refuses empty, over-long and control-character titles', async () => {
    const p = await mkProject()
    const t = await create('tasks', { project: p.id, title: '  Fix the rig  ' })
    expect(t.title).toBe('Fix the rig')
    await refused(create('tasks', { project: p.id, title: '   ' }), /title is required/)
    await refused(create('tasks', { project: p.id, title: 'x'.repeat(257) }), /at most 256/)
    await refused(create('tasks', { project: p.id, title: 'bad\u0007bell' }), /not allowed/)
    await refused(create('tasks', { project: p.id, title: 'sneaky \u202e txt' }), /not allowed/)
  })

  it('checks the title only when it changes (an old long title never blocks a status change)', async () => {
    const p = await mkProject()
    const t = await create('tasks', { project: p.id, title: 'ok' })
    await payload.db.updateOne({ collection: 'tasks', id: t.id, data: { title: 'y'.repeat(300) } } as never)
    await expect(update('tasks', t.id, { status: 'done' })).resolves.toMatchObject({ status: 'done' })
  })

  it('accepts only real YYYY-MM-DD days for dueDate, and clears it with null or empty', async () => {
    const p = await mkProject()
    const t = await create('tasks', { project: p.id, title: 'due', dueDate: '2026-02-28' })
    expect(t.dueDate).toBe('2026-02-28')
    for (const bad of ['2026-02-30', '2026-2-3', '2026-02-28T00:00:00Z', 'tomorrow']) {
      await expect(update('tasks', t.id, { dueDate: bad })).rejects.toThrow()
    }
    expect((await update('tasks', t.id, { dueDate: '' })).dueDate ?? null).toBeNull()
  })

  it('validates the description with the note allowlist and derives descriptionText', async () => {
    const p = await mkProject()
    const t = await create('tasks', { project: p.id, title: 'desc', description: doc('Shoulders are too wide') })
    expect(t.descriptionText).toBe('Shoulders are too wide')
    await expect(update('tasks', t.id, { description: { type: 'doc', content: [{ type: 'script', text: 'x' }] } })).rejects.toThrow()
    const js = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }] }
    await expect(update('tasks', t.id, { description: js })).rejects.toThrow()
    let deep: Record<string, unknown> = { type: 'paragraph', content: [{ type: 'text', text: 'deep' }] }
    for (let i = 0; i < 30; i++) deep = { type: 'blockquote', content: [deep] }
    await expect(update('tasks', t.id, { description: { type: 'doc', content: [deep] } })).rejects.toThrow()
    // A caller can never set the derived text itself.
    const after = await update('tasks', t.id, { descriptionText: 'forged', status: 'blocked' })
    expect(after.descriptionText).toBe('Shoulders are too wide')
    expect((await update('tasks', t.id, { description: null })).descriptionText).toBe('')
  })

  it('refuses labels and milestones from another project, and checks assignees exist', async () => {
    const [a, b] = [await mkProject(), await mkProject()]
    const la = await mkLabel(a.id)
    const lb = await mkLabel(b.id)
    const mb = await mkMilestone(b.id)
    await refused(create('tasks', { project: a.id, title: 'x', labels: [la.id, lb.id] }), /belong to the task's project/)
    await refused(create('tasks', { project: a.id, title: 'x', milestone: mb.id }), /belong to the task's project/)
    await expect(create('tasks', { project: a.id, title: 'x', assignees: [999999] })).rejects.toThrow()
    const someone = await mkProfile()
    const ok = await create('tasks', { project: a.id, title: 'x', labels: [la.id, la.id], assignees: [someone.id] })
    expect(ok.labels).toEqual([la.id])
  })

  it('refuses a project change that leaves the old labels or milestone, unless the same change replaces them', async () => {
    const [a, b] = [await mkProject(), await mkProject()]
    const la = await mkLabel(a.id)
    const ma = await mkMilestone(a.id)
    const t = await create('tasks', { project: a.id, title: 'move me', labels: [la.id], milestone: ma.id })
    await refused(update('tasks', t.id, { project: b.id }), /old project/)
    const moved = await update('tasks', t.id, { project: b.id, labels: [], milestone: null })
    expect(moved.project).toBe(b.id)
  })

  it('enforces the limits: 20 assignees, 30 labels, 200 files', async () => {
    const p = await mkProject()
    const people: number[] = []
    for (let i = 0; i < 21; i++) people.push((await mkProfile()).id)
    await refused(create('tasks', { project: p.id, title: 'crowd', assignees: people }), /at most 20/)
    const labels: number[] = []
    for (let i = 0; i < 31; i++) labels.push((await mkLabel(p.id)).id)
    await refused(create('tasks', { project: p.id, title: 'tags', labels }), /at most 30/)
    await refused(create('tasks', { project: p.id, title: 'files', files: Array.from({ length: 201 }, (_, i) => i + 1) }), /at most 200/)
  })
})

describe('labels and milestones', () => {
  it('makes label names unique per project in any case, lower-cases the colour, keeps the default colour', async () => {
    const p = await mkProject()
    const l = await mkLabel(p.id, 'Art')
    expect(l.color).toBe('#3366cc')
    await refused(mkLabel(p.id, '  art '), /already has a label/)
    await refused(create('task-labels', { project: p.id, name: 'Rig', color: 'red' }), /#3366cc/)
    expect((await create('task-labels', { project: p.id, name: 'Plain' })).color).toBe('#868e96')
    await expect(mkLabel((await mkProject()).id, 'ART')).resolves.toBeTruthy()
  })

  it('makes milestone titles unique per project in any case, and checks dueOn and state', async () => {
    const p = await mkProject()
    await mkMilestone(p.id, 'Alpha')
    await refused(mkMilestone(p.id, 'ALPHA'), /already has a milestone/)
    await expect(create('milestones', { project: p.id, title: 'Beta', dueOn: '2026-13-01' })).rejects.toThrow()
    await expect(create('milestones', { project: p.id, title: 'Beta', state: 'paused' })).rejects.toThrow()
    expect((await create('milestones', { project: p.id, title: 'Beta', dueOn: '2027-01-31' })).dueOn).toBe('2027-01-31')
  })
})

describe('the change log', () => {
  it('writes a create row, one row per changed field, nothing on a no-op, and hides description content', async () => {
    const p = await mkProject()
    const who = await mkProfile()
    const t = await create('tasks', { project: p.id, title: 'log me' })
    expect((await events(t)).map((e) => e.field)).toEqual(['create'])
    await update('tasks', t.id, { status: 'in-progress', priority: 'high', assignees: [who.id] }, { context: { ggProfileId: who.id } })
    const rows = await events(t)
    expect(rows.slice(1).map((e) => [e.field, e.from, e.to])).toEqual([
      ['status', 'todo', 'in-progress'],
      ['priority', 'none', 'high'],
      ['assignees', [], [who.id]],
    ])
    expect(rows[1].profile).toBe(who.id)
    expect(rows[1].taskTitle).toBe('log me')
    await update('tasks', t.id, { status: 'in-progress', title: 'log me' })
    expect(await events(t)).toHaveLength(rows.length)
    await update('tasks', t.id, { description: doc('secret plans') })
    const last = (await events(t)).at(-1) as Doc
    expect([last.field, last.from, last.to]).toEqual(['description', null, null])
    expect(JSON.stringify(await events(t))).not.toContain('secret plans')
  })

  it('keeps the log after the task is deleted, with a delete row and the title', async () => {
    const p = await mkProject()
    const t = await create('tasks', { project: p.id, title: 'short-lived' })
    await payload.delete({ collection: 'tasks', id: t.id } as never)
    const rows = await events(t)
    expect(rows.map((e) => e.field)).toEqual(['create', 'delete'])
    expect(rows[1].taskTitle).toBe('short-lived')
  })

  it("tombstones the task's comments and replies on delete, someone else's included", async () => {
    const p = await mkProject()
    const [me, them] = [await mkProfile(), await mkProfile()]
    const t = await create('tasks', { project: p.id, title: 'discussed' })
    const theirs = await create('notes', { body: doc('their comment'), target: { relationTo: 'tasks', value: t.id }, profile: them.id })
    const reply = await create('notes', { body: doc('my reply'), parent: theirs.id, profile: me.id })
    const { profileCookie } = await import('@/profiles')
    const headers = new Headers({ cookie: profileCookie(me.id).split(';')[0] })
    await payload.delete({ collection: 'tasks', id: t.id, req: { headers } } as never)
    for (const id of [theirs.id, reply.id]) {
      const note = (await payload.findByID({ collection: 'notes', id, depth: 0 } as never)) as unknown as Doc
      expect(note.deleted).toBe(true)
    }
    expect((await events(t)).map((e) => e.field)).toEqual(['create', 'delete'])
  })

  it("never gives a new task a deleted task's log (refs are never reused)", async () => {
    const p = await mkProject()
    const gone = await create('tasks', { project: p.id, title: 'gone' })
    await payload.delete({ collection: 'tasks', id: gone.id } as never)
    const fresh = await create('tasks', { project: p.id, title: 'fresh' })
    expect(fresh.ref).not.toBe(gone.ref)
    expect((await events(fresh)).map((e) => e.taskTitle)).toEqual(['fresh'])
  })
})
