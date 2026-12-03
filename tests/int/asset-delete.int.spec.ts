/**
 * Deleting an asset or a version from the real database: the versions, their review history, notes and replies go with it,
 * tasks stay with the link cleared, the files stay, and a file can be taken out of an asset without being deleted. Modules
 * under test: deleteFacts, deleteVersion, deleteAsset, removeFileFromAsset in src/components/app/entityActions.tsx.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

tempDb('gg-assetdelete-')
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
const count = async (collection: string, where: Record<string, unknown>) => (await payload.count({ collection: collection as never, where: where as never })).totalDocs
const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }] }

async function scene() {
  const project = (await create('projects', { name: `del-${++n}-${Date.now()}` })).id
  const asset = (await create('assets', { project, name: 'Grunt', assetType: 'character', status: 'todo' })).id
  const v1 = (await create('versions', { asset, reviewStatus: 'approved' })).id
  const v2 = (await create('versions', { asset, reviewStatus: 'pending' })).id
  await create('version-reviews', { version: v1, status: 'approved', at: new Date().toISOString() })
  const note = await create('notes', { body, target: { relationTo: 'versions', value: v1 } })
  await create('notes', { body, parent: note.id, target: { relationTo: 'versions', value: v1 } })
  const task = (await create('tasks', { project, title: `t${n}`, asset, version: v1 })).id
  return { project, asset, v1, v2, task }
}

describe('deleting an asset or a version', () => {
  it('counts what goes with it', async () => {
    const s = await scene()
    expect(await actions.deleteFacts('asset', s.asset)).toEqual({ versions: 2, reviews: 1, publishes: 0, tasks: 1, notes: 2 })
    expect(await actions.deleteFacts('version', s.v2)).toEqual({ versions: 1, reviews: 0, publishes: 0, tasks: 0, notes: 0 })
  }, 60_000)

  it('deletes a version with its history and keeps the task, unlinked', async () => {
    const s = await scene()
    expect(await actions.deleteVersion(s.v1)).toEqual({ ok: true, assetId: s.asset })
    expect(await count('versions', { id: { equals: s.v1 } })).toBe(0)
    expect(await count('version-reviews', { version: { equals: s.v1 } })).toBe(0)
    expect(await count('notes', { 'target.value': { equals: s.v1 } })).toBe(0)
    const task = await payload.findByID({ collection: 'tasks', id: s.task, depth: 0 })
    expect(task.version ?? null).toBeNull()
    expect(task.asset).toBe(s.asset)
    expect(await count('versions', { id: { equals: s.v2 } })).toBe(1)
  }, 60_000)

  it('deletes an asset with all its versions and keeps the task and the files', async () => {
    const s = await scene()
    const file = (await mkFile(payload, { name: 'a.glb', relPath: 'a.glb' })) as unknown as { id: number }
    await payload.update({ collection: 'assets', id: s.asset, data: { files: [file.id] }, depth: 0 })
    expect(await actions.deleteAsset(s.asset)).toEqual({ ok: true, assetId: null })
    expect(await count('assets', { id: { equals: s.asset } })).toBe(0)
    expect(await count('versions', { asset: { equals: s.asset } })).toBe(0)
    expect(await count('version-reviews', { version: { in: [s.v1, s.v2] } })).toBe(0)
    const task = await payload.findByID({ collection: 'tasks', id: s.task, depth: 0 })
    expect([task.asset ?? null, task.version ?? null]).toEqual([null, null])
    expect(await count('files', { id: { equals: file.id } })).toBe(1)
  }, 60_000)

  it('refuses an id that is not valid or gone', async () => {
    expect((await actions.deleteAsset(0)).ok).toBe(false)
    expect((await actions.deleteVersion(987654)).ok).toBe(false)
  })

  it('takes a file out of an asset without deleting the file', async () => {
    const s = await scene()
    const a = (await mkFile(payload, { name: 'x.glb', relPath: 'x.glb' })) as unknown as { id: number }
    const b = (await mkFile(payload, { name: 'y.glb', relPath: 'y.glb' })) as unknown as { id: number }
    await payload.update({ collection: 'assets', id: s.asset, data: { files: [a.id, b.id] }, depth: 0 })
    expect((await actions.removeFileFromAsset(s.asset, a.id)).ok).toBe(true)
    const asset = await payload.findByID({ collection: 'assets', id: s.asset, depth: 0 })
    expect(asset.files).toEqual([b.id])
    expect(await count('files', { id: { equals: a.id } })).toBe(1)
    expect((await actions.removeFileFromAsset(s.asset, a.id)).ok).toBe(false)
  }, 60_000)
})

describe('the confirmation sentence', () => {
  it('names what goes and what stays', async () => {
    const { deleteSentence } = await import('@/components/app/DeleteEntity')
    expect(deleteSentence('asset', 'Grunt', { versions: 2, reviews: 1, publishes: 0, tasks: 1, notes: 2 })).toBe("Delete the asset Grunt with 2 versions, 1 review change, 2 notes from GameGrid? This cannot be undone. 1 task stays, no longer linked to it. This only removes GameGrid's own record. No file on your computer is deleted or changed, and the files stay in your library.")
  })
})
