/**
 * Wave 4 tests: Scene Breakdown & Outdated Dependency Detector (`evaluateSceneBreakdown`)
 * and `sceneBreakdownAudit` integration via `startAudit` / `runPage`.
 */
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

import { runPage, startAudit } from '@/audits/run'
import { STALE_TAG } from '@/indexer/exportLinks'
import { evaluateSceneBreakdown } from '@/model/breakdown'
import { publishFile } from '@/model/publish'
import { replaceReferences, resolveReferencesOf } from '@/model/references'
import { setReviewStatus } from '@/model/review'
import { applyDerivedTags } from '@/model/tags'
import { currentOs } from '@/storage'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-scene-breakdown-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('Scene Breakdown & Audit', () => {
  it('classifies missing, needs-changes, older-version, changed-since-publish, stale-export, and ok dependencies', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: 'BreakdownProj' } })
    const pid = Number(project.id)
    const source = await payload.create({
      collection: 'folder-sources',
      data: {
        project: pid,
        name: 'src',
        mappings: { [currentOs()]: path.join(os.tmpdir(), 'gg-breakdown-src') },
        caseSensitive: 'auto',
      } as never,
    })
    const sourceId = String(source.id)

    const assetOld = await payload.create({ collection: 'assets', data: { project: pid, name: 'Knight', assetType: 'character', status: 'review' } })
    const assetPub = await payload.create({ collection: 'assets', data: { project: pid, name: 'Shield', assetType: 'prop', status: 'review' } })
    const assetBad = await payload.create({ collection: 'assets', data: { project: pid, name: 'Banner', assetType: 'prop', status: 'review' } })

    await mkFile(payload, { sourceId, name: 'ok.glb', relPath: 'art/ok.glb', ext: 'glb' })
    const fOlderV1 = await mkFile(payload, { sourceId, name: 'knight_v1.glb', relPath: 'art/knight_v1.glb', ext: 'glb' })
    const fLatestV2 = await mkFile(payload, { sourceId, name: 'knight_v2.glb', relPath: 'art/knight_v2.glb', ext: 'glb' })
    const fPubChanged = await mkFile(payload, { sourceId, name: 'shield.glb', relPath: 'art/shield.glb', ext: 'glb' })
    const fNeedsFix = await mkFile(payload, { sourceId, name: 'banner.glb', relPath: 'art/banner.glb', ext: 'glb' })
    const fStale = await mkFile(payload, { sourceId, name: 'pillar.glb', relPath: 'art/pillar.glb', ext: 'glb' })

    // Old version vs new version
    await mkVersion(payload, assetOld.id, [fOlderV1.id], { number: 1 })
    const v2 = await mkVersion(payload, assetOld.id, [fLatestV2.id], { number: 2 })

    // Published then changed checksum on disk
    const vPub = await mkVersion(payload, assetPub.id, [fPubChanged.id], { number: 1 })
    await publishFile(payload, { versionId: vPub.id, fileId: fPubChanged.id })
    await payload.update({
      collection: 'files',
      id: fPubChanged.id,
      data: { checksum: 'sha256:' + 'f'.repeat(64) },
    })

    // Needs changes
    const vBad = await mkVersion(payload, assetBad.id, [fNeedsFix.id], { number: 1 })
    await setReviewStatus(payload, vBad.id, 'needs-changes', { note: 'Bad normals' })

    // Stale export tag
    await applyDerivedTags(payload, { relationTo: 'files', value: fStale.id }, 'export-links', [STALE_TAG])

    // Scene referencing all 7 targets (plus 1 missing)
    const scene = await mkFile(payload, { sourceId, name: 'citadel.tscn', relPath: 'scenes/citadel.tscn', ext: 'tscn', assetType: 'scene' })
    await replaceReferences(payload, {
      sourceFileId: String(scene.id),
      analyzer: 'godot',
      refs: [
        { kind: 'resource', targetPath: 'art/ok.glb' },
        { kind: 'resource', targetPath: 'art/knight_v1.glb' },
        { kind: 'resource', targetPath: 'art/shield.glb' },
        { kind: 'resource', targetPath: 'art/banner.glb' },
        { kind: 'resource', targetPath: 'art/pillar.glb' },
        { kind: 'resource', targetPath: 'art/gone.glb' },
      ],
    })
    await resolveReferencesOf(payload, String(scene.id))

    const result = await evaluateSceneBreakdown(payload, scene.id)
    expect(result.total).toBe(6)
    expect(result.issues).toBe(5)
    expect(result.counts).toEqual({
      missing: 1,
      'needs-changes': 1,
      'older-version': 1,
      'changed-since-publish': 1,
      'stale-export': 1,
      ok: 1,
    })
    const olderItem = result.items.find((i) => i.status === 'older-version')!
    expect(olderItem.latestVersionId).toBe(Number(v2.id))
    expect(olderItem.latestVersionNumber).toBe(2)

    // Run scene-breakdown audit and confirm missing refs are left to missing-references audit.
    const started = await startAudit(payload, 'scene-breakdown', pid)
    await started.done
    const page = await runPage(payload, started.runId, {})
    const codes = page.findings.map((f) => f.code).sort()
    expect(codes).toEqual([
      'breakdown-changed-since-publish',
      'breakdown-needs-changes',
      'breakdown-older-version',
      'breakdown-stale-export',
    ])
  })
})
