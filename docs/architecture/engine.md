# Engine readers

`src/engine/` holds GameGrid's own TypeScript readers for game-engine and mesh formats. They take bytes or text, return plain data, and throw one error type on bad input. They never touch the disk: the analyzers ([analysis.md](./analysis.md)) and the preview ([preview.md](./preview.md)) hand them bytes that came through `FileAccess`.

Checked against the code at commit 07211b7 (2026-11-30).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/engine/errors.ts` | `EngineParseError(format, reason, offset?)`, the only error engine parsers throw on bad input. `EngineFormat` is `'godot' \| 'gamemaker' \| 'unreal' \| 'fbx' \| 'quake'`. | All engine readers; `src/analysis/godot.ts`, `quakeMap.ts`; the Quake browser worker. |
| `src/engine/limits.ts` | `LIMITS` (shared caps), `capText()`, `assertTextWithinLimits()`. | Godot, GameMaker, Unreal and FBX readers; Godot, GameMaker and FBX analyzers; `src/engine/quake/analyze.ts`. |
| `src/engine/workerScope.ts` | `isWorkerScope()`: true inside a Web Worker. It does not test `typeof window`, because Next rewrites that at build time, workers included. | `src/components/preview/quake/quakeViewer.worker.ts`. |
| `src/engine/mesh/index.ts` | Exports `scanObj`, `scanMtl`, `scanStl`, `scanPly`, `MeshParseError`, `MESH_LIMITS`. | `src/analysis/obj.ts`, `stl.ts`, `ply.ts`; `src/components/preview/loadSimpleModels.ts`. |
| `src/engine/mesh/errors.ts` | `MeshParseError`, `MESH_LIMITS`, and shared helpers: `eachLine()` (line splitting with backslash continuation), `parseNumber()`, `decodeText()`. | The four mesh scanners. |
| `src/engine/mesh/obj.ts` | `scanObj()`: counts of `v`, `f`, `o`, `g`; triangles; distinct `usemtl` names; `mtllib` lines; bounds. | `obj.ts` analyzer; the OBJ preview (to find the MTL name). |
| `src/engine/mesh/mtl.ts` | `scanMtl()`: `newmtl` count and texture file names from `map_*`, `bump`, `disp`, `decal`, `refl`, `norm`, skipping option flags. | `obj.ts` analyzer. |
| `src/engine/mesh/stl.ts` | `scanStl()`: binary or ASCII; triangles, vertices, bounds. | `stl.ts` analyzer; the STL preview, which runs it first so a file the analyzer refuses is not drawn. |
| `src/engine/mesh/ply.ts` | `scanPly()`: ASCII and both binary byte orders; header elements, vertex and face counts, triangles, bounds, colour/normal/UV flags. | `ply.ts` analyzer; the PLY preview (same check first). |
| `src/engine/godot/parse.ts`, `gamemaker/*`, `unreal/*`, `fbx/*`, `quake/*` | Format readers, summarised below. | Analyzers, preview, workers. |

## How data flows

1. An analyzer reads bytes through `FileAccess` (capped) and calls a reader: for example `src/analysis/godot.ts` calls `parse.ts` `parseGodotText()`.
2. The reader walks the input once and returns counts, names and references. Strings that will be stored pass through `capText()` or a reader-specific cap.
3. On bad input the reader throws `EngineParseError` or `MeshParseError`. The analysis runner stores the message as the row's `error`.
4. FBX and Quake maps can be heavy, so the analyzers call them through `src/jobs/offload.ts` (`offloadFbxScan()`, `offloadQuakeMap()`), which uses a Node worker thread when `GG_WORKER_DIR` is set and runs in-thread otherwise.
5. The Quake readers also run in the browser: the map and WAD viewers' worker (`quakeViewer.worker.ts`) imports `src/engine/quake` directly ([preview.md](./preview.md)).

## Shared limits

`src/engine/limits.ts` `LIMITS`:

| Name | Value | Use |
|---|---|---|
| `textBytes` | 32 MiB | Read cap for `.tscn`, `.tres`, `.yy`, `.yyp`. |
| `lineChars` | 1,000,000 | Longest line, when `assertTextWithinLimits()` is asked to check lines. |
| `depth` | 64 | Nesting of arrays, dictionaries, JSON. |
| `sections` | 200,000 | Godot sections, GameMaker array items. |
| `unrealHeaderBytes` | 8 MiB | Most of a `.uasset` read. |
| `unrealNames` | 200,000 | Name map entries. |
| `unrealImports` | 100,000 | Import table entries. |
| `unrealExports` | 100,000 | Export table entries. |
| `storedString` | 1024 | Longest string copied from a file into stored metadata. |
| `storedKeys` | 500 | Most distinct keys in a stored map. |

`src/engine/mesh/errors.ts` `MESH_LIMITS`:

| Name | Value | Use |
|---|---|---|
| `lineBytes` | 1,000,000 | Longest line in any text mesh format, also after joining continued lines. |
| `continuedLines` | 4096 | Most lines joined by trailing backslashes. |
| `names` | 500 | Distinct names kept in metadata (materials, textures, `mtllib`). |
| `distinctNames` | 100,000 | Distinct material names counted; the count saturates there. |
| `plyElements` | 64 | Elements a PLY header may declare. |
| `plyProperties` | 256 | Properties per PLY element. |
| `plyHeaderBytes` | 1 MiB | `end_header` must come within this. |

Other mesh caps in the code: `scanObj()` keeps at most 16 `mtllib` lines and cuts each name to 1024 characters; `scanMtl()` reads at most 64 tokens per line.

## Mesh readers (no format doc exists)

- OBJ: each `f` line counts as one face and n-2 triangles (a fan). Every `v` line feeds the bounds, used or not. Unknown lines are ignored. Nothing builds geometry.
- STL: a file is binary only when `84 + 50 * count` equals its size exactly; otherwise it must start with `solid` and have at least one `facet`, or `MeshParseError` is thrown. Non-finite coordinates are left out of the bounds.
- PLY: the header must start with `ply` and end within 1 MiB; an element that declares more records than the file can hold is refused. The type table has no prototype, so a header type such as `__proto__` is not a known type.
- `parseNumber()` parses ASCII numbers fast and falls back to `Number()` for unusual spellings.

## Engine formats

- **Godot** (`src/engine/godot/parse.ts`): `parseGodotText()` reads `.tscn` and `.tres` text into header, `ext_resource`, `sub_resource`, nodes, and the FuncGodot properties. Embedded code (GDScript, shaders) is skipped, never decoded. Caps: `LIMITS.textBytes`, `depth`, `sections`, `storedString`. `src/engine/godot/sidecar.ts` reads the `.import` and `.uid` sidecars (`parseImportRecord()`, `parseUidFile()`, 64 KiB cap `SIDECAR_MAX_BYTES`): only a few values, never the `path=` line. Format notes: [Godot](../engines/godot.md).
- **GameMaker** (`src/engine/gamemaker/yy.ts`, `model.ts`): `parseYy()` is a tolerant JSON reader (trailing commas); `describeYy()` turns the tree into a sprite, room, object or project summary for both key styles. Caps: `LIMITS.textBytes`, `depth`, `sections`. Format notes: [GameMaker](../engines/gamemaker.md).
- **Unreal** (`src/engine/unreal/summary.ts`, `thumbnail.ts`, `refs.ts`, `project.ts`): `readUassetSummary()` reads the package summary (through `ThumbnailTableOffset`), name map, import table, `SoftPackageReferences` (`UE4 >= 518`) and export table of `.uasset` and `.umap` files for UE5 versions `1000..1018` (UE 5.0–5.7, including `1014` `MetaDataOffset` and `1015` `VERSE_CELLS`), checks `UASSET_MAGIC` (`0x9e2a83c1`, rejecting byte-swapped `0xc1832a9e`), returns `supported: false` with `unsupportedReason` (`unversioned`, `legacy-ue4`, `unknown-version`) for versions it does not know, counts `PersistentLevel` actor classes and detects `WorldPartition` on maps, and degrades cleanly (`headerTruncated: true`) past `LIMITS.unrealHeaderBytes`. `parseThumbnailTable()` / `parseObjectThumbnail()` slice embedded PNG, negative-height JPEG, or raw BGRA `FObjectThumbnail` blocks (`UNREAL_THUMBNAIL_LIMITS`: 256 KiB table, 256 entries, 4 MiB image, 2048 px side). `deriveUnrealRoots()` / `buildUnrealReferences()` map `/Game/...` and `/<Plugin>/...` package paths to source-relative file paths for the reference store. `parseUnrealProject()` reads `.uproject` and `.uplugin` JSON descriptors (`UNREAL_PROJECT_MAX_BYTES`: 256 KiB). `unrealClassTag()` maps asset classes to `ue-*` tags (including `ue-map` and `ue-redirector`). Caps: `LIMITS.unrealHeaderBytes`, `unrealNames`, `unrealImports`, `unrealExports`. Format notes: [Unreal](../engines/unreal.md).
- **FBX** (`src/engine/fbx/scan.ts`): `scanFbx()` walks binary FBX nodes and inflates arrays it needs; ASCII FBX is refused. Caps `FBX_LIMITS`: `depth` 64, `nodes` 2,000,000, `connections` 2,000,000, `propsPerNode` 100,000, `perArrayBytes` 256 MiB, `totalInflatedBytes` 1 GiB, `maxRatio` 1100 (declared size against compressed size). Never uses the Autodesk FBX SDK. Format notes: [FBX](../engines/fbx.md).
- **Quake family** (`src/engine/quake/index.ts`): pure TypeScript, safe in a Web Worker. Entry points: `sniffMap()`, `parseMap()`, `buildGeometry()`, `drawThumbnail()`, `analyzeQuakeMap()`, the WAD readers (`sniffWad()`, `parseWadHeader()`, `parseWadDirectory()`, `parseMiptexHeader()`, `describeQuakeWad()`), palettes, and the FuncGodot helpers in `funcgodot.ts`. Caps are `QUAKE_LIMITS` in `src/engine/quake/limits.ts` (for example `mapBytes` 64 MiB, `entities` 65,536, `brushes` 262,144, `faces` 1,500,000, `textureSide` 4096, `textureDecodedBytes` 256 MiB) and `QUAKE_STORE_LIMITS` in `analyze.ts`. Design, limits and as-built notes: [Quake](../engines/quake.md) §1, §2 and §6.

## Invariants and limits

- No reader imports `fs` (`npm run check:fs-boundary`). No reader opens a file; references found in files are returned as text for the caller to resolve through `FileAccess`.
- Code is never parsed: Godot code sections are consumed and dropped, GameMaker `.gml` files are never opened, and `npm run check:no-code-parsing` blocks code-parser libraries.
- Readers are synchronous and linear in input size; nesting is capped (`LIMITS.depth`, `FBX_LIMITS.depth`), so deep input cannot overflow the stack.
- Strings from files are capped before they are stored (`capText()`, `MESH_LIMITS.names`, `QUAKE_STORE_LIMITS`).

## How it is tested

- Unit: `tests/int/engine-godot-unit.int.spec.ts`, `engine-gamemaker-unit`, `engine-unreal-unit`, `analysis-mesh-unit`, `mesh.int.spec.ts`, `fbx.int.spec.ts`, and the `quake-*` unit specs (`quake-map-unit`, `quake-wad-unit`, `quake-geometry`, `quake-entities`, `quake-pixels`, `quake-thumbnail` and others).
- Fuzz (seeded): `tests/int/engine-fuzz.int.spec.ts`, `mesh-fuzz.int.spec.ts` (each case returns or throws `MeshParseError` within 2 s), `fbx-fuzz.int.spec.ts`, `quake-fuzz`, `quake-analyze-fuzz`, `quake-geometry-fuzz`.
- Worker safety: `tests/int/quake-browser-safety.int.spec.ts`, `quake-worker.int.spec.ts`, `quake-worker-bundle.int.spec.ts`.
- Fixtures: `tests/helpers/fixturesEngine.ts`, `fixturesMesh.ts`, `fixturesFbx.ts`, `fixturesQuake.ts`, `fixturesWad.ts`.

## Known gaps

- `LIMITS.lineChars` is not enforced in practice: both callers of `assertTextWithinLimits()` (`godot/parse.ts`, `gamemaker/yy.ts`) pass `checkLines = false`, with a comment that their readers are linear. Only the size check runs.
- ASCII FBX is not read.
- Mesh bounds are in the file's own units; OBJ, STL and PLY carry no units.

## Where the design docs differ from the code

- [Step 6 contract](../contracts/step-6-engine.md) §1 lists `EngineFormat` as godot, gamemaker, unreal; the code adds `fbx` and `quake`. `LIMITS` gained `storedString` and `storedKeys`.
- Step 6 §1 says `lineChars` applies to Godot text; the Godot reader skips the line check (see Known gaps).

## Related docs

- [analysis.md](./analysis.md), [preview.md](./preview.md), [runtime.md](./runtime.md)
- [Step 6 contract](../contracts/step-6-engine.md), [FBX support contract](../contracts/fbx-support.md)
- [Engine file types](../areas/engine-file-types.md), [3D files](../areas/3d-files.md), [FBX plan](../areas/fbx-plan.md)
- [Godot](../engines/godot.md), [GameMaker](../engines/gamemaker.md), [Unreal](../engines/unreal.md), [FBX](../engines/fbx.md), [Quake](../engines/quake.md)
