/**
 * Tests Track 2A (Unreal AssetRegistry reader, unified FileSpecs, soft-warn budgets, Nanite
 * exemptions, GameMaker 2048px texture-group spill, `.gamegrid/budgets.json`, and Perf Delta) +
 * Track 2B UE source provenance -> `staleExportsAudit`.
 */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { staleExportsAudit } from '@/audits/staleExports'
import { budgetsAudit } from '@/audits/budgets'
import { runAnalysis } from '@/analysis/runner'
import { unrealAnalyzer } from '@/analysis/unreal'
import { createIndexer } from '@/indexer'
import { parseAssetRegistryData, resolveUnrealSourceImports } from '@/engine/unreal/assetRegistry'
import { evaluateFileBudget, evaluateGmTextureGroups, mergeBudgets, DEFAULT_BUDGETS } from '@/model/budgets'
import { getActiveBudgets } from '@/model/budgetsActive'
import { deriveEngineSubtype, diffFileSpecs, extractFileSpecs } from '@/model/fileSpecs'
import { toStorageSource } from '@/model/folderSources'
import { createCacheStore, createFileAccess, currentOs, localAdapter } from '@/storage'

import { bootPayload, makeEnv } from '../helpers/indexMatchesDisk'

class BinWriter {
  private buf: number[] = []
  get length() {
    return this.buf.length
  }
  u16(v: number) {
    this.buf.push(v & 0xff, (v >>> 8) & 0xff)
  }
  i32(v: number) {
    const b = new ArrayBuffer(4)
    new DataView(b).setInt32(0, v, true)
    this.buf.push(...new Uint8Array(b))
  }
  u32(v: number) {
    const b = new ArrayBuffer(4)
    new DataView(b).setUint32(0, v, true)
    this.buf.push(...new Uint8Array(b))
  }
  bytes(arr: Uint8Array | number[]) {
    for (const x of arr) this.buf.push(x)
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.buf.push(0)
  }
  fstring(s: string) {
    if (!s) {
      this.i32(0)
      return
    }
    const enc = new TextEncoder().encode(s)
    this.i32(enc.length + 1)
    this.bytes(enc)
    this.buf.push(0)
  }
  patchI32(at: number, v: number) {
    const b = new ArrayBuffer(4)
    new DataView(b).setInt32(0, v, true)
    const u = new Uint8Array(b)
    for (let i = 0; i < 4; i++) this.buf[at + i] = u[i]!
  }
  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf)
  }
}

function buildArBlock(tags: [string, string][], objectClass = 'StaticMesh'): Uint8Array {
  const w = new BinWriter()
  w.i32(1)
  w.fstring('/Game/Test/SM_Test.SM_Test')
  w.fstring(objectClass)
  w.i32(tags.length)
  for (const [k, v] of tags) {
    w.fstring(k)
    w.fstring(v)
  }
  return w.toUint8Array()
}

function buildSyntheticUassetWithAr(opts: { assetClass: string; assetName: string; arBlock: Uint8Array }): Uint8Array {
  const names = [opts.assetClass, opts.assetName, 'Package', '/Game/Test/Asset']
  const w = new BinWriter()
  w.u32(0x9e2a83c1) // magic
  w.i32(-8) // legacy
  w.i32(0) // legacyUE3
  w.i32(522) // UE4
  w.i32(1013) // UE5.4
  w.i32(0) // licensee
  w.i32(0) // custom versions
  const totalHeaderPos = w.length
  w.i32(0) // TotalHeaderSize placeholder
  w.fstring('/Game/Test/Asset')
  w.u32(0) // PackageFlags
  const nameCount = names.length
  const nameOffsetPos = w.length
  w.i32(nameCount)
  w.i32(0) // NameOffset placeholder
  w.i32(0) // SoftObjectPathsCount
  w.i32(0) // SoftObjectPathsOffset
  w.fstring('') // LocalizationId
  w.i32(0) // GatherableTextDataCount
  w.i32(0) // GatherableTextDataOffset
  const exportOffsetPos = w.length
  w.i32(1) // ExportCount
  w.i32(0) // ExportOffset placeholder
  const importOffsetPos = w.length
  w.i32(1) // ImportCount
  w.i32(0) // ImportOffset placeholder
  w.i32(0) // DependsOffset placeholder
  w.i32(0) // SoftPackageRefsCount
  w.i32(0) // SoftPackageRefsOffset
  w.i32(0) // SearchableNamesOffset
  w.i32(0) // ThumbnailTableOffset

  // Post-ThumbnailTableOffset summary fields leading to AssetRegistryDataOffset:
  w.zeros(16) // Guid
  w.i32(0) // Generations
  w.u16(5)
  w.u16(4)
  w.u16(0)
  w.u32(1)
  w.fstring('++UE5+Release-5.4')
  w.u16(5)
  w.u16(4)
  w.u16(0)
  w.u32(1)
  w.fstring('++UE5+Release-5.4')
  w.u32(0) // CompressionFlags
  w.i32(0) // CompressedChunks
  w.u32(0) // PackageSource
  w.i32(0) // AdditionalPackagesToCook
  const arOffsetPos = w.length
  w.i32(0) // AssetRegistryDataOffset placeholder

  const nameOff = w.length
  w.patchI32(nameOffsetPos + 4, nameOff)
  for (const n of names) {
    w.fstring(n)
    w.zeros(4) // hashes
  }

  // One import: index -1 = assetClass
  const impOff = w.length
  w.patchI32(importOffsetPos + 4, impOff)
  w.i32(0)
  w.i32(0) // ClassPackage
  w.i32(2)
  w.i32(0) // ClassName ('Package')
  w.i32(0) // Outer
  w.i32(0)
  w.i32(0) // ObjectName (names[0] = assetClass)
  w.i32(0)
  w.i32(0) // PackageName
  w.i32(0) // bImportOptional

  // One export for UE5 1013 (stride 112 B, isAssetAt 68 B)
  const expOff = w.length
  w.patchI32(exportOffsetPos + 4, expOff)
  const expStart = w.length
  w.i32(-1) // ClassIndex -> import 0 (assetClass)
  w.i32(0) // SuperIndex
  w.i32(0) // TemplateIndex
  w.i32(0) // OuterIndex
  w.i32(1) // ObjectName idx -> names[1] (assetName)
  w.i32(0) // ObjectName number
  w.zeros(44) // flags, serial size/offset, bools
  w.i32(1) // bIsAsset at +68 (12 + 56? Wait: 24 + 44 = 68!)
  while (w.length - expStart < 112) w.bytes([0])

  const afterExports = w.length
  const arOff = w.length
  w.patchI32(arOffsetPos, arOff)
  w.bytes(opts.arBlock)
  w.patchI32(totalHeaderPos, Math.max(w.length, afterExports))

  return w.toUint8Array()
}

let payload: Payload
let close: () => Promise<void>
beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
})
afterAll(async () => {
  await close?.()
})

describe('UE AssetRegistry & FileSpecs & Budgets', () => {
  it('parses AssetRegistryData tags and strictly rejects escaping AssetImportData paths', () => {
    const importJson = JSON.stringify([
      { RelativeFilename: '../SourceArt/SM_Crate.fbx' },
      { RelativeFilename: '../../../../outside/secret.fbx' },
      { RelativeFilename: 'C:/Windows/bad.fbx' },
      { RelativeFilename: '../SourceArt/SM_Crate.fbx' },
    ])
    const arBytes = buildArBlock([
      ['Triangles', '75000'],
      ['Vertices', '42000'],
      ['LODs', '3'],
      ['Materials', '4'],
      ['NaniteEnabled', 'True'],
      ['Dimensions', '2048x1024'],
      ['CompressionSettings', 'TC_Default'],
      ['AssetImportData', importJson],
    ])
    const parsed = parseAssetRegistryData(arBytes)
    expect(parsed).not.toBeNull()
    expect(parsed!.specs).toMatchObject({
      triangles: 75_000,
      vertices: 42_000,
      lods: 3,
      materials: 4,
      naniteEnabled: true,
      width: 2048,
      height: 1024,
      compression: 'TC_Default',
    })
    const resolved = resolveUnrealSourceImports('MyGame/Content/Meshes/SM_Crate.uasset', parsed!.rawImportPaths)
    expect(resolved).toEqual(['MyGame/Content/SourceArt/SM_Crate.fbx'])

    // Offset-8 DependencyDataOffset variant also parses cleanly, malformed bytes return null
    const prefixed = new Uint8Array(8 + arBytes.byteLength)
    prefixed.set(arBytes, 8)
    expect(parseAssetRegistryData(prefixed)!.specs.triangles).toBe(75_000)
    expect(parseAssetRegistryData(new Uint8Array([255, 255, 255, 127]))).toBeNull()
  })

  it('normalizes specs across formats, estimates VRAM, derives subtypes, and computes Perf Deltas', () => {
    const meshSpecs = extractFileSpecs(
      { ext: 'gltf', size: 120_000 },
      [{ analyzer: 'gltf', data: { triangles: 14_200, vertices: 8000, meshes: 2, materials: 3, bones: 24, animations: 1 } }],
    )
    expect(meshSpecs).toMatchObject({ category: 'mesh', sourceScope: 'direct', triangles: 14_200, materials: 3, bones: 24 })

    const prevMeshSpecs = extractFileSpecs(
      { ext: 'gltf', size: 180_000 },
      [{ analyzer: 'gltf', data: { triangles: 20_500, vertices: 11_000, materials: 4 } }],
    )
    const deltas = diffFileSpecs(prevMeshSpecs, meshSpecs)
    expect(deltas.some((d) => d.key === 'triangles' && d.direction === 'better' && d.summary.includes('Tris:'))).toBe(true)

    const composed = extractFileSpecs({ ext: 'tscn' }, [{ analyzer: 'godot', data: { kind: 'scene', nodeCount: 12 } }])
    expect(composed.sourceScope).toBe('composed')

    expect(deriveEngineSubtype(new Map([['godot', { resourceType: 'Animation' }]]))).toMatchObject({ subtypeLabel: 'Animation', kindHint: 'animation' })
    expect(deriveEngineSubtype(new Map([['unreal', { supported: true, assetClass: 'StaticMesh' }]]))).toMatchObject({ subtypeLabel: 'StaticMesh', kindHint: 'model3d' })

    const texSpecs = extractFileSpecs({ ext: 'png', size: 500_000 }, [{ analyzer: 'image', data: { width: 2048, height: 2048, format: 'png' } }])
    expect(texSpecs.estimatedVramBytes).toBeGreaterThan(20_000_000)
  })

  it('evaluates soft-warn budgets, Nanite exemptions, and GameMaker 2048px Texture Group spill', () => {
    const naniteEval = evaluateFileBudget({ category: 'mesh', sourceScope: 'direct', triangles: 500_000, lods: 1, naniteEnabled: true }, DEFAULT_BUDGETS)
    expect(naniteEval.status).toBe('nanite-exempt')
    expect(naniteEval.naniteExempt).toBe(true)
    expect(naniteEval.violations).toEqual([])

    const regularEval = evaluateFileBudget({ category: 'mesh', sourceScope: 'direct', triangles: 120_000, lods: 1, naniteEnabled: false }, DEFAULT_BUDGETS)
    expect(regularEval.status).toBe('warn')
    expect(regularEval.violations.map((v) => v.code)).toEqual(['budget-triangles', 'budget-missing-lods'])

    const custom = mergeBudgets(DEFAULT_BUDGETS, { schema: 1, byAssetType: { props: { mesh: { maxTriangles: 200_000 } } } })
    expect(evaluateFileBudget({ category: 'mesh', sourceScope: 'direct', triangles: 120_000 }, custom, { assetType: 'props' }).status).toBe('within')

    const spills = evaluateGmTextureGroups(
      [
        { fileId: 1, sourceId: '1', relPath: 'sprites/a/a.yy', width: 1500, height: 1500, frames: 2, textureGroup: 'World' },
        { fileId: 2, sourceId: '1', relPath: 'sprites/b/b.yy', width: 1024, height: 1024, frames: 1, textureGroup: 'World' },
      ],
      2048,
    )
    expect(spills).toHaveLength(1)
    expect(spills[0]!.group).toBe('World')
    expect(spills[0]!.estimatedPages).toBeGreaterThanOrEqual(2)
  })

  it('wires Unreal v4 analyzer, .gamegrid/budgets.json, budgetsAudit, and staleExportsAudit end-to-end', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'gg-wave2a-'))
    const env = makeEnv()
    try {
      const proj = await payload.create({
        collection: 'projects',
        data: { name: `Wave2ABudgets_${Date.now()}` },
        depth: 0,
      })
      const projId = Number(proj.id)

      // 1. Symlink refusal for .gamegrid/budgets.json
      const linkRoot = path.join(tmp, 'link-root')
      const realCfg = path.join(tmp, 'real-cfg')
      mkdirSync(path.join(linkRoot), { recursive: true })
      mkdirSync(realCfg, { recursive: true })
      writeFileSync(path.join(realCfg, 'budgets.json'), JSON.stringify({ schema: 1, mesh: { maxTriangles: 10 } }))
      symlinkSync(realCfg, path.join(linkRoot, '.gamegrid'))
      const srcLink = await payload.create({
        collection: 'folder-sources',
        data: { name: 'LinkSrc', project: projId, mappings: { [currentOs()]: linkRoot }, caseSensitive: 'auto' },
        depth: 0,
      })
      const badLoaded = await getActiveBudgets(payload, projId)
      expect(badLoaded.repoError).toMatch(/link/)
      await payload.delete({ collection: 'folder-sources', id: srcLink.id })

      // 2. Real project folder with .gamegrid/budgets.json + source .fbx + Unreal .uasset
      mkdirSync(path.join(env.root, '.gamegrid'), { recursive: true })
      mkdirSync(path.join(env.root, 'Game', 'SourceArt'), { recursive: true })
      mkdirSync(path.join(env.root, 'Game', 'Content', 'Meshes'), { recursive: true })
      writeFileSync(
        path.join(env.root, '.gamegrid', 'budgets.json'),
        JSON.stringify({ schema: 1, mesh: { maxTriangles: 1000, maxMaterials: 2 } }),
      )
      writeFileSync(path.join(env.root, 'Game', 'SourceArt', 'Hero.fbx'), Buffer.from('Kaydara FBX Binary  \0'))

      const uassetBytes = buildSyntheticUassetWithAr({
        assetClass: 'StaticMesh',
        assetName: 'SM_Hero',
        arBlock: buildArBlock([
          ['Triangles', '5000'],
          ['Materials', '3'],
          ['NaniteEnabled', 'False'],
          ['AssetImportData', JSON.stringify([{ RelativeFilename: '../../SourceArt/Hero.fbx' }])],
        ]),
      })
      writeFileSync(path.join(env.root, 'Game', 'Content', 'Meshes', 'SM_Hero.uasset'), uassetBytes)

      const src = await payload.create({
        collection: 'folder-sources',
        data: { name: 'UESrc', project: projId, mappings: { [currentOs()]: env.root }, caseSensitive: 'auto' },
        depth: 0,
      })
      const sourceId = String(src.id)
      const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(src), watchMode: 'off' })
      await indexer.reconcile()

      const active = await getActiveBudgets(payload, projId)
      expect(active.source).toBe('repo')
      expect(active.active.mesh.maxTriangles).toBe(1000)

      const fileRes = await payload.find({
        collection: 'files',
        where: { sourceId: { equals: sourceId } },
        limit: 0,
        pagination: false,
        depth: 0,
      })
      const uassetFile = fileRes.docs.find((f) => f.name === 'SM_Hero.uasset')!
      const fbxFile = fileRes.docs.find((f) => f.name === 'Hero.fbx')!
      expect(uassetFile).toBeDefined()
      expect(fbxFile).toBeDefined()

      // Make source .fbx newer than .uasset for staleExportsAudit
      await payload.update({
        collection: 'files',
        id: fbxFile.id,
        data: { mtimeMs: uassetFile.mtimeMs + 10_000 },
        depth: 0,
      })

      const access = createFileAccess({ payload, adapter: localAdapter })
      const cache = createCacheStore({ dir: path.join(tmp, 'cache') })
      await runAnalysis({ payload, access, cache, analyzers: [unrealAnalyzer] }, uassetFile.id)

      const refRows = await payload.find({
        collection: 'file-references',
        where: { and: [{ sourceFileId: { equals: String(uassetFile.id) } }, { kind: { equals: 'source-import' } }] },
        limit: 10,
        depth: 0,
      })
      expect(refRows.docs).toHaveLength(1)
      expect(refRows.docs[0]!.targetPath).toBe('Game/SourceArt/Hero.fbx')

      const files = await payload.find({ collection: 'files', where: { and: [{ sourceId: { equals: sourceId } }, { status: { equals: 'present' } }] }, depth: 0 })
      const auditCtx = {
        payload,
        projectId: projId,
        settings: {},
        sources: [{ id: sourceId, name: 'UESrc', rootPath: env.root }],
        files: async () =>
          files.docs.map((f) => ({
            id: Number(f.id),
            sourceId: String(f.sourceId),
            relPath: f.relPath,
            class: f.class,
            size: f.size,
            mtimeMs: f.mtimeMs,
            checksum: f.checksum ?? null,
          })),
        params: {},
        signal: new AbortController().signal,
      }

      const budgetFindings = []
      for await (const f of budgetsAudit.run(auditCtx)) budgetFindings.push(f)
      expect(budgetFindings.map((f) => f.code)).toEqual(expect.arrayContaining(['budget-triangles', 'budget-materials']))

      const staleFindings = []
      for await (const f of staleExportsAudit.run(auditCtx)) staleFindings.push(f)
      expect(staleFindings.some((f) => f.fileId === Number(uassetFile.id) && f.code === 'stale-export')).toBe(true)
    } finally {
      env.cleanup()
      rmSync(tmp, { recursive: true, force: true })
    }
  }, 60_000)
})
