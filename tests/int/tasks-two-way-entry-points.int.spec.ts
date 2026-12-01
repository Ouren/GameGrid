/**
 * Moving a linked task to another project unlinks it, through every way in: the local API, REST (one
 * task, and many at once, which is also what the screens call). Its link belongs to the old project's
 * connection. Deleting a linked task removes its link with it (docs/integrations/github-two-way-sync.md
 * revision 7). No network.
 */
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { apiSend } from '@/components/app/taskApi'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-two-way-entry-')
let payload: Payload
let rest: typeof import('@/app/(payload)/api/[...slug]/route')
beforeAll(async () => {
  payload = await boot()
  rest = await import('@/app/(payload)/api/[...slug]/route')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0 } as never)) as unknown as Doc
const find = async (collection: string, where: Record<string, unknown> = {}) =>
  (await payload.find({ collection, where, limit: 0, pagination: false, depth: 0, sort: 'id' } as never)).docs as unknown as Doc[]
let n = 0

async function linked() {
  const k = ++n
  const project = await create('projects', { name: `entry-${k}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'a', repos: [{ fullName: 'fake-org/entry', repoId: 1 }] })
  const item = await create('remote-items', { connection: conn.id, remoteId: `I_entry_${k}`, repo: 'fake-org/entry', number: k, kind: 'issue', state: 'open', title: 't', bodyMarkdown: 'b' })
  const task = await create('tasks', { project: project.id, title: `task ${k}` })
  const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
  return { project, conn, item, task, link }
}

const ORIGIN = 'http://127.0.0.1:3000'
const HEADERS = { 'content-type': 'application/json', origin: ORIGIN, host: '127.0.0.1:3000' }
async function callRest(method: 'PATCH' | 'DELETE', path: string, body?: unknown) {
  const url = new URL(path, ORIGIN)
  const slug = url.pathname.replace(/^\/api\//, '').split('/')
  return rest[method](new Request(url, { method, headers: HEADERS, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve({ slug }) })
}
/** The screens' own helper, with its requests answered by the app's REST routes. */
function screensUseRest() {
  vi.stubGlobal('fetch', (path: string, init: { method: 'PATCH' | 'DELETE'; body?: string }) => callRest(init.method, path, init.body === undefined ? undefined : JSON.parse(init.body)))
}

describe('moving a linked task to another project', () => {
  const elsewhere = () => create('projects', { name: `entry-to-${++n}-${Date.now()}` })

  it('unlinks the task as the screens do it: the link goes, the old issue and the task itself stay', async () => {
    const t = await linked()
    const to = await elsewhere()
    screensUseRest()
    expect(await apiSend(`/api/tasks/${t.task.id}`, 'PATCH', { project: to.id }, 'Could not save the task.')).toMatchObject({ ok: true })
    expect(await find('task-links', { task: { equals: t.task.id } })).toHaveLength(0)
    expect(await find('remote-items', { id: { equals: t.item.id } })).toHaveLength(1)
    expect((await find('tasks', { id: { equals: t.task.id } }))[0]).toMatchObject({ project: to.id, title: expect.stringMatching(/^task /) })
    // The change log goes by the task's lasting number, not its row id.
    const events = await find('task-events', { and: [{ task: { equals: t.task.ref } }, { field: { equals: 'unlink' } }] })
    expect(events).toHaveLength(1)
    expect(events[0].from).toMatchObject({ repo: 'fake-org/entry', number: t.item.number })
  })

  it('through the local API too', async () => {
    const t = await linked()
    const to = await elsewhere()
    await payload.update({ collection: 'tasks', id: t.task.id, data: { project: to.id } })
    expect(await find('task-links', { task: { equals: t.task.id } })).toHaveLength(0)
  })

  it('a move that fails for another reason keeps the link', async () => {
    const t = await linked()
    await expect(payload.update({ collection: 'tasks', id: t.task.id, data: { project: 999_999 } })).rejects.toBeDefined()
    expect(await find('task-links', { id: { equals: t.link.id } })).toHaveLength(1)
  })

  it('moving many at once unlinks each', async () => {
    const a = await linked()
    const b = await linked()
    const to = await elsewhere()
    const response = await callRest('PATCH', `/api/tasks?where[id][in]=${a.task.id},${b.task.id}`, { project: to.id })
    const body = (await response.json()) as { errors: unknown[] }
    expect(body.errors).toEqual([])
    expect(await find('task-links', { id: { in: [a.link.id, b.link.id] } })).toHaveLength(0)
  })

  it('a save that does not move it keeps the link', async () => {
    const t = await linked()
    await payload.update({ collection: 'tasks', id: t.task.id, data: { priority: 'high', project: t.project.id } })
    expect(await find('task-links', { id: { equals: t.link.id } })).toHaveLength(1)
  })
})

describe('deleting a linked task', () => {
  it('through REST: the task and its link go, the issue in the mirror stays', async () => {
    const t = await linked()
    const response = await callRest('DELETE', `/api/tasks/${t.task.id}`)
    expect(response.status).toBe(200)
    expect(await find('tasks', { id: { equals: t.task.id } })).toHaveLength(0)
    expect(await find('task-links', { id: { equals: t.link.id } })).toHaveLength(0)
    expect(await find('remote-items', { id: { equals: t.item.id } })).toHaveLength(1)
  })
})
