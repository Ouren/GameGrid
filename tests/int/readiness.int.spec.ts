/**
 * Tests Wave 2C Level Readiness engine (`listProjectLevels`, `findWorldPartitionActors`,
 * `evaluateLevelReadiness`) and `referencedDependenciesForFiles`.
 */
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

import { referencedDependenciesForFiles } from '@/components/app/assetActions'
import {
  evaluateLevelReadiness,
  findWorldPartitionActors,
  listProjectLevels,
  worldPartitionActorPrefixes,
} from '@/model/readiness'
import { replaceReferences, resolveReferencesOf } from '@/model/references'
import { setReviewStatus } from '@/model/review'
import { currentOs } from '@/storage'
import { identityKey } from '@/storage/paths'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-readiness-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
  ;(globalThis as { __ggPayload?: Payload }).__ggPayload = payload
})

afterAll(async () => {
  ;(globalThis as { __ggPayload?: Payload }).__ggPayload = undefined
  await payload?.destroy?.()
})

async function makeProjectWithSource(name: string) {
  const project = await payload.create({ collection: 'projects', data: { name } })
  const source = await payload.create({
    collection: 'folder-sources',
    data: {
      project: project.id,
      name: `${name}-src`,
      mappings: { [currentOs()]: path.join(os.tmpdir(), `gg-readiness-${name}`) },
      caseSensitive: 'auto',
    } as never,
  })
  return { projectId: Number(project.id), sourceId: String(source.id) }
}

async function createMeta(fileRecordId: string, analyzer: string, data: Record<string, unknown>) {
  return payload.create({
    collection: 'file-metadata',
    data: {
      fileRecordId,
      analyzer,
      analyzerVersion: 1,
      checksum: 'sha256:0',
      analyzedAt: new Date().toISOString(),
      data,
    } as never,
    overrideAccess: true,
  })
}

describe('worldPartitionActorPrefixes', () => {
  it('computes __ExternalActors__ and __ExternalObjects__ prefixes inside Content roots', () => {
    expect(worldPartitionActorPrefixes('Content/Maps/Level01.umap')).toEqual([
      'Content/__ExternalActors__/Maps/Level01/',
      'Content/__ExternalObjects__/Maps/Level01/',
    ])
    expect(worldPartitionActorPrefixes('Plugins/Biome/Content/Maps/Desert.umap')).toEqual([
      'Plugins/Biome/Content/__ExternalActors__/Maps/Desert/',
      'Plugins/Biome/Content/__ExternalObjects__/Maps/Desert/',
    ])
  })
})

describe('Level Readiness + Dependency Pack', () => {
  it('rolls up Godot .tscn dependencies, deduplicates shared textures, and packs dependencies', async () => {
    const { projectId, sourceId } = await makeProjectWithSource('GodotReadiness')

    const level = await mkFile(payload, {
      sourceId,
      relPath: 'scenes/world.tscn',
      name: 'world.tscn',
      ext: 'tscn',
      identityKey: identityKey('scenes/world.tscn', false),
      size: 400,
    })
    const hero = await mkFile(payload, {
      sourceId,
      relPath: 'models/hero.glb',
      name: 'hero.glb',
      ext: 'glb',
      identityKey: identityKey('models/hero.glb', false),
      size: 2000,
    })
    const prop = await mkFile(payload, {
      sourceId,
      relPath: 'models/prop.glb',
      name: 'prop.glb',
      ext: 'glb',
      identityKey: identityKey('models/prop.glb', false),
      size: 1000,
    })
    const sharedTex = await mkFile(payload, {
      sourceId,
      relPath: 'textures/shared.png',
      name: 'shared.png',
      ext: 'png',
      identityKey: identityKey('textures/shared.png', false),
      size: 5000,
    })

    await createMeta(String(level.id), 'godot', { kind: 'scene', nodeCount: 12 })
    await createMeta(String(hero.id), 'gltf', { triangles: 12_000, vertices: 8_000, meshes: 1, materials: 1 })
    await createMeta(String(prop.id), 'gltf', { triangles: 3_000, vertices: 2_000, meshes: 1, materials: 1 })
    // 1024x1024 RGBA8 w/ mipmaps = 1024 * 1024 * 4 * (4/3) = 5,592,405 bytes
    await createMeta(String(sharedTex.id), 'image', { width: 1024, height: 1024, hasAlpha: true })

    await replaceReferences(payload, {
      sourceFileId: String(level.id),
      analyzer: 'godot',
      refs: [
        { kind: 'external-resource', targetPath: 'models/hero.glb' },
        { kind: 'external-resource', targetPath: 'models/prop.glb' },
      ],
    })
    await replaceReferences(payload, {
      sourceFileId: String(hero.id),
      analyzer: 'gltf',
      refs: [{ kind: 'texture', targetPath: 'textures/shared.png' }],
    })
    await replaceReferences(payload, {
      sourceFileId: String(prop.id),
      analyzer: 'gltf',
      refs: [{ kind: 'texture', targetPath: 'textures/shared.png' }],
    })
    for (const f of [level, hero, prop]) await resolveReferencesOf(payload, String(f.id))

    const levels = await listProjectLevels(payload, projectId)
    expect(levels.map((l) => l.relPath)).toEqual(['scenes/world.tscn'])

    // Approve hero + sharedTex; leave prop pending; leave world.tscn untracked
    const assetA = await payload.create({
      collection: 'assets',
      data: { project: projectId, name: 'Hero', assetType: 'character', status: 'todo' },
    })
    const vHero = await mkVersion(payload, assetA.id, [hero.id, sharedTex.id])
    await setReviewStatus(payload, vHero.id, 'approved')

    const assetB = await payload.create({
      collection: 'assets',
      data: { project: projectId, name: 'Prop', assetType: 'prop', status: 'todo' },
    })
    const vProp = await mkVersion(payload, assetB.id, [prop.id])

    const report = await evaluateLevelReadiness(payload, projectId, level.id)
    expect(report).not.toBeNull()
    expect(report!.totalDependencies).toBe(4)
    expect(report!.approved).toBe(2)
    expect(report!.pending).toBe(1)
    expect(report!.untracked).toBe(1)
    expect(report!.approvalPct).toBe(50)
    expect(report!.unapprovedVersionIds).toEqual([Number(vProp.id)])
    // Shared texture counted ONCE
    expect(report!.perfRollup.meshCount).toBe(2)
    expect(report!.perfRollup.textureCount).toBe(1)
    expect(report!.perfRollup.totalTriangles).toBe(15_000)
    expect(report!.perfRollup.totalEstimatedVramBytes).toBe(5_592_405)
    expect(report!.perfRollup.totalSizeBytes).toBe(8400)

    // 1-click "Include referenced textures/materials" helper
    const pack = await referencedDependenciesForFiles([Number(hero.id)])
    expect(pack.ids).toEqual([Number(sharedTex.id)])
    expect(pack.names).toEqual(['shared.png'])
  })

  it('discovers UE World Partition OFPA actors, warns on ObjectRedirector, excludes code, and flags stale source-import without double counting', async () => {
    const { projectId, sourceId } = await makeProjectWithSource('UnrealReadiness')

    const umap = await mkFile(payload, {
      sourceId,
      relPath: 'Content/Maps/Main.umap',
      name: 'Main.umap',
      ext: 'umap',
      identityKey: identityKey('Content/Maps/Main.umap', false),
      size: 1000,
    })
    const actor = await mkFile(payload, {
      sourceId,
      relPath: 'Content/__ExternalActors__/Maps/Main/A/B/Actor01.uasset',
      name: 'Actor01.uasset',
      ext: 'uasset',
      identityKey: identityKey('Content/__ExternalActors__/Maps/Main/A/B/Actor01.uasset', false),
      size: 500,
    })
    const redirector = await mkFile(payload, {
      sourceId,
      relPath: 'Content/Props/SM_Chair_Redir.uasset',
      name: 'SM_Chair_Redir.uasset',
      ext: 'uasset',
      identityKey: identityKey('Content/Props/SM_Chair_Redir.uasset', false),
      size: 200,
    })
    const meshUasset = await mkFile(payload, {
      sourceId,
      relPath: 'Content/Props/SM_Chair.uasset',
      name: 'SM_Chair.uasset',
      ext: 'uasset',
      identityKey: identityKey('Content/Props/SM_Chair.uasset', false),
      size: 3000,
      mtimeMs: 1000,
    })
    const sourceFbx = await mkFile(payload, {
      sourceId,
      relPath: 'SourceArt/SM_Chair.fbx',
      name: 'SM_Chair.fbx',
      ext: 'fbx',
      identityKey: identityKey('SourceArt/SM_Chair.fbx', false),
      size: 9000,
      mtimeMs: 5000, // newer than meshUasset
    })
    await mkFile(payload, {
      sourceId,
      relPath: 'Source/MyGame/ChairActor.cpp',
      name: 'ChairActor.cpp',
      ext: 'cpp',
      class: 'code',
      identityKey: identityKey('Source/MyGame/ChairActor.cpp', false),
      size: 800,
    })

    await createMeta(String(umap.id), 'unreal', { supported: true, isMap: true, hasWorldPartition: true, actorCount: 1 })
    await createMeta(String(actor.id), 'unreal', { supported: true, assetClass: 'StaticMeshActor' })
    await createMeta(String(redirector.id), 'unreal', { supported: true, assetClass: 'ObjectRedirector' })
    await createMeta(String(meshUasset.id), 'unreal', {
      supported: true,
      assetClass: 'StaticMesh',
      specs: { triangles: 4_200, vertices: 3_000, lods: 2, materials: 1 },
    })
    await createMeta(String(sourceFbx.id), 'fbx', { triangles: 99_999, vertices: 50_000 })

    await replaceReferences(payload, {
      sourceFileId: String(actor.id),
      analyzer: 'unreal',
      refs: [
        { kind: 'package-import', targetPath: 'Content/Props/SM_Chair_Redir.uasset' },
        { kind: 'package-import', targetPath: 'Source/MyGame/ChairActor.cpp' },
      ],
    })
    await replaceReferences(payload, {
      sourceFileId: String(redirector.id),
      analyzer: 'unreal',
      refs: [{ kind: 'package-import', targetPath: 'Content/Props/SM_Chair.uasset' }],
    })
    await replaceReferences(payload, {
      sourceFileId: String(meshUasset.id),
      analyzer: 'unreal',
      refs: [{ kind: 'source-import', targetPath: 'SourceArt/SM_Chair.fbx' }],
    })
    for (const f of [actor, redirector, meshUasset]) await resolveReferencesOf(payload, String(f.id))

    const ofpa = await findWorldPartitionActors(payload, {
      sourceId,
      relPath: 'Content/Maps/Main.umap',
    })
    expect(ofpa.actorFileIds).toEqual([String(actor.id)])

    const report = await evaluateLevelReadiness(payload, projectId, umap.id)
    expect(report).not.toBeNull()
    expect(report!.ofpaActorCount).toBe(1)
    expect(report!.redirectorCount).toBe(1)
    expect(report!.excludedCodeCount).toBe(1)
    expect(report!.staleCount).toBe(1)
    expect(report!.warnings.some((w) => w.code === 'ue-redirector')).toBe(true)
    expect(report!.warnings.some((w) => w.code === 'stale-source-import')).toBe(true)
    // Redirector is excluded from dependencies & perf rollup; source .fbx (99,999 tris) is NOT double-counted!
    expect(report!.totalDependencies).toBe(3) // umap + actor + meshUasset
    expect(report!.perfRollup.totalTriangles).toBe(4_200)
  })

  it('lists GameMaker room .yy files (excluding non-room .yy) and rolls up referenced sprites', async () => {
    const { projectId, sourceId } = await makeProjectWithSource('GmReadiness')

    const roomYy = await mkFile(payload, {
      sourceId,
      relPath: 'rooms/rm_1/rm_1.yy',
      name: 'rm_1.yy',
      ext: 'yy',
      identityKey: identityKey('rooms/rm_1/rm_1.yy', false),
      size: 600,
    })
    const spriteYy = await mkFile(payload, {
      sourceId,
      relPath: 'sprites/spr_hero/spr_hero.yy',
      name: 'spr_hero.yy',
      ext: 'yy',
      identityKey: identityKey('sprites/spr_hero/spr_hero.yy', false),
      size: 400,
    })
    const framePng = await mkFile(payload, {
      sourceId,
      relPath: 'sprites/spr_hero/frame0.png',
      name: 'frame0.png',
      ext: 'png',
      identityKey: identityKey('sprites/spr_hero/frame0.png', false),
      size: 2048,
    })

    await createMeta(String(roomYy.id), 'gamemaker', { resourceType: 'room', instances: 5 })
    await createMeta(String(spriteYy.id), 'gamemaker', { resourceType: 'sprite', width: 256, height: 256, frames: 4, textureGroup: 'Default' })
    await createMeta(String(framePng.id), 'image', { width: 256, height: 256, hasAlpha: true })

    await replaceReferences(payload, {
      sourceFileId: String(roomYy.id),
      analyzer: 'gamemaker',
      refs: [{ kind: 'sprite', targetPath: 'sprites/spr_hero/spr_hero.yy' }],
    })
    await replaceReferences(payload, {
      sourceFileId: String(spriteYy.id),
      analyzer: 'gamemaker',
      refs: [{ kind: 'sprite-frame', targetPath: 'sprites/spr_hero/frame0.png' }],
    })
    for (const f of [roomYy, spriteYy]) await resolveReferencesOf(payload, String(f.id))

    const levels = await listProjectLevels(payload, projectId)
    expect(levels.map((l) => l.relPath)).toEqual(['rooms/rm_1/rm_1.yy'])

    const report = await evaluateLevelReadiness(payload, projectId, roomYy.id)
    expect(report).not.toBeNull()
    expect(report!.totalDependencies).toBe(3)
    expect(report!.perfRollup.textureCount).toBe(2) // spriteYy (composed sprite sheet) + framePng
    expect(report!.perfRollup.totalSizeBytes).toBe(3048)
  })

  it('lists Unity .unity scenes and rolls up transitive prefab -> material -> texture dependencies', async () => {
    const { projectId, sourceId } = await makeProjectWithSource('UnityReadiness')

    const sceneFile = await mkFile(payload, {
      sourceId,
      relPath: 'Assets/Scenes/Arena.unity',
      name: 'Arena.unity',
      ext: 'unity',
      identityKey: identityKey('Assets/Scenes/Arena.unity', false),
      size: 1200,
    })
    const prefabFile = await mkFile(payload, {
      sourceId,
      relPath: 'Assets/Prefabs/Player.prefab',
      name: 'Player.prefab',
      ext: 'prefab',
      identityKey: identityKey('Assets/Prefabs/Player.prefab', false),
      size: 800,
    })
    const matFile = await mkFile(payload, {
      sourceId,
      relPath: 'Assets/Materials/Player.mat',
      name: 'Player.mat',
      ext: 'mat',
      identityKey: identityKey('Assets/Materials/Player.mat', false),
      size: 500,
    })
    const texFile = await mkFile(payload, {
      sourceId,
      relPath: 'Assets/Textures/Player_D.png',
      name: 'Player_D.png',
      ext: 'png',
      identityKey: identityKey('Assets/Textures/Player_D.png', false),
      size: 4096,
    })

    await createMeta(String(sceneFile.id), 'unity', { assetKind: 'scene', serialized: 'text', gameObjects: 18 })
    await createMeta(String(prefabFile.id), 'unity', { assetKind: 'prefab', serialized: 'text', gameObjects: 4 })
    await createMeta(String(matFile.id), 'unity', { assetKind: 'material', serialized: 'text', textureSlotCount: 1 })
    await createMeta(String(texFile.id), 'image', { width: 512, height: 512, hasAlpha: false })

    await replaceReferences(payload, {
      sourceFileId: String(sceneFile.id),
      analyzer: 'unity',
      refs: [{ kind: 'prefab', targetPath: 'Assets/Prefabs/Player.prefab' }],
    })
    await replaceReferences(payload, {
      sourceFileId: String(prefabFile.id),
      analyzer: 'unity',
      refs: [{ kind: 'material', targetPath: 'Assets/Materials/Player.mat' }],
    })
    await replaceReferences(payload, {
      sourceFileId: String(matFile.id),
      analyzer: 'unity',
      refs: [{ kind: 'texture', targetPath: 'Assets/Textures/Player_D.png' }],
    })
    for (const f of [sceneFile, prefabFile, matFile]) await resolveReferencesOf(payload, String(f.id))

    const levels = await listProjectLevels(payload, projectId)
    expect(levels.map((l) => ({ relPath: l.relPath, engine: l.engine }))).toEqual([
      { relPath: 'Assets/Scenes/Arena.unity', engine: 'unity' },
    ])

    const report = await evaluateLevelReadiness(payload, projectId, sceneFile.id)
    expect(report).not.toBeNull()
    expect(report!.totalDependencies).toBe(4)
    expect(report!.perfRollup.textureCount).toBe(1)
    expect(report!.perfRollup.totalSizeBytes).toBe(6596)

    const pack = await referencedDependenciesForFiles([Number(sceneFile.id)])
    expect(pack.names.slice().sort()).toEqual(['Player.mat', 'Player.prefab', 'Player_D.png'])
  })
})
