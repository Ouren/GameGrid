/**
 * Deleting an asset or a version from the real database: the versions, their review history, publish records, notes, replies
 * and tags go with it, the confirmation counts exactly that, tasks stay with the link cleared, the files stay, a version
 * number is never given out twice, and a file can be taken out of an asset without being deleted. Modules under test:
 * deleteFacts, deleteVersion, deleteAsset, removeFileFromAsset in src/components/app/entityActions.tsx, and the Versions
 * create hook in src/collections/Model.ts.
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
const now = () => new Date().toISOString()
const file = async (name: string) => (await mkFile(payload, { name, relPath: name })) as unknown as { id: number }

/** An asset with two versions and a review, a publish, two notes (one a reply), two tags, and a task on the asset and v1. */
async function scene() {
  const project = (await create('projects', { name: `del-${++n}-${Date.now()}` })).id
  const asset = (await create('assets', { project, name: 'Grunt', assetType: 'character', status: 'todo' })).id
  const v1 = (await create('versions', { asset, reviewStatus: 'approved' })).id
  const v2 = (await create('versions', { asset, reviewStatus: 'pending' })).id
  const f = await file(`g${n}.glb`)
  await create('version-reviews', { version: v1, status: 'approved', at: now() })
  await create('publishes', { version: v1, file: f.id, publishedAt: now(), checksumAtPublish: 'sha256:x', status: 'current' })
  const note = await create('notes', { body, target: { relationTo: 'versions', value: v1 } })
  await create('notes', { body, parent: note.id, target: { relationTo: 'versions', value: v1 } })
  const tag = await create('tags', { name: `hero-${n}` })
  await create('tag-overrides', { tag: tag.id, target: { relationTo: 'assets', value: asset }, action: 'add', at: now() })
  await create('tag-assignments', { tag: tag.id, target: { relationTo: 'versions', value: v2 }, analyzer: 'test', analyzedAt: now(), file: f.id })
  const task = (await create('tasks', { project, title: `t${n}`, asset, version: v1 })).id
  return { project, asset, v1, v2, task, f }
}
const ASSET_FACTS = { versions: 2, reviews: 1, publishes: 1, tasks: 1, notes: 2, tags: 2 }

describe('what a delete counts and removes', () => {
  it('counts everything that goes', async () => {
    const s = await scene()
    expect(await actions.deleteFacts('asset', s.asset)).toEqual(ASSET_FACTS)
    expect(await actions.deleteFacts('version', s.v2)).toEqual({ versions: 1, reviews: 0, publishes: 0, tasks: 0, notes: 0, tags: 1 })
  }, 60_000)

  it('deletes a version with its history and keeps the task, unlinked', async () => {
    const s = await scene()
    const seen = (await actions.deleteFacts('version', s.v1))!
    expect(seen).toEqual({ versions: 1, reviews: 1, publishes: 1, tasks: 1, notes: 2, tags: 0 })
    expect(await actions.deleteVersion(s.v1, seen)).toEqual({ ok: true, assetId: s.asset })
    expect(await count('versions', { id: { equals: s.v1 } })).toBe(0)
    expect(await count('version-reviews', { version: { equals: s.v1 } })).toBe(0)
    expect(await count('publishes', { version: { equals: s.v1 } })).toBe(0)
    expect(await count('notes', { 'target.value': { equals: s.v1 } })).toBe(0)
    const task = await payload.findByID({ collection: 'tasks', id: s.task, depth: 0 })
    expect(task.version ?? null).toBeNull()
    expect(task.asset).toBe(s.asset)
    expect(await count('versions', { id: { equals: s.v2 } })).toBe(1)
  }, 60_000)

  it('deletes an asset with everything counted, and keeps the task and the files', async () => {
    const s = await scene()
    await payload.update({ collection: 'assets', id: s.asset, data: { files: [s.f.id] }, depth: 0 })
    const seen = (await actions.deleteFacts('asset', s.asset))!
    expect(seen).toEqual(ASSET_FACTS)
    const before = {
      reviews: await count('version-reviews', {}),
      publishes: await count('publishes', {}),
      notes: await count('notes', {}),
      tags: (await count('tag-assignments', {})) + (await count('tag-overrides', {})),
    }
    expect(await actions.deleteAsset(s.asset, seen)).toEqual({ ok: true, assetId: null })
    // What the confirmation said is what went.
    expect(before.reviews - (await count('version-reviews', {}))).toBe(seen.reviews)
    expect(before.publishes - (await count('publishes', {}))).toBe(seen.publishes)
    expect(before.notes - (await count('notes', {}))).toBe(seen.notes)
    expect(before.tags - ((await count('tag-assignments', {})) + (await count('tag-overrides', {})))).toBe(seen.tags)
    expect(await count('assets', { id: { equals: s.asset } })).toBe(0)
    expect(await count('versions', { asset: { equals: s.asset } })).toBe(0)
    const task = await payload.findByID({ collection: 'tasks', id: s.task, depth: 0 })
    expect([task.asset ?? null, task.version ?? null]).toEqual([null, null])
    expect(await count('files', { id: { equals: s.f.id } })).toBe(1)
  }, 60_000)

  it('refuses, changing nothing, when what it would delete is not what the user was shown', async () => {
    const s = await scene()
    const seen = (await actions.deleteFacts('asset', s.asset))!
    await create('notes', { body, target: { relationTo: 'assets', value: s.asset } })
    expect(await actions.deleteAsset(s.asset, seen)).toEqual({ ok: false, error: 'This changed since you looked: check again.' })
    expect(await count('assets', { id: { equals: s.asset } })).toBe(1)
    expect(await count('versions', { asset: { equals: s.asset } })).toBe(2)
    expect(await count('publishes', { version: { equals: s.v1 } })).toBe(1)
    expect((await actions.deleteVersion(s.v1)).ok).toBe(false) // no counts shown at all
    expect(await count('versions', { id: { equals: s.v1 } })).toBe(1)
  }, 60_000)

  it('fails the whole delete, with nothing changed, when the tasks cannot be unlinked', async () => {
    const s = await scene()
    const seen = (await actions.deleteFacts('asset', s.asset))!
    const real = payload.update.bind(payload)
    const spy = vi.spyOn(payload, 'update').mockImplementation(((args: { collection: string }) => (args.collection === 'tasks' ? Promise.resolve({ docs: [], errors: [{ id: s.task, message: 'no' }] }) : real(args as never))) as never)
    try {
      expect((await actions.deleteAsset(s.asset, seen)).ok).toBe(false)
    } finally {
      spy.mockRestore()
    }
    expect(await count('assets', { id: { equals: s.asset } })).toBe(1)
    expect(await count('versions', { asset: { equals: s.asset } })).toBe(2)
    expect(await count('version-reviews', { version: { equals: s.v1 } })).toBe(1)
    expect(await count('notes', { 'target.value': { equals: s.v1 } })).toBe(2)
  }, 60_000)

  it('refuses an id that is not valid or gone', async () => {
    expect((await actions.deleteAsset(0)).ok).toBe(false)
    expect((await actions.deleteVersion(987654)).ok).toBe(false)
  })
})

describe('version numbers are never reused', () => {
  it('numbers the next version v4 after v3 is deleted', async () => {
    const project = (await create('projects', { name: `num-${++n}-${Date.now()}` })).id
    const asset = (await create('assets', { project, name: 'Barrel', assetType: 'prop', status: 'todo' })).id
    await create('versions', { asset })
    await create('versions', { asset })
    const v3 = (await create('versions', { asset })).id
    const seen = (await actions.deleteFacts('version', v3))!
    expect((await actions.deleteVersion(v3, seen)).ok).toBe(true)
    const next = (await create('versions', { asset, reviewStatus: 'pending' })) as unknown as { id: number }
    expect((await payload.findByID({ collection: 'versions', id: next.id, depth: 0 })).number).toBe(4)
    expect((await payload.findByID({ collection: 'assets', id: asset, depth: 0 })).lastVersionNumber).toBe(4)
  }, 60_000)
})

describe('taking a file out of an asset', () => {
  it('keeps the file and says so for a file that is not there', async () => {
    const s = await scene()
    const a = await file('x.glb')
    const b = await file('y.glb')
    await payload.update({ collection: 'assets', id: s.asset, data: { files: [a.id, b.id] }, depth: 0 })
    expect((await actions.removeFileFromAsset(s.asset, a.id)).ok).toBe(true)
    expect((await payload.findByID({ collection: 'assets', id: s.asset, depth: 0 })).files).toEqual([b.id])
    expect(await count('files', { id: { equals: a.id } })).toBe(1)
    expect((await actions.removeFileFromAsset(s.asset, a.id)).ok).toBe(false)
  }, 60_000)
})

describe('the confirmation sentence', () => {
  it('names what goes and what stays', async () => {
    const { deleteSentence } = await import('@/components/app/DeleteEntity')
    expect(deleteSentence('asset', 'Grunt', { ...ASSET_FACTS, publishes: 0 })).toBe(
      "Delete the asset Grunt with 2 versions, 1 review change, 2 notes, 2 tags from GameGrid? This cannot be undone. 1 task stays, no longer linked to it. This only removes GameGrid's own record. No file on your computer is deleted or changed, and the files stay in your library.",
    )
  })
})
