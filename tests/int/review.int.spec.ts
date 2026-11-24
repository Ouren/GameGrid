import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, countFinds, mkAsset, mkFile, mkFiles, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-review-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

const history = (versionId: number | string) => model.reviewHistory(payload, versionId)
const statusOf = async (id: number | string) => (await payload.findByID({ collection: 'versions', id, depth: 0 })).reviewStatus

async function freshVersion(fileCount = 1) {
  const asset = await mkAsset(payload)
  const files = await mkFiles(payload, fileCount)
  return { asset, files, version: await mkVersion(payload, asset.id, files.map((f) => f.id)) }
}

describe('setReviewStatus', () => {
  it('a new version is pending, with no history', async () => {
    const { version } = await freshVersion()
    expect(version.reviewStatus).toBe('pending')
    expect(await history(version.id)).toEqual([])
  })

  it('changes the status and appends a history row, newest first', async () => {
    const { version } = await freshVersion()
    const r1 = await model.setReviewStatus(payload, version.id, 'needs-changes', { note: 'Shoulders are too wide' })
    expect(r1).toMatchObject({ changed: true, status: 'needs-changes' })
    expect(r1.reviewId).toBeTruthy()
    expect(await statusOf(version.id)).toBe('needs-changes')
    const r2 = await model.setReviewStatus(payload, version.id, 'approved')
    expect(r2.changed).toBe(true)
    expect(await statusOf(version.id)).toBe('approved')
    const rows = await history(version.id)
    expect(rows.map((r) => r.status)).toEqual(['approved', 'needs-changes'])
    expect(rows[1].note).toBe('Shoulders are too wide')
    expect(rows[0].at).toBeTruthy()
  })

  it('records who made the change', async () => {
    const { version } = await freshVersion()
    const profile = await payload.create({ collection: 'profiles', data: { name: `Reviewer ${Math.random()}` } })
    await model.setReviewStatus(payload, version.id, 'approved', { profileId: profile.id })
    const [row] = await history(version.id)
    expect(row.profile).toBe(profile.id)
  })

  it('is a no-op, writing nothing, when the status is unchanged', async () => {
    const { version } = await freshVersion()
    expect(await model.setReviewStatus(payload, version.id, 'pending')).toEqual({ changed: false, status: 'pending' })
    await model.setReviewStatus(payload, version.id, 'approved', { note: 'ok' })
    const before = await history(version.id)
    for (const opts of [{}, { note: '' }, { note: '   ' }, { note: 'ok' }, { note: ' ok ' }]) {
      expect((await model.setReviewStatus(payload, version.id, 'approved', opts)).changed, JSON.stringify(opts)).toBe(false)
    }
    expect(await history(version.id)).toEqual(before)
  })

  it('a new note on the same status is recorded without changing the status', async () => {
    const { version } = await freshVersion()
    await model.setReviewStatus(payload, version.id, 'approved', { note: 'first' })
    const r = await model.setReviewStatus(payload, version.id, 'approved', { note: 'second thoughts' })
    expect(r.changed).toBe(true)
    expect(await statusOf(version.id)).toBe('approved')
    expect((await history(version.id)).map((x) => x.note)).toEqual(['second thoughts', 'first'])
  })

  it('caps notes at 4000 characters and rejects bad input without writing', async () => {
    const { version } = await freshVersion()
    expect((await model.setReviewStatus(payload, version.id, 'approved', { note: 'x'.repeat(4000) })).changed).toBe(true)
    await expect(model.setReviewStatus(payload, version.id, 'needs-changes', { note: 'x'.repeat(4001) })).rejects.toBeInstanceOf(model.ReviewError)
    await expect(model.setReviewStatus(payload, version.id, 'rejected' as never)).rejects.toBeInstanceOf(model.ReviewError)
    await expect(model.setReviewStatus(payload, 999999, 'approved')).rejects.toMatchObject({ message: 'no such version' })
    expect(await statusOf(version.id)).toBe('approved')
    expect(await history(version.id)).toHaveLength(1)
  })

  it('rolls back completely when something fails part-way', async () => {
    const { version } = await freshVersion()
    await model.setReviewStatus(payload, version.id, 'approved')
    // A profile that does not exist makes the history row fail: the status must not change either.
    await expect(model.setReviewStatus(payload, version.id, 'needs-changes', { profileId: 987654 })).rejects.toBeTruthy()
    expect(await statusOf(version.id)).toBe('approved')
    expect((await history(version.id)).map((r) => r.status)).toEqual(['approved'])
  })

  it('many quick changes in a row leave the status equal to the newest history row', async () => {
    const { version } = await freshVersion()
    for (const st of ['needs-changes', 'approved', 'pending', 'approved'] as const) await model.setReviewStatus(payload, version.id, st)
    const rows = await history(version.id)
    expect(rows.map((r) => r.status)).toEqual(['approved', 'pending', 'approved', 'needs-changes'])
    expect(await statusOf(version.id)).toBe(rows[0].status)
  })
})

describe('the status and its history cannot be edited around the model', () => {
  it('versions.reviewStatus is read-only over REST', async () => {
    const { version } = await freshVersion()
    await payload.update({ collection: 'versions', id: version.id, data: { reviewStatus: 'approved' }, overrideAccess: false })
    expect(await statusOf(version.id)).toBe('pending')
    const created = await payload.create({
      collection: 'versions',
      data: { asset: typeof version.asset === 'object' ? version.asset.id : version.asset, reviewStatus: 'approved' },
      overrideAccess: false,
    })
    expect(created.reviewStatus).toBe('pending')
  })

  it('version-reviews is read-only over REST, append-only and never deleted', async () => {
    const { version } = await freshVersion()
    await model.setReviewStatus(payload, version.id, 'approved')
    const [row] = await history(version.id)
    const at = new Date().toISOString()
    await expect(payload.create({ collection: 'version-reviews', data: { version: version.id, status: 'approved', at }, overrideAccess: false })).rejects.toBeTruthy()
    await expect(payload.update({ collection: 'version-reviews', id: row.id, data: { status: 'pending' }, overrideAccess: false })).rejects.toBeTruthy()
    await expect(payload.delete({ collection: 'version-reviews', id: row.id, overrideAccess: false })).rejects.toBeTruthy()
    // even with full access, the model's own rules hold: no edits, no deletes
    await expect(payload.update({ collection: 'version-reviews', id: row.id, data: { status: 'pending' } })).rejects.toBeTruthy()
    await expect(payload.delete({ collection: 'version-reviews', id: row.id })).rejects.toBeTruthy()
    expect(await history(version.id)).toHaveLength(1)
  })
})

describe('reviewStatusForFiles', () => {
  it("a file's status is the status of the NEWEST version that includes it; files in no version have none", async () => {
    const asset = await mkAsset(payload)
    const [shared, onlyOld, lone] = await mkFiles(payload, 3)
    const v1 = await mkVersion(payload, asset.id, [shared.id, onlyOld.id])
    const v2 = await mkVersion(payload, asset.id, [shared.id])
    await model.setReviewStatus(payload, v1.id, 'approved')
    const map = await model.reviewStatusForFiles(payload, [shared.id, onlyOld.id, lone.id])
    expect(map.get(String(shared.id))).toEqual({ status: 'pending', versionId: v2.id }) // v2 is newer and still pending
    expect(map.get(String(onlyOld.id))).toEqual({ status: 'approved', versionId: v1.id })
    expect(map.has(String(lone.id))).toBe(false)
    await model.setReviewStatus(payload, v2.id, 'needs-changes')
    expect((await model.reviewStatusForFiles(payload, [shared.id])).get(String(shared.id))?.status).toBe('needs-changes')
  })

  it('"newest" means most recently CREATED, not highest id: createdAt decides first', async () => {
    const asset = await mkAsset(payload)
    const f = await mkFile(payload)
    const early = new Date('2026-01-01T00:00:00.000Z').toISOString()
    const late = new Date('2026-06-01T00:00:00.000Z').toISOString()
    // The lower id is the more recently created one.
    const recent = await mkVersion(payload, asset.id, [f.id], { createdAt: late })
    const older = await mkVersion(payload, asset.id, [f.id], { createdAt: early })
    expect(Number(older.id)).toBeGreaterThan(Number(recent.id))
    await model.setReviewStatus(payload, recent.id, 'approved')
    await model.setReviewStatus(payload, older.id, 'needs-changes')
    for (const map of [await model.reviewStatusForFiles(payload, [f.id]), await model.reviewStatusAll(payload)]) {
      expect(map.get(String(f.id))).toEqual({ status: 'approved', versionId: recent.id })
    }
  })

  it('across assets, a file in versions of two different assets takes the most recently created one', async () => {
    const a = await mkAsset(payload, 'Chair A')
    const b = await mkAsset(payload, 'Chair B')
    const f = await mkFile(payload)
    const va = await mkVersion(payload, a.id, [f.id], { createdAt: '2026-03-01T00:00:00.000Z' })
    const vb = await mkVersion(payload, b.id, [f.id], { createdAt: '2026-02-01T00:00:00.000Z' })
    await model.setReviewStatus(payload, va.id, 'needs-changes')
    await model.setReviewStatus(payload, vb.id, 'approved')
    expect((await model.reviewStatusForFiles(payload, [f.id])).get(String(f.id))).toEqual({ status: 'needs-changes', versionId: va.id })
  })

  it('created at the same moment: the higher version number wins', async () => {
    const a = await mkAsset(payload, 'Has three versions')
    const b = await mkAsset(payload, 'Has one version')
    const f = await mkFile(payload)
    const same = '2026-04-01T12:00:00.000Z'
    await mkVersion(payload, a.id, [], { createdAt: '2026-04-01T11:00:00.000Z' }) // numbers 1 and 2 for asset a
    await mkVersion(payload, a.id, [], { createdAt: '2026-04-01T11:30:00.000Z' })
    const a3 = await mkVersion(payload, a.id, [f.id], { createdAt: same }) // version number 3
    const b1 = await mkVersion(payload, b.id, [f.id], { createdAt: same }) // version number 1, created later (higher id)
    expect([a3.number, b1.number]).toEqual([3, 1])
    expect(Number(b1.id)).toBeGreaterThan(Number(a3.id))
    await model.setReviewStatus(payload, a3.id, 'approved')
    await model.setReviewStatus(payload, b1.id, 'needs-changes')
    for (const map of [await model.reviewStatusForFiles(payload, [f.id]), await model.reviewStatusAll(payload)]) {
      expect(map.get(String(f.id))).toEqual({ status: 'approved', versionId: a3.id })
    }
  })

  it('versionsForFile lists the versions that include a file, newest first', async () => {
    const asset = await mkAsset(payload)
    const [f, other] = await mkFiles(payload, 2)
    const v1 = await mkVersion(payload, asset.id, [f.id])
    await mkVersion(payload, asset.id, [other.id])
    const v3 = await mkVersion(payload, asset.id, [f.id, other.id])
    expect((await model.versionsForFile(payload, f.id)).map((v) => v.id)).toEqual([v3.id, v1.id])
    expect(await model.versionsForFile(payload, 999999)).toEqual([])
  })

  it('works across assets, and accepts ids as numbers or strings, duplicates and nothing', async () => {
    const a = await mkAsset(payload, 'A')
    const b = await mkAsset(payload, 'B')
    const f = await mkFile(payload)
    await mkVersion(payload, a.id, [f.id])
    const vb = await mkVersion(payload, b.id, [f.id])
    await model.setReviewStatus(payload, vb.id, 'approved')
    const map = await model.reviewStatusForFiles(payload, [f.id, String(f.id), f.id])
    expect(map.size).toBe(1)
    expect(map.get(String(f.id))?.status).toBe('approved')
    expect((await model.reviewStatusForFiles(payload, [])).size).toBe(0)
  })

  it('uses one query per 400 files, however many versions there are', async () => {
    const asset = await mkAsset(payload)
    const files = await mkFiles(payload, 30)
    for (let i = 0; i < 5; i++) await mkVersion(payload, asset.id, files.map((f) => f.id))
    const ids = [...files.map((f) => f.id), ...Array.from({ length: 800 }, (_, i) => 900000 + i)] // 830 ids
    const { result, finds } = await countFinds(payload, () => model.reviewStatusForFiles(payload, ids))
    expect(finds.versions).toBe(3)
    expect(Object.keys(finds)).toEqual(['versions'])
    expect(result.size).toBe(30)
  })
})
