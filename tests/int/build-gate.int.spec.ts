/**
 * Wave 4 tests: Project-Wide Build Ship-Gate (`evaluateProjectBuildGate`, `formatBuildGateMarkdown`)
 * and `GET /runtime/readiness/report` HTTP route.
 */
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

import { GET as reportGet } from '@/app/(frontend)/runtime/readiness/report/route'
import { evaluateProjectBuildGate, formatBuildGateMarkdown } from '@/model/buildGate'
import { replaceReferences, resolveReferencesOf } from '@/model/references'
import { setReviewStatus } from '@/model/review'
import { currentOs } from '@/storage'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-build-gate-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
  ;(globalThis as { __ggPayload?: Payload }).__ggPayload = payload
})

afterAll(async () => {
  ;(globalThis as { __ggPayload?: Payload }).__ggPayload = undefined
  await payload?.destroy?.()
})

async function makeProject(name: string) {
  const project = await payload.create({ collection: 'projects', data: { name } })
  const source = await payload.create({
    collection: 'folder-sources',
    data: {
      project: project.id,
      name: `${name}-src`,
      mappings: { [currentOs()]: path.join(os.tmpdir(), `gg-gate-${name}`) },
      caseSensitive: 'auto',
    } as never,
  })
  return { projectId: Number(project.id), sourceId: String(source.id) }
}

describe('Project Build Ship Gate & Markdown Report', () => {
  it('computes ready -> warn -> blocked verdicts, deduplicates blockers, and serves Markdown/JSON reports', async () => {
    const { projectId, sourceId } = await makeProject('ShipGateDemo')
    const asset = await payload.create({
      collection: 'assets',
      data: { project: projectId, name: 'TowerProps', assetType: 'prop', status: 'review' },
    })

    const meshOk = await mkFile(payload, { sourceId, name: 'pillar.glb', relPath: 'art/pillar.glb', ext: 'glb' })
    const meshBad = await mkFile(payload, { sourceId, name: 'boss.glb', relPath: 'art/boss.glb', ext: 'glb' })

    const levelReady = await mkFile(payload, { sourceId, name: 'level_01.tscn', relPath: 'levels/level_01.tscn', ext: 'tscn', assetType: 'scene' })
    await replaceReferences(payload, {
      sourceFileId: String(levelReady.id),
      analyzer: 'godot',
      refs: [{ kind: 'resource', targetPath: 'art/pillar.glb' }],
    })
    await resolveReferencesOf(payload, String(levelReady.id))

    const vApproved = await mkVersion(payload, asset.id, [meshOk.id, levelReady.id], { number: 1 })
    await setReviewStatus(payload, vApproved.id, 'approved')

    const readyGate = await evaluateProjectBuildGate(payload, projectId, { todayIso: '2026-12-14' })
    expect(readyGate.verdict).toBe('ready')
    expect(readyGate.totalLevels).toBe(1)
    expect(readyGate.totalMissing).toBe(0)
    expect(readyGate.allUnapprovedVersionIds).toEqual([])

    // Pending version + warning state
    const vPending = await mkVersion(payload, asset.id, [meshBad.id], { number: 2 })
    const levelBlocked = await mkFile(payload, { sourceId, name: 'level_02.tscn', relPath: 'levels/level_02.tscn', ext: 'tscn', assetType: 'scene' })
    await replaceReferences(payload, {
      sourceFileId: String(levelBlocked.id),
      analyzer: 'godot',
      refs: [
        { kind: 'resource', targetPath: 'art/boss.glb' },
        { kind: 'resource', targetPath: 'art/missing_statue.glb' },
      ],
    })
    await resolveReferencesOf(payload, String(levelBlocked.id))

    await setReviewStatus(payload, vPending.id, 'needs-changes', { note: 'Fix UVs' })

    await payload.create({
      collection: 'tasks',
      data: { project: projectId, title: 'Fix boss collider', status: 'blocked', dueDate: '2026-12-01' } as never,
    })

    const blockedGate = await evaluateProjectBuildGate(payload, projectId, { todayIso: '2026-12-14' })
    expect(blockedGate.verdict).toBe('blocked')
    expect(blockedGate.totalLevels).toBe(2)
    expect(blockedGate.totalMissing).toBe(1)
    expect(blockedGate.totalNeedsChanges).toBe(1)
    expect(blockedGate.blockedTasks).toBe(1)
    expect(blockedGate.overdueTasks).toBe(1)
    expect(blockedGate.allUnapprovedVersionIds).toEqual([Number(vPending.id)])
    expect(blockedGate.levels[0]!.relPath).toBe('levels/level_02.tscn')
    expect(blockedGate.levels[0]!.verdict).toBe('blocked')
    expect(blockedGate.levels[1]!.verdict).toBe('ready')

    const md = formatBuildGateMarkdown(blockedGate, 'ShipGateDemo')
    expect(md).toContain('# Ship Gate Report — ShipGateDemo')
    expect(md).toContain('**Verdict:** BLOCKED')
    expect(md).toContain('levels/level_02.tscn')
    expect(md).toContain('art/missing_statue.glb')

    const mdRes = await reportGet(new NextRequest(`http://127.0.0.1/runtime/readiness/report?project=${projectId}&format=md&download=1`))
    expect(mdRes.status).toBe(200)
    expect(mdRes.headers.get('content-type')).toContain('text/markdown')
    expect(mdRes.headers.get('content-disposition')).toContain('ship-report.md')
    expect(await mdRes.text()).toContain('# Ship Gate Report — ShipGateDemo')

    const jsonRes = await reportGet(new NextRequest(`http://127.0.0.1/runtime/readiness/report?project=${projectId}&format=json`))
    expect(jsonRes.status).toBe(200)
    const body = (await jsonRes.json()) as { gate: { verdict: string } }
    expect(body.gate.verdict).toBe('blocked')
  })
})
