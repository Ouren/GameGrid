/**
 * A project that still holds something is not deleted, whatever asks (the screen or a plain REST DELETE): tasks,
 * milestones, labels, assets, folder sources, a GitHub connection and project tags would otherwise be left with no
 * project (the database sets them to nothing) or be refused with an error nobody can read. Each thing is counted in
 * the message. Module under test: refuseWhileTracked in src/collections/Projects.ts.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { currentOs } from '@/storage'

import { bootPayload, makeEnv } from '../helpers/indexMatchesDisk'

let payload: Payload
let close: () => Promise<void>
let env: ReturnType<typeof makeEnv>
beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
  env = makeEnv('project-guard')
})
afterAll(async () => {
  env?.cleanup()
  await close?.()
})

let n = 0
const project = async () => Number((await payload.create({ collection: 'projects', data: { name: `guard-${++n}-${Date.now()}` } })).id)
const refused = async (id: number) => {
  try {
    await payload.delete({ collection: 'projects', id })
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

const makers: Record<string, (p: number) => Promise<{ id: number | string }>> = {
  task: (p) => payload.create({ collection: 'tasks', data: { project: p, title: 'a task' } as never, depth: 0 }),
  milestone: (p) => payload.create({ collection: 'milestones', data: { project: p, title: 'a milestone' } as never, depth: 0 }),
  label: (p) => payload.create({ collection: 'task-labels', data: { project: p, name: 'a label' } as never, depth: 0 }),
  asset: (p) => payload.create({ collection: 'assets', data: { project: p, name: 'an asset', assetType: 'prop', status: 'todo' } as never, depth: 0 }),
  'folder source': (p) => payload.create({ collection: 'folder-sources', data: { name: `src-${p}`, mappings: { [currentOs()]: env.root }, caseSensitive: 'auto', project: p } as never, depth: 0 }),
  'GitHub connection': (p) => payload.create({ collection: 'task-connections', data: { project: p, provider: 'github', accountId: 'github-app:default', repos: [{ fullName: 'o/r', repoId: 1 }] } as never, depth: 0 }),
  'project tag': (p) => payload.create({ collection: 'tags', data: { name: `tag-${p}`, scope: 'project', project: p } as never, depth: 0 }),
}
const COLLECTION: Record<string, string> = { task: 'tasks', milestone: 'milestones', label: 'task-labels', asset: 'assets', 'folder source': 'folder-sources', 'GitHub connection': 'task-connections', 'project tag': 'tags' }

describe('deleting a project', () => {
  it('works for an empty one', async () => {
    const id = await project()
    expect(await refused(id)).toBeNull()
    expect(await payload.findByID({ collection: 'projects', id, disableErrors: true })).toBeFalsy()
  })

  it.each(Object.keys(makers))('is refused while it has a %s, naming it, and works once that is gone', async (what) => {
    const id = await project()
    const made = await makers[what]!(id)
    const message = await refused(id)
    expect(message, `a project with a ${what}`).toContain('This project still has 1 ')
    expect(message).toContain(what)
    expect(await payload.findByID({ collection: 'projects', id, disableErrors: true })).toBeTruthy()
    await payload.delete({ collection: COLLECTION[what] as 'tasks', id: made.id as number })
    expect(await refused(id)).toBeNull()
  })

  it('counts every kind in one message', async () => {
    const id = await project()
    await makers.task!(id)
    await makers.asset!(id)
    await makers['folder source']!(id)
    expect((await refused(id))!).toContain('1 task, 1 asset, 1 folder source')
  })
})
