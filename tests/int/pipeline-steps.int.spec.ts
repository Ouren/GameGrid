/**
 * Tests Wave 4B-1 Pipeline Schema, `tasks.step`/`blockedBy` cycle rejection,
 * warn-only blocked status transitions, `applyPipelineTemplate` idempotency, and `versions.step`.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applyPipelineTemplate, getProjectPipeline } from '@/model/pipeline'
import { DEFAULT_PIPELINE_CONFIG, detectDependencyCycle, isTaskBlocked, parseProjectPipeline } from '@/model/pipelineSchema'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

describe('pipelineSchema pure helpers', () => {
  it('merges project pipeline overrides over default game studio presets without legacy shims', () => {
    const def = parseProjectPipeline(null)
    expect(def.byAssetType.character?.steps.map((s) => s.id)).toEqual(
      DEFAULT_PIPELINE_CONFIG.byAssetType.character!.steps.map((s) => s.id),
    )

    const custom = parseProjectPipeline({
      byAssetType: {
        prop: { steps: [{ id: 'whitebox', label: 'Whitebox' }, { id: 'final', label: 'Final' }] },
      },
    })
    expect(custom.byAssetType.prop?.steps.map((s) => s.id)).toEqual(['whitebox', 'final'])
    expect(custom.byAssetType.character?.steps.length).toBeGreaterThan(3)
  })

  it('detects dependency cycles and computes warn-only blocked status', () => {
    const graph = new Map<number, number[]>([
      [1, []],
      [2, [1]],
      [3, [2]],
    ])
    expect(detectDependencyCycle(1, [3], graph)).toEqual([1, 3, 2, 1])
    expect(detectDependencyCycle(2, [2], graph)).toEqual([2, 2])
    expect(detectDependencyCycle(4, [3], graph)).toBeNull()

    const statusMap = new Map<number, string>([
      [1, 'done'],
      [2, 'in-progress'],
      [3, 'cancelled'],
    ])
    expect(isTaskBlocked([1, 3], statusMap)).toEqual({ blocked: false, openBlockers: [] })
    expect(isTaskBlocked([1, 2], statusMap)).toEqual({ blocked: true, openBlockers: [2] })
  })
})

tempDb('gg-pipeline-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('Pipeline template & tasks.blockedBy cycle validation (Payload SQLite)', () => {
  it('applies sequential step tasks idempotently and rejects circular blockedBy while keeping advance warn-only', async () => {
    const proj = await payload.create({
      collection: 'projects',
      data: {
        name: 'PipelineProj',
        settings: {
          pipeline: {
            schema: 1,
            byAssetType: {
              prop: {
                steps: [
                  { id: 'blockout', label: 'Blockout' },
                  { id: 'texture', label: 'Texture' },
                  { id: 'engine', label: 'Engine' },
                ],
              },
            },
          },
        },
      } as never,
    })

    const pipeline = await getProjectPipeline(payload, Number(proj.id))
    expect(pipeline.byAssetType.prop?.steps.map((s) => s.id)).toEqual(['blockout', 'texture', 'engine'])

    const propAsset = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'SciFiCrate', assetType: 'prop', status: 'todo' },
    })

    const first = await applyPipelineTemplate(payload, {
      projectId: Number(proj.id),
      assetId: Number(propAsset.id),
    })
    expect(first.createdTaskIds).toHaveLength(3)
    expect(first.skippedSteps).toEqual([])

    const [tBlockout, _tTexture, tEngine] = first.createdTaskIds as [number, number, number]

    // Second run is idempotent
    const second = await applyPipelineTemplate(payload, {
      projectId: Number(proj.id),
      assetId: Number(propAsset.id),
    })
    expect(second.createdTaskIds).toEqual([])
    expect(second.skippedSteps).toEqual(['blockout', 'texture', 'engine'])

    // Verify self-block and 3-node cycle are rejected with ValidationError on blockedBy
    await expect(
      payload.update({
        collection: 'tasks',
        id: tBlockout,
        data: { blockedBy: [tBlockout] } as never,
      }),
    ).rejects.toMatchObject({
      data: { errors: [{ path: 'blockedBy', message: expect.stringMatching(/itself/i) }] },
    })

    await expect(
      payload.update({
        collection: 'tasks',
        id: tBlockout,
        data: { blockedBy: [tEngine] } as never,
      }),
    ).rejects.toMatchObject({
      data: { errors: [{ path: 'blockedBy', message: expect.stringMatching(/Circular/i) }] },
    })

    // Warn-only: advancing tEngine while tTexture is still 'todo' succeeds!
    const advanced = await payload.update({
      collection: 'tasks',
      id: tEngine,
      data: { status: 'in-progress' },
    })
    expect(advanced.status).toBe('in-progress')

    // Versions store step cleanly
    const f = await mkFile(payload)
    const v = await mkVersion(payload, propAsset.id, [f.id], { step: 'texture' })
    expect((v as { step?: string }).step).toBe('texture')
  })
})
