# Unreal Engine 5 asset formats: reviewer's reference

> **Status (2026-12-07): built in 1.0–1.3 (`unreal` v4, `unreal-project` v1, UE 5.0–5.7).** See §9 (as-built notes) at the bottom of this page and [../architecture/engine.md](../architecture/engine.md), [../architecture/analysis.md](../architecture/analysis.md), [../architecture/engine-files.md](../architecture/engine-files.md), and [../architecture/preview.md](../architecture/preview.md). Sections 1–8 preserve the original pre-1.0 reference notes.

Owner: the Unreal specialist session (advises and reviews). The Materials session writes `src/engine/unreal/*.ts`.
Contract: `docs/contracts/step-6-engine.md` §4. Scope: `docs/areas/engine-file-types.md`.

## How to read this document

Written from memory of the public sources, with no engine install, no real `.uasset` and no web access in the writing session. **Every layout detail is tagged.** `[V]` means I'm confident and it matches UAssetAPI's and Epic's public headers as I remember them. `[U]` means **unverified**: check it before code depends on it.

Sources, in the order to trust them:
1. **UAssetAPI** (MIT), `UAssetAPI/UnrealTypes/`, `UAssetAPI/UAsset.cs` and `UAssetAPI/ExportTypes/`. This is the layout oracle. Porting logic needs an attribution comment naming UAssetAPI and the MIT license.
2. **Epic's public engine headers** (`Engine/Source/Runtime/CoreUObject/Public/UObject/ObjectVersion.h`, `PackageFileSummary.h`). These are readable on GitHub only to people linked to an Epic account, and they fall under the Unreal EULA. Use them to check version enums, but don't copy code from them.
3. Epic's public docs (dev.epicgames.com): asset registry, cooking, Python scripting and commandlets. They don't document the package layout.
4. **Never FModel** (GPL). Don't read it and don't port from it. CUE4Parse (Apache-2.0) is allowed as a cross-check, and its Oodle handling must never be bundled.

Until the owner supplies real files (open question A9), nothing here has been checked against a real `.uasset`. The reviewer's first job after A9 is to run UAssetAPI over each fixture.

---

## 1. Content layout

```
MyGame/
  MyGame.uproject          JSON: EngineAssociation ("5.3" or a GUID), Modules, Plugins  [V]
  Content/                 the only place GameGrid indexes engine assets
    Characters/Hero.uasset
    Maps/Level1.umap
  Config/ *.ini            text, not indexed
  Source/                  C++ code: never parsed (hard rule)
  Plugins/<P>/Content/     plugin content, indexable; Plugins/<P>/Source is code
  Intermediate/ Saved/ DerivedDataCache/ Binaries/   ignore (below)
```

File types under `Content/`:

| Ext | What | GameGrid v1 |
|---|---|---|
| `.uasset` | A package holding one primary asset plus sub-objects. | Header reader only. |
| `.umap` | A package holding a level or world. Same container format as `.uasset`. | File-index metadata only, no analyzer (contract §4). |
| `.uexp` | **Cooked only.** Export (object) data split off the header file. Not self-describing. | Never parsed. Track as a sibling File. |
| `.ubulk` | Cooked bulk data (texture mips, audio). Raw bytes. | Never parsed. |
| `.uptnl` | Optional bulk data. [U] | Never parsed. |
| `.upayload` etc. | Virtualized payloads (UE5 virtualization). [U] | Never parsed. |

- **Uncooked** (editor project, what a normal user has): a single `.uasset` holds the header **and** the export data back to back. `TotalHeaderSize` marks where the header ends, and export data follows in the same file. There is no `.uexp`. [V]
- **Cooked, loose** (`Saved/Cooked/...` or a "Cook Everything" output): `X.uasset` holds only the header, `X.uexp` holds the exports and `X.ubulk` holds bulk data. Cooked packages usually have `PKG_FilterEditorOnly` set. [V]
- **Cooked, packaged** (shipping builds): `.pak`, or IoStore `.utoc`/`.ucas`. IoStore packages use a different "Zen" package header with no `0x9E2A83C1` magic. Out of v1: **do not index `.pak`, `.utoc` or `.ucas`**.
- **Unversioned cooked assets**: the summary can carry `FileVersionUE4 == 0` and `FileVersionUE5 == 0`, with `PKG_UnversionedProperties` set. The header still parses, but the engine version is unknowable from the file. Report it as "unversioned"; don't call it corrupt. [V]
- **Redirectors**: small `.uasset` files whose main export class is `ObjectRedirector`. Class them as `ue-other`.

### Folders GameGrid should ignore (scanner denylist)

| Folder | Why |
|---|---|
| `Intermediate/` | Build and shader intermediates, regenerable. |
| `Saved/` | Logs, autosaves, crash dumps and `Saved/Cooked`. Cooked copies would duplicate every asset. Note: `Saved/Autosaves` can hold stale `.uasset` copies. |
| `DerivedDataCache/` | Derived data cache, regenerable. |
| `Binaries/` | Compiled DLLs, executables and `.pdb` files. Also under each `Plugins/<P>/`. |
| `.vs/`, `.idea/`, `.git/`, `Build/` (partly) | Tooling. `Build/` holds platform files, but treat it as non-asset. |

Match by directory name at any depth below the project root, but only when a sibling `.uproject` exists. A user folder named `Saved` outside a UE project must not be skipped. Also never descend into `Source/`, `Shaders/` or `Config/` for engine parsing; their code and config files are text and fall under the never-parse rule. `.usf`/`.ush` are already on the code denylist. Suggest to the lead: read `.uproject` as JSON metadata (`EngineAssociation` is the best engine-version hint when a `.uasset` is unversioned). It isn't in the contract today.

---

## 2. Package file summary (`FPackageFileSummary`)

All integers are little-endian. `int32` is signed. Strings are `FString`. Offsets are absolute from the file start. Reading goes strictly in this order; **fields after the one you need can be skipped**. A header reader only needs everything up to `ImportOffset`.

### 2.1 FString and FName

- **FString**: `int32 len`. `len > 0`: `len` bytes of ASCII or Latin-1 including a trailing `\0`. `len < 0`: `-len` UTF-16LE code units including a trailing `\0`. `len == 0`: empty string. [V]
  - `-INT_MIN` overflows, so reject `len == -2147483648`.
  - Cap `|len|` (suggest 1024 for package and folder names, 64 KiB for others) **and** check `|len| * unit <= remaining bytes`.
  - Don't require the terminator to be `\0`. Engine writers always include it, but UAssetAPI tolerates a missing one. [U]
- **FName on disk (in import and export tables)**: `int32 nameIndex`, `int32 number`. The string is `names[nameIndex]`, plus `_<number-1>` when `number > 0`. [V] Bounds-check `nameIndex` against the name count. An out-of-range index is a parse error, not a crash.
- **FPackageIndex**: `int32`. `0` is null. `> 0` is export `idx - 1`. `< 0` is import `-idx - 1`. [V] Handle `idx == INT_MIN` explicitly.

### 2.2 Summary fields, in order

| # | Field | Type | Notes |
|---|---|---|---|
| 1 | `Tag` | `uint32` | `0x9E2A83C1`. [V] A swapped value `0xC1832A9E` is a byte-swapped (big-endian) package: reject with a clear reason. |
| 2 | `LegacyFileVersion` | `int32` | Negative. `-7` is typical for 4.x. UE5 writes `-8`. [V for -7 and -8] If it is **positive**, the file is an ancient UE3-style package: reject as unsupported. [V] |
| 3 | `LegacyUE3Version` | `int32` | Present **only if** `LegacyFileVersion != -4`. [V] |
| 4 | `FileVersionUE4` | `int32` | UE4 object version. `522` is the last UE4 value (4.27). UE5 files normally still write `522`. [V] |
| 5 | `FileVersionUE5` | `int32` | Present **only if** `LegacyFileVersion <= -8`. UE5 object version, starts at `1000`. [V] |
| 6 | `FileVersionLicenseeUE` | `int32` | Licensee (game studio) version, usually `0`. [V] |
| 7 | `CustomVersions` | `int32 count`, then `count` entries | Present if `LegacyFileVersion <= -2`. For `<= -3`, each entry is `GUID` (16 B) + `int32 version`. [V] The `-2` format used friendly-name strings: reject as unsupported. [U] Cap the count, check `count * 20 <= remaining`, and skip the entries. v1 doesn't need their values. |
| 8 | `TotalHeaderSize` | `int32` | Byte size of the header (file offset of the first export data in uncooked files). Must be `>= current position` and `<= file size`. [V] |
| 9 | `PackageName` (a.k.a. `FolderName`) | `FString` | E.g. `/Game/Characters/Hero`, or `"None"`. [V] Treat it as untrusted text. Never use it as a path. |
| 10 | `PackageFlags` | `uint32` | See §2.4. |
| 11 | `NameCount`, `NameOffset` | `int32`, `int32` | [V] |
| 12 | `SoftObjectPathsCount`, `SoftObjectPathsOffset` | `int32`, `int32` | Present if `FileVersionUE5 >= 1008` (ADD_SOFTOBJECTPATH_LIST). [V for the name, U for the exact number] |
| 13 | `LocalizationId` | `FString` | Present if `!(PackageFlags & FilterEditorOnly)` and `FileVersionUE4 >= 516`. [V] Uncooked assets have it, cooked ones usually don't. |
| 14 | `GatherableTextDataCount`, `GatherableTextDataOffset` | `int32`, `int32` | Present if `FileVersionUE4 >= 459`. [V] |
| 15 | `ExportCount`, `ExportOffset` | `int32`, `int32` | [V] |
| 16 | `ImportCount`, `ImportOffset` | `int32`, `int32` | [V] |
| 17+ | `DependsOffset`, `SoftPackageReferences{Count,Offset}`, `SearchableNamesOffset`, `ThumbnailTableOffset`, `Guid`, `PersistentGuid`, `Generations[]`, `SavedByEngineVersion`, `CompatibleWithEngineVersion`, `CompressionFlags`, `CompressedChunks`, `PackageSource`, `AdditionalPackagesToCook`, `AssetRegistryDataOffset`, `BulkDataStartOffset`, `WorldTileInfoDataOffset`, `ChunkIDs`, `PreloadDependency{Count,Offset}`, `NamesReferencedFromExportDataCount`, `PayloadTocOffset`, `DataResourceOffset`, ... | | **Not needed in v1.** The order and conditions are `[U]` and have shifted in 5.4+ (e.g. the package saved-hash and metadata offsets). Don't parse past `ImportOffset`. If a later field is wanted (`SavedByEngineVersion` would give "5.3.2" for the `ue:version` tag), verify against UAssetAPI for each supported version first. |

Design consequence for the reader: **all required fields (rows 1 to 16) come before any field whose layout moved in recent engines**. The reader should stop there and use the offsets. It should not walk the rest of the summary. A reader that walks the whole summary breaks on every new 5.x release. It should also refuse to guess at an unknown `FileVersionUE5`: contract §4 already says to return `supported: false`.

### 2.3 Versions v1 should support

| Engine | `FileVersionUE4` | `FileVersionUE5` | Status |
|---|---|---|---|
| 4.27 | 522 | none (`LegacyFileVersion -7`) | Out of scope for v1 (UE5 only). A safe "unsupported" result. |
| 5.0 | 522 | 1004 [U] | Support if fixtures can be made. |
| 5.1, 5.2 | 522 | 1008 [U] | Same layout as each other as far as the header needs. |
| 5.3 | 522 | 1009 [U] | Support. |
| 5.4 | 522 | 1012 [U] | Support. This is where property tag format changed, but that is in the export data, which v1 never reads. |
| 5.5+ | 522 | 1013+ [U] | Unknown until tested: return `supported: false` for any `FileVersionUE5` above the highest tested value. |

UE5 object-version enum names, from memory (numbers `[U]`): 1000 INITIAL_VERSION, 1001 NAMES_REFERENCED_FROM_EXPORT_DATA, 1002 PAYLOAD_TOC, 1003 OPTIONAL_RESOURCES, 1004 LARGE_WORLD_COORDINATES, 1005 REMOVE_OBJECT_EXPORT_PACKAGE_GUID, 1006 TRACK_OBJECT_EXPORT_IS_INHERITED, 1007 FSOFTOBJECTPATH_REMOVE_ASSET_PATH_FNAMES, 1008 ADD_SOFTOBJECTPATH_LIST, 1009 DATA_RESOURCES, 1010 SCRIPT_SERIALIZATION_OFFSET, 1011 PROPERTY_TAG_EXTENSION_AND_OVERRIDABLE_SERIALIZATION, 1012 PROPERTY_TAG_COMPLETE_TYPE_NAME, then later ones for asset registry build dependencies, metadata serialization offset, VerseCells, package saved hash, and so on. **The mapping from engine minor to version number is the least certain thing here.** Pin it with real fixtures. Support policy should be a numeric range, `FileVersionUE5` in `[1000, MAX_TESTED]`, not a list of minors. Surface the engine minor only via `SavedByEngineVersion` or the `.uproject`.

What the header reader's layout depends on, concretely:
- row 12 exists from `1008`.
- row 13 exists unless the package is filter-editor-only.
- **import entry size** (§2.6) changes at `1003`, and at UE4 `520` for the optional package name.
- **export entry size** (§2.7) changes at UE4 `326`, UE4 `508`, and UE5 `1005`, `1006`, `1010`.

### 2.4 PackageFlags (the ones the reader should name)

Verify the bit values against UAssetAPI `EPackageFlags` before use. [U] for all values:
- `PKG_FilterEditorOnly = 0x80000000`: cooked or "editor data stripped".
- `PKG_UnversionedProperties = 0x00002000`: the export bodies use unversioned properties. Needs a `.usmap` to parse the bodies. The header is unaffected.
- `PKG_ContainsMap = 0x00020000`: `.umap`.
- `PKG_Cooked`: [U] may exist as a flag in recent versions. Don't depend on it. Use `FilterEditorOnly` as the cooked hint, and report the raw flags as a number.

### 2.5 Name map

At `NameOffset`, `NameCount` entries. Each entry is an `FString`, then `uint16 NonCasePreservingHash` and `uint16 CasePreservingHash` (4 bytes) for any package with `FileVersionUE4 >= 504`. [V] Older versions have only the string. A UE5 reader can assume the hashes are present. Rules:
- The table lies inside `[0, TotalHeaderSize]` and **after** the summary. [V]
- Entries are variable length: walk them sequentially, bounds-checking each FString against `TotalHeaderSize` (and the buffer).
- Names are not unique-checked, and duplicates are legal. Empty strings are legal.

### 2.6 Import table (at `ImportOffset`, `ImportCount` entries) [fields V, sizes U]

Per entry (FObjectImport), in order:
1. `ClassPackage` FName (8 B): e.g. `/Script/Engine`.
2. `ClassName` FName (8 B): e.g. `StaticMesh`.
3. `OuterIndex` int32 (FPackageIndex).
4. `ObjectName` FName (8 B).
5. `PackageName` FName (8 B): present if `FileVersionUE4 >= 520` **and** the package is not filter-editor-only. [U]
6. `bImportOptional` int32 bool (4 B): present if `FileVersionUE5 >= 1003`. [U]

So the entry is 28, 36 or 40 bytes depending on version and flags. **Do not hard-code the stride:** compute it from the version, and check `ImportCount * stride <= remaining`. A wrong stride shows up as garbage names, never a crash, so only golden tests against real files catch it.

An import describes an object that this package refers to in another package. A class object itself appears as an import with `ClassName == "Class"` and `ObjectName == "StaticMesh"` (package `/Script/Engine`).

### 2.7 Export table (at `ExportOffset`, `ExportCount` entries) [order V, sizes U]

FObjectExport, in order:
1. `ClassIndex` FPackageIndex (4 B).
2. `SuperIndex` (4 B).
3. `TemplateIndex` (4 B) if `FileVersionUE4 >= 508`.
4. `OuterIndex` (4 B). `0` means the top-level object in the package.
5. `ObjectName` FName (8 B).
6. `ObjectFlags` uint32.
7. `SerialSize` and `SerialOffset`: `int64` each if `FileVersionUE4 >= 326`, else `int32`. [V]
8. `bForcedExport`, `bNotForClient`, `bNotForServer`: 3 x int32 bool (12 B).
9. `PackageGuid` (16 B): removed at UE5 `>= 1005`. [U]
10. `PackageFlags` uint32 (4 B).
11. `bNotAlwaysLoadedForEditorGame` int32 bool.
12. `bIsAsset` int32 bool: marks the primary asset export. [V for the concept]
13. `bGeneratePublicHash` int32 bool: UE5 `>= 1010`. [U]
14. Preload dependency indices (5 x int32): `FirstExportDependency`, `SerializationBeforeSerializationDependencies`, `CreateBeforeSerializationDependencies`, `SerializationBeforeCreateDependencies`, `CreateBeforeCreateDependencies`. [V]

Stride varies by version. `SerialOffset` and `SerialSize` index into the file (uncooked) or the combined header+`.uexp` (cooked: `SerialOffset - TotalHeaderSize` addresses `.uexp`). [U for the cooked arithmetic] **v1 reads no export bodies**, so these two fields only need sanity checks. Never use them to seek.

Because the stride is brittle, a minimal-risk reader computes only what it needs per export: `ClassIndex`, `OuterIndex`, `ObjectName`, and `bIsAsset` (when present), reading each entry at `ExportOffset + i * stride` with a version-derived stride. Verify the stride against UAssetAPI for each newly supported version before widening support.

---

## 3. Finding the main asset class

Algorithm (matches contract §4, with the `bIsAsset` improvement):

1. If any export has `bIsAsset == true` (version permitting), the main export is the first such one. Otherwise, take the first export with `OuterIndex == 0` that isn't a known helper. Last resort: the first export.
2. `ClassIndex` of the main export:
   - **negative** (import): `imports[-idx-1].ObjectName` is the class name (e.g. `StaticMesh`). Record its package too: the class import's `OuterIndex` points at a package import whose `ObjectName` is e.g. `/Script/Engine`.
   - **positive** (export): the class is defined in this same package. This is typical for Blueprint generated classes (`BP_Hero_C`). Use `exports[idx-1].ObjectName`.
   - **zero**: the export is a class itself or unusual. Class `ue-other`.
3. Fallback when exports are unusable (contract text): the most common non-`Package` import *class* name.

Mapping to contract tags. All matches are exact on the name; don't use `includes`:

| Class name (package) | Tag |
|---|---|
| `StaticMesh` (`/Script/Engine`) | `ue-static-mesh` |
| `SkeletalMesh` | `ue-skeletal-mesh` |
| `Texture2D`, `TextureCube`, `VolumeTexture`, `TextureRenderTarget2D`, `Texture2DArray` | `ue-texture` |
| `Material`, `MaterialFunction`, `MaterialParameterCollection` | `ue-material` |
| `MaterialInstanceConstant` | `ue-material-instance` |
| `Blueprint`, `WidgetBlueprint`, `AnimBlueprint`, `LevelScriptBlueprint` | `ue-blueprint` |
| `NiagaraSystem`, `NiagaraEmitter` (`/Script/Niagara`) | `ue-niagara` |
| `AnimSequence`, `AnimMontage`, `BlendSpace`, `AnimComposite` | `ue-animation` |
| `SoundWave`, `SoundCue`, `MetaSoundSource` | `ue-sound` |
| everything else (`DataTable`, `CurveFloat`, `World`, `ObjectRedirector`, `PhysicsAsset`, `Skeleton`, ...) | `ue-other` |

- **Blueprints** carry two exports of note: the `Blueprint` object itself (the asset, `bIsAsset`) and a `BlueprintGeneratedClass` named `<Name>_C`. A cooked Blueprint may only have the `_C` class. When the main class is an export whose name ends in `_C`, or the class is `BlueprintGeneratedClass`, tag `ue-blueprint`. [V for the pattern, U for every edge]
- **Blueprint-derived data assets and instances** have class `BP_Foo_C` and appear in `.uasset` too. Tag `ue-other` unless the super class chain says otherwise; v1 doesn't follow it.
- **`.umap`**: contract says no analyzer. If one is added later, the main class is `World`, with `Level`, `Model` and many actor exports. Counts only.
- Class names are untrusted strings: cap length (256) and strip control characters before putting them in metadata or tags.
- `importClasses` (max 100 unique) should be the import *class* names, sorted for determinism.

---

## 4. Edge cases for synthetic fixtures and fuzz

Fixture builder (`tests/helpers/fixturesEngine.ts`) cases. Each is a byte-built header with summary + name map + import table + export table:

1. **Happy paths** for `StaticMesh`, `Texture2D`, `Material`, `Blueprint` (contract), each with the main class reached through an import and exactly one export with `bIsAsset` set.
2. **Class by export**: Blueprint where `ClassIndex` is a positive export index (`BP_X_C`).
3. **No `bIsAsset`**: only the `OuterIndex == 0` fallback path.
4. **Import-class fallback**: zero exports, imports only.
5. **Version matrix**: `FileVersionUE5` = 1004, 1008, 1009, 1012 (supported); 1013+, 999 and 0 (unsupported). UE4-only `LegacyFileVersion -7` with no UE5 field. An unversioned cooked header (`UE4 == UE5 == 0`).
6. **UTF-16 strings**: a name with `len < 0` and a non-ASCII character in `PackageName` and in the name map.
7. **FilterEditorOnly set** (no `LocalizationId`, no `PackageName` per import) and **unset**. Same bytes with the flag flipped must change the stride; this catches a wrong conditional.
8. **FName `number > 0`**: `Foo_3` suffix handling.
9. **Custom versions**: zero, one and many entries.
10. **`TotalHeaderSize` equals the file size** (no export body), and **much smaller than the file** (typical).
11. **Empty package**: zero names, zero imports, zero exports. Valid, `ue-other`, no crash.
12. **`.umap` header** with `PKG_ContainsMap`: the analyzer isn't run, but the reader must still accept it if called directly.

Fuzz cases (at least the contract's 200 per run; seed and log the seed):
- Truncation at **every** offset of a small fixture (headers are small enough to afford it), not just random ones.
- Magic: wrong value, byte-swapped, zero-length file, 1 to 3 byte files.
- `LegacyFileVersion`: positive, `-1`, `-2`, `-3`, `-4`, `-9`, `INT_MIN`, `INT_MAX`.
- Counts: `NameCount`, `ImportCount`, `ExportCount` and the custom-version count = `INT_MAX`, `-1`, `INT_MIN`, and exactly `LIMITS` +/- 1. The test must show **no allocation before the check** (tiny buffer, huge count).
- Offsets: before the end of the summary, past EOF, inside the name map itself, equal to `TotalHeaderSize`, negative, overlapping each other.
- `TotalHeaderSize`: 0, negative, > file size, > `LIMITS.unrealHeaderBytes`.
- FString: `len = INT_MIN`, `len = -1` (a lone terminator), `len` larger than remaining, an odd UTF-16 tail, lone surrogates, missing terminator, embedded `\0`.
- FName: `nameIndex` out of range, negative, equal to count; `number = INT_MAX`.
- FPackageIndex: `INT_MIN`, `INT_MAX`, and an export whose `OuterIndex` points at itself or forms a cycle. The reader must not follow outer chains without a visited-set or step cap. The v1 reader shouldn't follow them at all.
- Name map with 200,000 empty strings (the limit): must finish well inside 2 s.
- `CompressionFlags != 0` if the reader ever sees it: reject, don't decompress.
- Bit flips inside a valid header (the contract's "random byte flips").
- Property: the result is `{ supported: false }`, a summary, or `EngineParseError('unreal', ...)`. **Never** a `RangeError` or `TypeError` from `DataView` reads past the end.

---

## 5. Mistakes to watch for when reviewing the reader

1. **Hard-coded strides** for import or export entries. They must derive from the version and flags (§2.6, §2.7).
2. **Reading the whole summary sequentially** and breaking on the first unknown newer field. Stop at `ImportOffset`.
3. Treating `FileVersionUE5` as always present. It's present only when `LegacyFileVersion <= -8`. Reading it anyway shifts every later field.
4. Forgetting `LegacyUE3Version` is conditional on `!= -4`.
5. Using JS `Number` for 64-bit values (`SerialSize`, `SerialOffset`, `PayloadTocOffset`) without a range check. Use `BigInt`, or reject values above `2^53` and above the file size.
6. `DataView.getInt32` past the end throws `RangeError`. Use a bounds-checked cursor that throws `EngineParseError` with the offset. A blanket `try/catch` that turns any error into `EngineParseError` hides real bugs: prefer the checked cursor, and keep the catch only as a last guard.
7. Allocating `new Array(count)` or `Array.from({length: count})` **before** checking `count * minEntrySize <= remaining`.
8. **Trusted offsets**: `NameOffset`/`ImportOffset`/`ExportOffset` must lie inside `[summaryEnd, TotalHeaderSize]` and inside the buffer.
9. FString decoding: not handling negative lengths, double-counting the terminator, reading Latin-1 as UTF-8, or letting `TextDecoder` throw on bad input (use `fatal: false`).
10. `-idx - 1` on `INT_MIN`, and off-by-one in FPackageIndex (`idx - 1` for exports, `-idx - 1` for imports).
11. Matching class names with `includes`/`startsWith`: `MaterialInstanceConstant` contains `Material`. Use an exact-match table.
12. Choosing the main class from the **first import**. Imports are usually dominated by `Package`, `Class`, `Texture` and `Material` references to other assets. Use exports first.
13. Trusting `ObjectName`/`PackageName` as a path, or logging them unsanitized.
14. Treating a cooked `.uasset` with no export data after the header, or a missing `.uexp`, as corrupt. Both are normal.
15. **Reading the whole file** instead of the header range (contract: cap at `LIMITS.unrealHeaderBytes`, 8 MiB). A multi-GB `.uasset` must never be loaded into memory. Review the `access.openRead` range call. A header can legitimately exceed 8 MiB in huge packages (large levels); return a typed "header too large" error, with the file still tracked.
16. Endianness: PC packages are little-endian. Only reject a byte-swapped magic.
17. Treating `supported: false` as an error. The contract says the analyzer still succeeds with `unreal` + `unreal-unsupported-version`.
18. Non-determinism: `Set` iteration order in `importClasses`, or timestamps in output. Sort. Golden tests need stable output.
19. **License hygiene**: ported UAssetAPI logic needs the attribution comment, and no text may come from FModel or Epic source.
20. Any attempt to read `.uexp`/`.ubulk`, or to interpret bytes as property data. Out of v1, and it risks the "never parse code" rule (Blueprint bytecode lives in `.uexp`).

---

## 6. Preview export through the user's own Unreal install

v1 doesn't need it (step 7: optional). Everything below is **[U]**; confirm on a real UE 5.x install before building.

Options, in order of preference:
1. **Editor commandline + Python.** `UnrealEditor-Cmd.exe "<abs path>\MyGame.uproject" -run=pythonscript -script="<abs path>\export.py" -unattended -nopause -nosplash -stdout -FullStdOutLogOutput`. There's also `-ExecutePythonScript="<script>"` as an editor argument. Both need the **Python Editor Script Plugin** enabled in the project. Which flag is current for 5.x is unconfirmed.
2. **Python body**: `unreal.AssetExportTask` with `object = unreal.load_asset(path)`, `filename`, `automated = True`, `prompt = False`, then `unreal.Exporter.run_asset_export_task(task)`. For glTF the built-in **glTF Exporter** plugin (`unreal.GLTFExportOptions`; StaticMesh/SkeletalMesh/Level to `.glb`) is the likely route. Textures go through the PNG/EXR exporters. Exact class and enum names are unconfirmed. FBX isn't the format we import: use glTF.
3. **Small commandlet plugin** (C++ in the user's project): heavier, needs compiling. Rejected for v1.

Open practical questions: whether `-nullrhi` breaks texture or mesh export (render-thread dependencies); how long the first headless launch takes (shader compile, DDC fill, possibly many minutes); whether a project with C++ modules prompts to rebuild; whether a blueprint-only project works without Binaries; how to select assets (by `/Game/...` object path derived from the file path under `Content/`); the exit-code and log contract for success or failure; how to find `UnrealEditor-Cmd.exe` from `.uproject` `EngineAssociation` (Launcher's `LauncherInstalled.dat`, and for source builds the registry key `HKCU\Software\Epic Games\Unreal Engine\Builds`; both [U]).

Safety rules for this path:
- **Opening a `.uproject` loads that project's plugins and C++ modules into the editor: arbitrary code execution.** It must be an explicit, per-project user action with a clear warning. Never run it automatically on scan.
- GameGrid never bundles or downloads Unreal. It writes the script to a temp folder it controls, passes arguments as an argv array (no shell string), and exports into a staging folder before import.
- Don't build command lines by concatenating asset names. Validate every `/Game/...` path against a conservative pattern.
- Imported outputs (glTF, PNG) are untrusted and go through the normal analysis pipeline.
- Timeout, and kill the process tree on cancel.

---

## 7. EULA and licensing questions for the owner

1. **Committing engine-produced `.uasset` files** to the MIT repo (A9): does the Unreal Engine EULA allow it? A file saved from a blank project with only content you made yourself is probably fine, but anything from Starter Content, Epic templates, Fab/Marketplace or Quixel is **not** yours to redistribute. Which source for fixtures? (Recommend: assets made from scratch, such as a primitive mesh, a solid-color texture and an empty material, with no Epic template content.)
2. Does a `.uasset` header carry engine-identifying strings (`SavedByEngineVersion`, plugin names, `/Engine/...` import paths) that make the file count as engine content under the EULA? The owner should read the current EULA; I can't judge it.
3. Is a clean-room reader of a proprietary but publicly reverse-engineered format acceptable? We read user-owned files, use MIT UAssetAPI as the reference, and ship no Epic code. Please confirm no EULA clause forbids this. [U]
4. Launching the user's own `UnrealEditor-Cmd.exe` on their behalf for exports: any issue? Does the owner want Unreal trademark notices in the About page or `THIRD_PARTY_NOTICES`, since tags like `unreal` name the product?
5. Which UE5 minors must v1 support? (Recommend: 5.0 to 5.4 by numeric range, everything newer "unsupported".)
6. Is reading `.uproject` (JSON metadata only) in scope, for engine version and project name?

## 8. Not verified (consolidated list)

All `[U]` items above were written before implementation. See **§9 As-built notes** below for what was verified and shipped through Wave 3 (`6ddfdc1`).

---

## 9. As-built notes (UE 5.0–5.7 summary v3, thumbnails, references, `.umap` & `.uproject`)

- **Package header reader (`src/engine/unreal/summary.ts`, `src/analysis/unreal.ts` v3)**:
  - Analyzes both `.uasset` and `.umap` packages, reading at most `LIMITS.unrealHeaderBytes` (8 MiB) from the start of the file via `FileAccess.openRead` (draining ranged streams to EOF without cancelling). Huge map headers over 8 MiB degrade cleanly with `headerTruncated: true` instead of failing.
  - Supports `LegacyFileVersion == -8`, `FileVersionUE4` in `504..1000`, and `FileVersionUE5` in `1000..1018` (**UE 5.0 through UE 5.7**): verified against real UE files for `1004`, `1007`, `1009` and `1013`, and spec-verified against UAssetAPI (MIT) through `1018` (`1014` `MetaDataOffset` after `ImportOffset`, `1015` `VERSE_CELLS` `CellExport`/`CellImport` before `DependsOffset`, while `1016`–`1018` sit after `ThumbnailTableOffset`).
  - Unsupported packages succeed with `supported: false`, tag `unreal-unsupported-version`, and a typed `unsupportedReason`: `'unversioned'` (`0/0` cooked packages), `'legacy-ue4'` (`LegacyFileVersion == -7`), or `'unknown-version'` (`1019+` or older). Byte-swapped magic (`0xC1832A9E`) throws a clear `EngineParseError('unreal', ...)`.
  - Reads through `ThumbnailTableOffset`, plus NameMap, ImportTable, `SoftPackageReferences` (`FileVersionUE4 >= 518` when inside the header buffer), and ExportTable; `.uexp`/`.ubulk` property bodies are never read.
  - Class tags (`unrealClassTag()`): `ue-static-mesh`, `ue-skeletal-mesh`, `ue-texture`, `ue-material`, `ue-material-instance`, `ue-blueprint`, `ue-niagara`, `ue-animation`, `ue-sound`, `ue-map` (`World` / `.umap`), `ue-redirector` (`ObjectRedirector`), and `ue-other`.
  - On `.umap` packages (`PKG_ContainsMap` or `.umap`), detects `hasWorldPartition` and counts direct actor exports of `PersistentLevel` (`actorCount` and `actorClasses`, capped at `LIMITS.storedKeys` = 500).
- **Embedded thumbnails & Preview/Compare (`src/engine/unreal/thumbnail.ts`, `src/analysis/unrealThumbnail.ts`, `src/preview/index.ts`)**:
  - When `ThumbnailTableOffset > 0`, the analyzer performs up to two bounded ranged reads: `parseThumbnailTable()` (`maxTableBytes` 256 KiB, `maxEntries` 256) and `parseObjectThumbnail()` (`maxImageBytes` 4 MiB, `maxDimension` 2048 px), supporting PNG, negative-height JPEG, and raw BGRA `FObjectThumbnail` records.
  - `unrealThumbnail.ts` encodes the extracted image with `sharp` to a 256 px WebP in the app cache (`hasThumbnail: true`), powering thumbnails in **Files** and full `image` previews (`/files/:id/thumbnail`) in **File Detail** and **Compare** (with clear empty-state reasons for unversioned, UE4, unsupported, or thumbnail-less packages).
- **Dependency links (`src/engine/unreal/refs.ts`, `src/analysis/unrealKinds.ts`)**:
  - `deriveUnrealRoots()` resolves `/Game/...` and `/<Plugin>/...` mounts across standard `<Project>/Content/...`, plugin `<Project>/Plugins/<P>/Content/...`, and direct `Content/`-only folder sources (ignoring `/Script`, `/Engine`, `/Memory`, `/Temp`, `/Transient`).
  - `buildUnrealReferences()` emits engine-neutral reference-store entries (`material`, `texture`, `mesh`, `animation`, `audio`, `blueprint`, `level`, `soft-ref`, `uses`) for hard imports and `SoftPackageReferences`, powering **Uses** and **Used by** on file pages and N3 `missing-references` audits (while N3 `possibly-unused` skips Unreal project folders because C++/Blueprint graphs are not parsed).
- **Project & plugin descriptors (`src/engine/unreal/project.ts`, `src/analysis/unrealProject.ts`) & per-package `AssetRegistryData` (`src/engine/unreal/assetRegistry.ts`, `src/analysis/unreal.ts` v4)**:
  - `unreal-project` (v1) parses `.uproject` and `.uplugin` JSON descriptors (`UNREAL_PROJECT_MAX_BYTES` = 256 KiB), extracting `fileVersion`, `engineAssociation`, `friendlyName`, `versionName`, `category`, `description`, `canContainContent`, `isBetaVersion`, `modules` (names/types/phases only; `Source/` is never read) and `plugins` (enabled state), tagging `unreal` + `ue-project` or `ue-plugin`.
  - Clean-room bounded reader for `FPackageFileSummary.AssetRegistryDataOffset` (`UNREAL_AR_MAX_BYTES` = 512 KiB) surfaces pre-indexed UE `AssetRegistryData` tag maps (triangles, vertices, LODs, Nanite, texture dimensions, compression, bones, audio duration/channels) into `fileSpecs.ts` for Game Budgets and Level Readiness, plus sanitized `AssetImportData` source-import provenance links (`source-import`), without reading `.uexp` bodies or script/blueprint bytecode.
- **Engine-file hiding & UI (`src/lib/engineFiles.ts`, `src/components/app/UnrealFactsCard.tsx`)**:
  - Inside a folder with a `.uproject`, `ue-ofpa` hides UE5 World Partition One File Per Actor/Object split packages (`Content/__ExternalActors__/**`, `Content/__ExternalObjects__/**`, including under `Plugins/<P>/Content/...`) and `ue-cooked-companion` hides `*.uexp`, `*.ubulk`, `*.uptnl` and `*.upayload` by default (`showEngineFiles` brings them back).
  - `UnrealFactsCard` (`src/components/app/unrealFactsView.ts`) renders structured package, map (`actorCount`, `actorClasses`, World Partition), project and plugin facts on `/files/[id]`, with raw analyzer JSON folded under Technical details.
  - Covered by `tests/int/engine-unreal-unit.int.spec.ts`, `engine-files.int.spec.ts`, `preview-source.int.spec.ts`, and `real-unreal.int.spec.ts`.
