/**
 * Wave 5 tests: automatic PBR texture set parsing (`parsePbrTextureName`),
 * health evaluation (`evaluatePbrSetIssues`), and DB sibling grouping (`detectPbrTextureSet`).
 */
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { detectPbrTextureSet, evaluatePbrSetIssues, parsePbrTextureName, type PbrSetMember } from '@/model/pbrSets'
import { buildPbrSetMaterialSource, detectNormalFormat } from '@/preview/pbrSetMaterial'
import { currentOs } from '@/storage'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-pbr-sets-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

async function makeSource(name: string) {
  const project = await payload.create({ collection: 'projects', data: { name } })
  const source = await payload.create({
    collection: 'folder-sources',
    data: {
      project: project.id,
      name: `${name}-src`,
      mappings: { [currentOs()]: path.join(os.tmpdir(), `gg-pbr-${name}`) },
      caseSensitive: 'auto',
    } as never,
  })
  return String(source.id)
}

describe('PBR texture set parsing & sibling detection', () => {
  it('parses standard single-word, compound, and resolution-suffixed PBR channel names', () => {
    expect(parsePbrTextureName('BrickWall_Albedo.png')).toEqual({ stem: 'BrickWall', channel: 'albedo', token: 'albedo' })
    expect(parsePbrTextureName('BrickWall_BaseColor_2K.png')).toEqual({ stem: 'BrickWall', channel: 'albedo', token: 'basecolor' })
    expect(parsePbrTextureName('BrickWall_base_color_4k_srgb.tga')).toEqual({ stem: 'BrickWall', channel: 'albedo', token: 'base_color' })
    expect(parsePbrTextureName('BrickWall_NormalGL.png')).toEqual({ stem: 'BrickWall', channel: 'normal', token: 'normalgl' })
    expect(parsePbrTextureName('BrickWall_Normal_DX.png')).toEqual({ stem: 'BrickWall', channel: 'normal', token: 'normal' })
    expect(parsePbrTextureName('T_Rock_ORM.png')).toEqual({ stem: 'T_Rock', channel: 'orm', token: 'orm' })
    expect(parsePbrTextureName('T_Rock_Roughness_16bit.png')).toEqual({ stem: 'T_Rock', channel: 'roughness', token: 'roughness' })
    expect(parsePbrTextureName('T_Rock_Metallic.png')).toEqual({ stem: 'T_Rock', channel: 'metallic', token: 'metallic' })
    expect(parsePbrTextureName('T_Rock_Ambient_Occlusion.png')).toEqual({ stem: 'T_Rock', channel: 'ao', token: 'ambient_occlusion' })
    expect(parsePbrTextureName('T_Rock_Emissive.png')).toEqual({ stem: 'T_Rock', channel: 'emissive', token: 'emissive' })
    expect(parsePbrTextureName('T_Rock_Height.png')).toEqual({ stem: 'T_Rock', channel: 'height', token: 'height' })
    expect(parsePbrTextureName('T_Rock_Alpha.png')).toEqual({ stem: 'T_Rock', channel: 'opacity', token: 'alpha' })

    expect(parsePbrTextureName('icon_close.png')).toBeNull()
    expect(parsePbrTextureName('hero_character.glb')).toBeNull()
    expect(parsePbrTextureName('BrickWall.png')).toBeNull()
  })

  it('flags resolution mismatches and missing core PBR channels cleanly', () => {
    const completeOrm: PbrSetMember[] = [
      { fileId: 1, name: 'Stone_BaseColor.png', relPath: 'tex/Stone_BaseColor.png', channel: 'albedo', width: 2048, height: 2048, size: 1000, url: '/files/1/raw', loadable: true },
      { fileId: 2, name: 'Stone_Normal.png', relPath: 'tex/Stone_Normal.png', channel: 'normal', width: 2048, height: 2048, size: 1000, url: '/files/2/raw', loadable: true },
      { fileId: 3, name: 'Stone_ORM.png', relPath: 'tex/Stone_ORM.png', channel: 'orm', width: 2048, height: 2048, size: 1000, url: '/files/3/raw', loadable: true },
    ]
    expect(evaluatePbrSetIssues(completeOrm)).toEqual([])

    const broken: PbrSetMember[] = [
      { fileId: 1, name: 'Wood_Albedo.png', relPath: 'tex/Wood_Albedo.png', channel: 'albedo', width: 2048, height: 2048, size: 1000, url: '/files/1/raw', loadable: true },
      { fileId: 2, name: 'Wood_Roughness.png', relPath: 'tex/Wood_Roughness.png', channel: 'roughness', width: 1024, height: 1024, size: 1000, url: '/files/2/raw', loadable: true },
    ]
    const issues = evaluatePbrSetIssues(broken)
    expect(issues.map((i) => i.code)).toEqual(['resolution-mismatch', 'missing-normal'])
  })

  it('groups sibling PBR maps in the same folder, attaches image dimensions, and ignores subdirectories & lone textures', async () => {
    const sourceId = await makeSource('PbrGroup')
    const albedo = await mkFile(payload, { sourceId, name: 'Crate_Albedo.tga', relPath: 'props/crate/Crate_Albedo.tga', ext: 'tga', size: 2048 })
    const normal = await mkFile(payload, { sourceId, name: 'crate_normal.png', relPath: 'props/crate/crate_normal.png', ext: 'png', size: 2048 })
    const orm = await mkFile(payload, { sourceId, name: 'Crate_ORM.png', relPath: 'props/crate/Crate_ORM.png', ext: 'png', size: 2048 })
    // Same stem in nested subfolder should NOT mix into props/crate
    await mkFile(payload, { sourceId, name: 'Crate_Metallic.png', relPath: 'props/crate/old/Crate_Metallic.png', ext: 'png', size: 1024 })
    // Lone texture in its own folder returns null
    const lone = await mkFile(payload, { sourceId, name: 'Floor_Albedo.png', relPath: 'props/floor/Floor_Albedo.png', ext: 'png', size: 1024 })

    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(albedo.id), analyzer: 'image', analyzerVersion: 1, checksum: 'a', analyzedAt: new Date().toISOString(), data: { width: 1024, height: 1024 } },
    })
    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(normal.id), analyzer: 'image', analyzerVersion: 1, checksum: 'n', analyzedAt: new Date().toISOString(), data: { width: 1024, height: 1024 } },
    })
    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(orm.id), analyzer: 'image', analyzerVersion: 1, checksum: 'o', analyzedAt: new Date().toISOString(), data: { width: 1024, height: 1024 } },
    })

    const set = await detectPbrTextureSet(payload, { id: Number(normal.id), sourceId, relPath: 'props/crate/crate_normal.png', name: 'crate_normal.png' })
    expect(set).not.toBeNull()
    expect(set!.complete).toBe(true)
    expect(set!.hasOrmPacked).toBe(true)
    expect(set!.members.map((m) => [m.channel, m.name, m.url, m.width])).toEqual([
      ['albedo', 'Crate_Albedo.tga', `/files/${albedo.id}/image`, 1024],
      ['normal', 'crate_normal.png', `/files/${normal.id}/raw`, 1024],
      ['orm', 'Crate_ORM.png', `/files/${orm.id}/raw`, 1024],
    ])
    expect(set!.issues).toEqual([])

    const none = await detectPbrTextureSet(payload, { id: Number(lone.id), sourceId, relPath: 'props/floor/Floor_Albedo.png', name: 'Floor_Albedo.png' })
    expect(none).toBeNull()
  })

  it('detects GL/DX normal format and converts sibling PBR sets into a MaterialSource', () => {
    expect(detectNormalFormat('Brick_NormalGL.png')).toBe('gl')
    expect(detectNormalFormat('Brick_NormalDX.png')).toBe('dx')
    expect(detectNormalFormat('Brick_Normal_DX.png')).toBe('dx')
    expect(detectNormalFormat('Brick_Normal_DirectX.png')).toBe('dx')
    expect(detectNormalFormat('Brick_Normal.png')).toBe('gl')

    const members: PbrSetMember[] = [
      { fileId: 1, name: 'Wall_Albedo.png', relPath: 'tex/Wall_Albedo.png', channel: 'albedo', size: 100, url: '/files/1/raw', loadable: true },
      { fileId: 2, name: 'Wall_Normal_DX.png', relPath: 'tex/Wall_Normal_DX.png', channel: 'normal', size: 100, url: '/files/2/raw', loadable: true },
      { fileId: 3, name: 'Wall_ORM.png', relPath: 'tex/Wall_ORM.png', channel: 'orm', size: 100, url: '/files/3/raw', loadable: true },
      { fileId: 4, name: 'Wall_Emissive.png', relPath: 'tex/Wall_Emissive.png', channel: 'emissive', size: 100, url: '/files/4/raw', loadable: true },
      { fileId: 5, name: 'Wall_Height.png', relPath: 'tex/Wall_Height.png', channel: 'height', size: 100, url: '/files/5/raw', loadable: true },
      { fileId: 6, name: 'Wall_Opacity.png', relPath: 'tex/Wall_Opacity.png', channel: 'opacity', size: 100, url: '/files/6/raw', loadable: true },
      { fileId: 7, name: 'Wall_Roughness.ktx2', relPath: 'tex/Wall_Roughness.ktx2', channel: 'roughness', size: 100, url: '/files/7/raw', loadable: false },
    ]
    const src = buildPbrSetMaterialSource(members, 99)
    expect(src.kind).toBe('material')
    expect(src.engine).toBe('pbr-set')
    expect(src.fileRecordId).toBe(99)
    expect(src.material).toMatchObject({
      materialType: 'ORMMaterial3D',
      normalEnabled: true,
      normalFormat: 'dx',
      emissionEnabled: true,
      heightEnabled: true,
      opacityMapEnabled: true,
      transparency: 'alpha',
      cullMode: 'disabled',
    })
    expect(src.textures.height?.url).toBe('/files/5/raw')
    expect(src.textures.opacity?.url).toBe('/files/6/raw')
    expect(src.textures.emission?.url).toBe('/files/4/raw')
    expect(src.missingSlots).toEqual([
      { slot: 'roughness', rawPath: 'Wall_Roughness.ktx2', reason: 'format not loadable in browser preview' },
    ])
  })
})
