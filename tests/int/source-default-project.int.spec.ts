/**
 * Which project a folder source belongs to by default, and the backfill for sources that have none
 * (docs/contracts/naming-and-audits.md; lead decision). Naming and audits only see a project's own
 * folders, so a source left without one is out of their scope.
 */
import { sql } from '@payloadcms/db-sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { up } from '@/migrations/20261125_050000_source_project_backfill'
import { projectSources } from '@/naming/active'
import { currentOs } from '@/storage'

import { bootPayload, makeEnv } from '../helpers/indexMatchesDisk'

let payload: Payload
let close: () => Promise<void>
let env: ReturnType<typeof makeEnv>
beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
  env = makeEnv('source-project')
})
afterAll(async () => {
  env?.cleanup()
  await close?.()
})
beforeEach(async () => {
  await payload.delete({ collection: 'folder-sources', where: { id: { exists: true } } })
  await payload.delete({ collection: 'projects', where: { id: { exists: true } } })
})

let n = 0
const addProject = async () => Number((await payload.create({ collection: 'projects', data: { name: `p${++n}-${Date.now()}` } })).id)
const addSource = (data: Record<string, unknown> = {}) =>
  payload.create({ collection: 'folder-sources', data: { name: `s${++n}`, mappings: { [currentOs()]: env.root }, caseSensitive: 'auto', ...data } as never, depth: 0 })
const projectOf = async (id: string | number) => (await payload.findByID({ collection: 'folder-sources', id, depth: 0 })).project ?? null

describe('a new folder source', () => {
  it('stays unassigned when there is no project', async () => {
    expect(await projectOf((await addSource()).id)).toBeNull()
  })

  it('joins the only project, whether the request leaves it out or sends nothing', async () => {
    const only = await addProject()
    expect(await projectOf((await addSource()).id)).toBe(only)
    expect(await projectOf((await addSource({ project: null })).id)).toBe(only)
    expect((await projectSources(payload, only)).length).toBe(2)
  })

  it('stays unassigned with two projects, and is in the scope of neither', async () => {
    const [a, b] = [await addProject(), await addProject()]
    expect(await projectOf((await addSource()).id)).toBeNull()
    expect(await projectSources(payload, a)).toEqual([])
    expect(await projectSources(payload, b)).toEqual([])
  })

  it('belongs to the project the request names', async () => {
    const [, b] = [await addProject(), await addProject()]
    expect(await projectOf((await addSource({ project: b })).id)).toBe(b)
  })

  it('is not moved by a later edit, including taking its project away', async () => {
    await addProject()
    const source = await addSource()
    await payload.update({ collection: 'folder-sources', id: source.id, data: { project: null } })
    await payload.update({ collection: 'folder-sources', id: source.id, data: { name: 'renamed' } })
    expect(await projectOf(source.id)).toBeNull()
  })
})

describe('the backfill migration', () => {
  type Db = { run(q: unknown): Promise<unknown> }
  const database = () => (payload.db as unknown as { drizzle: Db }).drizzle
  const run = () => up({ db: database(), payload, req: {} } as never)
  /** Sources as they were saved before the default existed: with no project. */
  const orphans = async (count: number) => {
    const ids: (string | number)[] = []
    for (let i = 0; i < count; i++) ids.push((await addSource()).id)
    await database().run(sql`UPDATE folder_sources SET project_id = NULL`)
    return ids
  }

  it('does nothing with no project', async () => {
    const ids = await orphans(2)
    await run()
    expect(await Promise.all(ids.map(projectOf))).toEqual([null, null])
  })

  it('gives every unassigned source to the only project', async () => {
    const only = await addProject()
    const ids = await orphans(2)
    await run()
    expect(await Promise.all(ids.map(projectOf))).toEqual([only, only])
  })

  it('leaves them alone with two projects, and never moves an assigned one', async () => {
    await addProject()
    const [orphan] = await orphans(1)
    const b = await addProject()
    const assigned = await addSource({ project: b })
    await run()
    expect(await projectOf(orphan)).toBeNull()
    expect(await projectOf(assigned.id)).toBe(b)
  })
})
