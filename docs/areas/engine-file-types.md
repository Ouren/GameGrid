# Area: Engine-specific File Types

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/engine.md](../architecture/engine.md), [docs/architecture/analysis.md](../architecture/analysis.md). Where they differ, the code and the architecture page win.

Status: design note, nothing built yet.
Sources: `gamegrid-context-package.md` (sections 2, 3, 5 T7, 6, 9) and `.claude/plans/v1-loop-runbook.md` (steps 6 and 7).
Anything marked **(unverified)** must be checked before code depends on it.

## 1. Scope

### In v1
| Engine | Files | What we extract | Preview (step 7) |
|---|---|---|---|
| Godot 4 | `.tscn`, `.tres` (text only) | Header (`format`, `uid`, `load_steps`), `ext_resource` list (type, path, uid, id), `sub_resource` types, node tree (name, type, parent) | Meshes (referenced `.glb`/`.gltf`/`.obj`) and sprites (referenced `.png`/`.webp`/`.svg` on `Sprite2D`, `Sprite3D`, `AnimatedSprite2D`, `SpriteFrames`) |
| GameMaker | `.yyp`, `.yy` (sprites, objects, rooms) | Project resource list; sprite size, frame count, frame and layer PNG paths, origin, playback speed; object and room names and references | Sprites as PNG frame sequences |
| Unreal 5 | `.uasset` | Package summary: file and engine version, package flags, name map, import and export tables (class names such as `StaticMesh`, `Texture2D`, `Material`, `Blueprint`, `NiagaraSystem`) | Only from an export the user runs in their own Unreal install |
| Unreal 5 | `.umap` | Metadata only: size, checksum, summary fields, export class counts | None |

### Out of v1
- `.scn`/`.res` (Godot binary), Godot's `.godot/imported` cache (format unverified), `.import` sidecars beyond reading the source path.
- Full scene composition previews, GameMaker rooms, particle systems, material graphs (package sections 2 and 7).
- `.uasset` property bodies (`.uexp`), cooked `.pak`/IoStore containers, Blueprint graph decoding, any Unreal or Godot runtime embedding.
- **Code files, never parsed or previewed:** `.gd`, `.cs`, `.gml`, `.cpp`, `.h`, `.py`, `.gdshader`, `.shader`, `.usf`, `.ush`, `.hlsl`, `.glsl`. Also GDScript embedded in `.tscn` (`[sub_resource type="GDScript"]` with `script/source`): we record that a script exists and where, never its text. GameMaker object `.yy` files list event `.gml` files; we record their paths only.

## 2. Parser choices

All parsers are pure functions `(bytes, limits) -> Result<Metadata, ParseError>` behind one `EngineParser` interface, registered by extension. They never touch `fs` (the storage adapter hands them bytes, per step 2), never throw past the interface, and run in a worker so a hang or crash can't take down the main process.

### Godot 4: our own TypeScript text parser
- **Decision:** write a small TS tokenizer/parser for the `.tscn`/`.tres` text format: `[...]` section headers, `key = value` lines, Godot variant literals (`Vector2(...)`, `ExtResource("1_abc")`, `SubResource(...)`, strings, arrays, dictionaries).
- **Why not godot_parser directly:** it is Python, and the core should not need a Python runtime to index a project. A full TS port is allowed (MIT), but we only need a subset, so our own parser is smaller and easier to harden.
- **godot_parser's role:** differential test oracle. If the Python Handler area ships a runtime, a CI-only test runs both parsers on the fixtures and compares resource and node lists. Any borrowed logic keeps its MIT notice in `THIRD_PARTY_NOTICES`.
- Reference resolution: `res://` maps to the folder holding `project.godot`; `uid://` resolves through `.import`/`.uid` files when present, otherwise stays unresolved (not an error).

### GameMaker: tolerant JSON reader plus yy-typings as reference types
- `.yy`/`.yyp` are JSON with trailing commas in many versions; newer versions (2023+) changed key naming (e.g. `"$GMSprite"`, `"%Name"`) **(unverified for current releases)**. Parse with a tolerant JSON reader (`json5`, or a tiny trailing-comma stripper), then validate with our own Zod schemas, using yy-typings as the type reference.
- Sprite frames: `sprites/<name>/<frameId>.png` (composite) and `sprites/<name>/layers/<frameId>/<layerId>.png`. Use the composite; fall back to the first layer.
- **@bscotch/yy:** not adopted in v1. Its license is **(unverified)**: check the npm `license` field and repo LICENSE before any use. It also writes files, which we don't need.
- **EULA concern:** the GameMaker EULA may restrict tools that work with its project formats **(unverified)**. We only read files the user owns and redistribute no GameMaker code or runtime, but the owner should read the current EULA before release.

### Unreal 5: our own TS reader for the package summary; UAssetAPI as reference
- Options for running C# from Node: (a) a self-contained .NET sidecar CLI (UAssetAPI or CUE4Parse) called via `child_process`, JSON on stdout; (b) in-process bridges such as `edge-js`; (c) our own TS header reader.
- **Decision for v1: (c).** v1 only needs the package file summary, name map and import/export tables at the start of the `.uasset` (magic `0x9E2A83C1`). A TS reader avoids shipping a .NET runtime (tens of MB per OS) inside Electron. Read `FileVersionUE4`/`FileVersionUE5` and return a clear "unsupported version" result for unknown versions rather than guessing.
- **UAssetAPI (MIT)** is the reference and test oracle: a dev-only script runs its CLI on fixtures and we compare class names and counts. Porting logic is allowed under MIT with attribution. **CUE4Parse (Apache-2.0)** is the fallback if we later need cooked/IoStore assets; it can load the proprietary Oodle library for compressed paks, which we must never bundle.
- If (c) proves fragile across 5.x versions, switch to (a) as an optional, separately downloaded sidecar (ties into the package's open item on converter worker images).
- `.umap`: same summary reader, then stop. No export walking beyond counts.

### Unreal previews (optional part of step 7)
- The only path is a user-triggered export in the user's own Unreal install, e.g. `UnrealEditor-Cmd.exe <project>.uproject -run=pythonscript -script=<export.py>` or a small commandlet exporting glTF/PNG. **Exact syntax is unconfirmed**; verify against the user's UE 5.x version before building.
- GameGrid never bundles or downloads Unreal, never runs it without explicit user action, and only imports the resulting glTF/PNG (which then go through the normal 3D/2D pipelines).
- The FBX SDK is never bundled; exports use glTF.

## 3. Grouping files into an Asset record
- **Godot:** one Asset per `.tscn`/`.tres`. Visual `ext_resource` targets become linked Files ("uses"); a `.glb` used by several scenes stays its own Asset with "used by" links rather than being merged.
- **GameMaker:** one Asset per resource folder (`sprites/<name>/`, `objects/<name>/`, `rooms/<name>/`), with the `.yy` as primary File and PNG frames as member Files. The `.yyp` becomes project-level metadata, not an Asset.
- **Unreal:** one Asset per `.uasset`/`.umap`; asset type from the main export class (`StaticMesh` → mesh, `Texture2D` → texture, `Blueprint`, `Material`, `NiagaraSystem`). Exported preview files link to it as derived Files.
- Derived tags (e.g. `engine:godot`, `godot:has-mesh`, `gm:frames=12`, `ue:class=StaticMesh`, `ue:version=5.3`) go only into the derived set. Re-analysis replaces derived tags and never touches the overrides table (step 4 rule).
- Code files are excluded by an extension denylist applied before any parser runs. The scanner may still record them as plain File rows (path, size) if the File IO area wants that, but no engine parser sees them and they never become Assets.

## 4. Hardening
- Hard limits per file: max size (e.g. 64 MB for text; `.uasset` reads capped to the header region), max line length, max nesting depth, max sections/nodes/names/imports/exports, and a wall-clock timeout in the worker.
- Binary reader: every offset and count is bounds-checked against the buffer before use; counts are checked against remaining bytes (no allocating `hugeCount` entries); no recursion on untrusted structure.
- Paths taken from files (`res://`, `ext_resource path`, GameMaker frame paths, Unreal import names) are data: normalized, rejected if they escape the project root (`..`, absolute, UNC, drive letters), and resolved only through the storage adapter.
- Text decoding: UTF-8 with BOM handling; invalid bytes become replacement characters, not crashes.
- Failure result: `{ ok: false, code, message }`; the file stays tracked by metadata (size, checksum). A failed parse never deletes existing derived data until a later parse succeeds.

## 5. Fixtures and tests (step 6 gate)
- `fixtures/engines/godot4/`: minimal project (`project.godot`; a `.tscn` with a `MeshInstance3D` using a `.glb`; a `Sprite2D` scene with a PNG; a `.tres` `SpriteFrames`; a scene with embedded GDScript to prove its text is ignored; a `uid://` reference).
- `fixtures/engines/gamemaker/`: tiny project made by the owner in their own GameMaker install (not copied from tutorials) with one multi-frame sprite, one object, one room, in both older (trailing commas) and current `.yy` formats.
- `fixtures/engines/unreal5/`: small `.uasset` files (StaticMesh, Texture2D, Material, Blueprint) and one empty `.umap`, saved from a blank UE 5.x project by the owner. Check that the Unreal EULA allows committing these engine-produced files to an MIT repo.
- Tests:
  - Golden tests: each fixture → expected metadata JSON snapshot.
  - Code-file test: denylisted extensions never reach a parser (spy on the registry); embedded script source never appears in any output.
  - `.umap` test: output contains only summary fields.
  - Override test: re-parse after a user override keeps the override.
  - Fuzz tests (fast-check): random bytes, truncation at every offset, bit flips of fixtures, huge counts, deep nesting, giant lines, path-traversal strings. Property: the parser returns `ok` or a typed error within the time limit and never throws or blows the memory limit.
  - Optional CI oracle tests: godot_parser and UAssetAPI on the same fixtures.
- Step 7 gate: the Godot mesh fixture (Three.js) and the GameMaker sprite fixture (PixiJS) render in the app (screenshot check).

## 6. Dependencies and licenses
| Package | Use | License | Status |
|---|---|---|---|
| godot_parser (Python) | Test oracle only, not shipped | MIT | Listed in package |
| yy-typings | Reference types (likely dev-only) | MIT OR Apache-2.0 | Listed in package |
| @bscotch/yy | Not adopted | **unverified** | Check before any use |
| json5 | Tolerant `.yy` parsing | MIT | Verify at install |
| zod | Schema validation (already in stack) | MIT | |
| UAssetAPI (C#) | Reference and dev-only oracle; possible later sidecar | MIT | Listed in package |
| CUE4Parse (C#) | Fallback only | Apache-2.0 | Never bundle Oodle (proprietary) |
| fast-check | Fuzz/property tests (dev) | MIT | Verify at install |
| Unreal Engine, GameMaker | User's own installs only | Proprietary EULAs | Never redistributed |
| FBX SDK | Not used | Proprietary | Never bundled |

No GPL dependencies in this area.

## 7. Runbook mapping
- **Step 6 (engine parsers):** sections 2–5. Suggested order: GameMaker sprites → Godot meshes/sprites → Unreal summary → `.umap` → fuzz suite.
- **Step 7 (preview):** GameMaker sprite frames and Godot-referenced meshes/sprites. The Unreal export path is optional within step 7 and not needed to pass its gate.
- Depends on: step 2 (storage adapter supplies bytes), step 3 (scanner feeds files), step 4 (derived vs override tags), step 5 (glTF tag derivation reused for Godot-referenced meshes).

## 8. Open questions for the owner
1. OK to write our own Godot and Unreal header parsers in TS (recommended), rather than depending at runtime on the Python Handler or a .NET sidecar?
2. Which GameMaker versions must v1 support: pre-2023 format, current format, or both?
3. Which Unreal 5 minor versions must v1 support? Unknown versions return "unsupported".
4. Can you provide the GameMaker and Unreal fixtures from your own installs, and are you OK committing engine-produced `.uasset` files to the MIT repo after an EULA check?
5. Has anyone read the current GameMaker EULA and the @bscotch/yy license? Until then we avoid @bscotch/yy.
6. Unreal preview export: Python script via `-run=pythonscript`, or a small plugin commandlet? Either must be confirmed against your UE version.
7. Should code files show in the UI as plain tracked Files (path and size only), or be hidden entirely?
