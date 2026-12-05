// Unreal 5 .uasset package-summary reader (runbook step 6, contract docs/contracts/step-6-engine.md section 4).
//
// Reads only the header region at the start of a .uasset: the package file summary (up through
// ThumbnailTableOffset), the name map, the import table and the export table. Property bodies (.uexp)
// are never read. The input is untrusted: every offset, count and FString length is checked against
// the bytes, no loop is longer than the bytes allow, and bad input throws EngineParseError and
// nothing else.
//
// Layout reference: the public FPackageFileSummary / FObjectImport / FObjectExport serialization as
// documented by UAssetAPI (https://github.com/atenfyr/UAssetAPI, MIT license). No code is copied.
// Every version-dependent field is confined to the constants below; versions outside the supported
// ranges return `supported: false`.

import { EngineParseError } from '../errors'
import { LIMITS } from '../limits'

export const UASSET_MAGIC = 0x9e2a83c1
export const UASSET_MAGIC_SWAPPED = 0xc1832a9e
export const PKG_FILTER_EDITOR_ONLY = 0x80000000
export const PKG_UNVERSIONED_PROPERTIES = 0x00002000
export const PKG_CONTAINS_MAP = 0x00020000

// Supported versions: legacy file version -8 and FileVersionUE5 1000..1018 (UE 5.0 through UE 5.7).
// Everything else (including 1019+, UE4-only legacy -7, and unversioned cooked 0/0) returns
// `supported: false` with a reason and nothing past the versions is read.
// VERIFIED on real files (the owner's project, read-only): FileVersionUE5 1004, 1007, 1009 and 1013.
// UAssetAPI (MIT) spec-verified, pending real UE 5.5-5.7 fixtures: 1000-1003, 1005, 1006, 1008,
// 1010-1012, and 1014-1018 (1016 PACKAGE_SAVED_HASH, 1017 OS_SUB_OBJECT_SHADOW_SERIALIZATION and
// 1018 IMPORT_TYPE_HIERARCHIES occur after ThumbnailTableOffset and do not alter import/export strides).
const SUPPORTED_LEGACY = -8
const SUPPORTED_UE4 = { min: 504, max: 1000 }
// UE5 object versions (EUnrealEngineObjectUE5Version). 1000 = INITIAL_VERSION (5.0), 1018 = IMPORT_TYPE_HIERARCHIES (5.7).
export const SUPPORTED_UE5_MIN = 1000
export const SUPPORTED_UE5_MAX = 1018

// Per-version gates following UAssetAPI (MIT) ObjectVersion / ObjectVersionUE5 layout.
const UE4_ADDED_SEARCHABLE_NAMES = 510
const UE4_ADDED_PACKAGE_SUMMARY_LOCALIZATION_ID = 516
const UE4_NON_OUTER_PACKAGE_IMPORT = 520
const UE5_OPTIONAL_RESOURCES = 1003 // import bImportOptional; export bGeneratePublicHash
const UE5_REMOVE_OBJECT_EXPORT_PACKAGE_GUID = 1005
const UE5_TRACK_OBJECT_EXPORT_IS_INHERITED = 1006
const UE5_ADD_SOFTOBJECTPATH_LIST = 1008
const UE5_SCRIPT_SERIALIZATION_OFFSET = 1010 // export gains two int64 script serialization offsets
const UE5_METADATA_SERIALIZATION_OFFSET = 1014 // summary gains MetaDataOffset after ImportOffset
const UE5_VERSE_CELLS = 1015 // summary gains CellExport{Count,Offset} + CellImport{Count,Offset} before DependsOffset

/** Longer strings are read in full (bounded by the bytes) but truncated to this many characters. */
const MAX_FSTRING = 4096
const MAX_CLASS_NAME = 256
const MAX_CLASSES = 100
const MAX_TEXTURE_REFS = 200
const INT32_MIN = -2147483648

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

function sanitizeText(s: string, maxLen: number): string {
  const clean = s.replace(CONTROL_CHARS, '')
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean
}

export type UassetUnsupportedReason = 'unversioned' | 'legacy-ue4' | 'unknown-version'

export interface UassetSummaryUnsupported {
  supported: false
  unsupportedReason: UassetUnsupportedReason
  legacyVersion: number
  fileVersionUE4: number | null
  fileVersionUE5: number | null
}
export interface UassetSummarySupported {
  supported: true
  legacyVersion: number
  fileVersionUE4: number
  fileVersionUE5: number
  licenseeVersion: number
  totalHeaderSize: number
  packageName: string
  packageFlags: number
  names: number
  imports: number
  exports: number
  /** Class of the main asset ("StaticMesh", "Material", ...), or null when it could not be determined. */
  assetClass: string | null
  /** Object name of the main asset export (e.g. "SM_Crate"), or null when it could not be determined. */
  assetName: string | null
  /** Unique script class names found in the import table, sorted (max 100). */
  importClasses: string[]
  /** Unique package paths of imported textures, sorted (useful for materials and instances), max 200. */
  textureRefs: string[]
  /** Absolute byte offset of the embedded FThumbnailTable, or null when absent. */
  thumbnailTableOffset: number | null
}
export type UassetSummary = UassetSummaryUnsupported | UassetSummarySupported

class Reader {
  private readonly dv: DataView
  pos = 0
  constructor(readonly bytes: Uint8Array) {
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  fail(reason: string, at = this.pos): never {
    throw new EngineParseError('unreal', reason, at)
  }
  remaining(): number {
    return this.bytes.byteLength - this.pos
  }
  need(n: number): void {
    if (!Number.isInteger(n) || n < 0 || n > this.remaining()) this.fail('read past end of header')
  }
  seek(offset: number): void {
    if (!Number.isInteger(offset) || offset < 0 || offset > this.bytes.byteLength) this.fail('offset outside header region', offset)
    this.pos = offset
  }
  skip(n: number): void {
    this.need(n)
    this.pos += n
  }
  i32(): number {
    this.need(4)
    const v = this.dv.getInt32(this.pos, true)
    this.pos += 4
    return v
  }
  u32(): number {
    this.need(4)
    const v = this.dv.getUint32(this.pos, true)
    this.pos += 4
    return v
  }
  /** FString: int32 length (negative = UTF-16 code units), including the trailing NUL. */
  fstring(): string {
    const len = this.i32()
    if (len === 0) return ''
    if (len === INT32_MIN) this.fail('FString length out of range')
    if (len > 0) {
      this.need(len)
      let s = ''
      for (let i = 0; i < Math.min(len - 1, MAX_FSTRING); i++) s += String.fromCharCode(this.bytes[this.pos + i]!)
      this.pos += len
      return s
    }
    const units = -len
    this.need(units * 2)
    let s = ''
    for (let i = 0; i < Math.min(units - 1, MAX_FSTRING); i++) s += String.fromCharCode(this.dv.getUint16(this.pos + i * 2, true))
    this.pos += units * 2
    return s
  }
}

/**
 * FObjectExport layout for a supported UE5 version (little endian, UAssetAPI MIT reference):
 *   0 ClassIndex, 4 SuperIndex, 8 TemplateIndex, 12 OuterIndex, 16 ObjectName (FName: index + number),
 *   24 ObjectFlags, 28 SerialSize (i64), 36 SerialOffset (i64), 44..55 bForcedExport / bNotForClient /
 *   bNotForServer, [PackageGuid 16 when UE5 < 1005], [bIsInheritedInstance 4 when UE5 >= 1006],
 *   PackageFlags, bNotAlwaysLoadedForEditorGame, bIsAsset, [bGeneratePublicHash 4 when UE5 >= 1003],
 *   five preload-dependency ints (20), [two int64 script-serialization offsets (16) when UE5 >= 1010].
 * Checked against the owner's real project (4,640 .uasset files, read-only): matched UE5 1004 (108 B),
 * 1007 (96 B), 1009 (96 B) and 1013 (112 B). UE5 1014-1018 do not add fields to FObjectExport
 * (per UAssetAPI). `readUassetSummary` also cross-checks the table size against DependsOffset (or
 * CellExportOffset when Verse cells exist) and returns `assetClass: null` when they disagree.
 */
export function exportLayout(ue5: number): { stride: number; isAssetAt: number } {
  let at = 56
  if (ue5 < UE5_REMOVE_OBJECT_EXPORT_PACKAGE_GUID) at += 16
  if (ue5 >= UE5_TRACK_OBJECT_EXPORT_IS_INHERITED) at += 4
  const isAssetAt = at + 8 // after PackageFlags and bNotAlwaysLoadedForEditorGame
  let stride = at + 12
  if (ue5 >= UE5_OPTIONAL_RESOURCES) stride += 4
  if (ue5 >= UE5_SCRIPT_SERIALIZATION_OFFSET) stride += 16
  stride += 20
  return { stride, isAssetAt }
}

/** Bytes per FObjectExport for a supported UE5 version (see exportLayout). */
export function exportStride(ue5: number): number {
  return exportLayout(ue5).stride
}

function checkCount(r: Reader, count: number, limit: number, minEntry: number, what: string): void {
  if (!Number.isInteger(count) || count < 0 || count > limit) r.fail(`${what} count out of range`)
  if (count * minEntry > r.bytes.byteLength) r.fail(`${what} count larger than the header`)
}

export function readUassetSummary(input: Uint8Array): UassetSummary {
  const bytes = input.byteLength > LIMITS.unrealHeaderBytes ? input.subarray(0, LIMITS.unrealHeaderBytes) : input
  const r = new Reader(bytes)
  if (bytes.byteLength < 4) r.fail('file too short', 0)
  const magic = r.u32()
  if (magic === UASSET_MAGIC_SWAPPED) r.fail('byte-swapped package not supported', 0)
  if (magic !== UASSET_MAGIC) r.fail('bad magic', 0)

  const legacy = r.i32()
  if (legacy !== SUPPORTED_LEGACY) {
    // UE4-only or unknown legacy version: report what we can, never guess the rest of the layout.
    let ue4: number | null = null
    const isLegacyUe4 = legacy < 0 && legacy > -8
    if (isLegacyUe4 && r.remaining() >= (legacy !== -4 ? 8 : 4)) {
      if (legacy !== -4) r.i32() // LegacyUE3Version
      ue4 = r.i32()
    }
    return {
      supported: false,
      unsupportedReason: isLegacyUe4 ? 'legacy-ue4' : 'unknown-version',
      legacyVersion: legacy,
      fileVersionUE4: ue4,
      fileVersionUE5: null,
    }
  }
  r.i32() // LegacyUE3Version
  const ue4 = r.i32()
  const ue5 = r.i32()
  const licensee = r.i32()
  if (ue4 === 0 && ue5 === 0) {
    return { supported: false, unsupportedReason: 'unversioned', legacyVersion: legacy, fileVersionUE4: ue4, fileVersionUE5: ue5 }
  }
  if (ue4 < SUPPORTED_UE4.min || ue4 > SUPPORTED_UE4.max || ue5 < SUPPORTED_UE5_MIN || ue5 > SUPPORTED_UE5_MAX) {
    return { supported: false, unsupportedReason: 'unknown-version', legacyVersion: legacy, fileVersionUE4: ue4, fileVersionUE5: ue5 }
  }

  const customCount = r.i32()
  if (customCount < 0 || customCount > 4096 || customCount * 20 > r.remaining()) r.fail('bad custom version count')
  r.skip(customCount * 20) // FGuid (16) + int32

  const totalHeaderSize = r.i32()
  if (totalHeaderSize < 0) r.fail('negative total header size')
  const packageName = sanitizeText(r.fstring(), MAX_FSTRING)
  const packageFlags = r.u32()
  const filterEditorOnly = (packageFlags & PKG_FILTER_EDITOR_ONLY) !== 0

  const nameCount = r.i32()
  const nameOffset = r.i32()
  if (ue5 >= UE5_ADD_SOFTOBJECTPATH_LIST) r.skip(8) // soft object paths count, offset
  if (!filterEditorOnly && ue4 >= UE4_ADDED_PACKAGE_SUMMARY_LOCALIZATION_ID) r.fstring() // LocalizationId
  r.skip(8) // gatherable text data count, offset
  const exportCount = r.i32()
  const exportOffset = r.i32()
  const importCount = r.i32()
  const importOffset = r.i32()
  if (ue5 >= UE5_METADATA_SERIALIZATION_OFFSET) r.skip(4) // MetaDataOffset
  let cellExportCount = 0
  let cellExportOffset = 0
  if (ue5 >= UE5_VERSE_CELLS) {
    cellExportCount = r.i32()
    cellExportOffset = r.i32()
    r.skip(8) // CellImportCount, CellImportOffset
  }
  const dependsOffset = r.i32() // table right after the exports (or after Verse cells); used to cross-check export size
  // SoftPackageReferencesCount/Offset, optional SearchableNamesOffset (UE4 >= 510), and ThumbnailTableOffset
  // immediately follow DependsOffset and precede the volatile UE 5.4+ summary fields.
  r.skip(8) // SoftPackageReferencesCount, SoftPackageReferencesOffset
  if (ue4 >= UE4_ADDED_SEARCHABLE_NAMES) r.skip(4) // SearchableNamesOffset
  const rawThumbOffset = r.i32()
  const thumbnailTableOffset = rawThumbOffset > 0 ? rawThumbOffset : null

  // Tables must lie after the summary and inside the declared header.
  const summaryEnd = r.pos
  if (totalHeaderSize < summaryEnd) r.fail('total header size is smaller than the summary', summaryEnd)
  const seekTable = (offset: number, what: string) => {
    if (!Number.isInteger(offset) || offset < summaryEnd || offset > totalHeaderSize) r.fail(`${what} offset outside the header`, offset)
    r.seek(offset)
  }

  checkCount(r, nameCount, LIMITS.unrealNames, 6, 'name')
  checkCount(r, importCount, LIMITS.unrealImports, 28, 'import')
  checkCount(r, exportCount, LIMITS.unrealExports, 40, 'export')

  // Name map: FString + two uint16 hashes per entry.
  const names: string[] = []
  seekTable(nameOffset, 'name table')
  for (let i = 0; i < nameCount; i++) {
    names.push(r.fstring())
    r.skip(4)
  }
  const fnameAt = (idx: number, num: number): string => {
    if (!Number.isInteger(idx) || idx < 0 || idx >= names.length) return ''
    const base = names[idx]!
    if (!base) return ''
    return Number.isInteger(num) && num > 0 ? `${base}_${num - 1}` : base
  }

  // Imports: class package FName, class name FName, outer index, object name FName
  // (+ package name FName unless editor data is filtered, + optional flag from UE5 1003).
  interface Imp {
    className: string
    objectName: string
    outer: number
  }
  const imports: Imp[] = []
  seekTable(importOffset, 'import table')
  for (let i = 0; i < importCount; i++) {
    r.skip(8) // ClassPackage FName
    const className = fnameAt(r.i32(), r.i32())
    const outer = r.i32()
    const objectName = fnameAt(r.i32(), r.i32())
    if (!filterEditorOnly && ue4 >= UE4_NON_OUTER_PACKAGE_IMPORT) r.skip(8) // PackageName FName
    if (ue5 >= UE5_OPTIONAL_RESOURCES) r.skip(4) // bImportOptional
    imports.push({ className, objectName, outer })
  }

  const classSet = new Set<string>()
  const textureRefSet = new Set<string>()
  for (const imp of imports) {
    if (imp.className === 'Class' && imp.objectName !== '' && imp.objectName !== 'Package') {
      const clean = sanitizeText(imp.objectName, MAX_CLASS_NAME)
      if (clean) classSet.add(clean)
    }
    if (imp.className.startsWith('Texture') && imp.outer < 0 && imp.outer > INT32_MIN) {
      const pkg = imports[-imp.outer - 1]
      if (pkg && pkg.objectName !== '') {
        const clean = sanitizeText(pkg.objectName, MAX_FSTRING)
        if (clean) textureRefSet.add(clean)
      }
    }
  }
  const importClasses = [...classSet].sort().slice(0, MAX_CLASSES)
  const textureRefs = [...textureRefSet].sort().slice(0, MAX_TEXTURE_REFS)

  // Main asset class & name, from the export table only (never guessed from the imports): the export
  // flagged bIsAsset, else the first export whose outer is the package. A negative ClassIndex names
  // an import, a positive one names another export (e.g. "BP_X_C"). If the table does not fit in the
  // header, or the index does not resolve, the class stays null.
  let assetClass: string | null = null
  let assetName: string | null = null
  const { stride, isAssetAt } = exportLayout(ue5)
  if (exportCount > 0) {
    seekTable(exportOffset, 'export table')
    // When the depends table (or Verse cell export table) follows the exports, the distance to it must
    // equal exportCount * stride; if not, the version's export layout is not the one we know.
    const nextTable = ue5 >= UE5_VERSE_CELLS && cellExportCount > 0 && cellExportOffset > exportOffset ? cellExportOffset : dependsOffset
    const sizeAgrees = nextTable <= exportOffset || nextTable - exportOffset === exportCount * stride
    if (sizeAgrees && exportCount * stride <= totalHeaderSize - exportOffset && exportCount * stride <= r.remaining()) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset + exportOffset, exportCount * stride)
      let pick = -1
      for (let i = 0; i < exportCount; i++) {
        if (dv.getInt32(i * stride + isAssetAt, true) !== 0) {
          pick = i
          break
        }
        if (pick < 0 && dv.getInt32(i * stride + 12, true) === 0) pick = i // first package-level export; keep looking for bIsAsset
      }
      if (pick >= 0) {
        const rawObjName = fnameAt(dv.getInt32(pick * stride + 16, true), dv.getInt32(pick * stride + 20, true))
        assetName = sanitizeText(rawObjName, MAX_CLASS_NAME) || null
        const classIndex = dv.getInt32(pick * stride, true)
        if (classIndex < 0 && classIndex > INT32_MIN) {
          const rawClass = imports[-classIndex - 1]?.objectName ?? ''
          assetClass = sanitizeText(rawClass, MAX_CLASS_NAME) || null
        } else if (classIndex > 0 && classIndex <= exportCount) {
          const base = (classIndex - 1) * stride
          const rawClass = fnameAt(dv.getInt32(base + 16, true), dv.getInt32(base + 20, true))
          assetClass = sanitizeText(rawClass, MAX_CLASS_NAME) || null
        }
      }
    }
  }

  return {
    supported: true,
    legacyVersion: legacy,
    fileVersionUE4: ue4,
    fileVersionUE5: ue5,
    licenseeVersion: licensee,
    totalHeaderSize,
    packageName,
    packageFlags,
    names: nameCount,
    imports: importCount,
    exports: exportCount,
    assetClass,
    assetName,
    importClasses,
    textureRefs,
    thumbnailTableOffset,
  }
}

const EXACT_CLASS_TAGS: Readonly<Record<string, string>> = {
  StaticMesh: 'ue-static-mesh',
  SkeletalMesh: 'ue-skeletal-mesh',
  Material: 'ue-material',
  MaterialFunction: 'ue-material',
  MaterialFunctionInstance: 'ue-material',
  MaterialParameterCollection: 'ue-material',
  Blueprint: 'ue-blueprint',
  WidgetBlueprint: 'ue-blueprint',
  AnimBlueprint: 'ue-blueprint',
  LevelScriptBlueprint: 'ue-blueprint',
  BlueprintGeneratedClass: 'ue-blueprint',
  BlendSpace: 'ue-animation',
  BlendSpace1D: 'ue-animation',
  AimOffsetBlendSpace: 'ue-animation',
  AimOffsetBlendSpace1D: 'ue-animation',
  PoseAsset: 'ue-animation',
  ControlRigBlueprint: 'ue-animation',
  MetaSoundSource: 'ue-sound',
  World: 'ue-map',
  ObjectRedirector: 'ue-redirector',
}

/** Map an asset class name to its tag. */
export function unrealClassTag(cls: string | null): string {
  if (!cls) return 'ue-other'
  const exact = EXACT_CLASS_TAGS[cls]
  if (exact) return exact
  if (cls.startsWith('Texture')) return 'ue-texture'
  if (cls.startsWith('MaterialInstance')) return 'ue-material-instance'
  if (cls.startsWith('Niagara')) return 'ue-niagara'
  if (cls.startsWith('Anim')) return 'ue-animation'
  if (cls.startsWith('Sound')) return 'ue-sound'
  if (cls.endsWith('_C') && cls.length > 2) return 'ue-blueprint'
  return 'ue-other'
}
