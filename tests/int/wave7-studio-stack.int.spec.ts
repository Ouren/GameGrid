/**
 * Wave 7 tests:
 *  - `computeSpriteFrameRect` sprite sheet slicer coordinates & wrap-around
 *  - `evaluateMeshHygiene` & `meshHygieneAudit` end-to-end
 *  - `computeVersionProgression` & `loadAssetVersionProgression` multi-version delta rollup
 */
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

import { evaluateMeshHygiene, meshHygieneAudit } from '@/audits/meshHygiene'
import { runPage, startAudit } from '@/audits/run'
import { computeSpriteFrameRect } from '@/components/preview/textureInspectorMath'
import { computeVersionProgression, loadAssetVersionProgression } from '@/model/versionProgression'
import { setReviewStatus } from '@/model/review'
import { currentOs } from '@/storage'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-wave7-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

async function makeProject(name: string) {
  const project = await payload.create({ collection: 'projects', data: { name } })
  const source = await payload.create({
    collection: 'folder-sources',
    data: {
      project: project.id,
      name: `${name}-src`,
      mappings: { [currentOs()]: path.join(os.tmpdir(), `gg-wave7-${name}`) },
      caseSensitive: 'auto',
    } as never,
  })
  return { projectId: Number(project.id), sourceId: String(source.id) }
}

describe('computeSpriteFrameRect', () => {
  it('computes crop rects cleanly and wraps out-of-range frame indices', () => {
    expect(computeSpriteFrameRect(256, 128, 4, 2, 0)).toEqual({
      sx: 0,
      sy: 0,
      sw: 64,
      sh: 64,
      frameIndex: 0,
      frameCount: 8,
      col: 0,
      row: 0,
    })
    expect(computeSpriteFrameRect(256, 128, 4, 2, 5)).toEqual({
      sx: 64,
      sy: 64,
      sw: 64,
      sh: 64,
      frameIndex: 5,
      frameCount: 8,
      col: 1,
      row: 1,
    })
    expect(computeSpriteFrameRect(256, 128, 4, 2, -1)).toMatchObject({ frameIndex: 7, col: 3, row: 1 })
    expect(computeSpriteFrameRect(0, 128, 4, 2, 0)).toBeNull()
    expect(computeSpriteFrameRect(8, 8, 16, 1, 0)).toBeNull()
  })
})

describe('mesh hygiene audit', () => {
  it('flags high-poly, excessive materials/bones, missing glTF images, heavy OBJ, and uncompressed heavy glTF', () => {
    const gltfBad = evaluateMeshHygiene(
      { id: 1, sourceId: '1', relPath: 'chars/boss.glb', assetType: 'gltf', size: 8 * 1024 * 1024 },
      [
        {
          analyzer: 'gltf',
          data: {
            triangles: 150_000,
            materials: 12,
            joints: 160,
            missingImages: ['tex/missing_albedo.png'],
          },
        },
      ],
    )
    expect(gltfBad.map((f) => f.code)).toEqual([
      'high-poly-mesh',
      'excessive-materials',
      'excessive-bones',
      'missing-gltf-textures',
      'uncompressed-heavy-gltf',
    ])

    const objHeavy = evaluateMeshHygiene(
      { id: 2, sourceId: '1', relPath: 'sculpts/statue.obj', assetType: 'obj', size: 12 * 1024 * 1024 },
      [{ analyzer: 'obj', data: { faces: 20_000 } }],
    )
    expect(objHeavy.map((f) => f.code)).toEqual(['heavy-uncompressed-mesh'])

    // Nanite Unreal asset is exempt from high-poly-mesh, and clean Draco GLB passes cleanly.
    const naniteMesh = evaluateMeshHygiene(
      { id: 3, sourceId: '1', relPath: 'env/cliff.uasset', assetType: 'uasset', size: 5_000_000 },
      [{ analyzer: 'unreal', data: { assetClass: 'StaticMesh', naniteEnabled: true, triangles: 250_000, materials: 2 } }],
    )
    expect(naniteMesh).toEqual([])

    const cleanDraco = evaluateMeshHygiene(
      { id: 4, sourceId: '1', relPath: 'props/crate.glb', assetType: 'gltf', size: 6 * 1024 * 1024 },
      [{ analyzer: 'gltf', data: { triangles: 60_000, materials: 2, draco: true } }],
    )
    expect(cleanDraco).toEqual([])
  })

  it('runs end-to-end through the audit runner against Payload', async () => {
    const { projectId, sourceId } = await makeProject('MeshAuditProj')
    const f = await mkFile(payload, { sourceId, name: 'boss.glb', relPath: 'chars/boss.glb', ext: 'glb', assetType: 'gltf', size: 6 * 1024 * 1024 })
    await payload.create({
      collection: 'file-metadata',
      data: {
        fileRecordId: String(f.id),
        analyzer: 'gltf',
        analyzerVersion: 1,
        checksum: 'm1',
        analyzedAt: new Date().toISOString(),
        data: { triangles: 120_000, materials: 10, draco: true },
      },
    })

    const { runId, done } = await startAudit(payload, meshHygieneAudit.id, projectId)
    await done
    const page = await runPage(payload, runId, {})
    expect(page.findings.map((x) => x.code)).toEqual(['high-poly-mesh', 'excessive-materials'])
  })
})

describe('version spec progression', () => {
  it('computes deltas cleanly in pure helper and aggregates specs from real Payload DB versions newest-first', async () => {
    const pure = computeVersionProgression([
      { versionId: 10, number: 1, reviewStatus: 'needs-changes', fileCount: 2, totalBytes: 2_000_000, totalTriangles: 50_000, totalVramBytes: 4_000_000, createdAt: null },
      { versionId: 11, number: 2, reviewStatus: 'approved', fileCount: 2, totalBytes: 1_200_000, totalTriangles: 28_000, totalVramBytes: 2_000_000, createdAt: null },
    ])
    expect(pure.map((p) => [p.number, p.deltaTriangles, p.deltaBytes, p.deltaVramBytes])).toEqual([
      [2, -22_000, -800_000, -2_000_000],
      [1, null, null, null],
    ])

    const { projectId, sourceId } = await makeProject('ProgProj')
    const asset = await payload.create({
      collection: 'assets',
      data: { project: projectId, name: 'HeroShield', assetType: 'prop', status: 'review' },
    })
    const m1 = await mkFile(payload, { sourceId, name: 'shield_v1.glb', relPath: 'art/shield_v1.glb', ext: 'glb', size: 2_500_000 })
    const m2 = await mkFile(payload, { sourceId, name: 'shield_v2.glb', relPath: 'art/shield_v2.glb', ext: 'glb', size: 1_400_000 })
    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(m1.id), analyzer: 'gltf', analyzerVersion: 1, checksum: 's1', analyzedAt: new Date().toISOString(), data: { triangles: 40_000 } },
    })
    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(m2.id), analyzer: 'gltf', analyzerVersion: 1, checksum: 's2', analyzedAt: new Date().toISOString(), data: { triangles: 18_000 } },
    })

    const v1 = await mkVersion(payload, Number(asset.id), [Number(m1.id)], { number: 1 })
    const v2 = await mkVersion(payload, Number(asset.id), [Number(m2.id)], { number: 2 })
    await setReviewStatus(payload, Number(v1.id), 'needs-changes', { note: 'Too heavy' })
    await setReviewStatus(payload, Number(v2.id), 'approved', { note: 'LOD pass OK' })

    const loaded = await loadAssetVersionProgression(payload, Number(asset.id))
    expect(loaded).toHaveLength(2)
    expect(loaded[0]).toMatchObject({
      number: 2,
      reviewStatus: 'approved',
      totalTriangles: 18_000,
      deltaTriangles: -22_000,
      totalBytes: 1_400_000,
      deltaBytes: -1_100_000,
    })
    expect(loaded[1]).toMatchObject({
      number: 1,
      reviewStatus: 'needs-changes',
      totalTriangles: 40_000,
      deltaTriangles: null,
    })
  })
})
