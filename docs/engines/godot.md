# Godot 4 formats: reference and review notes

> **Status (2026-12-05): built in 1.0–1.2 (`godot` v7, `godot-shader` v1, `godot-sidecar` v2).** See the as-built section at the bottom of this page and [../architecture/engine.md](../architecture/engine.md), [../architecture/analysis.md](../architecture/analysis.md), [../architecture/references.md](../architecture/references.md), and [../architecture/preview.md](../architecture/preview.md). Sections 1–6 preserve the original pre-1.0 reference notes.

Author: Godot Engine specialist session. Audience: the Engine-specific File Types session (parser owner) and reviewers.
Written from memory of Godot 4.x source and docs; **no real Godot export was read** (A9 is open). Everything marked **(unverified)** must be checked against a real file or the Godot source (`resource_format_text.cpp`, `variant_parser.cpp`) before code depends on it.
Contract: `docs/contracts/step-6-engine.md` §2. Scope: `docs/areas/engine-file-types.md`.

## 1. File types

| File | What it holds | GameGrid v1 |
|---|---|---|
| `.tscn` | Text scene: header, `ext_resource`, `sub_resource`, `node`, `connection`, `editable` sections | Parse |
| `.tres` | Text resource (materials, SpriteFrames, themes, Animation, etc.): header, ext/sub resources, one `[resource]` section | Parse |
| `.scn`, `.res` | Binary forms of the above (magic `RSRC`, or `RSCC` when compressed) **(unverified magic)** | Track as File only; no parse. Should return a clean "binary, unsupported" result, not an error. |
| `.import` | Sidecar next to each imported source file (e.g. `foo.png.import`). INI-like (ConfigFile): `[remap]` with `importer`, `type`, `uid`, `path="res://.godot/imported/foo.png-<md5>.ctex"`; `[deps]` with `source_file`; `[params]`. | Out of v1 beyond optional source/uid read. Never trust `path`. |
| `.uid` | Godot 4.4+: sidecar for scripts/shaders (`foo.gd.uid`), a single line `uid://...`. Not for scenes/resources (their uid is in the header). **(unverified exact version)** | Optional: read as plain text, one line, for uid resolution. |
| `project.godot` | ConfigFile (INI-like) with `config_version`, `[application]` (`config/name`, `run/main_scene`, `config/features`), `[autoload]`, `[input]`, etc. `config_version=5` is Godot 4. | Used to locate the project root (`res://`). May read `config/name`, `config_version`, `config/features` (contains the engine version e.g. `PackedStringArray("4.3", "Forward Plus")`). Values use variant syntax, but there are no section header attributes. |
| `.godot/` | Editor cache: `imported/` (converted textures/meshes, `.ctex`, `.mesh`, `.md5`), `uid_cache.bin`, `global_script_class_cache.cfg`, `editor/`, `shader_cache/`. Regenerated; normally git-ignored. | **Skip entirely.** Scanner should exclude the folder (derived, large, binary, may be stale). Never follow `.import` `path=` into it. |
| `.gd`, `.cs` | Script code | Never read (hard rule). Their `.uid` files are fine. |
| `.gdshader`, `.gdshaderinc` | Godot 4 visual shader assets | Carved out of `CODE_FILE_EXTENSIONS` (2026-12-04 decision): analyzed by `godot-shader` (`src/engine/godot/shaderParse.ts`) and live-previewed in WebGL2 (`shaderTranspile.ts`), never storing raw source in `file-metadata`. |
| `.material` | Text material resource (`gd_resource`) | Parsed alongside `.tscn`/`.tres` by `godot` analyzer v7. |

Other files share the text format (`.theme`, `.material`, `.anim`, all `gd_resource`), but **only `.tscn`/`.tres` are in the v1 contract.** `.tres` resources can contain embedded sub_resources of any type (e.g. a `ShaderMaterial` embeds a `Shader` with a `code` property).

## 2. How `res://` and `uid://` resolve

- `res://` = the folder containing `project.godot`. A scene at `res://levels/a.tscn` referencing `res://models/x.glb` means `<root>/models/x.glb`, **not** relative to the scene. The contract says to resolve through `resolveSibling` with a path relative to the scene's folder: compute `relative(sceneDir, root + path)` after normalising; this is correct as long as the result never leaves the source root.
- No `project.godot` found: all `res://` refs stay unresolved (`fileRecordId: null`). Not an error. Nested projects: nearest ancestor wins (a subfolder with its own `project.godot` is a separate project).
- `user://` = per-user app data, outside the project. Always unresolved.
- `uid://` strings look like `uid://c8k2xq3v4n5ab` (lowercase alphanumerics after the prefix; exact alphabet **unverified**). A UID is a stable ID for a resource: the scene/resource header carries its own (`uid="uid://..."`), and `ext_resource` carries `uid` **plus** `path`. Godot prefers the uid and falls back to `path` if the uid is unknown (and repairs the path on save). For imported source files (png/glb) the uid lives in `<file>.import` `[remap] uid=`. For scripts in 4.4+, in `<file>.uid`.
- v1 policy (contract): resolve by `path` only; `uid://` stays unresolved. Consequence: a file moved outside the editor keeps a valid uid but a stale path, which shows as unresolved. Present it as "missing", not "broken".
- An `ext_resource` with only `uid` and no `path` may occur in hand-edited files **(unverified)**; handle as unresolved.
- Godot paths are case-sensitive in packs (the Windows editor is lenient). Try exact match first; do not silently case-fold.

### As built (references, uids, sidecars; analyzer v7, `godot-shader` and `godot-sidecar`)

- **res:// to a reference.** The analyzer reports each ext resource as a reference with `targetPath` relative to the folder source's root (the scene's folder minus the `up` folders of the nearest `project.godot`, plus the `res://` remainder), `scope` = the project folder relative to the source root, and `targetKey` = the ext resource `uid`. The store resolves by path, then case, then scoped key ([references](../architecture/references.md)); a file moved outside the editor is therefore found by its uid when its `.import` or `.uid` carries it. A literal `%` stays in the path (res:// is not percent-encoded; the older `fileRecordId` lookup still refuses it). Names the store refuses (control/bidi characters, `\`, `:`, or over `REFERENCE_LIMITS.path`) increment `metadata.rejectedReferences` instead of vanishing silently. Without a `project.godot` only the key is reported.
- **uid keys.** A scene or resource declares its own project-scoped header uid; an `.import` declares the uid of the file beside it; a `.uid` declares the uid of the script or shader beside it (`ownerPath` = the sidecar's path without its last extension). Verified against the owner's repos (read-only, 2026-12): `.import` has `[remap]` with `importer`, `type`, `uid` and `[deps]` `source_file`, with `path=` pointing into `.godot/`; `.gd.uid`, `.cs.uid`, `.gdshader.uid` and `.gdextension.uid` hold one `uid://` line plus a newline; `ext_resource` lines carry `uid` before `path`; uids seen are lowercase letters and digits, 12 to 13 characters; an inherited scene's root is `[node name="X" instance=ExtResource(...)]` without `parent` (a `unique_id` attribute may sit between; the reader accepts it). Not verified: a `.uid` without a trailing newline, or with a byte order mark (both are tolerated).
- **Godot 3 has no uids.** Its `.import` files and scene ext resources carry none, so links in a Godot 3 project resolve by path only and the moved-by-id state never applies.
- **Kinds.** `inherits` (root node instances it), `instances` (another node does), `script` (ext type `Script` or `CSharpScript`, or a `.gd` or `.cs` path; never opened), `shader` (`Shader`, `ShaderInclude`, or `.gdshader`/`.gdshaderinc`), `material` (`*Material*` or `VisualShader`, or `.material`), `texture` (`Texture2D`, `CompressedTexture2D`, `ImageTexture`, `Cubemap`, `Texture3D`, `TextureLayered`, `PortableCompressedTexture2D`), and `uses`. `include` comes from `godot-shader` (`#include` directives, `res://` or relative), and `import-of` and `uid-of` come from sidecars.
- **Sidecars are analyzed although hidden.** `.import` and `.uid` stay out of the Files list (`godot-import`, `godot-uid` in `src/lib/engineFiles.ts`), but their analyzer runs: they are the only place a moved file's uid is written. `foo.gd.uid` is not code (`isCodeFile` looks at the last extension, `.uid`), so classification, the runner and FileAccess let it through; `foo.gd` itself is still never read. Separately, `src/engine/godot/glbImport.ts` (`glbImportClipNames()`, 1 MiB cap) reads saved animation clip names from `.glb.import` text for `clipMatches.ts`.

## 3. Text format details

### Lines and sections
- UTF-8 (tolerate BOM). Line endings `\n`; tolerate `\r\n`.
- First non-empty line is the header: `[gd_scene load_steps=4 format=3 uid="uid://abc"]` or `[gd_resource type="StandardMaterial3D" load_steps=2 format=3 uid="uid://..."]`.
- Sections: `[ext_resource type="PackedScene" uid="uid://x" path="res://a.tscn" id="1_ab12c"]`, `[sub_resource type="BoxMesh" id="BoxMesh_x1"]`, `[node name="Root" type="Node3D"]`, `[node name="Mesh" type="MeshInstance3D" parent="."]`, `[node name="Inst" parent="." instance=ExtResource("1_ab12c")]`, `[connection signal="..." from="..." to="..." method="..."]`, `[editable path="Inst"]`, and in `.tres` `[resource]`.
- Header attributes are `key=value` pairs separated by spaces inside one `[...]`. A header can contain `]` inside a quoted string or an array value (`groups=["a", "b"]`). **Find the closing bracket with a quote- and nesting-aware scan, never `indexOf("]")` or `[^\]]*`.**
- After a header come `property = value` lines until the next header at the start of a line. Property names may contain `/` (`metadata/foo`, `script/source`, `shader_parameter/color`, `surface_material_override/0`).
- Nodes: no `parent` = scene root (first node). `parent="."` = child of root; otherwise a path from root (`"A/B"`). Instanced scenes: `instance=ExtResource("id")` and no `type`. `owner`, `index`, `groups`, `unique_id` (4.4+, **unverified**) may appear.
- `;` starts a line comment outside strings **(unverified in all contexts)**.

### Values
- Literals: `null`, `true`, `false`, ints, floats (`1.5`, `-3e-4`, `inf`, `-inf`, `nan`), strings, `&"StringName"`, `^"NodePath"`, arrays, `{ dict }`.
- Constructors: `Vector2(1, 2)`, `Color(...)`, `Transform3D(...)`, `PackedByteArray(...)`, `PackedVector3Array(...)`, `Object(Type, "prop": value, ...)`, `ExtResource("id")`, `SubResource("id")`. They nest and contain commas, parens and strings. Opaque skip = balanced-paren scan, string-aware.
- Typed arrays `Array[int]([1, 2])`, `Array[ExtResource("1_x")]([...])` and typed dictionaries (4.4+) **(unverified exact forms)**. `PackedByteArray("base64...")` also exists **(unverified)**.
- Arrays, dicts and Packed arrays may span multiple lines in `.tres`. Real meshes produce single lines of megabytes (`LIMITS.lineChars` matters).
- Whether trailing commas are legal in dicts/arrays is **unverified**; accept both.

### Strings and escaping
- Double-quoted only. Escapes: `\"`, `\\`, `\n`, `\t`, `\r`, `\b`, `\f`, `\a`, `\v`, `\uXXXX`, `\UXXXXXX`. Unknown escape: Godot likely keeps the character **(unverified)**; do not throw.
- **Strings may contain raw newlines** (no triple quotes; a literal line break inside the quotes). This is the main trap: built-in `script/source` and shader `code` are emitted as real multi-line strings, and lines like `[node name="x"]` can appear at line start *inside* the string. A line-based splitter mis-parses. The tokenizer must carry "in string" across lines.
- `\"` never ends a string; `\\"` does. Consume escape pairs left to right, never look back.
- Unterminated string at EOF → `EngineParseError`.

### Format versions
- **Godot 3.x**: `format=2`, integer ids (`ExtResource( 1 )` with inner spaces), `Resource("res://x")`, no `uid`, `PoolVector3Array`, node types such as `Spatial`; `config_version=4`.
- **Godot 4.x**: `format=3`, `uid` in header and ext_resource, string ids (`"1_abc12"`, `"BoxMesh_x1"`), `Packed*Array`. `load_steps` is advisory and absent in newer builds (4.4+, **unverified**): never require or trust it.
- **Format 4: unverified.** I believe 4.x writes `format=3`; `format=4` may exist in dev builds. Treat formats outside {2,3} as best-effort parse, record the number, and flag it in metadata. Do not reject.
- Inherited scenes: root node has `instance=` and no `type`, so `rootType` can be undefined.

### IDs
- ids are strings, unique per file. Duplicates or undefined references in corrupt files must not crash (pick first-wins or last-wins and test it). Do not require definition order.

## 4. Where code can hide (parser must skip the bodies)

1. `[sub_resource type="GDScript"]` with `script/source = "<code>"` (built-in scripts): multi-line, with `[`, `]`, escaped quotes, header-lookalike lines.
2. `[sub_resource type="Shader"]` / `ShaderInclude` with `code = "<shader>"`; referenced from a `ShaderMaterial`.
3. `VisualShaderNodeExpression` (`expression = "<code>"`) and VisualShader custom code **(unverified property names)**.
4. A `[resource]` section whose type is `GDScript`/`Shader` in a `.tres` (rare).
5. `script = ExtResource("...")` on nodes is a path only. Record it as a script ref, never open it. C# scripts appear as `CSharpScript` ext resources, same rule.
6. Skip by **property name regardless of resource type**: `script/source`, `code`, `source_code`, `expression`, `custom_code`. Also never store any string value over a size cap in metadata.
7. "Skip" means consume the string token and store nothing, not decode-then-discard. Never log it, and never put it in `EngineParseError.reason` (offsets are fine).

Test point: the marker string must be absent from metadata, tags, error messages, logs, and Zod output.

## 5. Edge cases for step-6 fixtures (synthetic only)

Valid or tricky:
1. Header only; one root node; zero nodes; empty file; `.tres` with no `[resource]`.
2. Header with and without `uid` and `load_steps`; `format=2` with `ExtResource( 1 )`.
3. MeshInstance3D + `.glb` ext resource resolving to a File record; stale path with valid uid (unresolved).
4. Inherited scene (root `instance=`, no `type`); instanced child scene.
5. GDScript `script/source` multi-line containing `[node name="Fake"]` at line start, `\"`, `\\"`, `]`, and the marker string.
6. Shader `code` likewise, plus a `ShaderMaterial` referencing it.
7. Non-code multi-line string (`text = "a` newline `b"`).
8. Header with `]` inside a quoted value and inside an array (`groups=["x]", "y"]`).
9. `SpriteFrames` `.tres` with nested arrays/dicts (`&"default"`, `ExtResource` textures, floats).
10. Typed arrays, `Object(...)`, a multi-MB single-line `PackedVector3Array`, a multi-line array.
11. Numbers: `inf`, `-inf`, `nan`, `1e-5`, `-0`, ints above 2^53.
12. `;` comments, blank lines, `\r\n`, BOM, no trailing newline.
13. Unicode and space-containing node names and paths.
14. Duplicate ids; `ExtResource` to an undefined id; `parent` pointing at a missing node; node named `__proto__` or `constructor`.
15. Binary `.scn` renamed `.tscn` (`RSRC`, NUL bytes) → `EngineParseError`.

Hostile paths (all give `fileRecordId: null`, never throw, never escape): `res://../../x.glb`, `res://a/../../x`, `res:///abs`, `res://C:/x`, `res://\\server\share`, `file:///...`, `user://x`, backslashes, NUL in path, 10k-char path, sibling-prefix trick (`/proj` vs `/proj-evil`), no `project.godot`, nested `project.godot`.

Hostile structure: 10k nested `[`/`(`/`{`; 300k sections; one line over `lineChars`; unterminated string/header; stray `]`; `[` mid-line; 1M escapes; invalid `\u` hex and surrogates; truncation at every offset; random byte flips. Check linear time (no nested-quantifier regexes).

## 6. Review checklist: mistakes to watch for

- Splitting on `\n` first and parsing per line (breaks multi-line strings, leaks code lines as fake sections). Use an index scanner over the whole text.
- Treating `line.startsWith("[")` as a section start while a string or multi-line array/dict is open.
- Closing the header at the first `]`; parsing attributes with `split(" ")` or `split("=")`.
- Nested-quantifier regexes on untrusted text (ReDoS); `JSON.parse`, `eval` or `Function` on Godot values (not JSON: raw newlines, `\U`, `&""`, `^""`).
- Recursion without an explicit depth counter, or counting depth only for arrays and not constructors, dicts and `Object(...)`.
- Decoding code strings before skipping them; skipping only `GDScript`/`Shader` types and missing `ShaderInclude`, expression nodes, or `script/source` on other types.
- Echoing source text in `EngineParseError.reason`, in Zod error messages (they can include received values), or via `JSON.stringify(doc)` in logs.
- Resolving `res://` relative to the scene file instead of the project root; not normalising `..` before the escape check; `startsWith(root)` without a separator; accepting backslash or drive forms; double percent-decoding.
- Following `.import` `path=` (points into `.godot/`) or treating `uid://` as a file path.
- Requiring `type` on nodes (inherited scenes), `uid`, or trusting `format`/`load_steps`; throwing on an unknown constructor instead of an opaque skip.
- `has-mesh` coverage: the contract lists `.glb/.gltf/.mesh/.res`. Godot also imports `.obj`, `.fbx`, `.dae`, `.blend` as `PackedScene` and `.obj` as `ArrayMesh` **(unverified)**. Extension match must be case-insensitive.
- `animated` tag inferred from names or strings instead of node/resource types.
- Plain-object maps keyed by untrusted names (`__proto__`, `constructor`) for `nodeTypes` and id tables: use `Map` or `Object.create(null)`. Nodes without `type` must not count under "undefined".
- Non-deterministic output (key order, reordered ids); `parseInt` on `format` yielding NaN stored as `null`.
- Quadratic performance on 30 MB input: char-by-char concatenation, backward scans for escapes, giant `split` arrays.
- The scanner or analyzer reading `.godot/` or code files; `.uid` files mistaken for code (they are one line of text).

## 7. Open questions for the owner

1. Support Godot 3 (`format=2`, `config_version=4`) in v1, or Godot 4 only? Tolerating it is cheap.
2. Resolve `uid://` in v1 via headers, `.import` and `.uid`? Done in 1.1 through the reference store (see the as-built note in section 2); the analyzer's own `fileRecordId` still resolves by path only.
3. Exclude `.godot/` from scanning entirely? Show `.import` and `.uid` as plain tracked Files, or hide them?
4. List `.scn`/`.res` as tracked Files with an "unsupported binary" note and no tags?
5. A9: Godot is MIT, so a tiny real project from your own install is probably fine to commit once the assets are yours. Can you provide one? It would settle every unverified point above (format numbers, typed-array forms, `load_steps` in 4.4+).
6. Which Godot 4.x versions must v1 support? Fixtures should cover the oldest and newest.
7. Extend `has-mesh`/`has-sprite` to `.obj`/`.fbx`/`.dae`/`.blend` references and `ArrayMesh`/`Texture2D` ext resources?

## 8. As-built notes (analyzer v7, 3D scene composition, materials, shaders & `SpriteFrames`)

- **`.tscn` 3D scene composition (`src/engine/godot/parse.ts`, `scene3d.ts`, `material.ts`, `src/preview/godotScene.ts`, `src/components/preview/godot/buildGodotScene.ts`, `SceneViewer.tsx`)**:
  - `parseGodotText(..., { keepScene3d: true })` (opt-in, default `false` so non-scene parses stay unchanged) recognizes `Transform3D`, `Basis` and `Quaternion` in `NUMERIC_CTORS` and retains an allowlisted set of 3D node properties (`transform`, `position`, `rotation`, `scale`, `quaternion`, `visible`, `mesh`, `material_override`, `surface_material_override/0`, `material/0`, `light_color`, `light_energy`, `omni_range`, `spot_range`, `spot_angle`, `shadow_enabled`) plus primitive-mesh and PBR material sub-resources, while continuing to consume and drop `CODE_KEYS` and `CODE_TYPES`.
  - `extractGodotScene3d()` (`MAX_SCENE_NODES` = 256, `MAX_SCENE_MATERIALS` = 32) extracts a pruned, JSON-safe 3D node hierarchy (`metadata.scene3d` in `godot` analyzer v7, or `null` when a scene has no 3D meshes or instanced sub-scenes): primitive meshes (`BoxMesh`, `SphereMesh`, `PlaneMesh`, `QuadMesh`, `CylinderMesh`, `CapsuleMesh`, `TorusMesh`, `PrismMesh`), 3D lights (`DirectionalLight3D`, `OmniLight3D`, `SpotLight3D`), and material priority (`material_override` -> `surface_material_override/0` -> `material/0` -> mesh `material`), sharing `extractGodotPbrProps()` with `material.ts`.
  - `godotSceneSource()` (`GodotSceneSource`, `kind: 'godot-scene'`) expands nested `.tscn` sub-scene instances with cycle protection and caps (`MAX_SCENE_NESTING_DEPTH` = 4, `MAX_SCENE_TOTAL_SUBSCENES` = 32, `MAX_SCENE_TOTAL_NODES` = 512, `SCENE_MODEL_MAX_BYTES` = 128 MiB), resolving external 3D models (`.glb`, `.gltf`, `.fbx`, `.obj`, `.stl`, `.ply`, `.dae`) and inline/external PBR materials and textures (keeping the pre-v7 first-resolved-`.glb` fallback when `scene3d` is absent).
  - `SceneViewer` (`buildGodotScene.ts`) renders the composed Three.js scene with `ViewportControls`, Compare camera `SyncBus`, a segmented `Studio lights` / `Scene lights` toggle when scene lights exist, empty-scene status handling, and summary/missing-asset notices.
- **Materials (`src/engine/godot/material.ts`, `src/preview/godotMaterial.ts`, `src/components/preview/godot/MaterialViewer.tsx`, `proceduralTextures.ts`)**:
  - `godot` analyzer v7 accepts `.tscn`, `.tres` and `.material`, extracting structured `material` metadata for `StandardMaterial3D`, `ORMMaterial3D`, `CanvasItemMaterial`, `ProceduralSkyMaterial`, `PanoramaSkyMaterial`, `PhysicalSkyMaterial`, `ShaderMaterial`, `VisualShader`, `FogMaterial` and `ParticleProcessMaterial`, plus procedural `GradientTexture1D`, `GradientTexture2D` and `NoiseTexture2D` sub-resources.
  - Derived tags: `material`, `godot-material`, `material:pbr`, `material:orm`, `material:canvas`, `material:sky`, `material:shader-backed`, `material:visual-shader`, `material:unlit`, `material:alpha-blend`, `material:alpha-mask`, `material:double-sided`, and `material:missing-textures` (when an external texture fails to resolve in a project with `project.godot`).
  - `MaterialViewer` previews PBR, Canvas and Sky materials on an interactive 3D sphere/cube/quad with external textures (including decoded TGA, DDS, BMP and TIFF via `/files/:id/image`), procedural gradient/noise synthesis on CPU, and missing-slot reporting.
- **Godot 4 shaders & `ShaderMaterial` (`src/engine/godot/shaderParse.ts`, `shaderTranspile.ts`, `src/analysis/godotShader.ts`, `src/preview/godotShader.ts`, `src/components/preview/godot/ShaderViewer.tsx`)**:
  - Per the 2026-12-04 decision (`docs/decisions.md`), `.gdshader` and `.gdshaderinc` are carved out of `CODE_FILE_EXTENSIONS` as visual shader assets; `.gd`, `.cs`, `GDScript`, `VisualShaderNodeExpression` and non-Godot shader source remain strictly excluded. `parseGodotText()` retains bounded `[sub_resource type="Shader"]` `code` (up to `SHADER_LIMITS.maxBytes` = 256 KiB) in memory only so `ShaderMaterial` `.tres` files can be analyzed and previewed, and never writes raw shader source into `file-metadata`.
  - `godot-shader` (v1) extracts `shaderType` (`spatial`, `canvas_item`, `sky`, `particles`, `fog`), `renderModes`, `includes`, `uniforms` (type, `global`/`instance` qualifier, hints, range, default), `entryPoints`, `usesTime`, `usesScreenTexture`, `compatibility` (`full` / `partial` / `unsupported`) and `compatibilityNotes`, emits `include` references, and applies tags `godot`, `godot-shader`, `shader:include` / `shader:<type>`, `shader:animated`, `shader:unshaded`, `shader:screen-reading`.
  - `transpileGodotShader()` translates `spatial`, `canvas_item` and `sky` shaders cleanly to WebGL2 (GLSL ES 3.00) with `#include` expansion (`maxIncludeDepth` 8, `maxTotalIncludeBytes` 256 KiB), varying routing and automatic GPU loop iteration guards (TDR protection). `ShaderViewer` provides live uniform sliders/color pickers and up to 10 linked `ShaderMaterial` presets.
  - **`SpriteFrames` playback (`src/engine/godot/spriteFrames.ts`, `src/preview/index.ts`, `src/components/preview/SpritePlayer.tsx`, `src/runtime/fileResponse.ts`)**:
    - `extractGodotSpriteFrames()` (`MAX_SF_ANIMATIONS` 64, `MAX_SF_FRAMES` 1024) reads the real `animations` array from `SpriteFrames` `.tres` files: animation `name`, `speed` (clamped 1–60 fps, default 5), `loop` (`loop` vs `once`), relative per-frame `duration`, and `AtlasTexture` sub-resource `Rect2`/`Rect2i` crop regions (`frameRegions`).
    - `SpritePlayer` plays multi-animation `SpriteFrames` with an animation selector, live loop toggle, clickable frame strip, variable frame durations and `AtlasTexture` sub-region cropping. `/files/:id/thumbnail` delegates `SpriteFrames` `.tres` files via `resolveGodotSpriteFramesThumbnail()` to the resolved first frame texture.
- **Wave 4B v1.3 scene/diagnostic depth (`src/engine/godot/{parse,scene3d}.ts`, `src/analysis/{godot,godotSidecar}.ts`, `src/components/preview/godot/{buildGodotScene,SceneViewer}.tsx`, `src/preview/poster.ts`, `src/runtime/posters.ts`, `src/components/app/PosterRenderer.tsx`)**:
  - `extractGodotScene3d()` & `buildGodotScene()` support CSG primitives (`CSGBox3D`, `CSGSphere3D`, `CSGCylinder3D`, `CSGTorus3D`, `CSGPolygon3D`) and `WorldEnvironment` sky/ambient cues. `SceneViewer` provides a collapsible scene-tree outliner (`data-testid="godot-scene-outliner"`).
  - `.tscn` 3D scenes generate 512 px / 256 px posters via the hidden poster renderer when `scene3d` exists (`isPosterable()`).
  - `godot` and `godot-sidecar` extract bounded `project.godot` / `.import` diagnostics surfaced in `GodotFactsCard` (`godotFactsView.ts`).
- **Analyzer v10 — 2D/UI/TileMap scenes, expanded 3D nodes, Godot 3 aliases, `.escn` (`src/engine/godot/{parse,scene2d,scene3d,material}.ts`, `src/preview/{godotScene,godotScene2d,index}.ts`, `src/components/preview/godot/GodotScene2dViewer.tsx`, `src/components/preview/scene3d/{buildScene3d,SceneViewer}.tsx`)**:
  - Added `.escn` to `FILE_FORMATS`, `GODOT_EXTS`, `godotAnalyzer`, `getPreviewSource`, and `posters.ts`.
  - **2D / UI / TileMap (`godot-scene-2d`)**: `extractGodotScene2d()` extracts `Node2D`, `CanvasLayer`, `Sprite2D`/`Sprite`, `AnimatedSprite2D`/`AnimatedSprite`, `TileMapLayer`/`TileMap` (decoding Godot 4.3+ `tile_map_data` `PackedByteArray`, both numeric and base64 forms, plus inline/external `TileSet` `.tres`), `Polygon2D`, `Line2D`, `CollisionShape2D`/`CollisionPolygon2D`, `Camera2D`, and `Control` UI trees (with anchors, offsets, StyleBoxFlat fills, labels, buttons, progress bars, inputs). Previewed in `GodotScene2dViewer` with pan/zoom, grid/guides/labels toggles, and scene-tree outliner.
  - **Expanded 3D (`scene-3d`)**: added `Sprite3D`, `AnimatedSprite3D`, `Label3D`, `TextMesh`, `TubeTrailMesh`, `RibbonTrailMesh`, `Decal`, `MultiMeshInstance3D` (instance transforms), `GridMap` (packed int32 cell placement), `CollisionShape3D`/`CollisionShape` (toggleable wireframe colliders; collider-only prefabs preview cleanly), CSG subtraction wireframe distinction (`operation = 2`), external `.tres` primitive meshes and `Environment` + `Sky` resources, Godot 3.x aliases (`Transform`, `SpatialMaterial`, `DirectionalLight`/`OmniLight`/`SpotLight`, `CSGBox`–`CSGPolygon`, `MultiMeshInstance`, `CollisionShape`), and FuncGodot `.tscn` wrapper delegation to `quake-map` when no 3D/2D scene geometry exists.
  - New tags: `godot-2d`, `godot-ui`, `has-tilemap`, `has-csg`, `has-collider`; `has-mesh` covers `MeshInstance`, `MultiMeshInstance*`, `GridMap`, and `CSG*`; `has-sprite` covers `Sprite`/`AnimatedSprite`.
- **File page & tests**:
  - `src/components/app/GodotFactsCard.tsx` (`src/components/app/godotFactsView.ts` `scene3dFacts()`) shows scene/resource/material/shader facts — including `3D composition` counts (meshes, instanced scenes, lights, inline materials), `project.godot`/`.import` diagnostics and cap warnings — above `UsesPanel` and `UsedByPanel`, with raw analyzer JSON folded under Technical details.
  - Covered by `tests/int/engine-godot-unit.int.spec.ts`, `engine-godot-scene3d.int.spec.ts`, `preview-godot-scene.int.spec.ts`, `engine-godot-material.int.spec.ts`, `engine-godot-shader.int.spec.ts`, `godot-spriteframes.int.spec.ts`, `preview-godot-material.int.spec.ts`, `godot-links.int.spec.ts`, `godot-links-ui.int.spec.ts`, `runtime-godot-links.int.spec.ts`, `real-godot-gm.int.spec.ts`, and `tests/e2e/godot-material-shader.e2e.spec.ts` (including 3D `SceneViewer` composition E2E).
