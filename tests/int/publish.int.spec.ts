import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, countFinds, mkAsset, mkFile, mkFiles, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-publish-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

const state = async (id: number | string) => (await model.getPublishState(payload, [id])).get(String(id))!
const publishes = (versionId: number | string) => model.publishHistory(payload, versionId)

async function setup() {
  const asset = await mkAsset(payload)
  const [hero, other] = await mkFiles(payload, 2)
  const version = await mkVersion(payload, asset.id, [hero.id, other.id])
  return { asset, hero, other, version }
}

describe('publishFile', () => {
  it('records the publish with the checksum at that moment', async () => {
    const { hero, version } = await setup()
    const profile = await payload.create({ collection: 'profiles', data: { name: `Publisher ${Math.random()}` } })
    const r = await model.publishFile(payload, { versionId: version.id, fileId: hero.id, note: 'Ready for the build', profileId: profile.id })
    expect(r.supersedes).toBeUndefined()
    const [row] = await publishes(version.id)
    expect(row).toMatchObject({ id: r.id, status: 'current', note: 'Ready for the build', checksumAtPublish: hero.checksum, profile: profile.id })
    expect(row.file).toBe(hero.id)
    expect(row.version).toBe(version.id)
    expect(row.publishedAt).toBeTruthy()
    expect(await state(hero.id)).toEqual({ published: true, current: r.id, changedSincePublish: false })
  })

  it('the file must belong to the version', async () => {
    const { version } = await setup()
    const stranger = await mkFile(payload)
    await expect(model.publishFile(payload, { versionId: version.id, fileId: stranger.id })).rejects.toMatchObject({ message: 'that file is not part of this version' })
    expect(await publishes(version.id)).toEqual([])
  })

  it('the file must be present and have a checksum', async () => {
    const asset = await mkAsset(payload)
    const missing = await mkFile(payload, { status: 'missing' })
    const unhashed = await mkFile(payload, { checksum: null })
    const offline = await mkFile(payload, { status: 'offline' })
    const version = await mkVersion(payload, asset.id, [missing.id, unhashed.id, offline.id])
    await expect(model.publishFile(payload, { versionId: version.id, fileId: missing.id })).rejects.toBeInstanceOf(model.PublishError)
    await expect(model.publishFile(payload, { versionId: version.id, fileId: offline.id })).rejects.toBeInstanceOf(model.PublishError)
    await expect(model.publishFile(payload, { versionId: version.id, fileId: unhashed.id })).rejects.toMatchObject({ message: 'that file has not been hashed yet' })
    expect(await publishes(version.id)).toEqual([])
  })

  it('rejects unknown ids and over-long notes without writing', async () => {
    const { hero, version } = await setup()
    await expect(model.publishFile(payload, { versionId: 999999, fileId: hero.id })).rejects.toMatchObject({ message: 'no such version' })
    await expect(model.publishFile(payload, { versionId: version.id, fileId: 999999 })).rejects.toMatchObject({ message: 'no such file' })
    await expect(model.publishFile(payload, { versionId: version.id, fileId: hero.id, note: 'x'.repeat(4001) })).rejects.toBeInstanceOf(model.PublishError)
    expect((await model.publishFile(payload, { versionId: version.id, fileId: hero.id, note: 'x'.repeat(4000) })).id).toBeTruthy()
    expect(await publishes(version.id)).toHaveLength(1)
  })

  it('republishing a file with the same name supersedes the earlier publish, in order, and keeps the history', async () => {
    const { hero, version } = await setup()
    const first = await model.publishFile(payload, { versionId: version.id, fileId: hero.id, note: 'v1' })
    const second = await model.publishFile(payload, { versionId: version.id, fileId: hero.id, note: 'v2' })
    expect(second.supersedes).toBe(first.id)
    const third = await model.publishFile(payload, { versionId: version.id, fileId: hero.id, note: 'v3' })
    expect(third.supersedes).toBe(second.id)
    const rows = await publishes(version.id)
    expect(rows.map((r) => [r.note, r.status])).toEqual([['v3', 'current'], ['v2', 'superseded'], ['v1', 'superseded']])
    expect(rows[0].supersedes).toBe(second.id)
    expect(rows[1].supersedes).toBe(first.id)
    expect(rows[2].supersedes ?? null).toBeNull()
    expect((await state(hero.id)).current).toBe(third.id)
  })

  it('supersedes by file IDENTITY, never by name: two chair.fbx in different folders never replace each other', async () => {
    const asset = await mkAsset(payload)
    const a = await mkFile(payload, { name: 'chair.fbx', relPath: 'props/a/chair.fbx', identityKey: 'props/a/chair.fbx' })
    const b = await mkFile(payload, { name: 'chair.fbx', relPath: 'props/b/chair.fbx', identityKey: 'props/b/chair.fbx' })
    const version = await mkVersion(payload, asset.id, [a.id, b.id])
    const pa = await model.publishFile(payload, { versionId: version.id, fileId: a.id })
    const pb = await model.publishFile(payload, { versionId: version.id, fileId: b.id })
    expect(pb.supersedes).toBeUndefined()
    const rows = await publishes(version.id)
    expect(rows.map((r) => r.status)).toEqual(['current', 'current'])
    expect((await state(a.id)).current).toBe(pa.id)
    expect((await state(b.id)).current).toBe(pb.id)
  })

  it('the same identityKey in a DIFFERENT folder source is a different file', async () => {
    const asset = await mkAsset(payload)
    const a = await mkFile(payload, { sourceId: 'src-1', identityKey: 'shared/chair.fbx', name: 'chair.fbx' })
    const b = await mkFile(payload, { sourceId: 'src-2', identityKey: 'shared/chair.fbx', name: 'chair.fbx' })
    const version = await mkVersion(payload, asset.id, [a.id, b.id])
    await model.publishFile(payload, { versionId: version.id, fileId: a.id })
    const pb = await model.publishFile(payload, { versionId: version.id, fileId: b.id })
    expect(pb.supersedes).toBeUndefined()
    expect((await publishes(version.id)).map((r) => r.status)).toEqual(['current', 'current'])
  })

  it('the same file after a rename or move (same record, new path) still supersedes its earlier publish', async () => {
    const asset = await mkAsset(payload)
    const f = await mkFile(payload, { name: 'hero.glb', relPath: 'old/hero.glb', identityKey: 'old/hero.glb' })
    const version = await mkVersion(payload, asset.id, [f.id])
    const first = await model.publishFile(payload, { versionId: version.id, fileId: f.id })
    await payload.update({ collection: 'files', id: f.id, data: { relPath: 'new/hero-final.glb', identityKey: 'new/hero-final.glb', name: 'hero-final.glb' } })
    const second = await model.publishFile(payload, { versionId: version.id, fileId: f.id })
    expect(second.supersedes).toBe(first.id)
    expect((await publishes(version.id)).map((r) => r.status)).toEqual(['current', 'superseded'])
  })

  it('files with different names and identities in one version are independent', async () => {
    const asset = await mkAsset(payload)
    const a = await mkFile(payload, { name: 'hero.glb' })
    const c = await mkFile(payload, { name: 'hero-lod.glb' })
    const version = await mkVersion(payload, asset.id, [a.id, c.id])
    await model.publishFile(payload, { versionId: version.id, fileId: a.id })
    const pc = await model.publishFile(payload, { versionId: version.id, fileId: c.id })
    expect(pc.supersedes).toBeUndefined()
    expect((await publishes(version.id)).map((r) => r.status)).toEqual(['current', 'current'])
  })

  it('the same file name in another version is independent', async () => {
    const asset = await mkAsset(payload)
    const f = await mkFile(payload, { name: 'shared.glb' })
    const g = await mkFile(payload, { name: 'shared.glb', relPath: 'other/shared.glb' })
    const v1 = await mkVersion(payload, asset.id, [f.id])
    const v2 = await mkVersion(payload, asset.id, [g.id])
    const p1 = await model.publishFile(payload, { versionId: v1.id, fileId: f.id })
    const p2 = await model.publishFile(payload, { versionId: v2.id, fileId: g.id })
    expect(p2.supersedes).toBeUndefined()
    expect((await publishes(v1.id))[0].id).toBe(p1.id)
    expect((await publishes(v1.id))[0].status).toBe('current')
  })

  it('is one transaction: a failure leaves the earlier publish current and writes nothing', async () => {
    const { hero, version } = await setup()
    const first = await model.publishFile(payload, { versionId: version.id, fileId: hero.id })
    await expect(model.publishFile(payload, { versionId: version.id, fileId: hero.id, profileId: 987654 })).rejects.toBeTruthy()
    const rows = await publishes(version.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: first.id, status: 'current' })
  })

  it('publish records are read-only over REST and are never deleted', async () => {
    const { hero, version } = await setup()
    const p = await model.publishFile(payload, { versionId: version.id, fileId: hero.id })
    const base = { version: version.id, file: hero.id, publishedAt: new Date().toISOString(), checksumAtPublish: 'x' }
    await expect(payload.create({ collection: 'publishes', data: base as never, overrideAccess: false })).rejects.toBeTruthy()
    await expect(payload.update({ collection: 'publishes', id: p.id, data: { status: 'superseded' }, overrideAccess: false })).rejects.toBeTruthy()
    await expect(payload.delete({ collection: 'publishes', id: p.id, overrideAccess: false })).rejects.toBeTruthy()
    await expect(payload.delete({ collection: 'publishes', id: p.id })).rejects.toBeTruthy() // not even with full access
    expect(await publishes(version.id)).toHaveLength(1)
  })
})

describe('getPublishState', () => {
  it('files never published are not published; every requested id has an entry', async () => {
    const { hero, other, version } = await setup()
    await model.publishFile(payload, { versionId: version.id, fileId: hero.id })
    const map = await model.getPublishState(payload, [hero.id, other.id, String(other.id), 999999])
    expect([...map.keys()].sort()).toEqual([String(hero.id), String(other.id), '999999'].sort())
    expect(map.get(String(other.id))).toEqual({ published: false, changedSincePublish: false })
    expect(map.get('999999')).toEqual({ published: false, changedSincePublish: false })
    expect(map.get(String(hero.id))?.published).toBe(true)
    expect((await model.getPublishState(payload, [])).size).toBe(0)
  })

  it('changedSincePublish: false until the content changes, true after, false again when it goes back', async () => {
    const { hero, version } = await setup()
    await model.publishFile(payload, { versionId: version.id, fileId: hero.id })
    expect((await state(hero.id)).changedSincePublish).toBe(false)
    await payload.update({ collection: 'files', id: hero.id, data: { checksum: `sha256:${'a'.repeat(64)}` } })
    expect(await state(hero.id)).toMatchObject({ published: true, changedSincePublish: true })
    await payload.update({ collection: 'files', id: hero.id, data: { checksum: hero.checksum } })
    expect((await state(hero.id)).changedSincePublish).toBe(false)
  })

  it('a published file that goes missing counts as changed', async () => {
    const { hero, version } = await setup()
    await model.publishFile(payload, { versionId: version.id, fileId: hero.id })
    await payload.update({ collection: 'files', id: hero.id, data: { status: 'missing' } })
    expect(await state(hero.id)).toMatchObject({ published: true, changedSincePublish: true })
    await payload.update({ collection: 'files', id: hero.id, data: { status: 'present' } })
    expect((await state(hero.id)).changedSincePublish).toBe(false)
  })

  it('after a re-publish of the changed file, it is clean again against the new checksum', async () => {
    const { hero, version } = await setup()
    await model.publishFile(payload, { versionId: version.id, fileId: hero.id })
    await payload.update({ collection: 'files', id: hero.id, data: { checksum: `sha256:${'b'.repeat(64)}` } })
    expect((await state(hero.id)).changedSincePublish).toBe(true)
    await model.publishFile(payload, { versionId: version.id, fileId: hero.id })
    expect((await state(hero.id)).changedSincePublish).toBe(false)
  })

  it('a file published in two versions uses its newest publish', async () => {
    const asset = await mkAsset(payload)
    const f = await mkFile(payload)
    const v1 = await mkVersion(payload, asset.id, [f.id])
    const v2 = await mkVersion(payload, asset.id, [f.id])
    await model.publishFile(payload, { versionId: v1.id, fileId: f.id })
    const newer = await model.publishFile(payload, { versionId: v2.id, fileId: f.id })
    expect((await state(f.id)).current).toBe(newer.id)
  })

  it('uses two queries per 400 files, however many are published', async () => {
    const { version } = await setup()
    const files = await mkFiles(payload, 20)
    const asset = await mkAsset(payload)
    const v = await mkVersion(payload, asset.id, files.map((f) => f.id))
    for (const f of files.slice(0, 10)) await model.publishFile(payload, { versionId: v.id, fileId: f.id })
    void version
    const ids = [...files.map((f) => f.id), ...Array.from({ length: 600 }, (_, i) => 800000 + i)] // 620 ids -> 2 chunks
    const { result, finds } = await countFinds(payload, () => model.getPublishState(payload, ids))
    expect(finds.publishes).toBe(2)
    expect(finds.files).toBe(1) // only the chunk that had publishes needs its files checked
    expect([...result.values()].filter((s) => s.published)).toHaveLength(10)
  })
})
