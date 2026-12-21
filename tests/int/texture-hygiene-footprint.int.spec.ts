import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AUDIT_META } from '@/audits/meta'
import { AUDITS } from '@/audits/registry'
import { evaluateTextureHygiene, nextPowerOfTwo, textureHygieneAudit } from '@/audits/textureHygiene'
import type { AuditContext } from '@/audits/types'
import { loadProjectFootprint } from '@/model/projectFootprint'
import { replaceReferences, resolveReferencesOf } from '@/model/references'
import { currentOs } from '@/storage'
import { identityKey } from '@/storage/paths'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tex-hygiene-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(() => {
  /* tempDb handles cleanup */
})

describe('evaluateTextureHygiene & registry parity', () => {
  it('computes nextPowerOfTwo cleanly', () => {
    expect(nextPowerOfTwo(1920)).toBe(2048)
    expect(nextPowerOfTwo(1024)).toBe(1024)
    expect(nextPowerOfTwo(0)).toBe(1)
    expect(nextPowerOfTwo(1_073_741_825)).toBe(2_147_483_648)
    expect(nextPowerOfTwo(Number.NaN)).toBe(1)
    const huge = evaluateTextureHygiene(
      { id: 99, sourceId: '1', relPath: 'Art/Huge.png', assetType: 'image', size: 100 },
      [{ analyzer: 'image', data: { width: 4_294_967_297, height: 64 } }],
    )
    expect(huge.map((f) => f.code)).toContain('npot-texture')
    expect(huge.map((f) => f.code)).toContain('oversize-texture')
  })

  it('flags NPOT, oversize, heavy VRAM, and Unity Read/Write textures', () => {
    const findings = evaluateTextureHygiene(
      { id: 10, sourceId: '1', relPath: 'Art/Environment/Cliff_Albedo.png', assetType: 'image', size: 12_000_000 },
      [{ analyzer: 'image', data: { width: 5000, height: 3000, hasAlpha: true } }],
    )
    const codes = findings.map((f) => f.code)
    expect(codes).toContain('npot-texture')
    expect(codes).toContain('oversize-texture')
    expect(codes).toContain('high-vram-texture')
    expect(findings.find((f) => f.code === 'npot-texture')?.severity).toBe('warning')

    // UI/icon paths downgrade NPOT severity to info.
    const uiFindings = evaluateTextureHygiene(
      { id: 11, sourceId: '1', relPath: 'Art/UI/MainLogo.png', assetType: 'image', size: 80_000 },
      [{ analyzer: 'image', data: { width: 300, height: 120 } }],
    )
    expect(uiFindings.find((f) => f.code === 'npot-texture')?.severity).toBe('info')

    // Unity .meta with Read/Write enabled flags double memory usage.
    const unityFindings = evaluateTextureHygiene(
      { id: 12, sourceId: '1', relPath: 'Assets/Textures/Hero.png.meta', assetType: 'other', size: 400 },
      [{ analyzer: 'unity-meta', data: { guid: '11111111111111111111111111111111', importer: 'TextureImporter', isReadable: true } }],
    )
    expect(unityFindings).toHaveLength(1)
    expect(unityFindings[0]!.code).toBe('unity-readable-texture')
  })

  it('ignores GameMaker sprites in NPOT hygiene checks and stays in AUDIT_META parity', () => {
    const gmFindings = evaluateTextureHygiene(
      { id: 20, sourceId: '1', relPath: 'sprites/spr_hero/spr_hero.yy', assetType: 'engine', size: 500 },
      [{ analyzer: 'gamemaker', data: { resourceType: 'sprite', width: 300, height: 180 } }],
    )
    expect(gmFindings).toEqual([])

    expect(AUDITS.some((a) => a.id === textureHygieneAudit.id)).toBe(true)
    expect(AUDIT_META.some((m) => m.id === textureHygieneAudit.id)).toBe(true)
  })
})

describe('loadProjectFootprint (Payload SQLite)', () => {
  it('aggregates storage footprint by category, duplicate reclaimable bytes, and top largest files', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: 'FootprintStudio', settings: {} } })
    const source = await payload.create({
      collection: 'folder-sources',
      data: { name: 'Main', project: project.id, mappings: { [currentOs()]: 'Z:/fake-footprint' }, caseSensitive: 'auto' },
    })
    const sourceId = String(source.id)

    await mkFile(payload, {
      sourceId,
      relPath: 'Textures/Hero_D.png',
      name: 'Hero_D.png',
      ext: 'png',
      assetType: 'image',
      checksum: 'sha256:dup-tex',
      identityKey: identityKey('Textures/Hero_D.png', false),
      size: 4000,
    })
    await mkFile(payload, {
      sourceId,
      relPath: 'Textures/Hero_D_Copy.png',
      name: 'Hero_D_Copy.png',
      ext: 'png',
      assetType: 'image',
      checksum: 'sha256:dup-tex',
      identityKey: identityKey('Textures/Hero_D_Copy.png', false),
      size: 4000,
    })
    await mkFile(payload, {
      sourceId,
      relPath: 'Models/Boss.glb',
      name: 'Boss.glb',
      ext: 'glb',
      assetType: 'mesh',
      checksum: 'sha256:boss',
      identityKey: identityKey('Models/Boss.glb', false),
      size: 10000,
    })

    const footprint = await loadProjectFootprint(payload, project.id)
    expect(footprint.totalFiles).toBe(3)
    expect(footprint.totalBytes).toBe(18000)
    expect(footprint.duplicateGroups).toBe(1)
    expect(footprint.duplicateReclaimableBytes).toBe(4000)
    expect(footprint.largestFiles[0]?.name).toBe('Boss.glb')
    expect(footprint.byCategory.map((c) => c.category)).toEqual(['models', 'images'])
  })

  it('resolves hidden Unity .meta Read/Write sidecars via meta-of and excludes engine sidecars from largestFiles', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: 'UnityHygieneProj', settings: {} } })
    const source = await payload.create({
      collection: 'folder-sources',
      data: { name: 'UnityMain', project: project.id, mappings: { [currentOs()]: 'Z:/fake-unity-hygiene' }, caseSensitive: 'auto' },
    })
    const sourceId = String(source.id)

    await mkFile(payload, {
      sourceId,
      relPath: 'ProjectSettings/ProjectVersion.txt',
      name: 'ProjectVersion.txt',
      ext: 'txt',
      assetType: 'other',
      identityKey: identityKey('ProjectSettings/ProjectVersion.txt', false),
      size: 64,
    })
    const heroTex = await mkFile(payload, {
      sourceId,
      relPath: 'Assets/Textures/Hero.png',
      name: 'Hero.png',
      ext: 'png',
      assetType: 'image',
      identityKey: identityKey('Assets/Textures/Hero.png', false),
      size: 8192,
    })
    const heroMeta = await mkFile(payload, {
      sourceId,
      relPath: 'Assets/Textures/Hero.png.meta',
      name: 'Hero.png.meta',
      ext: 'meta',
      assetType: 'other',
      identityKey: identityKey('Assets/Textures/Hero.png.meta', false),
      size: 500_000,
    })

    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(heroTex.id), analyzer: 'image', analyzerVersion: 1, checksum: 'sha256:0', analyzedAt: new Date().toISOString(), data: { width: 1024, height: 1024 } } as never,
      overrideAccess: true,
    })
    await payload.create({
      collection: 'file-metadata',
      data: {
        fileRecordId: String(heroMeta.id),
        analyzer: 'unity-meta',
        analyzerVersion: 1,
        checksum: 'sha256:0',
        analyzedAt: new Date().toISOString(),
        data: { guid: '11111111111111111111111111111111', importer: 'TextureImporter', isReadable: true },
      } as never,
      overrideAccess: true,
    })
    await replaceReferences(payload, {
      sourceFileId: String(heroMeta.id),
      analyzer: 'unity-meta',
      refs: [{ kind: 'meta-of', targetPath: 'Assets/Textures/Hero.png' }],
    })
    await resolveReferencesOf(payload, String(heroMeta.id))

    const findings = []
    const ctx = {
      payload,
      projectId: Number(project.id),
      settings: {},
      params: {},
      signal: new AbortController().signal,
      sources: async () => [],
      files: async () => [
        {
          id: Number(heroTex.id),
          sourceId,
          relPath: 'Assets/Textures/Hero.png',
          class: 'asset',
          assetType: 'image',
          size: 8192,
          mtimeMs: 0,
          checksum: null,
        },
      ],
    } as unknown as AuditContext<Record<string, never>>

    for await (const f of textureHygieneAudit.run(ctx)) findings.push(f)
    expect(findings.some((f) => f.code === 'unity-readable-texture' && f.fileId === Number(heroTex.id))).toBe(true)

    // Hidden `.meta` sidecar is excluded from largestFiles even though it was largest in raw bytes
    const footprint = await loadProjectFootprint(payload, project.id)
    expect(footprint.largestFiles.some((f) => f.relPath === 'Assets/Textures/Hero.png.meta')).toBe(false)
    expect(footprint.largestFiles[0]?.relPath).toBe('Assets/Textures/Hero.png')
  })
})
