/**
 * What the asset rename confirmation counts, from the real database: the tasks using the asset, its versions, and of the
 * linked ones only those whose connection has an Asset field GameGrid can send to (a text field); a linked task on a
 * connection with no such field, or one of another type, is counted apart. Module under test: assetRenameFacts in
 * src/components/app/entityActions.tsx. Imports the Payload config itself, once the temp database is set.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-assetfacts-')
let payload: Payload
let actions: typeof import('@/components/app/entityActions')
beforeAll(async () => {
  payload = await boot()
  actions = await import('@/components/app/entityActions')
})
afterAll(async () => {
  await payload?.destroy?.()
})

let n = 0
const create = (collection: string, data: Record<string, unknown>) => payload.create({ collection: collection as never, data: data as never, depth: 0 }) as unknown as Promise<{ id: number }>

async function connection(project: number, defs: { id: number; name: string; type: string; options: string[] }[]) {
  return create('task-connections', { project, provider: 'github', accountId: `github-app:c${++n}`, repos: [{ fullName: `o/r${n}`, repoId: n }], issueFields: { defs } })
}
async function linkedTask(project: number, asset: number, conn: { id: number }) {
  const task = await create('tasks', { project, title: `t${++n}`, asset })
  const item = await create('remote-items', { connection: conn.id, remoteId: `r${n}`, repo: 'o/r', number: n })
  await create('task-links', { task: task.id, connection: conn.id, remoteItem: item.id })
  return task
}

/** A project with one asset, its first version, a connection with these Issue Field definitions, and two tasks on the asset: one linked, one not. */
async function scene(defs: { id: number; name: string; type: string; options: string[] }[]) {
  const project = (await create('projects', { name: `facts-${++n}-${Date.now()}` })).id
  const asset = (await create('assets', { project, name: 'Barrel', assetType: 'prop', status: 'todo' })).id
  await create('versions', { asset, reviewStatus: 'pending' })
  await linkedTask(project, asset, await connection(project, defs))
  await create('tasks', { project, title: 'not linked', asset })
  return asset
}

describe('what renaming an asset touches', () => {
  it('counts a linked task as waiting when its connection has an Asset text field', async () => {
    const asset = await scene([{ id: 1, name: 'Asset', type: 'text', options: [] }])
    expect(await actions.assetRenameFacts(asset)).toEqual({ tasks: 2, linked: 1, linkedNoField: 0, versions: 1 })
  }, 60_000)

  it('counts it apart when the connection has no Asset field', async () => {
    const asset = await scene([{ id: 2, name: 'Effort', type: 'text', options: [] }])
    expect(await actions.assetRenameFacts(asset)).toEqual({ tasks: 2, linked: 0, linkedNoField: 1, versions: 1 })
  }, 60_000)

  it('counts it apart when the Asset field is of a type GameGrid cannot send to', async () => {
    const asset = await scene([{ id: 3, name: 'Asset', type: 'single_select', options: ['a'] }])
    expect(await actions.assetRenameFacts(asset)).toEqual({ tasks: 2, linked: 0, linkedNoField: 1, versions: 1 })
  }, 60_000)

  it('is null for an id that is not valid', async () => {
    expect(await actions.assetRenameFacts(0)).toBeNull()
  })
})
