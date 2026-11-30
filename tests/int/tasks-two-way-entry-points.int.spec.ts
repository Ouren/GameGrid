/**
 * A task whose change may be on its way to GitHub is neither deleted nor moved, through any way in:
 * the local API, REST (one task, and many at once, which is also what the screens call), and
 * GraphQL. Moving a task to another project discards its unsent changes
 * (docs/integrations/github-two-way-sync.md §2.3, §2.7). No network.
 */
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { apiSend } from '@/components/app/taskApi'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-two-way-entry-')
let payload: Payload
let rest: typeof import('@/app/(payload)/api/[...slug]/route')
let graphql: typeof import('@/app/(payload)/api/graphql/route')
beforeAll(async () => {
  payload = await boot()
  rest = await import('@/app/(payload)/api/[...slug]/route')
  graphql = await import('@/app/(payload)/api/graphql/route')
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

/** A linked task with one change in `state` and one still waiting. */
async function linked(state: string) {
  const k = ++n
  const project = await create('projects', { name: `entry-${k}-${Date.now()}` })
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'a', repos: [{ fullName: 'fake-org/entry', repoId: 1 }] })
  const item = await create('remote-items', { connection: conn.id, remoteId: `I_entry_${k}`, repo: 'fake-org/entry', number: k, kind: 'issue', state: 'open', title: 't', bodyMarkdown: 'b' })
  const task = await create('tasks', { project: project.id, title: `task ${k}` })
  const link = await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
  const row = (s: string, target: string) => create('task-outbox', { connection: conn.id, task: task.id, link: link.id, target, op: 'issue.setTitle', args: { repoId: 1 }, key: `entry-key-${k}-${target}`, state: s })
  const rows = [await row(state, 'title'), await row('waiting', 'body')]
  const states = async () => (await find('task-outbox', { id: { in: rows.map((r) => r.id) } })).map((r) => r.state)
  /** The task is still there, as it was, with its link and both changes untouched. */
  const untouched = async () => {
    expect((await find('tasks', { id: { equals: task.id } }))[0]).toMatchObject({ title: `task ${k}`, project: project.id })
    expect(await find('task-links', { id: { equals: link.id } })).toHaveLength(1)
    expect(await states()).toEqual([state, 'waiting'])
  }
  return { project, conn, item, task, link, states, untouched }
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

const CLEAR = /being sent to GitHub, or may have reached it\. Resolve it/

describe.each(['sending', 'unknown'])('with a change %s, deleting the task is refused', (state) => {
  it('through the local API', async () => {
    const t = await linked(state)
    await expect(payload.delete({ collection: 'tasks', id: t.task.id })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(CLEAR) })
    await t.untouched()
  })

  it('through REST', async () => {
    const t = await linked(state)
    const response = await callRest('DELETE', `/api/tasks/${t.task.id}`)
    expect(response.status).toBe(409)
    expect(((await response.json()) as { errors: { message: string }[] }).errors[0].message).toMatch(CLEAR)
    await t.untouched()
  })

  it('as the task page and the task list do it, which are given the reason', async () => {
    const t = await linked(state)
    screensUseRest()
    const result = await apiSend(`/api/tasks/${t.task.id}`, 'DELETE', undefined, 'Could not delete the task.')
    expect(result).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(CLEAR) })
    await t.untouched()
  })

  it('in a REST delete of many: that task stays and is named, the others go', async () => {
    const busy = await linked(state)
    const free = await linked('waiting')
    const response = await callRest('DELETE', `/api/tasks?where[id][in]=${busy.task.id},${free.task.id}`)
    const body = (await response.json()) as { docs: Doc[]; errors: { id: number; message: string }[] }
    expect(body.docs.map((d) => d.id)).toEqual([free.task.id])
    expect(body.errors).toEqual([expect.objectContaining({ id: busy.task.id, message: expect.stringMatching(CLEAR) })])
    await busy.untouched()
    expect(await find('tasks', { id: { equals: free.task.id } })).toHaveLength(0)
    expect(await free.states()).toEqual(['discarded', 'discarded'])
  })

  // The GraphQL schema cannot be built (a select has options named "true" and "false"), so no
  // GraphQL request does anything. If that is ever mended, expect the clear message here too.
  it('and GraphQL, which answers nothing at all, deletes nothing', async () => {
    const t = await linked(state)
    const send = async () => {
      const response = await graphql.POST(new Request(`${ORIGIN}/api/graphql`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ query: `mutation { deleteTask(id: ${t.task.id}) { id } }` }) }))
      return (await response.json()) as { data?: unknown }
    }
    await expect(send()).rejects.toThrow(/Enum values cannot be named/)
    await t.untouched()
  })
})

describe('moving a linked task to another project', () => {
  const elsewhere = () => create('projects', { name: `entry-to-${++n}-${Date.now()}` })

  it.each(['sending', 'unknown'])('is refused while a change is %s: the local API and the REST the screens use', async (state) => {
    const t = await linked(state)
    const to = await elsewhere()
    await expect(payload.update({ collection: 'tasks', id: t.task.id, data: { project: to.id } })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(CLEAR) })
    screensUseRest()
    expect(await apiSend(`/api/tasks/${t.task.id}`, 'PATCH', { project: to.id }, 'Could not save the task.')).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(CLEAR) })
    await t.untouched()
  })

  it('unlinks the task: no link and no sync state stay, the old issue and the task itself do', async () => {
    const t = await linked('held')
    await create('task-sync-targets', { link: t.link.id, target: 'title', state: 'local-pending', base: { value: 'x' } })
    const to = await elsewhere()
    screensUseRest()
    expect(await apiSend(`/api/tasks/${t.task.id}`, 'PATCH', { project: to.id }, 'Could not save the task.')).toMatchObject({ ok: true })
    expect(await find('task-links', { task: { equals: t.task.id } })).toHaveLength(0)
    expect(await find('task-sync-targets', { link: { equals: t.link.id } })).toHaveLength(0)
    expect(await find('remote-items', { id: { equals: t.item.id } })).toHaveLength(1)
    expect((await find('tasks', { id: { equals: t.task.id } }))[0]).toMatchObject({ project: to.id, title: expect.stringMatching(/^task /) })
    // The change log goes by the task's lasting number, not its row id.
    const events = await find('task-events', { and: [{ task: { equals: t.task.ref } }, { field: { equals: 'unlink' } }] })
    expect(events).toHaveLength(1)
    expect(events[0].from).toMatchObject({ repo: 'fake-org/entry', number: t.item.number })
  })

  it('a linked task with no outbox rows is unlinked by a move too', async () => {
    const t = await linked('held')
    for (const row of await find('task-outbox', { task: { equals: t.task.id } })) await payload.delete({ collection: 'task-outbox' as never, id: row.id, overrideAccess: true })
    const to = await elsewhere()
    await payload.update({ collection: 'tasks', id: t.task.id, data: { project: to.id } })
    expect(await find('task-links', { task: { equals: t.task.id } })).toHaveLength(0)
  })

  it('discards its unsent changes', async () => {
    const t = await linked('held')
    const to = await elsewhere()
    await payload.update({ collection: 'tasks', id: t.task.id, data: { project: to.id } })
    expect((await find('tasks', { id: { equals: t.task.id } }))[0].project).toBe(to.id)
    expect(await t.states()).toEqual(['discarded', 'discarded'])
  })

  it('a move that fails for another reason discards nothing', async () => {
    const t = await linked('held')
    await expect(payload.update({ collection: 'tasks', id: t.task.id, data: { project: 999_999 } })).rejects.toBeDefined()
    await t.untouched()
  })

  it('moving many at once leaves the busy one where it is, changes and all', async () => {
    const busy = await linked('sending')
    const free = await linked('waiting')
    const to = await elsewhere()
    const response = await callRest('PATCH', `/api/tasks?where[id][in]=${busy.task.id},${free.task.id}`, { project: to.id })
    const body = (await response.json()) as { docs: Doc[]; errors: { id: number; message: string }[] }
    expect(body.errors).toEqual([expect.objectContaining({ id: busy.task.id, message: expect.stringMatching(CLEAR) })])
    await busy.untouched()
    expect((await find('tasks', { id: { equals: free.task.id } }))[0].project).toBe(to.id)
    expect(await free.states()).toEqual(['discarded', 'discarded'])
    expect(await find('task-links', { id: { equals: free.link.id } })).toHaveLength(0)
  })

  it('a save that does not move it keeps its changes', async () => {
    const t = await linked('sending')
    await payload.update({ collection: 'tasks', id: t.task.id, data: { priority: 'high', project: t.project.id } })
    expect(await t.states()).toEqual(['sending', 'waiting'])
    expect(await find('task-links', { id: { equals: t.link.id } })).toHaveLength(1)
  })
})
