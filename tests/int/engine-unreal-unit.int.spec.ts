import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { unrealAnalyzer } from '@/analysis/unreal'
import { unrealProjectAnalyzer } from '@/analysis/unrealProject'
import { unrealFacts, unrealSubtypeAndKind } from '@/components/app/unrealFactsView'
import { EngineParseError } from '@/engine/errors'
import { LIMITS } from '@/engine/limits'
import {
  buildUnrealReferences,
  deriveUnrealRoots,
  exportStride,
  parseObjectThumbnail,
  parseThumbnailTable,
  parseUnrealProject,
  pickThumbnailEntry,
  PKG_CONTAINS_MAP,
  readUassetSummary,
  UASSET_MAGIC,
  UASSET_MAGIC_SWAPPED,
  UNREAL_PROJECT_MAX_BYTES,
  UNREAL_THUMBNAIL_LIMITS,
  unrealClassTag,
} from '@/engine/unreal'
import { referenceKindLabels } from '@/model/references'

// Fixtures are built byte by byte here from the layout described in src/engine/unreal/summary.ts
// and src/engine/unreal/thumbnail.ts (UAssetAPI MIT layout reference).

class W {
  private parts: number[] = []
  get length() {
    return this.parts.length
  }
  i32(v: number) {
    const b = new DataView(new ArrayBuffer(4))
    b.setInt32(0, v, true)
    this.parts.push(...new Uint8Array(b.buffer))
    return this
  }
  u32(v: number) {
    return this.i32(v | 0)
  }
  u16(v: number) {
    this.parts.push(v & 0xff, (v >> 8) & 0xff)
    return this
  }
  i64(v: number) {
    return this.i32(v).i32(0)
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.parts.push(0)
    return this
  }
  raw(b: Uint8Array) {
    for (let i = 0; i < b.length; i++) this.parts.push(b[i]!)
    return this
  }
  fstring(s: string, utf16 = false) {
    if (s === '') return this.i32(0)
    if (utf16 || /[^\u0000-\u00ff]/.test(s)) {
      this.i32(-(s.length + 1))
      for (const ch of s) this.u16(ch.charCodeAt(0))
      return this.u16(0)
    }
    this.i32(s.length + 1)
    for (const ch of s) this.parts.push(ch.charCodeAt(0))
    this.parts.push(0)
    return this
  }
  bytes() {
    return Uint8Array.from(this.parts)
  }
}

interface ExportSpec {
  /** Negative: import (-1 = first import). Positive: export (1 = first export). */
  classIndex: number
  outer?: number
  isAsset?: boolean
  name?: string
  nameNumber?: number
}

interface ThumbSpec {
  className: string
  objectPath: string
  width: number
  /** Negative height encodes UE's JPEG convention. */
  height: number
  data: Uint8Array
}

interface Opts {
  legacy?: number
  ue4?: number
  ue5?: number
  filterEditorOnly?: boolean
  /** Class names of the class imports, in order. The first one is also the default export's class. */
  importClasses?: string[]
  /** Convenience for one class import. */
  assetClass?: string
  exports?: ExportSpec[]
  textures?: string[]
  packageName?: string
  utf16Name?: boolean
  longName?: boolean
  /** Declare more exports than the table holds. */
  extraExportCount?: number
  /** Move the depends-table offset away from the end of the export table (a layout the reader must not trust). */
  dependsDelta?: number
  /** Simulate Verse cell exports sitting between the export table and depends table (UE5 >= 1015). */
  verseCellExports?: number
  /** Extra package flags OR'd onto packageFlags (e.g. PKG_CONTAINS_MAP). */
  extraFlags?: number
  /** Hard package imports: `{ pkg: '/Game/M/Rock', cls: 'Material' }`. */
  packageImports?: { pkg: string; cls: string }[]
  /** Soft package references written to SoftPackageReferences table (UE4 >= 518). */
  softPackageRefs?: string[]
  /** Override declared TotalHeaderSize (e.g. to simulate > 8 MiB header). */
  totalHeaderSizeOverride?: number
  /** Embed one or more FObjectThumbnail records + FThumbnailTable after the header. */
  thumbnails?: ThumbSpec[]
  /** Explicit override for ThumbnailTableOffset (e.g. pointing into bad/corrupt bytes). */
  thumbnailTableOffsetOverride?: number
}

function build(o: Opts): Uint8Array {
  const legacy = o.legacy ?? -8
  const ue4 = o.ue4 ?? 522
  const ue5 = o.ue5 ?? 1009
  const filter = o.filterEditorOnly ?? true
  const flags = ((filter ? 0x80000000 : 0) | (o.extraFlags ?? 0)) >>> 0

  const names: string[] = []
  const name = (s: string) => {
    const at = names.indexOf(s)
    if (at >= 0) return at
    names.push(s)
    return names.length - 1
  }
  name('/Script/CoreUObject')
  const classN = name('Class')
  const packageN = name('Package')
  const texN = name('Texture2D')
  const classes = o.importClasses ?? [o.assetClass ?? 'Material']
  const imports: { cls: number; outer: number; obj: number }[] = classes.map((c) => ({ cls: classN, outer: 0, obj: name(c) }))
  for (const t of o.textures ?? []) {
    const pkg = name(t)
    const obj = name(`Tex_${t}`)
    imports.push({ cls: packageN, outer: 0, obj: pkg })
    imports.push({ cls: texN, outer: -imports.length, obj })
  }
  for (const pi of o.packageImports ?? []) {
    const pkg = name(pi.pkg)
    const clsIdx = name(pi.cls)
    const obj = name(`Obj_${pi.pkg}`)
    imports.push({ cls: packageN, outer: 0, obj: pkg })
    imports.push({ cls: clsIdx, outer: -imports.length, obj })
  }
  const softRefNames = (o.softPackageRefs ?? []).map((s) => name(s))
  const exportSpecs: ExportSpec[] = o.exports ?? [{ classIndex: -1, outer: 0, isAsset: true }]
  const exportNames = exportSpecs.map((e) => name(e.name ?? 'Asset'))
  const pkgName = o.packageName ?? (o.longName ? '/Game/' + 'x'.repeat(5000) : '/Game/Test/Asset')

  const nameTable = (() => {
    const w = new W()
    for (const n of names) w.fstring(n).u16(0).u16(0)
    return w.bytes()
  })()
  const importTable = (() => {
    const w = new W()
    for (const im of imports) {
      w.i32(0).i32(0) // class package
      w.i32(im.cls).i32(0) // class name
      w.i32(im.outer) // outer
      w.i32(im.obj).i32(0) // object name
      if (!filter && ue4 >= 520) w.zeros(8) // PackageName FName
      if (ue5 >= 1003) w.i32(0) // bImportOptional
    }
    return w.bytes()
  })()
  const exportTable = (() => {
    const w = new W()
    exportSpecs.forEach((e, i) => {
      w.i32(e.classIndex).i32(0).i32(0).i32(e.outer ?? 0) // class, super, template, outer
      w.i32(exportNames[i]!).i32(e.nameNumber ?? 0) // object name
      w.u32(0) // object flags
      w.i64(0).i64(0) // serial size, offset
      w.i32(0).i32(0).i32(0) // forced export, not for client, not for server
      if (ue5 < 1005) w.zeros(16) // package guid
      if (ue5 >= 1006) w.i32(0) // is inherited instance
      w.u32(0) // package flags
      w.i32(0) // not always loaded for editor game
      w.i32(e.isAsset ? 1 : 0) // is asset
      if (ue5 >= 1003) w.i32(0) // generate public hash
      if (ue5 >= 1010) w.zeros(16) // script serialization start/end offsets
      w.zeros(20) // preload dependencies
    })
    return w.bytes()
  })()
  const softTable = (() => {
    const w = new W()
    for (const n of softRefNames) w.i32(n).i32(0)
    return w.bytes()
  })()

  const header = (
    nameOffset: number,
    importOffset: number,
    exportOffset: number,
    cellExportOffset: number,
    dependsOffset: number,
    softOffset: number,
    thumbTableOffset: number,
    total: number,
  ) => {
    const w = new W()
    w.u32(UASSET_MAGIC).i32(legacy).i32(0).i32(ue4).i32(ue5).i32(0)
    w.i32(1).zeros(16).i32(3) // one custom version
    w.i32(o.totalHeaderSizeOverride ?? total)
    w.fstring(pkgName, o.utf16Name)
    w.u32(flags)
    w.i32(names.length).i32(nameOffset)
    if (ue5 >= 1008) w.i32(0).i32(0)
    if (!filter && ue4 >= 516) w.fstring('loc')
    w.i32(0).i32(0) // gatherable text
    w.i32(exportSpecs.length + (o.extraExportCount ?? 0)).i32(exportOffset)
    w.i32(imports.length).i32(importOffset)
    if (ue5 >= 1014) w.i32(0) // MetaDataOffset
    if (ue5 >= 1015) w.i32(o.verseCellExports ?? 0).i32(cellExportOffset).i32(0).i32(0) // CellExport/CellImport
    w.i32(dependsOffset)
    w.i32(softRefNames.length).i32(softOffset)
    if (ue4 >= 510) w.i32(0) // SearchableNamesOffset
    w.i32(thumbTableOffset)
    return w.bytes()
  }
  const headLen = header(0, 0, 0, 0, 0, 0, 0, 0).length
  const nameOffset = headLen
  const importOffset = nameOffset + nameTable.length
  const exportOffset = importOffset + importTable.length
  const cellExportBytes = ue5 >= 1015 && o.verseCellExports ? o.verseCellExports * 16 : 0
  const cellExportOffset = cellExportBytes > 0 ? exportOffset + exportTable.length : 0
  const dependsOffset = exportOffset + exportTable.length + cellExportBytes + (o.dependsDelta ?? 0)
  const softOffset = softTable.length > 0 ? exportOffset + exportTable.length + cellExportBytes : 0
  const total = exportOffset + exportTable.length + cellExportBytes + softTable.length

  // Optional thumbnail payloads + table appended after the header (just like uncooked UE5 packages).
  let thumbTableOffset = o.thumbnailTableOffsetOverride ?? 0
  let tail = new Uint8Array(0)
  if (o.thumbnails && o.thumbnails.length > 0) {
    const tw = new W()
    const payloadOffsets: number[] = []
    for (const t of o.thumbnails) {
      payloadOffsets.push(total + tw.length)
      tw.i32(t.width).i32(t.height).i32(t.data.byteLength).raw(t.data)
    }
    thumbTableOffset = o.thumbnailTableOffsetOverride ?? total + tw.length
    tw.i32(o.thumbnails.length)
    o.thumbnails.forEach((t, i) => {
      tw.fstring(t.className).fstring(t.objectPath).i32(payloadOffsets[i]!)
    })
    tail = tw.bytes()
  }

  const out = new Uint8Array(total + tail.length)
  out.set(header(nameOffset, importOffset, exportOffset, cellExportOffset, dependsOffset, softOffset, thumbTableOffset, total), 0)
  out.set(nameTable, nameOffset)
  out.set(importTable, importOffset)
  out.set(exportTable, exportOffset)
  if (softTable.length > 0) out.set(softTable, softOffset)
  if (tail.length > 0) out.set(tail, total)
  return out
}

/** xorshift32, seeded. */
function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 0x100000000
  }
}

function settles(bytes: Uint8Array) {
  const t = Date.now()
  try {
    readUassetSummary(bytes)
  } catch (e) {
    expect(e).toBeInstanceOf(EngineParseError)
  }
  expect(Date.now() - t).toBeLessThan(2000)
}

function settlesThumb(fn: () => unknown) {
  const t = Date.now()
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(EngineParseError)
  }
  expect(Date.now() - t).toBeLessThan(2000)
}

const cls = (bytes: Uint8Array) => {
  const s = readUassetSummary(bytes)
  expect(s.supported).toBe(true)
  return s.supported ? s.assetClass : undefined
}

async function samplePng(width = 16, height = 16): Promise<Uint8Array> {
  const buf = await sharp({ create: { width, height, channels: 4, background: { r: 40, g: 120, b: 220, alpha: 1 } } })
    .png()
    .toBuffer()
  return new Uint8Array(buf)
}

async function sampleJpeg(width = 16, height = 16): Promise<Uint8Array> {
  const buf = await sharp({ create: { width, height, channels: 3, background: { r: 220, g: 80, b: 40 } } })
    .jpeg()
    .toBuffer()
  return new Uint8Array(buf)
}

function isWebp(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
}

describe('readUassetSummary', () => {
  it.each([
    ['StaticMesh', 'ue-static-mesh'],
    ['SkeletalMesh', 'ue-skeletal-mesh'],
    ['Texture2D', 'ue-texture'],
    ['TextureCube', 'ue-texture'],
    ['Material', 'ue-material'],
    ['MaterialFunction', 'ue-material'],
    ['MaterialParameterCollection', 'ue-material'],
    ['MaterialInstanceConstant', 'ue-material-instance'],
    ['Blueprint', 'ue-blueprint'],
    ['WidgetBlueprint', 'ue-blueprint'],
    ['AnimBlueprint', 'ue-blueprint'],
    ['LevelScriptBlueprint', 'ue-blueprint'],
    ['BlueprintGeneratedClass', 'ue-blueprint'],
    ['BP_Hero_C', 'ue-blueprint'],
    ['BlueprintFunctionLibrary', 'ue-other'],
    ['NiagaraSystem', 'ue-niagara'],
    ['AnimSequence', 'ue-animation'],
    ['BlendSpace', 'ue-animation'],
    ['BlendSpace1D', 'ue-animation'],
    ['PoseAsset', 'ue-animation'],
    ['SoundWave', 'ue-sound'],
    ['MetaSoundSource', 'ue-sound'],
    ['World', 'ue-map'],
    ['ObjectRedirector', 'ue-redirector'],
    ['DataTable', 'ue-other'],
  ])('reads the asset class %s from the export table', (c, tag) => {
    const s = readUassetSummary(build({ assetClass: c }))
    expect(s.supported).toBe(true)
    if (!s.supported) return
    expect(s.assetClass).toBe(c)
    expect(s.assetName).toBe('Asset')
    expect(s.packageName).toBe('/Game/Test/Asset')
    expect(s.exports).toBe(1)
    expect(s.fileVersionUE5).toBe(1009)
    expect(unrealClassTag(s.assetClass)).toBe(tag)
  })

  it('takes the class from the export, not from the most common import (reviewer proof case)', () => {
    const bytes = build({ importClasses: ['Material', 'Material', 'StaticMesh'], exports: [{ classIndex: -3, outer: 0, isAsset: true }] })
    expect(cls(bytes)).toBe('StaticMesh')
    expect(unrealClassTag(cls(bytes) ?? null)).toBe('ue-static-mesh')
  })

  it('prefers the export flagged bIsAsset over the first export with outer 0', () => {
    const bytes = build({
      importClasses: ['Material', 'StaticMesh'],
      exports: [
        { classIndex: -1, outer: 0, isAsset: false },
        { classIndex: -2, outer: 0, isAsset: true },
      ],
    })
    expect(cls(bytes)).toBe('StaticMesh')
  })

  it('falls back to the first export with outer 0 when none is flagged, and ignores nested exports', () => {
    const bytes = build({
      importClasses: ['Material', 'StaticMesh'],
      exports: [
        { classIndex: -1, outer: 1 },
        { classIndex: -2, outer: 0 },
      ],
    })
    expect(cls(bytes)).toBe('StaticMesh')
  })

  it('resolves a positive ClassIndex through the export table and formats FName numbers', () => {
    const bytes = build({
      importClasses: ['BlueprintGeneratedClass'],
      exports: [
        { classIndex: 2, outer: 0, isAsset: true, name: 'BP_Hero', nameNumber: 3 },
        { classIndex: -1, outer: 0, name: 'BP_Hero_C' },
      ],
    })
    const s = readUassetSummary(bytes)
    expect(s.supported).toBe(true)
    if (!s.supported) return
    expect(s.assetClass).toBe('BP_Hero_C')
    expect(s.assetName).toBe('BP_Hero_2')
    expect(unrealClassTag(s.assetClass)).toBe('ue-blueprint')
  })

  it('returns assetClass null instead of guessing', () => {
    expect(cls(build({ importClasses: ['Material'], exports: [{ classIndex: -9, outer: 0, isAsset: true }] }))).toBeNull()
    expect(cls(build({ importClasses: ['Material'], exports: [{ classIndex: 7, outer: 0, isAsset: true }] }))).toBeNull()
    expect(cls(build({ importClasses: ['Material'], exports: [{ classIndex: 0, outer: 0, isAsset: true }] }))).toBeNull()
    expect(cls(build({ assetClass: 'Material', extraExportCount: 5 }))).toBeNull()
    expect(cls(build({ importClasses: ['Material'], exports: [{ classIndex: -1, outer: 3 }] }))).toBeNull()
  })

  it("export record sizes match what the owner's real files showed (counts only), plus 1010..1018", () => {
    expect(exportStride(1004)).toBe(108)
    expect(exportStride(1007)).toBe(96)
    expect(exportStride(1009)).toBe(96)
    expect(exportStride(1010)).toBe(112)
    expect(exportStride(1012)).toBe(112)
    expect(exportStride(1013)).toBe(112)
    expect(exportStride(1014)).toBe(112)
    expect(exportStride(1018)).toBe(112)
  })

  it('reads the class of multi-export packages at every supported UE5 version (1000..1018, including UE 5.5-5.7 & Verse cells)', () => {
    for (const ue5 of [1000, 1004, 1007, 1009, 1010, 1012, 1013, 1014, 1015, 1016, 1017, 1018]) {
      const bytes = build({
        ue5,
        verseCellExports: ue5 >= 1015 ? 2 : 0,
        importClasses: ['Material', 'StaticMesh'],
        exports: [
          { classIndex: -1, outer: 7, isAsset: false },
          { classIndex: -1, outer: 7, isAsset: false },
          { classIndex: -2, outer: 0, isAsset: true },
        ],
      })
      expect(cls(bytes), `ue5=${ue5}`).toBe('StaticMesh')
    }
  })

  it('does not read the export table when its size disagrees with the depends table', () => {
    for (const delta of [4, -4, 16, 100]) {
      expect(cls(build({ assetClass: 'StaticMesh', dependsDelta: delta }))).toBeNull()
    }
    expect(cls(build({ assetClass: 'StaticMesh', dependsDelta: 0 }))).toBe('StaticMesh')
  })

  it('collects, deduplicates and sorts imported texture packages and import classes', () => {
    const s = readUassetSummary(
      build({
        importClasses: ['StaticMesh', 'Material', 'Material'],
        textures: ['/Game/T/Normal', '/Game/T/Albedo', '/Game/T/Albedo'],
      }),
    )
    expect(s.supported).toBe(true)
    if (!s.supported) return
    expect(s.importClasses).toEqual(['Material', 'StaticMesh'])
    expect(s.textureRefs).toEqual(['/Game/T/Albedo', '/Game/T/Normal'])
  })

  it('strips control and bidi characters from packageName and assetClass', () => {
    const s = readUassetSummary(build({ assetClass: 'Static\u0000Mesh\u202e', packageName: '/Game/\u0007Bad\u200b/Asset' }))
    expect(s.supported).toBe(true)
    if (!s.supported) return
    expect(s.assetClass).toBe('StaticMesh')
    expect(s.packageName).toBe('/Game/Bad/Asset')
  })

  it('handles UTF-16 package names and every supported UE5 version, with and without editor-only data', () => {
    for (const ue5 of [1000, 1003, 1005, 1006, 1008, 1010, 1012, 1013, 1014, 1015, 1018]) {
      for (const filterEditorOnly of [true, false]) {
        const bytes = build({ assetClass: 'Texture2D', ue5, filterEditorOnly, utf16Name: ue5 % 2 === 0 })
        expect(cls(bytes), `ue5=${ue5} filter=${String(filterEditorOnly)}`).toBe('Texture2D')
        expect(exportStride(ue5)).toBeGreaterThan(80)
      }
    }
  })

  it('follows the UE4 version gates for SearchableNames (510), LocalizationId (516) and import PackageName (520)', () => {
    for (const ue4 of [504, 509, 510, 515, 516, 519, 520, 522, 600]) {
      const bytes = build({ assetClass: 'Material', ue4, filterEditorOnly: false, textures: ['/Game/T/A'] })
      const s = readUassetSummary(bytes)
      expect(s.supported && s.assetClass, `ue4=${ue4}`).toBe('Material')
      expect(s.supported && s.textureRefs).toEqual(['/Game/T/A'])
    }
  })

  it('truncates very long names instead of failing', () => {
    const s = readUassetSummary(build({ assetClass: 'Material', longName: true }))
    expect(s.supported && s.packageName.length).toBe(4096)
    expect(s.supported && s.assetClass).toBe('Material')
  })

  it.each([
    ['unknown legacy version', { legacy: -3, assetClass: 'Material' }, 'legacy-ue4'],
    ['legacy version of a UE4 package', { legacy: -7, assetClass: 'Material' }, 'legacy-ue4'],
    ['legacy version -9 (not verified)', { legacy: -9, assetClass: 'Material' }, 'unknown-version'],
    ['UE5 version above the supported range (1019)', { ue5: 1019, assetClass: 'Material' }, 'unknown-version'],
    ['UE5 version from the future', { ue5: 5000, assetClass: 'Material' }, 'unknown-version'],
    ['unversioned cooked package (0/0)', { ue4: 0, ue5: 0, assetClass: 'Material' }, 'unversioned'],
    ['UE5 version of zero with non-zero UE4', { ue4: 522, ue5: 0, assetClass: 'Material' }, 'unknown-version'],
    ['UE4 version out of range', { ue4: 3, assetClass: 'Material' }, 'unknown-version'],
  ])('returns supported:false (%s)', (_name, opts, expectedReason) => {
    const s = readUassetSummary(build(opts as Opts))
    expect(s.supported).toBe(false)
    if (!s.supported) expect(s.unsupportedReason).toBe(expectedReason)
  })

  it('rejects a bad magic, byte-swapped magic, empty and tiny input', () => {
    const good = build({ assetClass: 'Material' })
    const bad = good.slice()
    bad[0] ^= 0xff
    for (const b of [bad, new Uint8Array(0), new Uint8Array(3), new Uint8Array(64)]) {
      expect(() => readUassetSummary(b)).toThrow(EngineParseError)
    }
    const swapped = good.slice()
    new DataView(swapped.buffer).setUint32(0, UASSET_MAGIC_SWAPPED, true)
    expect(() => readUassetSummary(swapped)).toThrow(/byte-swapped/)
  })

  it('throws EngineParseError for huge counts, offsets and string lengths', () => {
    const good = build({ assetClass: 'Material' })
    const dv = (b: Uint8Array) => new DataView(b.buffer)
    const nameCountAt = 24 + 24 + 4 + 20 + 4
    for (const v of [0x7fffffff, -1, 0x00ffffff]) {
      const b = good.slice()
      dv(b).setInt32(nameCountAt, v, true)
      expect(() => readUassetSummary(b)).toThrow(EngineParseError)
    }
    const b = good.slice()
    dv(b).setInt32(nameCountAt + 4, 0x7fffff00, true) // name offset
    expect(() => readUassetSummary(b)).toThrow(EngineParseError)
    const c = good.slice()
    dv(c).setInt32(24 + 24 + 4, -0x80000000, true) // FString length INT_MIN
    expect(() => readUassetSummary(c)).toThrow(EngineParseError)
    const d = good.slice()
    dv(d).setInt32(24, 0x7fffffff, true) // custom version count
    expect(() => readUassetSummary(d)).toThrow(EngineParseError)
  })

  it('rejects table offsets inside the summary or past totalHeaderSize', () => {
    const good = build({ assetClass: 'Material' })
    const nameOffsetAt = 24 + 24 + 4 + 20 + 4 + 4
    const inside = good.slice()
    new DataView(inside.buffer).setInt32(nameOffsetAt, 8, true)
    expect(() => readUassetSummary(inside)).toThrow(EngineParseError)
    const small = good.slice()
    new DataView(small.buffer).setInt32(24 + 24, 20, true) // totalHeaderSize smaller than the summary
    expect(() => readUassetSummary(small)).toThrow(EngineParseError)
    const cut = good.slice()
    new DataView(cut.buffer).setInt32(24 + 24, good.length - 10, true) // declared header ends inside the export table
    expect(cls(cut)).toBeNull()
  })

  it('never reads more than LIMITS.unrealHeaderBytes', () => {
    const good = build({ assetClass: 'Material' })
    const big = new Uint8Array(LIMITS.unrealHeaderBytes + 1024)
    big.set(good, 0)
    expect(readUassetSummary(big).supported).toBe(true)
  })

  it('fuzz: truncation at every offset returns a result or EngineParseError', () => {
    const good = build({ assetClass: 'Material', textures: ['/Game/T/A'], ue5: 1015 })
    for (let n = 0; n < good.length; n++) settles(good.subarray(0, n))
  })

  it('fuzz: 400 seeded byte flips and 100 random-byte inputs', () => {
    const good = build({ assetClass: 'Material', textures: ['/Game/T/A', '/Game/T/B'], filterEditorOnly: false, ue5: 1015 })
    const rand = rng(0xc0ffee)
    for (let i = 0; i < 400; i++) {
      const b = good.slice()
      const flips = 1 + Math.floor(rand() * 6)
      for (let f = 0; f < flips; f++) b[Math.floor(rand() * b.length)] = Math.floor(rand() * 256)
      settles(b)
    }
    for (let i = 0; i < 100; i++) {
      const b = new Uint8Array(Math.floor(rand() * 600))
      for (let k = 0; k < b.length; k++) b[k] = Math.floor(rand() * 256)
      if (b.length >= 4 && i % 2 === 0) new DataView(b.buffer).setUint32(0, UASSET_MAGIC, true)
      settles(b)
    }
  })
})

describe('Unreal embedded thumbnail parser', () => {
  it('parses a thumbnail table and picks the best matching entry', () => {
    const table = new W()
      .i32(3)
      .fstring('Material')
      .fstring('M_Helper')
      .i32(0) // invalid offset: ignored
      .fstring('StaticMesh')
      .fstring('SM_Other')
      .i32(100)
      .fstring('StaticMesh')
      .fstring('SM_Crate')
      .i32(250)
      .bytes()
    const entries = parseThumbnailTable(table)
    expect(entries).toHaveLength(3)
    expect(pickThumbnailEntry(entries, 'StaticMesh', 'SM_Crate')?.fileOffset).toBe(250)
    expect(pickThumbnailEntry(entries, 'StaticMesh', 'Missing')?.fileOffset).toBe(100)
    expect(pickThumbnailEntry(entries, 'Texture2D', 'None')?.fileOffset).toBe(100)
  })

  it('parses PNG, negative-height JPEG, raw BGRA, and empty 0x0 FObjectThumbnail records', async () => {
    const png = await samplePng(16, 12)
    const pngBlock = new W().i32(16).i32(12).i32(png.byteLength).raw(png).bytes()
    expect(parseObjectThumbnail(pngBlock)).toMatchObject({ width: 16, height: 12, format: 'png' })

    const jpg = await sampleJpeg(16, 16)
    const jpgBlock = new W().i32(16).i32(-16).i32(jpg.byteLength).raw(jpg).bytes()
    expect(parseObjectThumbnail(jpgBlock)).toMatchObject({ width: 16, height: 16, format: 'jpeg' })

    const bgra = new Uint8Array(4 * 4 * 4).fill(0xff)
    const bgraBlock = new W().i32(4).i32(4).i32(bgra.byteLength).raw(bgra).bytes()
    expect(parseObjectThumbnail(bgraBlock)).toMatchObject({ width: 4, height: 4, format: 'bgra' })

    const empty = new W().i32(0).i32(0).i32(0).bytes()
    expect(parseObjectThumbnail(empty)).toBeNull()
  })

  it('rejects absurd thumbnail counts, dimensions, INT_MIN, and unknown image formats', () => {
    expect(() => parseThumbnailTable(new W().i32(0x7fffffff).bytes())).toThrow(EngineParseError)
    expect(() => parseThumbnailTable(new W().i32(-1).bytes())).toThrow(EngineParseError)
    expect(() => parseThumbnailTable(new W().i32(UNREAL_THUMBNAIL_LIMITS.maxEntries + 1).bytes())).toThrow(EngineParseError)

    expect(() => parseObjectThumbnail(new W().i32(UNREAL_THUMBNAIL_LIMITS.maxDimension + 1).i32(16).i32(8).zeros(8).bytes())).toThrow(EngineParseError)
    expect(() => parseObjectThumbnail(new W().i32(16).i32(-2147483648).i32(8).zeros(8).bytes())).toThrow(EngineParseError)
    expect(() => parseObjectThumbnail(new W().i32(16).i32(16).i32(8).zeros(8).bytes())).toThrow(EngineParseError)
  })

  it('fuzz: thumbnail table and object thumbnail parsers only return or throw EngineParseError', async () => {
    const png = await samplePng(8, 8)
    const validTable = new W().i32(1).fstring('StaticMesh').fstring('SM_A').i32(128).bytes()
    const validObj = new W().i32(8).i32(8).i32(png.byteLength).raw(png).bytes()
    for (let n = 0; n < validTable.length; n++) settlesThumb(() => parseThumbnailTable(validTable.subarray(0, n)))
    for (let n = 0; n < validObj.length; n++) settlesThumb(() => parseObjectThumbnail(validObj.subarray(0, n)))

    const rand = rng(0x5eed1234)
    for (let i = 0; i < 200; i++) {
      const t = validTable.slice()
      for (let f = 0; f < 4; f++) t[Math.floor(rand() * t.length)] = Math.floor(rand() * 256)
      settlesThumb(() => parseThumbnailTable(t))

      const o = validObj.slice()
      for (let f = 0; f < 4; f++) o[Math.floor(rand() * o.length)] = Math.floor(rand() * 256)
      settlesThumb(() => parseObjectThumbnail(o))
    }
  })
})

describe('unrealAnalyzer', () => {
  const whole: (number | undefined)[] = []
  let cancelled = 0

  function access(bytes: Uint8Array, calls: { start: number; end?: number }[] = []) {
    return {
      async openRead(_id: string | number, range?: { start: number; end?: number }) {
        calls.push(range ?? { start: 0 })
        const slice = bytes.subarray(range?.start ?? 0, range?.end === undefined ? undefined : range.end + 1)
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(slice)
            c.close()
          },
          cancel() {
            cancelled++
          },
        })
      },
      async readBytes(_id: string | number, max?: number) {
        whole.push(max)
        return bytes.subarray(0, max)
      },
    }
  }
  const run = (bytes: Uint8Array, calls?: { start: number; end?: number }[], size?: number) =>
    unrealAnalyzer.analyze({ file: { id: 1, ext: 'uasset', size } as never, access: access(bytes, calls) as never })

  it('accepts .uasset and .umap, not .uexp', () => {
    expect(unrealAnalyzer.accepts({ ext: 'uasset' } as never)).toBe(true)
    expect(unrealAnalyzer.accepts({ ext: '.UASSET' } as never)).toBe(true)
    expect(unrealAnalyzer.accepts({ ext: 'umap' } as never)).toBe(true)
    expect(unrealAnalyzer.accepts({ ext: '.UMAP' } as never)).toBe(true)
    expect(unrealAnalyzer.accepts({ ext: 'uexp' } as never)).toBe(false)
  })

  it('tags and describes a material with a ranged read of the header only and never cancels the stream', async () => {
    cancelled = 0
    const calls: { start: number; end?: number }[] = []
    const r = await run(build({ assetClass: 'Material', textures: ['/Game/T/A'] }), calls)
    expect(r.tags).toEqual(['unreal', 'ue-material'])
    expect(r.metadata).toMatchObject({ supported: true, assetClass: 'Material', textureRefs: ['/Game/T/A'], imports: 3, hasThumbnail: false })
    expect(calls).toEqual([{ start: 0, end: LIMITS.unrealHeaderBytes - 1 }])
    expect(cancelled).toBe(0)
  })

  it('reads a file that fits the header cap whole (capped), and a larger one as a ranged stream', async () => {
    const bytes = build({ assetClass: 'Material' })
    whole.length = 0
    const calls: { start: number; end?: number }[] = []
    const small = await run(bytes, calls, bytes.length)
    expect(small.tags).toEqual(['unreal', 'ue-material'])
    expect(whole).toEqual([LIMITS.unrealHeaderBytes])
    expect(calls).toEqual([])
    whole.length = 0
    const big = await run(bytes, calls, LIMITS.unrealHeaderBytes + 1)
    expect(big.tags).toEqual(['unreal', 'ue-material'])
    expect(whole).toEqual([])
    expect(calls).toEqual([{ start: 0, end: LIMITS.unrealHeaderBytes - 1 }])
  })

  it('extracts an embedded PNG thumbnail to WebP without extra reads for small files', async () => {
    const png = await samplePng(32, 24)
    const bytes = build({
      assetClass: 'StaticMesh',
      thumbnails: [{ className: 'StaticMesh', objectPath: 'Asset', width: 32, height: 24, data: png }],
    })
    whole.length = 0
    const calls: { start: number; end?: number }[] = []
    const r = await run(bytes, calls, bytes.byteLength)
    expect(r.tags).toEqual(['unreal', 'ue-static-mesh'])
    expect(r.metadata).toMatchObject({ hasThumbnail: true, assetClass: 'StaticMesh' })
    expect(r.thumbnail).toBeDefined()
    expect(isWebp(r.thumbnail!)).toBe(true)
    expect(r.thumbnailFailed).toBeUndefined()
    expect(calls).toEqual([]) // sliced straight from the head buffer
  })

  it('extracts negative-height JPEG and raw BGRA embedded thumbnails to WebP', async () => {
    const jpg = await sampleJpeg(20, 20)
    const jpgAsset = build({
      assetClass: 'Material',
      thumbnails: [{ className: 'Material', objectPath: 'Asset', width: 20, height: -20, data: jpg }],
    })
    const rJpg = await run(jpgAsset, [], jpgAsset.byteLength)
    expect(rJpg.thumbnail && isWebp(rJpg.thumbnail)).toBe(true)

    const bgra = new Uint8Array(8 * 8 * 4)
    for (let i = 0; i < bgra.length; i += 4) {
      bgra[i] = 255 // B
      bgra[i + 1] = 0 // G
      bgra[i + 2] = 0 // R
      bgra[i + 3] = 255 // A
    }
    const bgraAsset = build({
      assetClass: 'Texture2D',
      thumbnails: [{ className: 'Texture2D', objectPath: 'Asset', width: 8, height: 8, data: bgra }],
    })
    const rBgra = await run(bgraAsset, [], bgraAsset.byteLength)
    expect(rBgra.thumbnail && isWebp(rBgra.thumbnail)).toBe(true)
  })

  it('reads an embedded thumbnail past the 8 MiB header cap using bounded ranged reads', async () => {
    cancelled = 0
    const png = await samplePng(16, 16)
    const thumbPayload = new W().i32(16).i32(16).i32(png.byteLength).raw(png).bytes()
    const payloadOffset = LIMITS.unrealHeaderBytes + 256
    const tableOffset = payloadOffset + thumbPayload.byteLength
    const thumbTable = new W().i32(1).fstring('StaticMesh').fstring('Asset').i32(payloadOffset).bytes()
    const head = build({ assetClass: 'StaticMesh', thumbnailTableOffsetOverride: tableOffset })
    const big = new Uint8Array(tableOffset + thumbTable.byteLength)
    big.set(head, 0)
    big.set(thumbPayload, payloadOffset)
    big.set(thumbTable, tableOffset)

    const calls: { start: number; end?: number }[] = []
    const r = await run(big, calls, big.byteLength)
    expect(r.tags).toEqual(['unreal', 'ue-static-mesh'])
    expect(r.metadata).toMatchObject({ hasThumbnail: true })
    expect(r.thumbnail && isWebp(r.thumbnail)).toBe(true)
    // 1: header (0..8MiB-1), 2: thumbnail table at tableOffset, 3: FObjectThumbnail at payloadOffset
    expect(calls).toHaveLength(3)
    expect(calls[0]).toEqual({ start: 0, end: LIMITS.unrealHeaderBytes - 1 })
    expect(calls[1]!.start).toBe(tableOffset)
    expect(calls[2]!.start).toBe(payloadOffset)
    expect(cancelled).toBe(0)
  })

  it('marks thumbnailFailed without failing metadata when embedded thumbnail data is corrupt', async () => {
    const corrupt = build({
      assetClass: 'StaticMesh',
      thumbnails: [{ className: 'StaticMesh', objectPath: 'Asset', width: 16, height: 16, data: new Uint8Array([1, 2, 3, 4, 5]) }],
    })
    const r = await run(corrupt, [], corrupt.byteLength)
    expect(r.tags).toEqual(['unreal', 'ue-static-mesh'])
    expect(r.metadata).toMatchObject({ supported: true, assetClass: 'StaticMesh', hasThumbnail: false })
    expect(r.thumbnail).toBeUndefined()
    expect(r.thumbnailFailed).toBe(true)
  })

  it('treats an empty 0x0 thumbnail placeholder as no thumbnail, not a failure', async () => {
    const empty = build({
      assetClass: 'StaticMesh',
      thumbnails: [{ className: 'StaticMesh', objectPath: 'Asset', width: 0, height: 0, data: new Uint8Array(0) }],
    })
    const r = await run(empty, [], empty.byteLength)
    expect(r.metadata).toMatchObject({ hasThumbnail: false })
    expect(r.thumbnail).toBeUndefined()
    expect(r.thumbnailFailed).toBeUndefined()
  })

  it('tags ue-other when the class cannot be determined', async () => {
    const r = await run(build({ assetClass: 'Material', extraExportCount: 5 }))
    expect(r.tags).toEqual(['unreal', 'ue-other'])
    expect(r.metadata).toMatchObject({ assetClass: null })
  })

  it('succeeds with an unsupported-version tag and reason', async () => {
    const r = await run(build({ assetClass: 'Material', ue5: 5000 }))
    expect(r.tags).toEqual(['unreal', 'unreal-unsupported-version'])
    expect(r.metadata).toMatchObject({ supported: false, unsupportedReason: 'unknown-version', fileVersionUE5: 5000 })

    const unv = await run(build({ assetClass: 'Material', ue4: 0, ue5: 0 }))
    expect(unv.tags).toEqual(['unreal', 'unreal-unsupported-version'])
    expect(unv.metadata).toMatchObject({ supported: false, unsupportedReason: 'unversioned' })
  })

  it('throws EngineParseError for a file that is not a package', async () => {
    await expect(run(new Uint8Array(100))).rejects.toBeInstanceOf(EngineParseError)
  })
})


describe('Unreal dependency links, .umap actors & header truncation', () => {
  it('derives project and /Game/ roots for standard, plugin, and Content-only mounts', () => {
    expect(deriveUnrealRoots('MyGame/Content/Characters/Hero.uasset', '/Game/Characters/Hero')).toEqual({
      projectRoot: 'MyGame',
      gameContentRoot: 'MyGame/Content',
    })
    expect(deriveUnrealRoots('Content/Props/Crate.uasset', 'None')).toEqual({
      projectRoot: '',
      gameContentRoot: 'Content',
    })
    expect(deriveUnrealRoots('MyGame/Plugins/Extra/Content/Props/Crate.uasset', '/Extra/Props/Crate')).toEqual({
      projectRoot: 'MyGame',
      gameContentRoot: 'MyGame/Content',
    })
    // Content-only mount (e.g. GG_REAL_UNREAL pointed directly at Content/)
    expect(deriveUnrealRoots('Characters/Hero.uasset', '/Game/Characters/Hero')).toEqual({
      projectRoot: null,
      gameContentRoot: '',
    })
    expect(deriveUnrealRoots('Sub/Characters/Hero.uasset', '/Game/Characters/Hero')).toEqual({
      projectRoot: null,
      gameContentRoot: 'Sub',
    })
  })

  it('resolves /Game and /Plugin hard & soft refs, skips engine/self refs, and counts rejected paths', () => {
    const res = buildUnrealReferences('MyGame/Content/Characters/Hero.uasset', '/Game/Characters/Hero', [
      { packagePath: '/Game/Materials/M_Hero', className: 'Material', soft: false },
      { packagePath: '/Game/Textures/T_Hero', className: 'Texture2D', soft: false },
      { packagePath: '/MyPlugin/Props/SM_Sword', className: 'StaticMesh', soft: false },
      { packagePath: '/Game/Maps/Arena', className: 'World', soft: false },
      { packagePath: '/Game/Audio/S_Step', className: 'MetaSoundSource', soft: false },
      { packagePath: '/Game/Anim/BS_Locomotion', className: 'BlendSpace', soft: false },
      { packagePath: '/Game/Blueprints/BP_Weapon', className: 'BlueprintGeneratedClass', soft: false },
      { packagePath: '/Game/Data/DT_Stats', className: null, soft: true },
      { packagePath: '/Game/Characters/Hero', className: 'SkeletalMesh', soft: false }, // self: skipped
      { packagePath: '/Engine/BasicShapes/Cube', className: 'StaticMesh', soft: false }, // engine: skipped
      { packagePath: '/Script/Engine', className: 'Package', soft: false }, // script: skipped
      { packagePath: '/Game/../Escape/Secret', className: 'Material', soft: false }, // traversal: rejected
      { packagePath: '/Game/Bad\\Path', className: 'Material', soft: false }, // backslash: rejected
    ])
    expect(res.rejected).toBe(2)
    expect(res.truncated).toBe(false)
    expect(res.references).toEqual([
      { kind: 'material', targetPath: 'MyGame/Content/Materials/M_Hero.uasset' },
      { kind: 'texture', targetPath: 'MyGame/Content/Textures/T_Hero.uasset' },
      { kind: 'mesh', targetPath: 'MyGame/Plugins/MyPlugin/Content/Props/SM_Sword.uasset' },
      { kind: 'level', targetPath: 'MyGame/Content/Maps/Arena.umap' },
      { kind: 'audio', targetPath: 'MyGame/Content/Audio/S_Step.uasset' },
      { kind: 'animation', targetPath: 'MyGame/Content/Anim/BS_Locomotion.uasset' },
      { kind: 'blueprint', targetPath: 'MyGame/Content/Blueprints/BP_Weapon.uasset' },
      { kind: 'soft-ref', targetPath: 'MyGame/Content/Data/DT_Stats.uasset' },
    ])
    expect(referenceKindLabels('material')).toEqual({ uses: 'Materials', usedBy: 'Used as material by' })
    expect(referenceKindLabels('soft-ref')).toEqual({ uses: 'Soft references', usedBy: 'Soft-referenced by' })
  })

  it('reads hard imports and SoftPackageReferences and emits references from unrealAnalyzer', async () => {
    const bytes = build({
      assetClass: 'StaticMesh',
      packageName: '/Game/Meshes/SM_Crate',
      packageImports: [
        { pkg: '/Game/Materials/M_Wood', cls: 'Material' },
        { pkg: '/Engine/BasicShapes/Cube', cls: 'StaticMesh' },
      ],
      softPackageRefs: ['/Game/Audio/S_Impact', '/Script/Engine'],
    })
    const r = await unrealAnalyzer.analyze({
      file: { id: 1, ext: 'uasset', relPath: 'MyGame/Content/Meshes/SM_Crate.uasset', size: bytes.byteLength } as never,
      access: {
        async readBytes() {
          return bytes
        },
      } as never,
    })
    expect(r.tags).toEqual(['unreal', 'ue-static-mesh'])
    expect(r.references).toEqual([
      { kind: 'material', targetPath: 'MyGame/Content/Materials/M_Wood.uasset' },
      { kind: 'soft-ref', targetPath: 'MyGame/Content/Audio/S_Impact.uasset' },
    ])
  })

  it('analyzes .umap headers: PersistentLevel actor counts, prototype-key safety, World Partition, and thumbnail', async () => {
    const png = await samplePng(16, 16)
    const bytes = build({
      extraFlags: PKG_CONTAINS_MAP,
      packageName: '/Game/Maps/Main',
      importClasses: ['World', 'Level', 'StaticMeshActor', 'PointLight', 'WorldPartition', 'constructor'],
      exports: [
        { classIndex: -1, outer: 0, isAsset: true, name: 'Main' }, // export 1: World
        { classIndex: -2, outer: 1, name: 'PersistentLevel' }, // export 2: PersistentLevel (outer=2 for actors)
        { classIndex: -3, outer: 2, name: 'StaticMeshActor_0' },
        { classIndex: -3, outer: 2, name: 'StaticMeshActor_1' },
        { classIndex: -4, outer: 2, name: 'PointLight_0' },
        { classIndex: -6, outer: 2, name: 'WeirdActor' }, // class named "constructor"
        { classIndex: -3, outer: 3, name: 'ChildComponent' }, // nested under actor, not PersistentLevel
      ],
      packageImports: [{ pkg: '/Game/Meshes/SM_Wall', cls: 'StaticMesh' }],
      thumbnails: [{ className: 'World', objectPath: 'Main', width: 16, height: 16, data: png }],
    })
    const r = await unrealAnalyzer.analyze({
      file: { id: 2, ext: 'umap', relPath: 'MyGame/Content/Maps/Main.umap', size: bytes.byteLength } as never,
      access: {
        async readBytes() {
          return bytes
        },
      } as never,
    })
    expect(r.tags).toEqual(['unreal', 'ue-map'])
    expect(r.metadata).toMatchObject({
      supported: true,
      assetClass: 'World',
      isMap: true,
      hasWorldPartition: true,
      actorCount: 4,
      hasThumbnail: true,
    })
    const actorClasses = r.metadata.actorClasses as Record<string, number>
    expect(actorClasses.StaticMeshActor).toBe(2)
    expect(actorClasses.PointLight).toBe(1)
    expect(Object.prototype.hasOwnProperty.call(actorClasses, 'constructor')).toBe(true)
    expect(actorClasses.constructor).toBe(1)
    expect(r.thumbnail && isWebp(r.thumbnail)).toBe(true)
    expect(r.references).toEqual([{ kind: 'mesh', targetPath: 'MyGame/Content/Meshes/SM_Wall.uasset' }])
  })

  it('degrades gracefully with headerTruncated when a large map header exceeds LIMITS.unrealHeaderBytes', () => {
    const head = build({
      extraFlags: PKG_CONTAINS_MAP,
      assetClass: 'World',
      packageName: '/Game/Maps/Huge',
      totalHeaderSizeOverride: LIMITS.unrealHeaderBytes + 4096,
      thumbnailTableOffsetOverride: LIMITS.unrealHeaderBytes + 8192,
    })
    const capped = new Uint8Array(LIMITS.unrealHeaderBytes)
    capped.set(head, 0)
    const s = readUassetSummary(capped)
    expect(s.supported).toBe(true)
    if (!s.supported) return
    expect(s.headerTruncated).toBe(true)
    expect(s.isMap).toBe(true)
    expect(s.packageName).toBe('/Game/Maps/Huge')
    expect(s.thumbnailTableOffset).toBe(LIMITS.unrealHeaderBytes + 8192)
    expect(s.assetClass).toBeNull()
  })
})

describe('Unreal .uproject and .uplugin parser & analyzer', () => {
  it('parses a .uproject descriptor cleanly', () => {
    const json = JSON.stringify({
      FileVersion: 3,
      EngineAssociation: '5.5',
      Category: 'Games',
      Description: 'Sample UE5 project',
      Modules: [{ Name: 'MyGame', Type: 'Runtime', LoadingPhase: 'Default' }],
      Plugins: [
        { Name: 'ModelingToolsEditorMode', Enabled: true },
        { Name: 'LegacyPlugin', Enabled: false },
      ],
    })
    const parsed = parseUnrealProject(json, 'uproject')
    expect(parsed).toMatchObject({
      kind: 'uproject',
      fileVersion: 3,
      engineAssociation: '5.5',
      category: 'Games',
      description: 'Sample UE5 project',
      modules: [{ name: 'MyGame', type: 'Runtime', loadingPhase: 'Default' }],
      plugins: [
        { name: 'ModelingToolsEditorMode', enabled: true },
        { name: 'LegacyPlugin', enabled: false },
      ],
    })
  })

  it('parses a .uplugin descriptor with UTF-8 BOM via unrealProjectAnalyzer', async () => {
    const json =
      '\ufeff' +
      JSON.stringify({
        FileVersion: 3,
        FriendlyName: 'My Tools',
        VersionName: '1.2.0',
        EngineVersion: '5.6.0',
        CanContainContent: true,
        IsBetaVersion: true,
        Modules: [{ Name: 'MyTools', Type: 'Editor' }],
      })
    const raw = new TextEncoder().encode(json)
    expect(unrealProjectAnalyzer.accepts({ ext: 'uproject' } as never)).toBe(true)
    expect(unrealProjectAnalyzer.accepts({ ext: 'uplugin' } as never)).toBe(true)
    expect(unrealProjectAnalyzer.accepts({ ext: 'uasset' } as never)).toBe(false)
    const r = await unrealProjectAnalyzer.analyze({
      file: { id: 3, ext: 'uplugin', size: raw.byteLength } as never,
      access: {
        async readBytes() {
          return raw
        },
      } as never,
    })
    expect(r.tags).toEqual(['unreal', 'ue-plugin'])
    expect(r.metadata).toMatchObject({
      kind: 'uplugin',
      friendlyName: 'My Tools',
      versionName: '1.2.0',
      engineAssociation: '5.6.0',
      canContainContent: true,
      isBetaVersion: true,
    })
  })

  it('rejects malformed, non-object, and oversized project descriptors with EngineParseError', async () => {
    expect(() => parseUnrealProject('{broken', 'uproject')).toThrow(EngineParseError)
    expect(() => parseUnrealProject('[1, 2, 3]', 'uproject')).toThrow(EngineParseError)
    expect(() => parseUnrealProject('a'.repeat(UNREAL_PROJECT_MAX_BYTES + 1), 'uproject')).toThrow(EngineParseError)
    const huge = new Uint8Array(UNREAL_PROJECT_MAX_BYTES + 1).fill(0x20)
    await expect(
      unrealProjectAnalyzer.analyze({
        file: { id: 4, ext: 'uproject', size: huge.byteLength } as never,
        access: {
          async readBytes() {
            return huge
          },
        } as never,
      }),
    ).rejects.toBeInstanceOf(EngineParseError)
  })
})

describe('UnrealFactsCard view model & subtype/icon hints', () => {
  it('formats supported asset, redirector warning, map actors, World Partition, and unsupported versions', () => {
    const mesh = unrealFacts('unreal', {
      supported: true,
      assetClass: 'StaticMesh',
      assetName: 'SM_Crate',
      packageName: '/Game/Props/SM_Crate',
      fileVersionUE5: 1014,
      packageFlags: 0x80000000,
      names: 20,
      imports: 8,
      exports: 1,
      importClasses: ['Material', 'StaticMesh'],
    })
    expect(mesh?.title).toBe('Unreal asset')
    expect(mesh?.rows.find((r) => r.label === 'Engine format')?.value).toBe('UE5 object v1014 (UE 5.5)')
    expect(mesh?.listHeading).toBe('Imported classes')
    expect(mesh?.warnings).toEqual([])

    const redir = unrealFacts('unreal', { supported: true, assetClass: 'ObjectRedirector', fileVersionUE5: 1009 })
    expect(redir?.warnings[0]).toContain('redirector')

    const map = unrealFacts('unreal', {
      supported: true,
      isMap: true,
      assetClass: 'World',
      fileVersionUE5: 1015,
      hasWorldPartition: true,
      actorCount: 0,
      actorClasses: {},
    })
    expect(map?.title).toBe('Unreal level')
    expect(map?.warnings.some((w) => w.includes('__ExternalActors__'))).toBe(true)

    const unv = unrealFacts('unreal', { supported: false, unsupportedReason: 'unversioned', legacyVersion: -8, fileVersionUE4: 0, fileVersionUE5: 0 })
    expect(unv?.rows[0]?.value).toBe('Unversioned cooked package')

    const proj = unrealFacts('unreal-project', {
      kind: 'uproject',
      engineAssociation: '5.5',
      modules: [{ name: 'MyGame', type: 'Runtime' }],
      plugins: [
        { name: 'Niagara', enabled: true },
        { name: 'OffPlug', enabled: false },
      ],
    })
    expect(proj?.title).toBe('Unreal project')
    expect(proj?.listHeading).toBe('Enabled plugins')
    expect(proj?.items).toEqual(['Niagara'])
  })

  it('maps Unreal asset classes to subtypeLabel and FileKind icon hints', () => {
    expect(unrealSubtypeAndKind({ supported: true, assetClass: 'StaticMesh' })).toEqual({ subtypeLabel: 'StaticMesh', kindHint: 'model3d' })
    expect(unrealSubtypeAndKind({ supported: true, assetClass: 'Texture2D' })).toEqual({ subtypeLabel: 'Texture2D', kindHint: 'image' })
    expect(unrealSubtypeAndKind({ supported: true, assetClass: 'MaterialInstanceConstant' })).toEqual({ subtypeLabel: 'MaterialInstanceConstant', kindHint: 'material' })
    expect(unrealSubtypeAndKind({ supported: true, assetClass: 'BlendSpace1D' })).toEqual({ subtypeLabel: 'BlendSpace1D', kindHint: 'animation' })
    expect(unrealSubtypeAndKind({ supported: true, assetClass: 'MetaSoundSource' })).toEqual({ subtypeLabel: 'MetaSoundSource', kindHint: 'audio' })
    expect(unrealSubtypeAndKind({ supported: true, assetClass: 'World', isMap: true })).toEqual({ subtypeLabel: 'World', kindHint: 'scene' })
    expect(unrealSubtypeAndKind({ supported: false })).toEqual({ subtypeLabel: null, kindHint: undefined })
  })
})
