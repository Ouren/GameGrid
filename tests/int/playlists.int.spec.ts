/**
 * Tests Wave 3B Review Queue Playlists (`Playlists` collection, manual ordering,
 * dynamic filter resolution, Markdown summary export, and project cascade delete).
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildReviewSummary } from '@/model/export'
import { reallyDeleteProject } from '@/model/entityLifecycle'
import { createPlaylist, listProjectPlaylists, resolvePlaylistVersions } from '@/model/playlists'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-playlists-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('Review Queue Playlists', () => {
  it('preserves manual version order, drops cross-project IDs, resolves dynamic filters, and exports Markdown', async () => {
    const p1 = await payload.create({ collection: 'projects', data: { name: 'QueueProj1' } })
    const p2 = await payload.create({ collection: 'projects', data: { name: 'QueueProj2' } })

    const hero = await payload.create({
      collection: 'assets',
      data: { project: p1.id, name: 'HeroChar', assetType: 'character', status: 'todo' },
    })
    const crate = await payload.create({
      collection: 'assets',
      data: { project: p1.id, name: 'WoodCrate', assetType: 'prop', status: 'todo' },
    })
    const alien = await payload.create({
      collection: 'assets',
      data: { project: p2.id, name: 'OtherChar', assetType: 'character', status: 'todo' },
    })

    const f1 = await mkFile(payload)
    const f2 = await mkFile(payload)
    const f3 = await mkFile(payload)

    const v1 = await mkVersion(payload, hero.id, [f1.id], { reviewStatus: 'pending' })
    const v2 = await mkVersion(payload, crate.id, [f2.id], { reviewStatus: 'needs-changes' })
    const vOther = await mkVersion(payload, alien.id, [f3.id], { reviewStatus: 'pending' })

    const manual = await createPlaylist(payload, {
      projectId: Number(p1.id),
      name: 'Morning Dailies',
      kind: 'manual',
      versionIds: [Number(v2.id), Number(vOther.id), Number(v1.id)],
    })
    expect(await resolvePlaylistVersions(payload, manual)).toEqual([Number(v2.id), Number(v1.id)])

    const dynamicPl = await createPlaylist(payload, {
      projectId: Number(p1.id),
      name: 'Pending Characters',
      kind: 'dynamic',
      filter: { review: 'pending', assetType: 'character' },
    })
    expect(await resolvePlaylistVersions(payload, dynamicPl)).toEqual([Number(v1.id)])

    const resolvedIds = await resolvePlaylistVersions(payload, manual)
    const md = await buildReviewSummary(payload, resolvedIds, { includeHistory: true, includeNotes: true })
    expect(md).toContain('# Review summary')
    expect(md).toContain('HeroChar')
    expect(md).toContain('WoodCrate')

    expect((await listProjectPlaylists(payload, Number(p1.id))).map((x) => x.name).sort()).toEqual([
      'Morning Dailies',
      'Pending Characters',
    ])

    // Deleting project cascades and cleans up playlists cleanly
    const del = await reallyDeleteProject(payload, Number(p1.id), { expectedName: 'QueueProj1' })
    expect(del.ok).toBe(true)
    const remaining = await payload.find({
      collection: 'playlists',
      where: { id: { in: [manual.id, dynamicPl.id] } },
      depth: 0,
    })
    expect(remaining.docs).toHaveLength(0)
  })
})
