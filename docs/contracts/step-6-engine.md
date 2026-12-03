# Step 6 contract: engine parsers (Godot, GameMaker, Unreal metadata)

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/engine.md](../architecture/engine.md). Where they differ, the code and the architecture page win.

The lead owns this file; propose changes to the lead, don't edit it. Branch: `v1/step-6-engine`. No new dependencies (decision A1: our own TypeScript readers; no Python, no .NET, no json5).

Read first: `docs/areas/engine-file-types.md` (§2 parser choices, §4 hardening), `docs/contracts/step-5-analysis.md` (the `Analyzer`, `FileAccess` and runner contract these plug into), `src/analysis/types.ts`, `src/storage/fileAccess.ts`.

## Who writes what

| Session | Files (only these) |
|---|---|
| Engine-specific File Types | `src/engine/limits.ts`, `src/engine/errors.ts`, `src/engine/godot/*.ts`, `src/engine/gamemaker/*.ts`, `src/analysis/godot.ts`, `src/analysis/gamemaker.ts`, `tests/int/engine-godot-unit.int.spec.ts`, `tests/int/engine-gamemaker-unit.int.spec.ts` |
| Materials | `src/engine/unreal/*.ts`, `src/analysis/unreal.ts`, `tests/int/engine-unreal-unit.int.spec.ts` |
| Bug Fixing | `tests/int/engine.int.spec.ts`, `tests/int/engine-fuzz.int.spec.ts`, `tests/helpers/fixturesEngine.ts` |
| Lead | registering the three analyzers in `src/analysis/index.ts` |

Materials: import `EngineParseError` and the limits from Engine's `src/engine/errors.ts` / `limits.ts`. If they aren't there yet, write against the shapes below and wait; don't create your own copies.

No commits, no branch switching, no npm install. Everyone runs `npm run typecheck`, `lint`, `test`, `check:fs-boundary`, `check:no-code-parsing` before reporting.

## 1. Shared (Engine), `src/engine/errors.ts` and `limits.ts`

```ts
export class EngineParseError extends Error {          // the only error parsers throw on bad input
  constructor(readonly format: 'godot' | 'gamemaker' | 'unreal', readonly reason: string, readonly offset?: number)
}
export const LIMITS = {
  textBytes: 32 * 1024 * 1024,   // .tscn/.tres/.yy/.yyp read cap
  lineChars: 1_000_000,          // Godot text only; GameMaker .yy can be one long line (textBytes still caps it)
  depth: 64,                     // nesting of arrays/dicts/JSON
  sections: 200_000,             // Godot sections, GM array items
  unrealHeaderBytes: 8 * 1024 * 1024,
  unrealNames: 200_000, unrealImports: 100_000, unrealExports: 100_000,
}
```

Parsers are pure (`(bytes or text) => result`), synchronous, deterministic, and finish in time linear in input size. Any malformed input throws `EngineParseError`, never anything else, never hangs, never recurses past `LIMITS.depth`.

## 2. Godot 4 (Engine), analyzer id `godot`, accepts ext `tscn`, `tres`

`parseGodotText(text): GodotDoc`: header (`gd_scene` / `gd_resource`, `format`, `uid`, `type` for resources), `ext_resource[]` `{ id, type, path, uid? }`, `sub_resource[]` `{ id, type }`, `node[]` `{ name, type?, parent?, instance? }` (instance = ExtResource id), plus `[resource]` section type.
- Values: strings, numbers, bools, `null`, arrays, dicts, `ExtResource("id")`, `SubResource("id")`; other constructors (`Vector3(...)`, `Transform3D(...)`) kept as an opaque token, not evaluated.
- **Embedded code is skipped, not decoded**: for `sub_resource` of type `GDScript` or `Shader` (and any `script/source` or `code` property), the string body is consumed and discarded; the doc records only `{ type, skippedCode: true }`.

Analyzer metadata: `kind` ('scene' | 'resource'), `format`, `uid`, `resourceType`, `nodeCount`, `rootType`, `nodeTypes` (type → count), `extResources` `[{ type, path, fileRecordId: id | null }]`, `subResourceTypes`, `embeddedCodeSkipped` (count).
- `res://` paths resolve against the folder holding the nearest ancestor `project.godot` (look it up in `files` for the same `sourceId`), then through `access.resolveSibling` with a path relative to the scene's folder; unresolved or escaping paths give `fileRecordId: null` (never an error). `uid://` stays unresolved in v1.

Tags: `godot`; `godot-scene` or `godot-resource`; `has-mesh` (a `MeshInstance3D` node, or an ext resource of type `PackedScene`/`Mesh` whose path ends in `.glb`/`.gltf`/`.mesh`/`.res`); `has-sprite` (`Sprite2D`, `Sprite3D`, `AnimatedSprite2D`, `AnimatedSprite3D` nodes, or resource type `SpriteFrames`); `animated` (`AnimationPlayer`/`AnimatedSprite*` node, or resource type `Animation`/`SpriteFrames`); `material` (resource type ending in `Material`).

FuncGodot data (godot analyzer version 2). The parser additionally keeps: gd_resource `script_class` (identifier only); in node sections only, the values of `local_map_file`, `global_map_file` (strings) and `map_settings` (ExtResource only); in [resource] of a resource with script_class FuncGodotMapSettings only, `base_texture_dir` and `base_material_dir` (strings). Strings are length-checked before decoding; no other value is built; code sections are never read. Metadata adds, all optional: `scriptClass`, `mapNodes` [{ name, localMapFile?, globalMapFile?, globalOverride?, settingsPath?, settingsFileRecordId?, settingsUnresolved?, unusable? }] (max 100), `funcGodot` { baseTextureDir?, baseMaterialDir?, rejected? (the folder keys that were set and dropped) }. Only well-formed uid:// and res:// values are stored; other values are dropped, never cut short, with `truncated` and a flag. A non-empty global_map_file overrides local_map_file even when rejected. Stored uid:// values are still not resolved by the analyzer.

Godot references (godot analyzer version 3; every scene and resource is analyzed once more). Each `extResources[]` entry gains `uid` when it passes `isGodotUid` (never stored otherwise). The metadata gains `rootInstancesScene` (true when the root node instances another scene; scenes analyzed before version 3 lack it). The result adds `keys` `[{ key }]`, the file's own header uid when well-formed, and `references`, one entry per distinct (kind, targetPath, targetKey), at most `REFERENCE_LIMITS.perFile` (more sets `truncated`). `kind`: `inherits` (the root node, the first node without a parent, instances that ext resource), `instances` (any other node does), `script` (ext type `Script` or `CSharpScript`, or a `.gd` or `.cs` path (shaders stay `uses`): only the path and id are kept, the script is never read), else `uses`. An ext id used twice instances nothing. `targetPath` is the `res://` path relative to the source root: the scene's folder minus the folders up to the nearest `project.godot`, plus the rest of the path ('.', empty and '..' segments as in `resRemainder`; '%' stays literal; a path that leaves the project, `user://`, other schemes, a control character, a backslash or a colon give none). `targetKey` is the ext resource uid when well-formed. With no `project.godot` above, only the key is emitted. An entry with neither is dropped. `fileRecordId` resolution through FileAccess is unchanged.

Godot sidecars (analyzer id `godot-sidecar`, version 1, accepts ext `import`, `uid`). Reads at most 64 KiB through `access.readBytes` (more: an error row). `.import` (ConfigFile text, keys exact): only `[remap]` `importer`, `type`, `uid` and `[deps]` `source_file`; `path=` (into `.godot/`) is never followed; no `[remap]` importer: `notApplicable`. `.uid`: exactly one line that passes `isGodotUid`, else `notApplicable`. Metadata `{ kind: 'import' | 'uid', importer?, type?, uid?, sourceFile? }` (strings capped and stripped of control characters; `sourceFile` only when `isResPath`); no tags (the files are hidden); `keys` `[{ key: uid, ownerPath }]` with `ownerPath` the sidecar's path without its last extension; `references` `[{ kind: 'import-of' | 'uid-of', targetPath: ownerPath }]`. The owner of a `.uid` is usually a code file: its id is stored, it is never read. The pure reader is `src/engine/godot/sidecar.ts`.

check:no-code-parsing still passes: GDScript files and embedded code sections are never read.

## 3. GameMaker (Engine), analyzer id `gamemaker`, accepts ext `yy`, `yyp`

`parseYy(text): unknown`: tolerant JSON (trailing commas in arrays/objects allowed; no comments, no NaN, no single quotes), with depth and size limits. Then Zod-validate the parts we use, for both the older (`"resourceType": "GMSprite"`, `"name"`) and newer (`"$GMSprite": ""`, `"%Name"`) key styles.

Analyzer metadata: `resourceType` ('sprite' | 'room' | 'object' | 'project' | other raw string), `name`, and:
- sprite: `width`, `height`, `frames` (count), `frameFiles` `[{ ref, fileRecordId: id | null }]` (frame PNG next to the `.yy`, resolved through `access.resolveSibling`), `playbackSpeed`, `origin`/`xorigin`/`yorigin` when present.
- room: `width`, `height`, `layers`, `instances` (count).
- object: `sprite` (name or null), `parent` (name or null), `events` (count). Event code lives in `.gml` files, which are code and never read.
- project (`.yyp`): `resources` (count by type).

Tags: `gamemaker`; `gm-sprite` / `gm-room` / `gm-object` / `gm-project`; `animated` for sprites with frames > 1.

## 4. Unreal 5 header (Materials), analyzer id `unreal`, accepts ext `uasset` only

`readUassetSummary(bytes: Uint8Array): UassetSummary` over at most `LIMITS.unrealHeaderBytes` (read via `access.openRead` with a range, or `readBytes` with that cap).
- Check magic `0x9E2A83C1` (little-endian at offset 0); else `EngineParseError('unreal', 'bad magic')`.
- Read the package file summary: legacy version, `FileVersionUE4`, `FileVersionUE5` (when the legacy version says it's present), licensee version, custom versions (skip over), total header size, package name (FString), package flags, name count/offset, import count/offset, export count/offset.
- Read the name map (bounded) and the import table to get class names; the main asset class is the class of the first export whose outer is the package (or the most common non-`Package` import class as fallback).
- **Unknown or unsupported versions** return `{ supported: false, legacyVersion, fileVersionUE4, fileVersionUE5 }` instead of guessing; the analyzer still succeeds with tag `unreal` and `unreal-unsupported-version`.
- Every offset and count is bounds-checked against the bytes; FString lengths are checked (negative = UTF-16) and capped.
- Reference: UAssetAPI (MIT) docs and source may be read for the layout; if you port logic, add an attribution comment naming UAssetAPI and its MIT license. Never use FModel (GPL).

Analyzer metadata: `supported`, versions, `packageName`, `packageFlags`, `names`, `imports`, `exports` (counts), `assetClass`, `importClasses` (unique, max 100).
Tags: `unreal`; one of `ue-static-mesh`, `ue-skeletal-mesh`, `ue-texture`, `ue-material`, `ue-material-instance`, `ue-blueprint`, `ue-niagara`, `ue-animation`, `ue-sound`, else `ue-other`; `unreal-unsupported-version` when not supported.

`.umap` files: no analyzer (metadata only, from the file index, per context §2).

## 5. Gate (runbook step 6)

Synthetic fixtures only (A9 is still open: no real engine exports in the repo).
- Fixture tests: Godot scene with MeshInstance3D + a `.glb` ext resource that resolves to its file record; Sprite2D scene; `SpriteFrames` `.tres`; a scene with an embedded GDScript sub_resource whose body is provably not in the metadata (put a marker string in the code and assert it appears nowhere in the stored row); a `res://` path with `..` that must not resolve. GameMaker sprite (old and new key styles, 3 frames resolving to PNGs), room, object, `.yyp`. Unreal: synthetic `.uasset` headers built byte-by-byte by `tests/helpers/fixturesEngine.ts` for StaticMesh, Texture2D, Material, Blueprint, plus an unknown version; a `.umap` produces no `file-metadata` row.
- Fuzz (per format, at least 200 seeded cases per gate run): truncation at random offsets, random byte flips, huge counts/lengths, deep nesting. Each case must either return a result or throw `EngineParseError`, within 2 s, with no other error type.
- `.gml`, `.gd` and shader files are never read: spy on `access.readBytes`/`openRead`.
- Real-file verification against UAssetAPI and real GameMaker/Godot exports waits on A9; say so in reports.
