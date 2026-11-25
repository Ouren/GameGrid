// Unreal 5 .uasset package-summary reader (runbook step 6, contract docs/contracts/step-6-engine.md section 4).
//
// Reads only the header region at the start of a .uasset: the package file summary, the name map, the
// import table and, as far as needed, the first export. Property bodies (.uexp) are never read. The
// input is untrusted: every offset, count and FString length is checked against the bytes, no loop
// is longer than the bytes allow, and bad input throws EngineParseError and nothing else.
//
// Layout reference: the public FPackageFileSummary / FObjectImport / FObjectExport serialization as
// documented by UAssetAPI (https://github.com/atenfyr/UAssetAPI, MIT license). No code is copied.
// UNVERIFIED: the layout below was written from documentation and memory, not checked against real UE 5
// files (decision A9). Fixtures in tests are built byte by byte from this same description, so they
// prove self-consistency and safety, not agreement with Unreal. Every version-dependent field is
// confined to the constants below; versions outside the supported ranges return `supported: false`.

import { EngineParseError } from '../errors'
import { LIMITS } from '../limits'

export const UASSET_MAGIC = 0x9e2a83c1
const PKG_FILTER_EDITOR_ONLY = 0x80000000

// Supported versions are deliberately narrow (lead's decision, A9): only legacy file version -8 and
// FileVersionUE5 1000..1013. Everything else, including 1014 and above, returns `supported: false` and
// nothing past the versions is read. Widen only after verification on real files.
// VERIFIED on real files (the owner's project, read-only): FileVersionUE5 1004, 1007, 1009 and 1013.
// UNVERIFIED (UAssetAPI's layout as remembered only): 1000-1003, 1005, 1006, 1008 and 1010-1012.
const SUPPORTED_LEGACY = -8
const SUPPORTED_UE4 = { min: 504, max: 1000 }
// UE5 object versions (EUnrealEngineObjectUE5Version). 1000 = INITIAL_VERSION (5.0).
const SUPPORTED_UE5 = { min: 1000, max: 1013 }
// Per-version gates. Only partly verified (see above); they follow the UAssetAPI field order as remembered.
const UE4_ADDED_PACKAGE_SUMMARY_LOCALIZATION_ID = 516
const UE4_NON_OUTER_PACKAGE_IMPORT = 520
const UE5_OPTIONAL_RESOURCES = 1003 // import bImportOptional; export bGeneratePublicHash (gate unverified: 1003 vs later)
const UE5_REMOVE_OBJECT_EXPORT_PACKAGE_GUID = 1005
const UE5_TRACK_OBJECT_EXPORT_IS_INHERITED = 1006
const UE5_ADD_SOFTOBJECTPATH_LIST = 1008
const UE5_SCRIPT_SERIALIZATION_OFFSET = 1010 // export gains two int64 offsets; start version unverified

/** Longer strings are read in full (bounded by the bytes) but truncated to this many characters. */
const MAX_FSTRING = 4096
const MAX_CLASSES = 100
const MAX_TEXTURE_REFS = 200

export interface UassetSummaryUnsupported {
  supported: false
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
  /** Unique script class names found in the import table (max 100). */
  importClasses: string[]
  /** Package paths of imported textures (useful for materials and instances), max 200. */
  textureRefs: string[]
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
    if (len === -2147483648) this.fail('FString length out of range')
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
 * FObjectExport layout for a supported UE5 version (little endian):
 *   0 ClassIndex, 4 SuperIndex, 8 TemplateIndex, 12 OuterIndex, 16 ObjectName (FName: index + number),
 *   24 ObjectFlags, 28 SerialSize (i64), 36 SerialOffset (i64), 44..55 bForcedExport / bNotForClient /
 *   bNotForServer, [PackageGuid 16 when UE5 < 1005], [bIsInheritedInstance 4 when UE5 >= 1006],
 *   PackageFlags, bNotAlwaysLoadedForEditorGame, bIsAsset, [bGeneratePublicHash when UE5 >= 1003],
 *   [two more int64 script-serialization offsets (16 bytes) when UE5 >= 1010, placed after bIsAsset],
 *   then five preload-dependency ints (20).
 * Checked against the owner's real project (4,640 .uasset files, read-only, only the distance from the
 * export table to the depends table was compared): the size above matched for UE5 1004 (108 bytes),
 * 1007 (96) and 1009 (96), and at 1013 the real size is 112 (96 + 16). NOT verified: the exact version
 * where the extra 16 bytes start (1010 is taken from UAssetAPI as remembered; real files exist only at
 * 1004, 1007, 1009 and 1013) and the versions 1000-1003, 1005, 1006, 1008, 1010-1012 themselves.
 * `readUassetSummary` therefore also cross-checks the size against the depends table and gives
 * `assetClass: null` when they disagree.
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
  if (r.u32() !== UASSET_MAGIC) r.fail('bad magic', 0)

  const legacy = r.i32()
  if (legacy !== SUPPORTED_LEGACY) {
    // UE4-only or unknown legacy version: report what we can, never guess the rest of the layout.
    let ue4: number | null = null
    if (legacy < 0 && legacy > -8 && r.remaining() >= 8) {
      if (legacy !== -4) r.i32() // LegacyUE3Version
      ue4 = r.i32()
    }
    return { supported: false, legacyVersion: legacy, fileVersionUE4: ue4, fileVersionUE5: null }
  }
  r.i32() // LegacyUE3Version
  const ue4 = r.i32()
  const ue5 = r.i32()
  const licensee = r.i32()
  if (ue4 < SUPPORTED_UE4.min || ue4 > SUPPORTED_UE4.max || ue5 < SUPPORTED_UE5.min || ue5 > SUPPORTED_UE5.max) {
    return { supported: false, legacyVersion: legacy, fileVersionUE4: ue4, fileVersionUE5: ue5 }
  }

  const customCount = r.i32()
  if (customCount < 0 || customCount > 4096 || customCount * 20 > r.remaining()) r.fail('bad custom version count')
  r.skip(customCount * 20) // FGuid (16) + int32

  const totalHeaderSize = r.i32()
  if (totalHeaderSize < 0) r.fail('negative total header size')
  const packageName = r.fstring()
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
  const dependsOffset = r.i32() // table right after the exports; only used to cross-check the export size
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
  const nameAt = (idx: number): string => (Number.isInteger(idx) && idx >= 0 && idx < names.length ? names[idx]! : '')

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
    r.skip(8)
    const className = nameAt(r.i32())
    r.skip(4)
    const outer = r.i32()
    const objectName = nameAt(r.i32())
    r.skip(4)
    if (!filterEditorOnly && ue4 >= UE4_NON_OUTER_PACKAGE_IMPORT) r.skip(8) // PackageName FName
    if (ue5 >= UE5_OPTIONAL_RESOURCES) r.skip(4)
    imports.push({ className, objectName, outer })
  }

  const classCounts = new Map<string, number>()
  const textureRefs: string[] = []
  for (const imp of imports) {
    if (imp.className === 'Class' && imp.objectName !== '' && imp.objectName !== 'Package') {
      classCounts.set(imp.objectName, (classCounts.get(imp.objectName) ?? 0) + 1)
    }
    if (imp.className.startsWith('Texture') && textureRefs.length < MAX_TEXTURE_REFS) {
      const pkg = imp.outer < 0 ? imports[-imp.outer - 1] : undefined
      if (pkg && pkg.objectName !== '') textureRefs.push(pkg.objectName)
    }
  }
  const importClasses = [...classCounts.keys()].slice(0, MAX_CLASSES)

  // Main asset class, from the export table only (never guessed from the imports): the export flagged
  // bIsAsset, else the first export whose outer is the package. A negative ClassIndex names an import,
  // a positive one names another export (e.g. "BP_X_C"). If the table does not fit in the header, or
  // the index does not resolve, the class stays null.
  let assetClass: string | null = null
  const { stride, isAssetAt } = exportLayout(ue5)
  if (exportCount > 0) {
    seekTable(exportOffset, 'export table')
    // When the depends table follows the exports, the distance to it must equal exportCount * stride;
    // if not, the version's export layout is not the one we know, so do not read the table.
    const sizeAgrees = dependsOffset <= exportOffset || dependsOffset - exportOffset === exportCount * stride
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
        const classIndex = dv.getInt32(pick * stride, true)
        if (classIndex < 0) {
          assetClass = imports[-classIndex - 1]?.objectName || null
        } else if (classIndex > 0 && classIndex <= exportCount) {
          assetClass = nameAt(dv.getInt32((classIndex - 1) * stride + 16, true)) || null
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
    importClasses,
    textureRefs,
  }
}

/** Map an asset class name to its tag. */
export function unrealClassTag(cls: string | null): string {
  if (!cls) return 'ue-other'
  if (cls === 'StaticMesh') return 'ue-static-mesh'
  if (cls === 'SkeletalMesh') return 'ue-skeletal-mesh'
  if (cls.startsWith('Texture')) return 'ue-texture'
  if (cls === 'Material') return 'ue-material'
  if (cls.startsWith('MaterialInstance')) return 'ue-material-instance'
  if (cls === 'Blueprint' || cls === 'WidgetBlueprint' || cls === 'AnimBlueprint') return 'ue-blueprint'
  if (cls.startsWith('Niagara')) return 'ue-niagara'
  if (cls.startsWith('Anim')) return 'ue-animation'
  if (cls.startsWith('Sound')) return 'ue-sound'
  return 'ue-other'
}
