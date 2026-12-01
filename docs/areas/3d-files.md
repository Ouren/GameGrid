# Area: 3D Files

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/analysis.md](../architecture/analysis.md), [docs/architecture/engine.md](../architecture/engine.md), [docs/architecture/preview.md](../architecture/preview.md). Where they differ, the code and the architecture page win.

Owner area for 3D model ingestion, derived previews and derived tags in GameGrid v1.
Sources: `gamegrid-context-package.md` (sections 2 "3D formats", 3, 5 "Auto-derived 3D tags (T6)", 6, 9) and `.claude/plans/v1-loop-runbook.md`.
Anything marked **UNVERIFIED** must be checked against primary docs or by a spike before code relies on it.

## 1. Scope

| Tier | Formats | v1 behaviour |
|---|---|---|
| 0 (derived, every 3D version) | n/a | Preview GLB (optimized with glTF-Transform), poster PNG/WebP. Turntable video is optional and **not v1-required** (it needs FFmpeg, see open questions). |
| 1 (v1, browser-native) | `.glb`, `.gltf` (+ external `.bin`/images), `.fbx`, `.obj` + `.mtl`, `.stl`, `.ply` | Parse, derive tags, build Tier 0 outputs, preview in Three.js. |
| 2 (after v1) | USD/USDZ, Alembic, DAE, 3DS, 3MF | **Not in v1.** Server-side converters in optional worker images. Until then these files are treated like Tier 3 (tracked, no preview). Only noted here. |
| 3 (track only) | `.ma`, `.mb`, `.max`, `.c4d`, `.ztl`, `.spp`, `.uasset` | Tracked, versioned, hashed, user-tagged. No parsing, no preview, no derived tags beyond file-level facts (size, extension, mtime, hash). `.uasset` previews come only via the Unreal export step owned by the engine area. |

Out of scope: code files of any kind (scripts, shaders, `.osl`, material graphs embedded as code). If a 3D container references a shader file, we record the reference path only and never open it. Never bundle the Autodesk FBX SDK. Never copy Shotgun Toolkit code.

## 2. Pipeline

One job per file version, run off the UI thread (worker thread / utility process), behind an `AssetAnalyzer` interface so storage and execution stay swappable (adapter rule).

1. **Detect** by magic bytes first, extension second. GLB: `glTF` magic + version 2. FBX binary: `Kaydara FBX Binary  \0`; FBX ASCII: text header. PLY: `ply\n` then `format ascii|binary_*`. STL: ASCII starts `solid` but must still be checked against the binary size formula (`84 + 50*n`) because many binary STLs also start with `solid`. OBJ/MTL: text. Mismatch between magic and extension → tag `format_mismatch`, analyse by magic.
2. **Guard** (see section 6): size limit, timeout, memory cap.
3. **Parse to a common model**:
   - GLB/glTF: glTF-Transform `NodeIO` (read-only). External URIs resolved only inside the asset's own folder.
   - FBX: ufbx (WASM build, see open questions) preferred; Three.js `FBXLoader` as fallback.
   - OBJ/MTL, STL, PLY: Three.js `OBJLoader` + `MTLLoader`, `STLLoader`, `PLYLoader` run in Node with no DOM (texture loading disabled at this stage).
4. **Derive tags** (section 3) from the parsed model. For glTF this is computed on the source document, not the optimized preview, so optimization can't change counts.
5. **Validate** (glTF only): run Khronos glTF-Validator; store the report summary (error/warning counts, top N messages) as metadata. Validation errors do not block tagging; they set `gltf_valid=false`.
6. **Build preview GLB** (Tier 0):
   - glTF in → glTF-Transform pipeline: `dedup`, `prune`, `weld`, optional `simplify` above a triangle budget, texture resize to a max edge (e.g. 2048), `meshopt` compression. Draco is not used for output (decoder cost; meshopt is enough).
   - FBX/OBJ/STL/PLY in → Three.js scene → `GLTFExporter` (Node) → same glTF-Transform pipeline. **UNVERIFIED**: `GLTFExporter` in Node without a DOM for textures; spike needed.
   - Output stored through the storage adapter as a derived artifact keyed by source content hash + pipeline version. Re-run only when either changes.
7. **Poster image**: render the preview GLB in a hidden Electron `BrowserWindow` with WebGL (same Three.js stack as the viewer), auto-framed from bounds, neutral studio lighting, fixed 3/4 camera, 512×512 PNG, then thumbnail via the images area. Fallback if WebGL is unavailable: generic format icon + tag `poster_failed`.
8. **Persist**: derived tags into the derived-tag store (never touching user overrides, see 3.3), metadata JSON, artifact references, job status and errors.

Job states: `queued → analyzing → done | partial | failed`. `partial` means tags written but preview or poster failed.

## 3. Tag schema

### 3.1 Derived 3D fields (`model3d` metadata block)

| Key | Type | GLB/glTF | FBX | OBJ | STL | PLY |
|---|---|---|---|---|---|---|
| `animated` (tag) | bool | `listAnimations().length > 0` | anim stacks with ≥1 curve | no | no | no |
| `animation_count` | int | animations | anim stacks | 0 | 0 | 0 |
| `animation_names` | string[] (cap 50) | names | stack names | — | — | — |
| `skinned` (tag) | bool | any skin | any skin deformer | no | no | no |
| `bone_count` | int \| null | union of joints across skins | see 3.2 | null | null | null |
| `bone_count_method` | enum | `gltf_skin_joints` | `fbx_skin_clusters` \| `fbx_limb_nodes` | — | — | — |
| `morph_targets` (tag) | bool | any primitive `targets` | blend shape channels | no | no | no |
| `morph_target_count` | int | max targets on any mesh (also store total) | blend channels | 0 | 0 | 0 |
| `material_count` | int | `listMaterials()` | materials | MTL `newmtl` count | 0 | 0 |
| `texture_count` | int | `listTextures()` | textures referenced | MTL map refs | 0 | 0 |
| `missing_textures` | string[] | unresolved URIs | unresolved file refs | unresolved maps | — | — |
| `vertex_colors` | bool | `COLOR_0` present | colour layer | rarely | no | `red/green/blue` props |
| `mesh_count` | int | meshes | meshes | objects/groups | 1 | 1 |
| `triangle_count` | int | see below | after triangulation | after triangulation | facets | faces after triangulation |
| `non_triangle_primitives` | bool | any mode other than 4/5/6 | — | — | — | — |
| `bounds_local` | `{min:[x,y,z],max:[x,y,z]}` | union of POSITION min/max | computed | computed | computed | computed |
| `bounds_space` | const | `"local"` | `"local"` | `"local"` | `"local"` | `"local"` |
| `up_axis` / `unit_scale` | string / number \| null | glTF spec: Y-up, metres | from FBX global settings | null | null | null |
| `gltf_valid` | bool \| null | validator result | null | null | null | null |
| `parser`, `analyzer_version` | string | all | all | all | all | all |

**Triangle count with the primitive-mode caveat (glTF):** per primitive, `n = indices ? indices.count : POSITION.count`. Mode 4 TRIANGLES → `n/3`; 5 TRIANGLE_STRIP and 6 TRIANGLE_FAN → `max(n-2, 0)`; modes 0–3 (POINTS, LINES, LINE_LOOP, LINE_STRIP) contribute 0 and set `non_triangle_primitives=true`. The count is per mesh *definition*, not per instance; also store `triangle_count_instanced` (summed over the nodes that reference the mesh, including the `EXT_mesh_gpu_instancing` count). glTF-Transform has no documented helper for this, so we implement it.

**Bounds caveat:** the glTF spec requires POSITION accessor `min`/`max`, but they are **local to the mesh**. They ignore node transforms, skinning and morph displacement, and can be wrong in hand-edited files. v1 stores the union of local accessor bounds and labels it `local`. World-space bounds (the node hierarchy applied at rest pose) are a nice-to-have; if added, store them separately as `bounds_world`. For non-glTF formats we compute bounds from vertex data, with the same local meaning. If accessor min/max are missing or the validator flags them, recompute from data.

### 3.2 FBX bone-count caveat

FBX has no single "bone" concept. `LimbNode` nodes are skeleton nodes, but skinning is driven by skin-deformer clusters whose link can be **any** node (null, mesh or LimbNode). LimbNodes can also exist with no skinning at all (helpers, IK chains, unused rig parts). So:
- Primary: `bone_count` = number of distinct nodes linked by skin clusters across all skins (`bone_count_method = fbx_skin_clusters`). This matches glTF joint semantics and what an engine imports.
- If there are no skin deformers but LimbNodes exist: `skinned=false`, `bone_count` = LimbNode count, method `fbx_limb_nodes`, plus tag `skeleton_unskinned`.
- Store both raw numbers (`fbx_cluster_bone_count`, `fbx_limb_node_count`) so the UI can explain the difference.
- The FBXLoader fallback may give different counts from ufbx; `parser` (`ufbx` | `three-fbxloader`) records which one ran.

### 3.3 Derived vs override

Follows the runbook step 4 model: each tag has `source = derived | user`. Re-analysis rewrites only the `derived` rows for that version and `analyzer_version`. A `user` override (set or explicitly removed) always wins and is never deleted or changed by re-analysis. A user removal is stored as a tombstone override, so re-derivation can't bring the tag back.

### 3.4 Khronos validator coverage

The validator's **documented** output covers issues (errors, warnings, infos, hints) and an `info` block. What that `info` block holds in the npm `gltf-validator` JS build is **UNVERIFIED**. My understanding is that it reports fields such as `animationCount`, `materialCount`, `hasMorphTargets`, `hasSkins`, `hasTextures`, `drawCallCount`, `totalVertexCount`, `totalTriangleCount` and resource lists. If a spike confirms this, use those values **only as a cross-check** against our own glTF-Transform derivation (a test asserts they agree on the fixtures). Don't make the validator the source of truth, because:
- it doesn't cover FBX/OBJ/STL/PLY,
- it gives no bone count, morph-target count or bounds union,
- its triangle semantics (instancing, non-triangle modes) still need confirming.

## 4. Dependencies and licenses

Confirm every license below from the package's own `LICENSE` and `package.json` at install time (whoever owns the build step runs a license checker in CI).

| Package | Use | License | Notes |
|---|---|---|---|
| `three` (+ `examples/jsm` loaders: GLTF, FBX, OBJ, MTL, STL, PLY, GLTFExporter) | parsing, preview, poster render | MIT | Loaders are in-tree, same license. |
| `@react-three/fiber`, `@react-three/drei` | viewer UI | MIT | The viewer belongs to the preview area (step 7). |
| `@gltf-transform/core`, `/functions`, `/extensions` | reading, tag derivation, optimization | MIT | |
| `meshoptimizer` | meshopt compression, simplify | MIT | Used by glTF-Transform functions. |
| `gltf-validator` (npm) | glTF validation | Apache-2.0 | Compatible with an MIT core; keep the NOTICE. |
| ufbx | FBX parsing | MIT or public domain (dual) | C library. **No official npm/WASM package that I know of.** Needs our own build or a vetted community wrapper, whose license must also be checked. |
| `draco3d` | only for decoding `KHR_draco_mesh_compression` inputs | Apache-2.0 | Decode only. |
| `sharp` (images area) | poster resize/encode | Apache-2.0 | **Flag:** its prebuilt binaries bundle libvips (LGPL-3.0), dynamically linked. Usually fine for an MIT app, but the owner should sign off and we ship its license text. |
| Autodesk FBX SDK | — | Proprietary | **Never bundled.** |
| FFmpeg (turntable) | optional | LGPL or GPL depending on build | **Flag:** keep it out of the core; optional worker only. |

No GPL code in the core. No Shotgun Toolkit code.

## 5. Runbook mapping

| Step | What this area delivers |
|---|---|
| 4 | Defines the `model3d` derived-tag keys and enums for the data model; relies on its derived/override semantics. |
| **5 (main)** | Detection, guards, parsers, tag derivation, validator summary, preview GLB, poster. Gate: fixture GLBs produce the expected tags (animated, skinned, morphs, tri count, bounds). FBX/OBJ/STL/PLY tags can also land in step 5, but the gate covers glTF only. |
| 6 | Godot meshes are glTF files, so the engine parser reuses this analyzer. `.uasset` stays Tier 3 unless exported. |
| 7 | The viewer loads the preview GLB, not the source. The screenshot gate uses the Godot mesh fixture. |

## 6. Hardening against malformed files

Parsers must fail safely: a bad file ends in a `failed` or `partial` status with an error message, never a crash, a hang or an app-wide out-of-memory.
- Run each job in an isolated worker (Node `worker_threads` with `resourceLimits`, or an Electron utility process) with a wall-clock timeout (e.g. 60 s to parse, 120 s for the preview), and kill it on timeout.
- Cap sizes before parsing (configurable, e.g. 1 GB source, 512 MB per buffer) and cap counts after the header: accessor `count × stride` must fit inside its bufferView, and the bufferView inside its buffer. Reject declared counts above the limits (e.g. 50 M vertices) before allocating.
- glTF: check GLB chunk lengths against the file size; parse the JSON chunk with a size cap; restrict URIs to relative paths inside the asset folder (no `..`, no absolute paths, no `http(s):` or `file:`); cap `data:` URI sizes. Never fetch over the network.
- FBX: ufbx has its own limit and allocator options; set memory and element limits. ASCII FBX goes through the same caps.
- OBJ/MTL/PLY/STL: cap line length and element counts. A PLY header must declare known types. A binary STL's triangle count must match the file size; if it doesn't, try ASCII, then fail.
- Bounds-check indices against the vertex count before counting triangles or computing bounds.
- Treat NaN/Infinity positions as invalid: leave them out of bounds and set `bounds_invalid=true`.
- Cap decompression (Draco, meshopt, compressed textures) by output size.
- Each failure writes a structured error (`code`, `stage`, `message`) and keeps any tags already derived.

## 7. Fixtures and tests

Fixtures go in `fixtures/3d/` with a `SOURCES.md` that lists each file's origin and license. Prefer files we generate (scripted with glTF-Transform) or Khronos glTF-Sample-Assets models (check each model's license: many are CC-BY or CC0, not all).

| Fixture | Expected |
|---|---|
| `static-cube.glb` | not animated, not skinned, 12 tris, bounds ±1, 1 material |
| `animated-skinned.glb` (a Fox- or CesiumMan-style sample) | animated, skinned, known bone_count and animation names |
| `morph.glb` | morph_targets=true, known count |
| `strip-fan-points.gltf` (generated) | strip/fan triangle formulas; points give 0 tris and `non_triangle_primitives=true` |
| `instanced.gltf` | `triangle_count` and `triangle_count_instanced` differ |
| `multi-skin.gltf` | joints shared between skins are counted once |
| `textured.gltf` with external `.bin`/png, plus a copy with a missing png | `missing_textures` lists the missing file; job is `partial`, not `failed` |
| `rig-skinned.fbx`, `rig-unskinned-limbs.fbx` | cluster vs limb-node method (made in Blender, which uses its own FBX writer, not the FBX SDK) |
| `cube.obj` + `cube.mtl`, `quads.obj` | triangulated counts, material count |
| `ascii.stl`, `binary-starting-with-solid.stl` | both detected correctly |
| `ascii.ply`, `binary.ply` with vertex colours | `vertex_colors=true` |
| Malformed set: truncated GLB, bad GLB chunk length, accessor past buffer end, index out of range, `../` URI, huge declared count, NaN positions, zero-byte file, a `.png` renamed to `.fbx` | each gives a structured error inside the timeout; the process stays alive |

Tests:
- Unit: tag derivation per format against the table above; the triangle formula for each mode.
- Property/fuzz: random byte mutations of fixtures through the analyzer; assert no exception escapes, nothing runs past the timeout, memory stays under the cap.
- Re-analysis: a user override on `animated` survives a re-run and an `analyzer_version` bump (shared with the step 4 tests).
- Validator cross-check (if the info block is confirmed): validator counts match our counts on the valid fixtures.
- Preview: the output GLB passes the validator with no errors and keeps the source's tag values.
- Poster: renders a non-blank image for each Tier 1 fixture (simple pixel-variance check); the step 7 screenshot gate covers the viewer.

## 8. Open questions for the owner

1. **ufbx in Node:** there's no official WASM build that I know of. Do we build and maintain one (emscripten in the build), or use only Three.js `FBXLoader` for v1 and accept weaker bone and blend-shape detail?
2. **Validator info block:** OK to spend a short spike confirming what the JS `gltf-validator` report contains? Until then it's a cross-check only.
3. **Preview budget:** what max triangle count and texture edge for the preview GLB (proposed: simplify above 500 k tris, 2048 px textures)? Should the preview ever be lossy (simplified), or only compressed?
4. **Turntable video:** drop it from v1 (no FFmpeg in the core) or ship it as an optional worker?
5. **sharp / libvips (LGPL-3.0):** acceptable as a dynamically linked dependency in an MIT app?
6. **World-space bounds:** is local space enough for v1, or do artists expect rest-pose world bounds (e.g. "is this character 1.8 m tall")?
7. **Tier 2 files before Tier 2 exists:** OK to treat USD/Alembic/DAE/3DS/3MF as Tier 3 (track only) in v1?
8. **Units for non-glTF formats:** OBJ/STL/PLY have no units. Show raw numbers, or let the user set a default unit per project?
9. **Size and time limits:** do the proposed defaults (1 GB, 60 s / 120 s) fit your largest real assets?
