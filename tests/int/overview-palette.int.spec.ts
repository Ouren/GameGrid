import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { loadOverviewActions } from '@/model/overviewSummary'
import { searchProjectPalette } from '@/model/palette'
import { createPlaylist } from '@/model/playlists'

import { boot, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-overview-palette-')

let payload: Payload
beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('Actionable Overview & Ctrl+K Command Palette', () => {
  it('loads pending/needs-changes versions and project playlists while filtering out approved versions and other projects', async () => {
    const p1 = await payload.create({ collection: 'projects', data: { name: 'Alpha' } })
    const p2 = await payload.create({ collection: 'projects', data: { name: 'Beta' } })

    const a1 = await payload.create({ collection: 'assets', data: { project: p1.id, name: 'Hero', assetType: 'character', status: 'todo' } })
    const a2 = await payload.create({ collection: 'assets', data: { project: p2.id, name: 'Enemy', assetType: 'character', status: 'todo' } })

    const vPending = await mkVersion(payload, a1.id, [], { number: 1, reviewStatus: 'pending' })
    const vApproved = await mkVersion(payload, a1.id, [], { number: 2, reviewStatus: 'approved' })
    const vOther = await mkVersion(payload, a2.id, [], { number: 1, reviewStatus: 'pending' })

    const q1 = await createPlaylist(payload, {
      projectId: Number(p1.id),
      name: 'Friday Dailies',
      kind: 'manual',
      versionIds: [Number(vPending.id)],
    })
    await createPlaylist(payload, {
      projectId: Number(p2.id),
      name: 'Beta Dailies',
      kind: 'manual',
      versionIds: [Number(vOther.id)],
    })

    const summary = await loadOverviewActions(payload, p1.id)
    expect(summary.needsReview.map((v) => v.id)).toContain(Number(vPending.id))
    expect(summary.needsReview.map((v) => v.id)).not.toContain(Number(vApproved.id))
    expect(summary.needsReview.map((v) => v.id)).not.toContain(Number(vOther.id))
    expect(summary.playlists.map((p) => p.id)).toEqual([q1.id])
  })

  it('searches project assets, versions, tasks by title or GGT ref, playlists, and milestones strictly within project', async () => {
    const p1 = await payload.create({ collection: 'projects', data: { name: 'PaletteOne' } })
    const p2 = await payload.create({ collection: 'projects', data: { name: 'PaletteTwo' } })

    const boss = await payload.create({
      collection: 'assets',
      data: { project: p1.id, name: 'DragonBoss', assetType: 'character', status: 'in-progress' },
    })
    const other = await payload.create({
      collection: 'assets',
      data: { project: p2.id, name: 'DragonBoss_Other', assetType: 'character', status: 'in-progress' },
    })

    await mkVersion(payload, Number(boss.id), [], { number: 7, reviewStatus: 'needs-changes' })
    await mkVersion(payload, Number(other.id), [], { number: 1, reviewStatus: 'pending' })

    const task = await payload.create({
      collection: 'tasks',
      data: { project: p1.id, title: 'Rig wing bones', status: 'todo', priority: 'none' },
    })
    await payload.create({
      collection: 'tasks',
      data: { project: p2.id, title: 'Rig secret boss', status: 'todo', priority: 'none' },
    })

    await createPlaylist(payload, {
      projectId: p1.id,
      name: 'Dragon Boss Pass',
      kind: 'dynamic',
      filter: { q: 'DragonBoss' },
    })

    await payload.create({
      collection: 'milestones',
      data: { project: p1.id, title: 'Dragon Vertical Slice', state: 'open' } as never,
    })

    const dragonHits = await searchProjectPalette(payload, p1.id, 'Dragon')
    expect(dragonHits.some((h) => h.group === 'Assets' && h.label === 'DragonBoss')).toBe(true)
    expect(dragonHits.some((h) => h.label.includes('DragonBoss_Other'))).toBe(false)
    expect(dragonHits.some((h) => h.group === 'Versions' && h.label.includes('DragonBoss v1'))).toBe(true)
    expect(dragonHits.some((h) => h.group === 'Review queues' && h.label === 'Dragon Boss Pass')).toBe(true)
    expect(dragonHits.some((h) => h.group === 'Milestones' && h.label === 'Dragon Vertical Slice')).toBe(true)

    const refHits = await searchProjectPalette(payload, p1.id, `GGT-${task.ref}`)
    expect(refHits.some((h) => h.group === 'Tasks' && h.href === `/tasks/${task.id}`)).toBe(true)
  })
})
