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
import { estimateUnrealTextureVram, parseAssetRegistryData, resolveUnrealSourceImports } from '@/engine/unreal/assetRegistry'
import { readUassetSummary } from '@/engine/unreal/summary'
import { evaluateFileBudget, evaluateGmTextureGroups, mergeBudgets, DEFAULT_BUDGETS } from '@/model/budgets'
import { getActiveBudgets } from '@/model/budgetsActive'
import { deriveEngineSubtype, diffFileSpecs, estimateVramBytes, extractFileSpecs } from '@/model/fileSpecs'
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

interface SyntheticUasset {
  assetClass: string
  assetName: string
  arBlock: Uint8Array
  /** PKG_FilterEditorOnly: no LocalizationId, PersistentGuid or import PackageName. Default false (editor data kept). */
  filterEditorOnly?: boolean
  /** FileVersionUE4 (default 522). 518 and 519 also carry an OwnerPersistentGuid. */
  ue4?: number
  /** Writes the summary as it was read before PersistentGuid was skipped: for the regression check only. */
  omitPersistentGuid?: boolean
}

function buildSyntheticUasset(opts: SyntheticUasset): { bytes: Uint8Array; arOffset: number } {
  const filter = opts.filterEditorOnly ?? false
  const ue4 = opts.ue4 ?? 522
  const names = [opts.assetClass, opts.assetName, 'Package', '/Game/Test/Asset']
  const w = new BinWriter()
  w.u32(0x9e2a83c1) // magic
  w.i32(-8) // legacy
  w.i32(0) // legacyUE3
  w.i32(ue4) // UE4
  w.i32(1013) // UE5.4
  w.i32(0) // licensee
  w.i32(0) // custom versions
  const totalHeaderPos = w.length
  w.i32(0) // TotalHeaderSize placeholder
  w.fstring('/Game/Test/Asset')
  w.u32(filter ? 0x80000000 : 0) // PackageFlags: PKG_FilterEditorOnly or none
  const nameCount = names.length
  const nameOffsetPos = w.length
  w.i32(nameCount)
  w.i32(0) // NameOffset placeholder
  w.i32(0) // SoftObjectPathsCount
  w.i32(0) // SoftObjectPathsOffset
  if (!filter && ue4 >= 516) w.fstring('') // LocalizationId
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
  if (!filter && ue4 >= 518 && !opts.omitPersistentGuid) {
    w.zeros(16) // PersistentGuid
    if (ue4 < 520) w.zeros(16) // OwnerPersistentGuid
  }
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
  if (!filter && ue4 >= 520) {
    w.i32(0)
    w.i32(0) // PackageName
  }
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

  return { bytes: w.toUint8Array(), arOffset: arOff }
}

const buildSyntheticUassetWithAr = (opts: SyntheticUasset): Uint8Array => buildSyntheticUasset(opts).bytes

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
      compressionSettings: 'TC_Default',
    })
    expect(parsed!.specs).not.toHaveProperty('compression')
    const resolved = resolveUnrealSourceImports('MyGame/Content/Meshes/SM_Crate.uasset', parsed!.rawImportPaths)
    expect(resolved).toEqual(['MyGame/Content/SourceArt/SM_Crate.fbx'])

    // Offset-8 DependencyDataOffset variant also parses cleanly, malformed bytes return null
    const prefixed = new Uint8Array(8 + arBytes.byteLength)
    prefixed.set(arBytes, 8)
    expect(parseAssetRegistryData(prefixed)!.specs.triangles).toBe(75_000)
    expect(parseAssetRegistryData(new Uint8Array([255, 255, 255, 127]))).toBeNull()
  })

  it('keeps the pixel format (Format, PF_*) apart from the compression setting (CompressionSettings, TC_*)', () => {
    const both = parseAssetRegistryData(buildArBlock([['Format', 'PF_DXT5'], ['CompressionSettings', 'TC_Normalmap'], ['Format', 'PF_Other']], 'Texture2D'))
    expect(both!.specs).toEqual({ pixelFormat: 'PF_DXT5', compressionSettings: 'TC_Normalmap' })
    expect(parseAssetRegistryData(buildArBlock([['CompressionSettings', 'TC_Default']], 'Texture2D'))!.specs).toEqual({ compressionSettings: 'TC_Default' })
    expect(parseAssetRegistryData(buildArBlock([['Format', 'PF_FloatRGBA']], 'Texture2D'))!.specs).toEqual({ pixelFormat: 'PF_FloatRGBA' })
  })

  it.each([
    ['editor data kept (PersistentGuid after Guid)', { filterEditorOnly: false }],
    ['editor data filtered (no PersistentGuid, no LocalizationId)', { filterEditorOnly: true }],
    ['UE4 519 (PersistentGuid and OwnerPersistentGuid)', { ue4: 519 }],
    ['UE4 518 (PersistentGuid and OwnerPersistentGuid)', { ue4: 518 }],
  ])('finds the AssetRegistryData of a UE5 package: %s', (_what, over) => {
    const arBlock = buildArBlock([['Triangles', '1234'], ['Dimensions', '512x256']])
    const { bytes, arOffset } = buildSyntheticUasset({ assetClass: 'StaticMesh', assetName: 'SM_Test', arBlock, ...over })
    const s = readUassetSummary(bytes)
    expect(s).toMatchObject({ supported: true, assetClass: 'StaticMesh', fileVersionUE5: 1013 })
    expect(s.supported && s.assetRegistryDataOffset).toBe(arOffset)
    expect(parseAssetRegistryData(bytes.subarray(arOffset))!.specs).toMatchObject({ triangles: 1234, width: 512, height: 256 })
  })

  it('does not take a summary without its PersistentGuid for one that has it, and does not guess an offset', () => {
    const arBlock = buildArBlock([['Triangles', '1234']])
    const good = buildSyntheticUasset({ assetClass: 'StaticMesh', assetName: 'SM_Test', arBlock })
    const old = buildSyntheticUasset({ assetClass: 'StaticMesh', assetName: 'SM_Test', arBlock, omitPersistentGuid: true })
    const goodSummary = readUassetSummary(good.bytes)
    expect(goodSummary.supported && goodSummary.assetRegistryDataOffset).toBe(good.arOffset)
    const oldSummary = readUassetSummary(old.bytes)
    expect(oldSummary.supported && oldSummary.assetRegistryDataOffset).not.toBe(old.arOffset)
    // An editor-data-filtered package has no PersistentGuid to skip, so its Generations follow Guid at once.
    const filtered = buildSyntheticUasset({ assetClass: 'StaticMesh', assetName: 'SM_Test', arBlock, filterEditorOnly: true })
    const filteredSummary = readUassetSummary(filtered.bytes)
    expect(filteredSummary.supported && filteredSummary.assetRegistryDataOffset).toBe(filtered.arOffset)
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

  describe('texture VRAM estimate', () => {
    const PIXELS = 1024 * 1024
    const withMips = (bytes: number) => Math.round((bytes * 4) / 3)
    const ue = (specs: Record<string, unknown>, assetClass = 'Texture2D') =>
      extractFileSpecs({ ext: 'uasset' }, [{ analyzer: 'unreal', data: { supported: true, assetClass, specs: { width: 1024, height: 1024, ...specs } } }])

    it('counts a UE texture by its stored pixel format, not by its TC_* compression setting', () => {
      // The old estimate read "TC_Default" as uncompressed RGBA8: 4 B/px for a DXT1 texture is 8x too much.
      expect(ue({ pixelFormat: 'PF_DXT1', compressionSettings: 'TC_Default' }).estimatedVramBytes).toBe(withMips(PIXELS / 2))
      expect(ue({ pixelFormat: 'PF_DXT5', compressionSettings: 'TC_Default' }).estimatedVramBytes).toBe(withMips(PIXELS))
      expect(ue({ pixelFormat: 'PF_BC7' }).estimatedVramBytes).toBe(withMips(PIXELS))
      expect(ue({ pixelFormat: 'PF_B8G8R8A8', compressionSettings: 'TC_Normalmap' }).estimatedVramBytes).toBe(withMips(PIXELS * 4)) // the format wins
      expect(ue({ pixelFormat: 'PF_G8' }).estimatedVramBytes).toBe(withMips(PIXELS))
      expect(ue({ pixelFormat: 'PF_ASTC_6x6' }).estimatedVramBytes).toBe(withMips(Math.ceil(1024 / 6) ** 2 * 16))
      const spec = ue({ pixelFormat: 'PF_DXT1', compressionSettings: 'TC_Default' })
      expect(spec).toMatchObject({ category: 'texture', pixelFormat: 'PF_DXT1', compressionSettings: 'TC_Default', compression: 'PF_DXT1' })
    })

    it('reads a TC_* setting on its own: BC1 or BC3 for the default, BC5 for normals, plain formats where UE keeps them uncompressed', () => {
      expect(ue({ compressionSettings: 'TC_Default' }).estimatedVramBytes).toBe(withMips(PIXELS / 2))
      expect(ue({ compressionSettings: 'TC_Default', hasAlpha: false }).estimatedVramBytes).toBe(withMips(PIXELS / 2))
      expect(ue({ compressionSettings: 'TC_Default', hasAlpha: true }).estimatedVramBytes).toBe(withMips(PIXELS))
      expect(ue({ compressionSettings: 'TC_Masks' }).estimatedVramBytes).toBe(withMips(PIXELS / 2))
      expect(ue({ compressionSettings: 'TC_Normalmap' }).estimatedVramBytes).toBe(withMips(PIXELS))
      expect(ue({ compressionSettings: 'TC_Grayscale' }).estimatedVramBytes).toBe(withMips(PIXELS))
      expect(ue({ compressionSettings: 'TC_Alpha' }).estimatedVramBytes).toBe(withMips(PIXELS / 2))
      expect(ue({ compressionSettings: 'TC_HDR_Compressed' }).estimatedVramBytes).toBe(withMips(PIXELS))
      expect(ue({ compressionSettings: 'TC_EditorIcon' }).estimatedVramBytes).toBe(withMips(PIXELS * 4))
      expect(ue({ compressionSettings: 'TC_VectorDisplacementmap' }).estimatedVramBytes).toBe(withMips(PIXELS * 4))
      // An unknown setting leaves the RGBA8 default.
      expect(ue({ compressionSettings: 'TC_FromTheFuture' }).estimatedVramBytes).toBe(withMips(PIXELS * 4))
      // A stored row from before the two were split holds one label, whichever kind it is.
      expect(ue({ compression: 'TC_Default' }).estimatedVramBytes).toBe(withMips(PIXELS / 2))
      expect(ue({ compression: 'PF_DXT5' }).estimatedVramBytes).toBe(withMips(PIXELS))
      expect(ue({ compression: 'TC_Default' }).compression).toBe('TC_Default')
    })

    it('counts float and HDR textures at their real width, 8 B/px for RGBA16F where the old estimate said 4', () => {
      expect(ue({ pixelFormat: 'PF_FloatRGBA' }).estimatedVramBytes).toBe(withMips(PIXELS * 8))
      expect(ue({ compressionSettings: 'TC_HDR' }).estimatedVramBytes).toBe(withMips(PIXELS * 8))
      expect(ue({ pixelFormat: 'PF_A32B32G32R32F' }).estimatedVramBytes).toBe(withMips(PIXELS * 16))
      expect(ue({ pixelFormat: 'PF_FloatR11G11B10' }).estimatedVramBytes).toBe(withMips(PIXELS * 4))
      expect(ue({ pixelFormat: 'PF_R16F' }).estimatedVramBytes).toBe(withMips(PIXELS * 2))
      expect(ue({ pixelFormat: 'PF_R32_FLOAT' }).estimatedVramBytes).toBe(withMips(PIXELS * 4))
      expect(ue({ compressionSettings: 'TC_HalfFloat' }).estimatedVramBytes).toBe(withMips(PIXELS * 2))
      expect(ue({ compressionSettings: 'TC_SingleFloat' }).estimatedVramBytes).toBe(withMips(PIXELS * 4))
      expect(estimateVramBytes(1024, 1024, { compression: 'RGBA16F' })).toBe(withMips(PIXELS * 8))
      expect(estimateVramBytes(1024, 1024, { compression: 'R16G16B16A16_FLOAT' })).toBe(withMips(PIXELS * 8))
      expect(estimateVramBytes(1024, 1024, { compression: 'RGBA32F' })).toBe(withMips(PIXELS * 16))
    })

    it('counts cube maps as six faces and volumes with their depth halving per mip', () => {
      const dxt1 = { pixelFormat: 'PF_DXT1' }
      expect(ue({ ...dxt1, width: 512, height: 512 }, 'TextureCube').estimatedVramBytes).toBe(withMips((512 * 512 * 0.5) * 6))
      expect(ue({ ...dxt1, width: 64, height: 64, depth: 64 }, 'VolumeTexture').estimatedVramBytes).toBe(Math.round(((64 * 64 * 64) / 2) * (8 / 7)))
      // A layer count multiplies, with a plain chain per layer.
      expect(ue({ ...dxt1, width: 64, height: 64, depth: 4 }, 'Texture2DArray').estimatedVramBytes).toBe(withMips((64 * 64 * 0.5) * 4))
      // Pre-baked naive estimatedVramBytes must not shadow assetClass context or hasAlpha.
      expect(ue({ pixelFormat: 'PF_DXT1', width: 512, height: 512, estimatedVramBytes: 123 }, 'TextureCube').estimatedVramBytes).toBe(
        withMips(512 * 512 * 0.5 * 6),
      )
      expect(ue({ compressionSettings: 'TC_Default', hasAlpha: true, estimatedVramBytes: 123 }).estimatedVramBytes).toBe(withMips(PIXELS))
    })

    it('handles mip counts, block rounding and the other format names an image analyzer reports', () => {
      expect(estimateVramBytes(8, 8, { compression: 'RGBA8', mipmaps: false })).toBe(256)
      expect(estimateVramBytes(8, 8, { mipmaps: 1 })).toBe(256)
      expect(estimateVramBytes(8, 8, { mipmaps: 3 })).toBe(256 + 64 + 16) // the chain is summed, not approximated
      expect(estimateVramBytes(8, 8, { mipmaps: 99 })).toBe(256 + 64 + 16 + 4) // at most the whole chain
      // A block-compressed level is never smaller than one block.
      expect(estimateVramBytes(2, 2, { pixelFormat: 'PF_DXT1', mipmaps: false })).toBe(8)
      expect(estimateVramBytes(4, 4, { pixelFormat: 'PF_DXT5', mipmaps: 3 })).toBe(16 * 3)
      expect(estimateVramBytes(12, 12, { pixelFormat: 'PF_ASTC_6x6', mipmaps: false })).toBe(4 * 16)
      // DXGI names. "B8G8R8A8" is 4 B/px; the old substring match took it for a one-byte format.
      expect(estimateVramBytes(16, 16, { compression: 'B8G8R8A8_UNORM', mipmaps: false })).toBe(1024)
      expect(estimateVramBytes(16, 16, { compression: 'DXGI_FORMAT_R8G8B8A8_UNORM_SRGB', mipmaps: false })).toBe(1024)
      expect(estimateVramBytes(16, 16, { compression: 'BGRA8', mipmaps: false })).toBe(1024)
      expect(estimateVramBytes(16, 16, { compression: 'BGRX8', mipmaps: false })).toBe(1024)
      expect(estimateVramBytes(16, 16, { compression: 'RGB10A2', mipmaps: false })).toBe(1024)
      expect(estimateVramBytes(16, 16, { compression: 'BGR10A2', mipmaps: false })).toBe(1024)
      expect(estimateVramBytes(16, 16, { compression: 'B5G6R5', mipmaps: false })).toBe(512)
      expect(estimateVramBytes(16, 16, { compression: 'B5G5R5A1', mipmaps: false })).toBe(512)
      expect(estimateVramBytes(16, 16, { compression: 'A8', mipmaps: false })).toBe(256)
      expect(estimateVramBytes(16, 16, { compression: 'R8_UNORM', mipmaps: false })).toBe(256)
      expect(estimateVramBytes(16, 16, { compression: 'R5G6B5_UNORM', mipmaps: false })).toBe(512)
      expect(estimateVramBytes(16, 16, { compression: 'BC1 (DXT1)', mipmaps: false })).toBe(128)
      expect(estimateVramBytes(16, 16, { compression: 'BC4_UNORM', mipmaps: false })).toBe(128)
      expect(estimateVramBytes(16, 16, { compression: 'BC6H_UF16', mipmaps: false })).toBe(256)
      // Malformed zero-dimension ASTC and container/unknown labels fall back to RGBA8 (never Infinity or partial-suffix matches).
      for (const label of ['png', 'jpeg', 'KTX2', 'none', 'rle', 'PF_Unknown', 'TC_Nothing', 'ASTC_0x0', 'PF_ASTC_4x0']) {
        expect(estimateVramBytes(16, 16, { compression: label, mipmaps: false }), label).toBe(1024)
      }
      expect(estimateVramBytes(0, 16)).toBeUndefined()
      expect(estimateVramBytes(undefined, 16)).toBeUndefined()
    })

    it('reads the mip count and cube faces of a DDS from the image analysis, and the DXGI format before a bare "none"', () => {
      const dds = (data: Record<string, unknown>) => extractFileSpecs({ ext: 'dds' }, [{ analyzer: 'image', data: { width: 256, height: 256, ...data } }])
      expect(dds({ compression: 'BC1 (DXT1)', mipmaps: 1 }).estimatedVramBytes).toBe((256 * 256) / 2)
      expect(dds({ compression: 'BC1 (DXT1)', mipmaps: 1, cubemap: true }).estimatedVramBytes).toBe(((256 * 256) / 2) * 6)
      // Nine levels of BC1 from 256 px down to 1 px: the last three still take a whole 8 B block each.
      expect(dds({ compression: 'BC1 (DXT1)', mipmaps: 9 }).estimatedVramBytes).toBe(32768 + 8192 + 2048 + 512 + 128 + 32 + 8 + 8 + 8)
      expect(dds({ compression: 'none', dxgiFormat: 'R16G16B16A16_FLOAT', mipmaps: 1 }).estimatedVramBytes).toBe(256 * 256 * 8)
      expect(dds({ format: 'png' }).estimatedVramBytes).toBe(withMips(256 * 256 * 4))
    })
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

  it('wires Unreal v6 analyzer, .gamegrid/budgets.json, budgetsAudit, and staleExportsAudit end-to-end', async () => {
    expect(unrealAnalyzer.version).toBe(6)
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
            assetType: f.assetType,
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

  it('budgetsAudit applies byAssetType overrides from AuditFile.assetType', async () => {
    const mockCtx = {
      payload: {
        findByID: async () => ({
          id: 99,
          settings: {
            budgets: {
              schema: 1,
              mesh: { maxTriangles: 1000, requireLodsAboveTriangles: 100_000 },
              byAssetType: {
                gltf: { mesh: { maxTriangles: 150_000 } },
              },
            },
          },
        }),
        find: async ({ collection }: { collection: string }) => {
          if (collection === 'folder-sources') return { docs: [] }
          return {
            docs: [
              { fileRecordId: '1', analyzer: 'gltf', data: { triangles: 80_000, materials: 1, bones: 0 } },
              { fileRecordId: '2', analyzer: 'obj', data: { triangles: 80_000, materials: 1, bones: 0 } },
            ],
          }
        },
      },
      projectId: 99,
      settings: {},
      sources: [],
      files: async () => [
        { id: 1, sourceId: 's1', relPath: 'hero.glb', class: 'asset', assetType: 'gltf', size: 1000, mtimeMs: 1, checksum: null },
        { id: 2, sourceId: 's1', relPath: 'rock.obj', class: 'asset', assetType: 'obj', size: 1000, mtimeMs: 1, checksum: null },
      ],
      params: {},
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof budgetsAudit.run>[0]

    const findings = []
    for await (const f of budgetsAudit.run(mockCtx)) findings.push(f)
    expect(findings.some((f) => f.fileId === 1)).toBe(false)
    expect(findings.some((f) => f.fileId === 2 && f.code === 'budget-triangles')).toBe(true)
  })

  it('guards VRAM edge cases (NaN/Infinity/0 mips/huge dims) and UE TextureCube/VolumeTexture parity', () => {
    const full256 = estimateVramBytes(256, 256)
    expect(full256).toBeGreaterThan(256 * 256 * 4)
    expect(estimateVramBytes(256, 256, { mipmaps: Number.NaN })).toBe(full256)
    expect(estimateVramBytes(256, 256, { mipmaps: 0 })).toBe(full256)
    expect(estimateVramBytes(256, 256, { depth: Number.NaN })).toBe(full256)
    expect(estimateVramBytes(256, 256, { frames: Number.POSITIVE_INFINITY })).toBe(full256)
    expect(estimateUnrealTextureVram(256, 256, 'PF_B8G8R8A8', 0)).toBe(full256)

    // Dimensions >= 2^31 must not wrap negative under bitwise shifts.
    const huge = estimateVramBytes(2_147_483_648, 1, { mipmaps: 1 })
    expect(huge).toBe(2_147_483_648 * 4)

    // AssetRegistry parser tracks TextureCube and VolumeTexture objectClassName.
    const cubeAr = buildArBlock(
      [
        ['Dimensions', '256x256'],
        ['Format', 'PF_DXT1'],
      ],
      '/Script/Engine.TextureCube',
    )
    const parsedCube = parseAssetRegistryData(cubeAr)
    expect(parsedCube?.specs.estimatedVramBytes).toBe(
      estimateVramBytes(256, 256, { pixelFormat: 'PF_DXT1', cubemap: true }),
    )

    const volAr = buildArBlock(
      [
        ['Dimensions', '64x64x16'],
        ['Format', 'PF_B8G8R8A8'],
      ],
      'VolumeTexture',
    )
    const parsedVol = parseAssetRegistryData(volAr)
    expect(parsedVol?.specs.estimatedVramBytes).toBe(
      estimateVramBytes(64, 64, { pixelFormat: 'PF_B8G8R8A8', depth: 16, volume: true }),
    )

    // fileSpecs treats numMips: 0 as unspecified (full mip chain), not 1 mip.
    const specs = extractFileSpecs(
      { ext: 'uasset', size: 1024 },
      [{ analyzer: 'unreal', data: { supported: true, assetClass: 'Texture2D', specs: { width: 256, height: 256, pixelFormat: 'PF_B8G8R8A8', numMips: 0 } } }],
    )
    expect(specs.estimatedVramBytes).toBe(full256)
  })
})
