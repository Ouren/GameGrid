# Area: Shader Files

> **Status (2026-12-05): built in 1.0–1.2.** Compiled and language shader source files (`.glsl`, `.hlsl`, `.usf`, `.shader`, …) remain code files: hashed only, never parsed or served (`src/lib/codeFiles.ts`, [docs/architecture/database.md](../architecture/database.md)). In 1.1–1.2, `Uses` / `Used by` cross-file links shipped via `file-references` ([docs/architecture/references.md](../architecture/references.md)), and on 2026-12-04 the owner carved out Godot 4 `.gdshader`/`.gdshaderinc` visual shader assets and `.tres`/`.material` materials for clean-room analysis and live WebGL2 preview ([docs/engines/godot.md](../engines/godot.md), [docs/architecture/preview.md](../architecture/preview.md)). This page is the original pre-1.0 design; where they differ, the code and architecture pages win.

Status: draft plan, no code. Owner decision needed (see "Scope decision for the owner").

## Scope decision for the owner

The context package puts shader source files out of v1 scope ("Out of scope (code): ... shader source files"; "Don't parse or preview code files (scripts, shaders)") and lists material graphs under "Not previewed in v1". This plan stays inside those rules for v1. **The owner must decide whether to widen the scope after v1.** Nothing in the after-v1 section is approved work.

## v1 scope: track by metadata only

### What v1 does

1. **Track shader and material files as file records.** The scanner (runbook step 3) already creates a record for every file. This area adds a file-type mapping from the extension only. No file content is read for shader source files.
   - Shader source (code, never opened): `.gdshader`, `.gdshaderinc`, `.shader` (Godot 3), `.glsl`, `.vert`, `.frag`, `.comp`, `.hlsl`, `.hlsli`, `.fx`, `.usf`, `.ush`, `.wgsl`, `.metal`, `.cginc`, `.shadergraph`, `.shadersubgraph`.
   - Material files (visual assets, already in scope): Godot `.tres`/`.res` material resources, Godot `.material`, Unreal material `.uasset` (Material, MaterialInstanceConstant, MaterialFunction).
   - Stored fields: path, size, mtime, content checksum (the same hash the indexer uses for every file), `kind` (`shader-source` | `material`), `engine` guessed from the extension and project root (`godot`, `unreal`, `unity`, `generic`).
   - Hashing reads bytes but does not interpret them. That is not "parsing" and matches how every other file is handled. Confirm with the owner (open question 1).

2. **Link materials to the assets that use them, only where the engine file declares it.**
   - **Godot (.tscn / .tres, text):** read `[ext_resource type="Shader" path="res://..."]`, `[ext_resource type="Material" ...]` and `ShaderMaterial` / `StandardMaterial3D` sub-resources. Record edges: scene or mesh -> material -> shader file. The shader file itself is a link target only; it is never opened.
   - **Unreal (.uasset, binary):** from the header only (name map and import table), read the asset class (Material, MaterialInstanceConstant, MaterialFunction) and imports that point at other materials or textures. For mesh .uassets, record imports of material assets. `.usf`/`.ush` references are not resolved in v1.
   - Unresolved paths (missing file, path outside the project) become a "broken link" flag on the edge, not an error.
   - Links are derived data. They use the same derived/override model as tags (step 4): re-analysis replaces derived links and never removes or changes a user-added or user-removed link.

3. **Show them in the UI.**
   - Asset list filter: "Shaders" and "Materials" types, with an icon per kind. No thumbnail and no preview for shader source; a generic file icon only.
   - Asset detail panel: a "Uses materials" list on meshes and scenes, a "Used by" list on materials and shaders (reverse edges), with broken links marked.
   - "Open in external editor" uses the OS default app (Electron `shell.openPath`). GameGrid never shows the shader's text.

### What v1 does not do

- No reading, tokenizing, syntax highlighting or text display of shader source.
- No compiling, validating or rendering of shaders or material graphs.
- No parsing of Unity `.mat`/`.shadergraph` content (track by extension only; Unity is not a v1 engine).
- No material preview spheres or thumbnails.

### Safety rules for the link parsers

- Godot and Unreal readers run in a worker with a size cap and a time limit; on any failure the file stays tracked with `parseStatus: failed` and no edges.
- Never follow a path outside the project root. Never open a linked shader file.
- All file access goes through the storage adapter (step 2); no direct `fs` imports.

## Runbook mapping

| Runbook step | This area's work |
|---|---|
| 1 Scaffold | Nothing. License check must include the dependencies below. |
| 2 Storage adapter | Nothing new; link resolution uses adapter path mapping (`res://` and Unreal `/Game/` to project-relative paths). |
| 3 Scanning + indexing | Extension -> `kind`/`engine` mapping table; shader files hashed, never read further. |
| 4 Data model | `AssetLink` collection (from, to, linkType, source: derived/override, broken flag). Tests that re-analysis keeps overrides. |
| 5 Metadata + thumbnails | glTF `listMaterials()` gives material names inside GLBs; record as embedded material names (no file link). |
| 6 Engine parsers | Godot ext_resource/material reading; Unreal header class + imports. Fuzz tests. Gate "no code files are parsed" applies to shaders. |
| 7 Preview | Nothing for shaders. UI list/detail views and the "no preview" state. |
| 8 Local git | Nothing specific; shader files show in commit file lists like any file. |

## Dependencies and licenses

| Dependency | Use | License | Notes / flags |
|---|---|---|---|
| godot_parser | Read .tscn/.tres | MIT | **Python library.** The stack is Node/Electron. Either bundle a Python runtime (packaging cost) or write a small TS reader for the `[ext_resource]`/`[sub_resource]` sections. Recommend the TS reader; the format is simple INI-like text. |
| UAssetAPI | Read .uasset headers | MIT | **C#/.NET.** Needs a bundled .NET helper process. Alternative: a minimal TS header reader for the name map and import table only. Owner decision (open question 3). |
| CUE4Parse | Alternative Unreal reader | Apache-2.0 | C#; broader but heavier. Apache-2.0 is MIT-compatible (keep NOTICE). |
| @gltf-transform/core | Material names inside GLB | MIT | Already planned for step 5. |
| Node `crypto` | Checksums | Node (MIT) | Built in. |

No GPL or proprietary dependency is needed for v1. No Shotgun Toolkit code. No FBX SDK. Licenses are as listed in the context package; re-verify at install time.

## Tests (v1)

- Extension mapping: every listed extension maps to the right `kind`/`engine`; unknown extensions stay generic.
- "Never opened" check: a test spy on the storage adapter asserts that no shader-source file is read except by the hasher stream.
- Godot fixtures: a scene using a `ShaderMaterial` with an external `.gdshader`, a `StandardMaterial3D` sub-resource, a `.tres` material, a missing shader path (broken link), a `res://` path that escapes the root (rejected).
- Unreal fixtures: a Material, a MaterialInstanceConstant that imports its parent, a static mesh importing two materials, a truncated header, a random-bytes file renamed to .uasset.
- Fuzz: malformed .tres/.tscn and .uasset inputs never throw out of the worker and never hang past the time limit.
- Overrides: the user adds a link and removes a derived link; re-analysis keeps both choices.
- Watcher: renaming a shader file marks dependent edges broken, then re-resolves when the path is restored.
- UI: shader detail shows metadata and "Used by" with no content pane (component test).

## After v1: options for shader and material preview (not approved)

These need the owner to widen the scope first. Rough order of cost:

1. **Read-only source view (low cost).** Show shader text with syntax highlighting (e.g. Shiki, MIT, or CodeMirror 6, MIT). Breaks the "never display code" rule, which is why it needs a decision. Size limit and plain-text fallback.
2. **Shader dependency graph (low-medium).** Parse `#include` lines (GLSL/HLSL/USF, Godot `#include "res://..."`) only, to link shader files to their includes. Light parsing; no compile.
3. **Material parameter summary (medium).** Godot: list `shader_parameter/*` values and texture slots from .tres. Unreal: list texture parameters from MaterialInstance exports (needs export parsing beyond headers). Show as a table, no rendering.
4. **Preview sphere for simple materials (medium-high).** Map Godot StandardMaterial3D / glTF PBR values to a Three.js `MeshStandardMaterial` on a sphere. Covers PBR materials only; custom shaders show "not previewable".
5. **Custom shader preview (high, risky).** Translate Godot shader language or GLSL to WebGL GLSL/WGSL (e.g. via naga, MIT/Apache-2.0, through WASM) and render on a sphere. Many engine built-ins won't map; expect partial support. Unreal .usf and material graphs cannot be rendered without the engine.
6. **Engine-side export (medium, Unreal).** Extend the planned "export step in the user's own Unreal install" to bake material thumbnails to PNG, then show the PNG. Fits the existing Unreal preview approach and avoids reimplementing the engine.

Recommendation if the owner widens scope: 3 and 6 first (useful, low risk), then 4. Avoid 5 unless there is real demand.

## Open questions for the owner

1. Is hashing shader files (reading bytes for a checksum only) acceptable under "don't parse code files"? This plan assumes yes.
2. Should Unity `.mat` and `.shadergraph` be tracked at all in v1, given Unity is not a listed engine?
3. Godot and Unreal readers: write small TypeScript readers, or bundle Python (godot_parser) and .NET (UAssetAPI) helpers? This affects packaging for every area using those parsers, so decide it once with the engine-parser areas.
4. Should `.res` (binary Godot resources) be tracked as material files without links, or skipped?
5. After v1: do you want to widen scope to any preview option above? Which first?
6. Should broken material links show as a warning badge in the main asset list, or only in the detail panel?
