import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { captureProjectTelemetry, computeTelemetryDeltas, getProjectTelemetry } from '@/model/telemetry'
import { currentOs } from '@/storage'
import { identityKey } from '@/storage/paths'
import { appendTelemetryPoint, clearTelemetryHistory, MAX_TELEMETRY_POINTS, readTelemetryHistory } from '@/storage/telemetryStore'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-telemetry-db-')
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-telemetry-ud-'))
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
  fs.rmSync(ud, { recursive: true, force: true })
})

describe('Historical Telemetry', () => {
  it('computes live metrics, records snapshots, computes deltas, and enforces the 200-snapshot cap', async () => {
    const proj = await payload.create({ collection: 'projects', data: { name: 'TelProj' } })
    const src = await payload.create({
      collection: 'folder-sources',
      data: { name: 'Art', project: proj.id, mappings: { [currentOs()]: 'Z:/fake-tel' }, caseSensitive: 'auto' },
    })
    const f1 = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'hero.glb',
      name: 'hero.glb',
      ext: 'glb',
      assetType: 'model',
      identityKey: identityKey('hero.glb', false),
      size: 4096,
    })
    await payload.create({
      collection: 'file-metadata',
      data: {
        fileRecordId: String(f1.id),
        analyzer: 'gltf',
        analyzerVersion: 1,
        checksum: 'abc',
        analyzedAt: new Date().toISOString(),
        data: { triangles: 12000, vertices: 8000 },
      },
    })
    const asset = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'Hero', assetType: 'character', status: 'todo', files: [f1.id] },
    })
    await payload.create({
      collection: 'versions',
      data: { asset: asset.id, files: [f1.id], reviewStatus: 'approved' } as never,
    })

    const snap1 = await captureProjectTelemetry(payload, proj.id, { label: 'Alpha', userDataDir: ud })
    expect(snap1.snapshot.totalFiles).toBe(1)
    expect(snap1.snapshot.diskBytes).toBe(4096)
    expect(snap1.snapshot.totalTriangles).toBe(12000)

    await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'boss.glb',
      name: 'boss.glb',
      ext: 'glb',
      assetType: 'model',
      identityKey: identityKey('boss.glb', false),
      size: 8192,
    })
    const summary = await getProjectTelemetry(payload, proj.id, ud)
    expect(summary.live.diskBytes).toBe(12288)
    expect(summary.deltas).toMatchObject({
      hasBaseline: true,
      baselineLabel: 'Alpha',
      diskDeltaBytes: 8192,
    })

    const noBase = computeTelemetryDeltas([], summary.live)
    expect(noBase.hasBaseline).toBe(false)

    // Enforce 200-snapshot cap
    clearTelemetryHistory(proj.id, ud)
    for (let i = 0; i < MAX_TELEMETRY_POINTS + 15; i++) {
      appendTelemetryPoint(
        proj.id,
        {
          totalFiles: i,
          diskBytes: i * 100,
          estimatedVramBytes: 0,
          totalTriangles: 0,
          versionsTotal: 0,
          versionsApproved: 0,
          approvalPct: 0,
          staleExportCount: 0,
        },
        { userDataDir: ud },
      )
    }
    const capped = readTelemetryHistory(proj.id, ud)
    expect(capped).toHaveLength(MAX_TELEMETRY_POINTS)
    expect(capped[0]!.totalFiles).toBe(15)
  })
})
