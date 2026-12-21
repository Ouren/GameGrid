import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseGlb } from '@/analysis/gltf'
import { POST as demoProjectPost } from '@/app/(frontend)/runtime/demo-project/route'
import { isCodeFile } from '@/lib/codeFiles'
import { DEMO_PATHS } from '@/model/demoManifest'
import { reallyDeleteProject } from '@/model/entityLifecycle'
import {
  DEMO_PLAYLIST_NAME,
  DEMO_PROJECT_NAME,
  DEMO_SOURCE_NAME,
  loadOrCreateDemoProject,
} from '@/model/demoProject'
import { currentOs } from '@/storage'
import { within } from '@/storage/appData'
import { DEMO_FOLDER_NAME, materializeDemoProject, resolveDemoProjectDir } from '@/storage/demoProject'
import { readSetupState, setupStatePath } from '@/storage/setupState'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-demo-project-db-')
const sandboxTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-demo-project-fs-'))
const userDataDir = path.join(sandboxTmp, 'user-data')
fs.mkdirSync(userDataDir, { recursive: true })
const prevUserDataDir = process.env.GG_USER_DATA_DIR
const prevDemoDir = process.env.GG_DEMO_DIR
process.env.GG_USER_DATA_DIR = userDataDir
delete process.env.GG_DEMO_DIR

let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
  if (prevUserDataDir === undefined) delete process.env.GG_USER_DATA_DIR
  else process.env.GG_USER_DATA_DIR = prevUserDataDir
  if (prevDemoDir === undefined) delete process.env.GG_DEMO_DIR
  else process.env.GG_DEMO_DIR = prevDemoDir
  fs.rmSync(sandboxTmp, { recursive: true, force: true })
})

describe('materializeDemoProject', () => {
  it('resolves demo directory as a sibling outside GG_USER_DATA_DIR and rejects paths inside app data', async () => {
    const resolved = await resolveDemoProjectDir()
    expect(resolved).toBe(path.join(path.dirname(userDataDir), DEMO_FOLDER_NAME))
    expect(within(userDataDir, resolved)).toBe(false)

    await expect(resolveDemoProjectDir({ demoDir: path.join(userDataDir, 'inside') })).rejects.toThrow()

    const rootDir = path.parse(userDataDir).root
    const fromRoot = await resolveDemoProjectDir({ userDataDir: rootDir })
    expect(fromRoot).toBe(path.join(os.tmpdir(), 'gamegrid-demo'))
  })

  it('writes valid PNG, GLB, WAV, and Godot 4 files with zero code files', async () => {
    const mat = await materializeDemoProject()
    expect(within(userDataDir, mat.dir)).toBe(false)
    expect(mat.totalBytes).toBeGreaterThan(1000)
    expect(mat.totalBytes).toBeLessThan(100_000)
    expect(mat.files).toEqual([
      'project.godot',
      'textures/crate_albedo.png',
      'textures/crate_normal.png',
      'textures/hero_sheet.png',
      'models/sci_fi_crate.glb',
      'materials/crate_metal.tres',
      'scenes/arena_01.tscn',
      'scenes/hud_panel.tscn',
      'audio/laser_shot.wav',
      'config/weapons.json',
      'config/arena_rules.yaml',
    ])

    for (const rel of mat.files) {
      expect(isCodeFile(rel), `unexpected code file: ${rel}`).toBe(false)
      expect(fs.existsSync(path.join(mat.dir, ...rel.split('/')))).toBe(true)
    }

    // PNG signatures and IHDR dimensions
    const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    const checkPng = (rel: string, width: number, height: number) => {
      const buf = fs.readFileSync(path.join(mat.dir, ...rel.split('/')))
      expect(buf.subarray(0, 8).equals(pngSig)).toBe(true)
      expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR')
      expect(buf.readUInt32BE(16)).toBe(width)
      expect(buf.readUInt32BE(20)).toBe(height)
    }
    checkPng('textures/crate_albedo.png', 64, 64)
    checkPng('textures/crate_normal.png', 64, 64)
    checkPng('textures/hero_sheet.png', 128, 64)

    // Minimal GLB unit cube
    const glbBuf = fs.readFileSync(path.join(mat.dir, 'models', 'sci_fi_crate.glb'))
    const glb = parseGlb(glbBuf)
    expect(glb.bin).not.toBeNull()
    expect((glb.json.materials as unknown[]).length).toBe(1)
    expect((glb.json.accessors as { count: number }[])[0]?.count).toBe(24)
    expect((glb.json.accessors as { count: number }[])[3]?.count).toBe(36)

    // PCM WAV (16-bit mono 22050 Hz)
    const wavBuf = fs.readFileSync(path.join(mat.dir, 'audio', 'laser_shot.wav'))
    expect(wavBuf.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(wavBuf.subarray(8, 12).toString('ascii')).toBe('WAVE')
    expect(wavBuf.readUInt16LE(20)).toBe(1) // PCM
    expect(wavBuf.readUInt16LE(22)).toBe(1) // mono
    expect(wavBuf.readUInt32LE(24)).toBe(22050)
    expect(wavBuf.readUInt16LE(34)).toBe(16)

    // Godot 4 text sanity
    const arenaTscn = fs.readFileSync(path.join(mat.dir, 'scenes', 'arena_01.tscn'), 'utf8')
    expect(arenaTscn).toContain('res://models/sci_fi_crate.glb')
    expect(arenaTscn).toContain('res://materials/crate_metal.tres')
    expect(arenaTscn).toContain('res://textures/missing_decal.png')
    const weapons = JSON.parse(fs.readFileSync(path.join(mat.dir, 'config', 'weapons.json'), 'utf8')) as { weapons: unknown[] }
    expect(weapons.weapons.length).toBeGreaterThanOrEqual(2)
  })
})

describe('loadOrCreateDemoProject', () => {
  it('scans files, resolves refs, detects intentional missing ref, seeds entities, and is idempotent', async () => {
    const first = await loadOrCreateDemoProject(payload)
    expect(first.ok).toBe(true)
    expect(first.created).toBe(true)
    expect(first.projectName).toBe(DEMO_PROJECT_NAME)
    expect(first.fileCount).toBe(11)

    // Folder source belongs to the demo project
    const sourceDoc = await payload.findByID({ collection: 'folder-sources', id: first.sourceId, depth: 0 })
    expect(sourceDoc.name).toBe(DEMO_SOURCE_NAME)
    expect(Number(sourceDoc.project)).toBe(first.projectId)

    // Indexed files map
    const filesRes = await payload.find({
      collection: 'files',
      where: { sourceId: { equals: first.sourceId } },
      limit: 50,
      depth: 0,
    })
    const byPath = new Map(filesRes.docs.map((f) => [String(f.relPath), String(f.id)]))
    expect(byPath.size).toBe(11)
    for (const f of filesRes.docs) {
      expect(f.class).not.toBe('code')
    }

    // Metadata populated by analyzers
    const glbMeta = await payload.find({
      collection: 'file-metadata',
      where: { and: [{ fileRecordId: { equals: byPath.get('models/sci_fi_crate.glb') } }, { analyzer: { equals: 'gltf' } }] },
      limit: 1,
      depth: 0,
    })
    expect(glbMeta.docs.length).toBe(1)
    expect(glbMeta.docs[0]?.error).toBeNull()

    // References from arena_01.tscn and crate_metal.tres
    const arenaRefs = await payload.find({
      collection: 'file-references',
      where: { sourceFileId: { equals: byPath.get('scenes/arena_01.tscn') } },
      limit: 20,
      depth: 0,
    })
    const crateGlbRef = arenaRefs.docs.find((r) => r.targetPath === 'models/sci_fi_crate.glb')
    const crateMatRef = arenaRefs.docs.find((r) => r.targetPath === 'materials/crate_metal.tres')
    const missingRef = arenaRefs.docs.find((r) => r.targetPath === 'textures/missing_decal.png')
    expect(crateGlbRef?.targetFileId).toBe(byPath.get('models/sci_fi_crate.glb'))
    expect(crateMatRef?.targetFileId).toBe(byPath.get('materials/crate_metal.tres'))
    expect(missingRef).toBeDefined()
    expect(missingRef?.targetFileId ?? null).toBeNull()

    const matRefs = await payload.find({
      collection: 'file-references',
      where: { sourceFileId: { equals: byPath.get('materials/crate_metal.tres') } },
      limit: 20,
      depth: 0,
    })
    expect(matRefs.docs.find((r) => r.targetPath === 'textures/crate_albedo.png')?.targetFileId).toBe(byPath.get('textures/crate_albedo.png'))
    expect(matRefs.docs.find((r) => r.targetPath === 'textures/crate_normal.png')?.targetFileId).toBe(byPath.get('textures/crate_normal.png'))

    const hudRefs = await payload.find({
      collection: 'file-references',
      where: { sourceFileId: { equals: byPath.get('scenes/hud_panel.tscn') } },
      limit: 20,
      depth: 0,
    })
    expect(hudRefs.docs.find((r) => r.targetPath === 'textures/hero_sheet.png')?.targetFileId).toBe(byPath.get('textures/hero_sheet.png'))

    // Seeded entities
    const assets = await payload.find({
      collection: 'assets',
      where: { project: { equals: first.projectId } },
      limit: 20,
      depth: 0,
    })
    expect(assets.docs.map((a) => a.name).sort()).toEqual(['Arena 01 Level', 'Sci-Fi Crate'])
    const crateAsset = assets.docs.find((a) => a.name === 'Sci-Fi Crate')!
    const arenaAsset = assets.docs.find((a) => a.name === 'Arena 01 Level')!

    const crateVersions = await payload.find({
      collection: 'versions',
      where: { asset: { equals: crateAsset.id } },
      limit: 10,
      depth: 0,
    })
    const arenaVersions = await payload.find({
      collection: 'versions',
      where: { asset: { equals: arenaAsset.id } },
      limit: 10,
      depth: 0,
    })
    expect(crateVersions.docs.length).toBe(1)
    expect(crateVersions.docs[0]?.reviewStatus).toBe('pending')
    expect(arenaVersions.docs.length).toBe(1)
    expect(arenaVersions.docs[0]?.reviewStatus).toBe('approved')

    const playlists = await payload.find({
      collection: 'playlists',
      where: { project: { equals: first.projectId } },
      limit: 10,
      depth: 0,
    })
    expect(playlists.docs.length).toBe(1)
    expect(playlists.docs[0]?.name).toBe(DEMO_PLAYLIST_NAME)
    expect(playlists.docs[0]?.versionIds).toEqual([Number(crateVersions.docs[0]?.id)])

    const tasks = await payload.find({
      collection: 'tasks',
      where: { project: { equals: first.projectId } },
      limit: 20,
      depth: 0,
    })
    expect(tasks.docs.map((t) => t.title).sort()).toEqual([
      'Check Arena 01 triangle budget',
      'Fix missing arena decal reference',
      'Review crate metal material',
    ])

    // Second call must be completely idempotent
    const second = await loadOrCreateDemoProject(payload)
    expect(second.ok).toBe(true)
    expect(second.created).toBe(false)
    expect(second.projectId).toBe(first.projectId)
    expect(second.sourceId).toBe(first.sourceId)
    expect(second.fileCount).toBe(11)

    expect((await payload.count({ collection: 'projects', where: { name: { equals: DEMO_PROJECT_NAME } } })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'folder-sources', where: { name: { equals: DEMO_SOURCE_NAME } } })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'assets', where: { project: { equals: first.projectId } } })).totalDocs).toBe(2)
    expect((await payload.count({ collection: 'versions', where: { asset: { in: [crateAsset.id, arenaAsset.id] } } })).totalDocs).toBe(2)
    expect((await payload.count({ collection: 'playlists', where: { project: { equals: first.projectId } } })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'tasks', where: { project: { equals: first.projectId } } })).totalDocs).toBe(3)
  })

  it('refuses cross-origin POST requests to /runtime/demo-project', async () => {
    const req = new Request('http://127.0.0.1:3000/runtime/demo-project', {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin: 'https://evil.example' },
    })
    const res = await demoProjectPost(req)
    expect(res.status).toBe(403)
  })

  it('marks setup complete only after demo creation succeeds when completeSetup is true', async () => {
    const stateFile = setupStatePath(userDataDir)
    if (fs.existsSync(stateFile)) fs.rmSync(stateFile, { force: true })
    expect(readSetupState(userDataDir)).toBeNull()

    // Failure case: point GG_DEMO_DIR inside GG_USER_DATA_DIR so loadOrCreateDemoProject rejects.
    const prevDemo = process.env.GG_DEMO_DIR
    process.env.GG_DEMO_DIR = path.join(userDataDir, 'forbidden-demo')
    try {
      const failReq = new Request('http://127.0.0.1:3000/runtime/demo-project', {
        method: 'POST',
        headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' },
        body: JSON.stringify({ completeSetup: true }),
      })
      const failRes = await demoProjectPost(failReq)
      expect(failRes.status).toBe(500)
      expect(readSetupState(userDataDir)).toBeNull()
    } finally {
      if (prevDemo === undefined) delete process.env.GG_DEMO_DIR
      else process.env.GG_DEMO_DIR = prevDemo
    }

    // Success case: setup state is written after demo creation succeeds.
    const okReq = new Request('http://127.0.0.1:3000/runtime/demo-project', {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' },
      body: JSON.stringify({ completeSetup: true }),
    })
    const okRes = await demoProjectPost(okReq)
    expect(okRes.status).toBe(200)
    expect(readSetupState(userDataDir)?.completed).toBe(true)
    expect(DEMO_PATHS.arenaScene).toBe('scenes/arena_01.tscn')
  })

  it('serializes concurrent calls without creating duplicate projects or hijacking foreign sources', async () => {
    // Delete any existing demo project so concurrent calls race from cold start.
    const existing = await payload.find({
      collection: 'projects',
      where: { name: { equals: DEMO_PROJECT_NAME } },
      limit: 10,
      depth: 0,
    })
    for (const p of existing.docs) {
      const del = await reallyDeleteProject(payload, Number(p.id), { expectedName: DEMO_PROJECT_NAME })
      expect(del.ok).toBe(true)
    }

    // Bug #5: unrelated project owning a folder source with DEMO_SOURCE_NAME must never be hijacked
    const otherProj = await payload.create({
      collection: 'projects',
      data: { name: 'User Real Game' },
      depth: 0,
    })
    const otherSource = await payload.create({
      collection: 'folder-sources',
      data: { name: DEMO_SOURCE_NAME, project: otherProj.id, mappings: { [currentOs()]: '/real/game' } } as never,
      depth: 0,
    })

    // Bug #4: concurrent calls share one singleflight execution
    const [r1, r2] = await Promise.all([loadOrCreateDemoProject(payload), loadOrCreateDemoProject(payload)])
    expect(r1.projectId).toBe(r2.projectId)
    expect(r1.sourceId).toBe(r2.sourceId)
    expect(r1.sourceId).not.toBe(String(otherSource.id))

    const demoCount = await payload.count({ collection: 'projects', where: { name: { equals: DEMO_PROJECT_NAME } } })
    expect(demoCount.totalDocs).toBe(1)

    const reloadedOtherSource = await payload.findByID({ collection: 'folder-sources', id: otherSource.id, depth: 0 })
    expect(Number(reloadedOtherSource.project)).toBe(Number(otherProj.id))
    expect((reloadedOtherSource.mappings as Record<string, string>)[currentOs()]).toBe('/real/game')
  })
})
