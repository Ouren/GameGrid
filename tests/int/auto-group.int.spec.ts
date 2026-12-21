import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applyAutoGroupProposals, buildProjectAutoGroupPlan, proposeAssetGroups, type AutoGroupInputFile } from '@/model/autoGroup'
import { parseNamingSchema } from '@/naming/schema'
import { currentOs } from '@/storage'
import { identityKey } from '@/storage/paths'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-auto-group-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

const mkInput = (
  id: number,
  relPath: string,
  overrides: Partial<AutoGroupInputFile> = {},
): AutoGroupInputFile => {
  const name = relPath.split('/').pop() ?? relPath
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return {
    id,
    sourceId: '1',
    name,
    relPath,
    ext,
    assetType: overrides.assetType ?? (ext === 'png' || ext === 'tga' ? 'image' : 'model'),
    class: overrides.class ?? 'asset',
    mtimeMs: overrides.mtimeMs ?? 1_700_000_000_000,
  }
}

describe('proposeAssetGroups (pure)', () => {
  it('groups version chains, PBR texture sets, and authoring sources across standard child folders while excluding code files', () => {
    const files: AutoGroupInputFile[] = [
      mkInput(1, 'characters/hero/exports/SM_Hero_v01.glb'),
      mkInput(2, 'characters/hero/exports/SM_Hero_v02.glb'),
      mkInput(3, 'characters/hero/exports/SM_Hero_v03.glb'),
      mkInput(4, 'characters/hero/textures/T_Hero_BaseColor.png'),
      mkInput(5, 'characters/hero/textures/T_Hero_Normal.png'),
      mkInput(6, 'characters/hero/textures/T_Hero_ORM.png'),
      mkInput(7, 'characters/hero/source/Hero.blend'),
      mkInput(8, 'characters/hero/source/hero_controller.gd', { class: 'code', assetType: 'code' }),
      mkInput(9, 'misc/lone_rock.glb'),
    ]

    const plan = proposeAssetGroups(files)
    expect(plan.scannedFiles).toBe(8)
    expect(plan.proposals).toHaveLength(1)

    const hero = plan.proposals[0]!
    expect(hero.name).toBe('Hero')
    expect(hero.action).toBe('create-asset')
    expect(hero.versions.map((v) => v.label)).toEqual(['v01', 'v02', 'v03'])
    expect(hero.versions[0]!.fileIds).toEqual([1])
    expect(hero.versions[1]!.fileIds).toEqual([2])
    expect(hero.versions[2]!.fileIds).toEqual([3])
    expect(hero.sharedFiles.map((f) => f.fileId).sort((a, b) => a - b)).toEqual([4, 5, 6, 7])
    expect(hero.sourceLinks.length).toBeGreaterThanOrEqual(1)
    expect(hero.sourceLinks.every((l) => l.sourceFileId === 7)).toBe(true)
    expect(hero.allFileIds).not.toContain(8)
    expect(hero.reasons).toEqual(
      expect.arrayContaining(['3 version files', 'PBR texture set (3 maps)']),
    )

    const withSingles = proposeAssetGroups(files, { includeSingles: true })
    expect(withSingles.proposals.map((p) => p.name)).toContain('lone_rock')
  })

  it('uses project naming schema tokens and detects append-versions for existing assets', () => {
    const parsed = parseNamingSchema({
      schema: 1,
      rules: [
        {
          id: 'hero-rule',
          scope: { folders: ['props/**'], extensions: ['glb'] },
          pattern: '{asset:pascal}_{type:prop|vfx}_v{version:##}.glb',
        },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const files = [
      mkInput(10, 'props/Crate_prop_v02.glb'),
      mkInput(11, 'props/Crate_prop_v03.glb'),
    ]
    const plan = proposeAssetGroups(files, {
      schema: parsed.schema,
      existingAssets: [{ id: 55, name: 'Crate', assetType: 'prop', fileIds: [1] }],
    })
    expect(plan.proposals).toHaveLength(1)
    expect(plan.proposals[0]).toMatchObject({
      action: 'append-versions',
      existingAssetId: 55,
      name: 'Crate',
      assetType: 'prop',
    })
    expect(plan.proposals[0]!.versions.map((v) => v.label)).toEqual(['v02', 'v03'])
  })
})

describe('buildProjectAutoGroupPlan & applyAutoGroupProposals (SQLite)', () => {
  it('proposes, applies transactionally with export links, and becomes idempotent on re-scan', async () => {
    const proj = await payload.create({ collection: 'projects', data: { name: 'AutoGroupProj' } })
    const src = await payload.create({
      collection: 'folder-sources',
      data: { name: 'Assets', project: proj.id, mappings: { [currentOs()]: 'Z:/fake-ag' }, caseSensitive: 'auto' },
    })

    const f1 = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'props/barrel/Barrel_v01.glb',
      name: 'Barrel_v01.glb',
      ext: 'glb',
      assetType: 'model',
      identityKey: identityKey('props/barrel/Barrel_v01.glb', false),
      size: 1000,
    })
    const f2 = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'props/barrel/Barrel_v02.glb',
      name: 'Barrel_v02.glb',
      ext: 'glb',
      assetType: 'model',
      identityKey: identityKey('props/barrel/Barrel_v02.glb', false),
      size: 1200,
    })
    const fBlend = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'props/barrel/source/Barrel.blend',
      name: 'Barrel.blend',
      ext: 'blend',
      assetType: 'model',
      identityKey: identityKey('props/barrel/source/Barrel.blend', false),
      size: 5000,
    })
    const fTexA = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'props/barrel/textures/T_Barrel_Albedo.png',
      name: 'T_Barrel_Albedo.png',
      ext: 'png',
      assetType: 'image',
      identityKey: identityKey('props/barrel/textures/T_Barrel_Albedo.png', false),
      size: 2048,
    })
    const fTexN = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'props/barrel/textures/T_Barrel_Normal.png',
      name: 'T_Barrel_Normal.png',
      ext: 'png',
      assetType: 'image',
      identityKey: identityKey('props/barrel/textures/T_Barrel_Normal.png', false),
      size: 2048,
    })

    const plan = await buildProjectAutoGroupPlan(payload, proj.id)
    expect(plan.proposals).toHaveLength(1)
    const prop = plan.proposals[0]!
    expect(prop.name).toBe('Barrel')
    expect(prop.assetType).toBe('prop')
    expect(prop.versions.map((v) => v.label)).toEqual(['v01', 'v02'])

    const applied = await applyAutoGroupProposals(payload, proj.id, [
      {
        name: prop.name,
        assetType: prop.assetType,
        action: prop.action,
        existingAssetId: prop.existingAssetId,
        versions: prop.versions.map((v) => ({ label: v.label, fileIds: v.fileIds })),
        sharedFileIds: prop.sharedFiles.map((f) => f.fileId),
      },
    ])
    expect(applied.errors).toEqual([])
    expect(applied.createdAssets).toBe(1)
    expect(applied.createdVersions).toBe(2)

    const asset = await payload.findByID({ collection: 'assets', id: applied.assetIds[0]!, depth: 0 })
    const assetFileIds = ((asset.files ?? []) as number[]).map(Number).sort((a, b) => a - b)
    expect(assetFileIds).toEqual(
      [Number(f1.id), Number(f2.id), Number(fBlend.id), Number(fTexA.id), Number(fTexN.id)].sort((a, b) => a - b),
    )

    const versions = await payload.find({
      collection: 'versions',
      where: { asset: { equals: asset.id } },
      sort: 'number',
      depth: 0,
    })
    expect(versions.docs.map((v) => [v.number, v.description])).toEqual([
      [1, null],
      [2, 'v02'],
    ])

    // Re-running dry-run should now see all files as tracked and propose nothing new.
    const secondPlan = await buildProjectAutoGroupPlan(payload, proj.id)
    expect(secondPlan.alreadyTrackedFiles).toBe(5)
    expect(secondPlan.proposals).toHaveLength(0)
  })
})
