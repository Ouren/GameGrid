/**
 * Wave 4 tests: Unified Asset Activity Timeline (`loadAssetActivity`) and
 * Workbench Pins (`cleanPinnedWork`, `parsePrefs`, `mergeInitialPrefs`).
 */
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

import { loadAssetActivity } from '@/model/assetActivity'
import { publishFile } from '@/model/publish'
import { setReviewStatus } from '@/model/review'
import { cleanPinnedWork, MAX_PINNED_WORK, mergeInitialPrefs } from '@/prefs/constants'
import { DEFAULT_PREFS, parsePrefs } from '@/prefs/schema'
import { currentOs } from '@/storage'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-asset-activity-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('Unified Asset Activity Timeline', () => {
  it('merges versions, reviews, publishes, asset/version notes, and linked tasks newest-first', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: 'ActivityProj' } })
    const pid = Number(project.id)
    const source = await payload.create({
      collection: 'folder-sources',
      data: {
        project: pid,
        name: 'src',
        mappings: { [currentOs()]: path.join(os.tmpdir(), 'gg-activity-src') },
        caseSensitive: 'auto',
      } as never,
    })

    const asset = await payload.create({
      collection: 'assets',
      data: { project: pid, name: 'Warden', assetType: 'character', status: 'in-progress' },
    })
    const file = await mkFile(payload, { sourceId: String(source.id), name: 'warden.glb', relPath: 'art/warden.glb', ext: 'glb' })
    const v1 = await mkVersion(payload, asset.id, [file.id], { number: 1, description: 'Initial sculpt' })
    await setReviewStatus(payload, v1.id, 'approved', { note: 'Silhouette looks great' })
    await publishFile(payload, { versionId: v1.id, fileId: file.id, note: 'Sent to vertical slice' })

    await payload.create({
      collection: 'notes',
      data: {
        target: { relationTo: 'assets', value: asset.id },
        body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Check cape physics' }] }] },
      } as never,
    })
    await payload.create({
      collection: 'notes',
      data: {
        target: { relationTo: 'versions', value: v1.id },
        body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'LOD0 polycount verified' }] }] },
      } as never,
    })
    await payload.create({
      collection: 'tasks',
      data: { project: pid, title: 'Rig pauldrons', status: 'todo', asset: asset.id, version: v1.id } as never,
    })

    const timeline = await loadAssetActivity(payload, Number(asset.id))
    const kinds = new Set(timeline.map((e) => e.kind))
    expect(kinds).toEqual(new Set(['version', 'review', 'publish', 'note', 'task']))

    // Check chronological newest-first order
    for (let i = 1; i < timeline.length; i++) {
      expect(timeline[i - 1]!.at >= timeline[i]!.at).toBe(true)
    }

    const texts = timeline.map((e) => `${e.title} ${e.detail ?? ''}`).join('\n')
    expect(texts).toContain('Created v1')
    expect(texts).toContain('Silhouette looks great')
    expect(texts).toContain('Published warden.glb')
    expect(texts).toContain('Check cape physics')
    expect(texts).toContain('LOD0 polycount verified')
    expect(texts).toContain('Rig pauldrons')
  })
})

describe('Workbench pinnedWork preference validation', () => {
  it('caps at 6, deduplicates, strips unsafe links, and upgrades older profiles cleanly', () => {
    expect(DEFAULT_PREFS.pinnedWork).toEqual([])
    const dirty = [
      { kind: 'file', id: 1, label: '  hero.glb  ', href: '/files/1' },
      { kind: 'file', id: 1, label: 'duplicate', href: '/files/1' },
      { kind: 'asset', id: 2, label: 'Bad link', href: 'https://evil.example/x' },
      { kind: 'asset', id: 3, label: 'Proto link', href: '//evil.example' },
      { kind: 'bogus', id: 4, label: 'Bad kind', href: '/files/4' },
      { kind: 'task', id: -5, label: 'Bad id', href: '/tasks/5' },
      { kind: 'version', id: 10, label: 'v10', href: '/versions/10' },
      { kind: 'asset', id: 11, label: 'a11', href: '/assets/11' },
      { kind: 'task', id: 12, label: 't12', href: '/tasks/12' },
      { kind: 'file', id: 13, label: 'f13', href: '/files/13' },
      { kind: 'file', id: 14, label: 'f14', href: '/files/14' },
      { kind: 'file', id: 15, label: 'over limit', href: '/files/15' },
    ]
    const clean = cleanPinnedWork(dirty)
    expect(clean).toHaveLength(MAX_PINNED_WORK)
    expect(clean[0]).toEqual({ kind: 'file', id: 1, label: 'hero.glb', href: '/files/1' })
    expect(clean.map((x) => `${x.kind}:${x.id}`)).not.toContain('asset:2')
    expect(clean.map((x) => `${x.kind}:${x.id}`)).not.toContain('file:15')

    const parsed = parsePrefs({ pinnedWork: dirty })
    expect(parsed.pinnedWork).toEqual(clean)
    expect(mergeInitialPrefs({ version: 1, density: 'compact' }).pinnedWork).toEqual([])
    expect(mergeInitialPrefs({ pinnedWork: dirty }).pinnedWork).toEqual(clean)
  })
})
