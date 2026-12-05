import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { statusWord } from '@/components/app/taskStatus'
import { TASK_STATUSES } from '@/components/app/tasksView'

import { boot, mkFiles, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-scope-')
let payload: Payload
let p1: number
let p2: number
const ids: Record<string, number> = {}

beforeAll(async () => {
  payload = await boot()
  p1 = Number((await payload.create({ collection: 'projects', data: { name: 'one' } })).id)
  p2 = Number((await payload.create({ collection: 'projects', data: { name: 'two' } })).id)
  const mkAsset = async (name: string, project: number) => Number((await payload.create({ collection: 'assets', data: { project, name, assetType: 'prop', status: 'todo' } })).id)
  const a1 = await mkAsset('a1', p1)
  const a2 = await mkAsset('a2', p2)
  const files = await mkFiles(payload, 3)
  const mkVersion = async (asset: number, f: number) => Number((await payload.create({ collection: 'versions', data: { asset, files: [f], reviewStatus: 'pending' } })).id)
  ids.v1a = await mkVersion(a1, Number(files[0].id))
  ids.v1b = await mkVersion(a1, Number(files[1].id))
  ids.v2 = await mkVersion(a2, Number(files[2].id))
  ids.a1 = a1
  ids.a2 = a2
  const mkTask = async (title: string, project: number, status: string, extra: Record<string, unknown> = {}) =>
    Number((await payload.create({ collection: 'tasks', data: { project, title, status, ...extra } as never })).id)
  ids.tTodo = await mkTask('loose todo', p1, 'todo')
  ids.tDone = await mkTask('loose done', p1, 'done')
  // saved under the wrong project but linked to an asset of p2: it still belongs to p2
  ids.tLinked = await mkTask('linked', p1, 'done', { asset: a2 })
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('versions are scoped to the current project through their asset', () => {
  it("'asset.project' matches exactly the versions of that project's assets", async () => {
    const one = await payload.find({ collection: 'versions', where: { 'asset.project': { equals: p1 } }, limit: 0, pagination: false, depth: 0 })
    expect(one.docs.map((v) => Number(v.id)).sort()).toEqual([ids.v1a, ids.v1b].sort())
    const two = await payload.find({ collection: 'versions', where: { 'asset.project': { equals: p2 } }, limit: 0, pagination: false, depth: 0 })
    expect(two.docs.map((v) => Number(v.id))).toEqual([ids.v2])
  })

  it('combines with a review status and with an asset-name match', async () => {
    const r = await payload.find({ collection: 'versions', where: { and: [{ 'asset.project': { equals: p1 } }, { reviewStatus: { equals: 'pending' } }, { asset: { in: [ids.a1] } }] }, limit: 0, pagination: false, depth: 0 })
    expect(r.totalDocs).toBe(2)
  })
})

describe('tasks follow the project of their asset, and the status filter works', () => {
  const tasksFor = async (project: number, status?: string) => {
    const and: Record<string, unknown>[] = [{ or: [{ project: { equals: project } }, { 'asset.project': { equals: project } }, { 'version.asset.project': { equals: project } }] }]
    if (status) and.push({ status: { equals: status } })
    return (await payload.find({ collection: 'tasks', where: { and } as never, limit: 0, pagination: false, depth: 0 })).docs.map((t) => t.title).sort()
  }

  it('lists a task under the project of its asset as well as its own', async () => {
    expect(await tasksFor(p1)).toEqual(['linked', 'loose done', 'loose todo'])
    expect(await tasksFor(p2)).toEqual(['linked'])
  })

  it('narrows by status', async () => {
    expect(await tasksFor(p1, 'todo')).toEqual(['loose todo'])
    expect(await tasksFor(p1, 'done')).toEqual(['linked', 'loose done'])
  })
})

describe('the status words a server page reads', () => {
  it('are a plain module helper covering the seven task statuses (not a client-module stub)', () => {
    expect([...TASK_STATUSES]).toEqual(['backlog', 'todo', 'in-progress', 'in-review', 'blocked', 'done', 'cancelled'])
    expect(TASK_STATUSES.map((s) => statusWord(s))).toEqual(['Backlog', 'To do', 'In progress', 'In review', 'Blocked', 'Done', 'Cancelled'])
  })
})
