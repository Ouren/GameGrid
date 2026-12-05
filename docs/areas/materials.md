# Area: Materials

> **Status (2026-12-05): partly built in 1.0–1.2.** OBJ/MTL, glTF/GLB, FBX and COLLADA material/texture facts and `missing-textures` tags shipped in 1.0–1.2 ([docs/architecture/analysis.md](../architecture/analysis.md)), cross-file `Uses` / `Used by` links shipped via `file-references` ([docs/architecture/references.md](../architecture/references.md)), and Godot `StandardMaterial3D` / `ORMMaterial3D` / `ShaderMaterial` analysis, `material:*` tags and lit 3D preview (`MaterialViewer`) shipped in 1.2 ([docs/engines/godot.md](../engines/godot.md), [docs/architecture/preview.md](../architecture/preview.md)). This page is the original pre-1.0 design; where they differ, the code and architecture pages win.

Owner session: Materials. Status: draft plan, no code yet.
Sources: `gamegrid-context-package.md` (sections 2, 4, 5, 9), `.claude/plans/v1-loop-runbook.md`, and the sibling docs `shader-files.md`, `engine-file-types.md` and `rendering.md` in this folder.

## 1. Boundary with neighbouring areas

| Concern | Owner | Notes |
|---|---|---|
| Shader **source** files (.gdshader, .hlsl, .glsl, .usf, .shader) | Shader Files | Never opened. Tracked as file records only |
| File-type mapping `kind: material` for `.tres` / `.material` / material `.uasset` | Shader Files (`shader-files.md` §1) | Materials reuses it and doesn't redefine it |
| Edges **material → shader** (Godot `ShaderMaterial`, `.usf` refs) | Shader Files | Materials never follows these edges |
| Raw parsing of `.tscn` / `.tres` text and `.uasset` package summaries | Engine-specific File Types (`engine-file-types.md`) | Own TS readers. Materials consumes their parsed output and never re-reads the bytes |
| Materials as **data**: parameters, texture slots, alpha, KHR extensions, material tags | **Materials** | This doc |
| Edges **mesh → material** and **material → texture**, missing-texture detection | **Materials** | Same edge table as Shader Files' edges (§3) |
| 3D file loading (glTF-Transform, ufbx, OBJ) | 3D Files | Materials adds one extraction pass over the loaded document |
| Texture pixel size for PNG/JPG/etc. | 2D Files | Reused for `texture:max-res` |
| Preview sphere component | Rendering | Materials supplies the data (§6) |

Rule: if a value can only be read by interpreting shader code or a node graph, it's out of scope for Materials.

## 2. Scope

### In v1
- **glTF/GLB PBR materials** via glTF-Transform (`document.getRoot().listMaterials()`, `.listTextures()`):
  - Core slots: baseColor, metallicRoughness, normal, occlusion, emissive. Factors: baseColorFactor, metallicFactor, roughnessFactor, emissiveFactor, normal scale, occlusion strength.
  - `alphaMode` (OPAQUE / MASK / BLEND), `alphaCutoff`, `doubleSided`.
  - KHR material extensions, recorded by name with their extra texture slots: `KHR_materials_unlit`, `_emissive_strength`, `_clearcoat`, `_transmission`, `_volume`, `_ior`, `_specular`, `_sheen`, `_iridescence`, `_anisotropy`, `_dispersion`, `_pbrSpecularGlossiness` (legacy), `_variants`. Texture-level extensions: `KHR_texture_transform`, `KHR_texture_basisu`, `EXT_texture_webp`, `EXT_texture_avif`. Unknown extensions are kept as names and never cause a failure.
  - Per texture: MIME type, pixel size (glTF-Transform `ImageUtils.getSize()`), embedded or external URI, byte size.
  - Mesh → material edges come from each primitive's `getMaterial()`.
- **FBX materials** via ufbx (the binding is 3D Files' choice): material names, the classic and PBR property maps ufbx exposes, and texture file references exactly as stored (often absolute paths from the artist's machine). For textures embedded in the FBX, record size only.
- **OBJ + MTL**: from the OBJ, `mtllib` and `usemtl`. From the MTL, `newmtl`, `Kd`, `Ks`, `Ns`, `d`/`Tr`, `illum`, `map_Kd`, `map_Bump`/`bump`, `map_d`, `norm`, and the PBR extension keys `Pr`, `Pm`, `map_Pr`, `map_Pm`. A small hand-written line parser handles this. Unknown keys are ignored, and map options (`-s`, `-o`, `-bm`) are skipped to reach the file name.
- **Engine material files as tracked assets with references.** Both readers come from Engine-specific File Types:
  - **Godot 4 `.tres`** with `[gd_resource type="StandardMaterial3D" | "ORMMaterial3D" | "CanvasItemMaterial" | "ShaderMaterial"]`, plus material `sub_resource`s inside `.tscn`. Materials maps texture properties (`albedo_texture`, `normal_texture`, `roughness_texture`, `metallic_texture`, `emission_texture`, `ao_texture`, ...) to slots, and reads `transparency`, `cull_mode` and `shading_mode`. For `ShaderMaterial`, Materials records only that it is shader-backed. The shader edge belongs to Shader Files, and `shader_parameter/*` values stay out of v1 (see `shader-files.md` "After v1").
  - **Unreal `.uasset`**: the export class (`Material`, `MaterialInstanceConstant`, `MaterialFunction`) and the import table (referenced `Texture2D` packages and, for instances, the parent material package) become texture and parent refs. Header data only, no expression or graph data.
  - **GameMaker**: has no material asset type, and its shaders are code (out of scope). Nothing to do beyond the sprite PNGs that 2D Files tracks. It is listed here so it isn't forgotten.
- **Dependency graph** mesh → material → texture, with **missing-texture detection**.
- **Derived material tags** (§4). Users can override them like every other derived tag.
- **Preview sphere data** for glTF PBR materials (§6). This depends on open question 1.

### Out of v1
- Material **graph** previews (Unreal material editor, Godot visual shaders, Blender node trees), per package section 2.
- Any parsing, compiling or validating of shader source.
- Material parameter values on shader-backed materials (Godot `shader_parameter/*`, Unreal instance scalar and vector parameters). These are "After v1" option 3 in `shader-files.md`.
- `.sbsar`, `.spp`, `.mdl`, MaterialX `.mtlx` and USD materials (Tier 2+ formats or track-only).
- Writing materials back to files, and texture conversion beyond what the Tier 0 preview GLB pipeline already does.

## 3. Data model

This builds on the package entities (File, Asset, Version, Tag). Fields are JSONB validated with Zod.

```ts
// File.derived.materials: one entry per material found in the file
MaterialRecord {
  key: string            // stable within the file: glTF index+name, FBX element id, Godot sub_resource id / file uid, uasset package path
  name: string | null
  source: 'gltf' | 'fbx' | 'obj-mtl' | 'godot' | 'unreal'
  model: 'pbr-metal-rough' | 'pbr-spec-gloss' | 'unlit' | 'phong' | 'shader-backed' | 'unknown'
  alphaMode: 'opaque' | 'mask' | 'blend' | null
  alphaCutoff: number | null
  doubleSided: boolean | null
  factors: Record<string, number | number[]>   // whitelisted keys, finite numbers only
  extensions: string[]                         // KHR_/EXT_ names, unknown names included
  slots: TextureSlotRef[]
  parent?: Ref                                 // Unreal instance → parent material
}
TextureSlotRef {
  slot: string           // 'baseColor' | 'normal' | 'metallicRoughness' | 'occlusion' | 'emissive' | 'clearcoat' | ... | raw property name
  texture: Ref
  texCoord?: number
  transform?: { offset: [number, number]; scale: [number, number]; rotation: number }
}
Ref {
  kind: 'embedded' | 'path' | 'res' | 'uid' | 'package'
  raw: string            // exactly as written in the file, never rewritten
  resolvedFileId: string | null
  status: 'resolved' | 'missing' | 'embedded' | 'outside-root' | 'unresolvable'
  resolvedBy?: 'exact' | 'relative' | 'project-root' | 'basename'
  width?: number; height?: number; mime?: string
}
```

- **Edges.** A shared reference table shared with Shader Files and Engine-specific File Types (name to be settled in step 4; call it `FileReference` for now): `{ fromFileId, toFileId | null, raw, edgeKind, status }`. Materials writes the edge kinds `mesh-material`, `material-texture` and `material-parent`. Shader Files writes `material-shader`. With one table, "Uses" / "Used by" lists and missing-texture views are a single query.
- **Embedded materials** (inside a GLB or FBX) have no file of their own. They exist only as `MaterialRecord`s on the mesh's File, and their `material-texture` edges point from the mesh file, with the material key stored on the edge.
- **Resolution** goes only through the storage adapter (step 2 gate: no `fs` outside it). The order is: exact path inside a folder root, then relative to the referencing file, then Godot `res://` to the folder holding `project.godot`, then `uid://` through Engine-specific File Types' resolver, then a file-name match within the project. A file-name match is marked `resolvedBy: 'basename'` because it can pick the wrong file, and it depends on open question 3. Paths that escape every folder root become `outside-root` and are never read.
- **Missing textures.** A ref with `status: 'missing'` adds `material:missing-textures` and a count on the asset. When the watcher (step 3) reports a new file, refs with that basename are resolved again without re-parsing the material, so they flip to `resolved`.
- **Overrides.** `MaterialRecord`s and material tags are derived and fully replaced on each analysis. User overrides live in the separate override table (package section 2), and analysis never writes to it.

## 4. Derived tags

| Tag | Rule |
|---|---|
| `material:pbr` | any record whose model is `pbr-*` |
| `material:unlit` | `KHR_materials_unlit`, or Godot `shading_mode = 0` |
| `material:alpha-blend` / `material:alpha-mask` / `material:opaque` | alphaMode. Godot `transparency`, MTL `d < 1` or `map_d` map to blend |
| `material:double-sided` | doubleSided is true (Godot `cull_mode = 2`) |
| `material:count` | number of materials in the file (numeric value field) |
| `texture:count` | distinct textures referenced (numeric) |
| `texture:max-res` | largest side across resolved and embedded textures (numeric), with display buckets 512 / 1k / 2k / 4k / 8k+ |
| `texture:non-pow2` | any texture side that isn't a power of two |
| `material:ext:<name>` | one tag per KHR/EXT extension used |
| `material:missing-textures` | any ref with status `missing` |
| `material:instance` | Unreal `MaterialInstanceConstant` |
| `material:shader-backed` | Godot `ShaderMaterial`. The shader itself is Shader Files' concern |
| `material:parse-error` | extraction failed (§7) |

Numeric tags store their value in a field, so range filters work.

## 5. Dependencies and licenses

| Package | Use | License | Note |
|---|---|---|---|
| `@gltf-transform/core`, `/extensions` | glTF read, KHR extension classes, `ImageUtils.getSize()` | MIT | Already in the stack |
| ufbx | FBX materials and texture refs | MIT or public domain | Binding (WASM or Three.js FBXLoader, MIT) chosen by 3D Files |
| Engine-specific File Types' TS readers | `.tres`/`.tscn` and `.uasset` summaries | MIT (our code) | UAssetAPI (MIT) stays a dev-only test oracle there |
| Zod | `MaterialRecord` validation | MIT | Already in the stack |
| sharp (via 2D Files) | pixel size of external textures | Apache-2.0. libvips is LGPL-3.0 (unverified, flagged by 2D Files) | Not a new dependency here |

This area adds no packages of its own. MTL parsing is hand-written. There are no GPL dependencies, and the FBX SDK is never used.

## 6. Preview sphere (with Rendering)

The brief allows it because it renders **one material's data on a fixed mesh**, not a material graph. `shader-files.md` §"Out of v1" currently says "No material preview spheres or thumbnails". This conflict goes to the owner (open question 1). The proposal below is the narrow version.
- Rendering owns the component (React Three Fiber, already in its pipeline). Materials supplies a `MaterialRecord` and resolved texture URLs from the local file route.
- glTF: glTF-Transform copies the material and its textures onto a built-in UV-sphere GLB in memory, and Three.js `GLTFLoader` renders it. Three.js's own extension support then applies, and no hand mapping is needed.
- Missing textures render as a checker placeholder. A failed load shows the texture list instead and never throws.
- Not in v1: FBX, MTL and Godot approximations, which need hand-mapping to `MeshStandardMaterial` and would look "wrong" often. Also out: shader-backed materials and Unreal materials, which only get previews from the user's own editor export (package section 2). These cases show the slot/texture table.
- Rendering's dispose and leak rules (`rendering.md`) apply.

## 7. Hardening against malformed files

- Every extractor returns `{ ok: true, records } | { ok: false, reason }`. A failure sets `material:parse-error` and never blocks indexing or other tags on the file.
- Caps before and during parsing: file size limit (project setting), at most 4,096 materials and 16,384 texture refs per file, strings capped at 4 KiB, MTL lines capped at 64 KiB, and a worker-thread timeout per file.
- glTF: glTF-Transform reads the file, then Materials checks indices with its own bounds checks. A texture or image index that is out of range becomes an `unresolvable` ref and isn't thrown.
- Numbers: NaN and Infinity are rejected. Raw values are kept, and factors are clamped to their spec range only for display.
- Paths: every reference is untrusted. Paths are normalised, `..` escapes past the folder roots are rejected, `file://` and `http(s)://` URIs are recorded and never fetched, and `data:` URIs are decoded only for byte size, with a cap.
- References into code files (`.gd`, `.gdshader`, `.cs`, `.cpp`, `.hlsl`, `.usf`, ...) are never followed or opened.

## 8. Runbook mapping

| Step | Materials work | Gate contribution |
|---|---|---|
| 4 Data model | Zod schemas for `MaterialRecord`, `TextureSlotRef` and `Ref`; agree the shared edge table with the data-model owner and Shader Files; register material tags as derived tags | Re-analysis replaces derived material data but keeps a user override on, say, `material:double-sided`; malformed records are rejected by Zod |
| 5 Metadata + glTF tags | glTF, FBX and OBJ/MTL extraction; texture sizes; derived tags; reference resolution and missing-texture detection | Fixture GLBs and OBJs produce the expected material tags (golden JSON) |
| 6 Engine parsers | Map Godot material resources and Unreal material headers (from Engine-specific File Types' readers) to `MaterialRecord`s and edges | Fixture tests; fuzz tests fail safely; shader and script files are never opened |
| 7 Preview | Supply sphere data, if open question 1 is approved | Rendering's screenshot check |

## 9. Fixtures and tests

Fixtures in `fixtures/materials/`: self-made, or from Khronos glTF-Sample-Assets with each asset's license recorded. Many of those are CC-BY or CC0; see open question 4.
- glTF: `pbr-basic.glb` (all five core slots, embedded PNGs), `alpha-mask.gltf` with external textures, `double-sided-blend.glb`, `khr-clearcoat-transmission.glb`, `unlit.glb`, `missing-texture.gltf` (URI to an absent file), `no-materials.glb`, `npot-texture.glb`.
- OBJ: `cube.obj` + `cube.mtl` (Kd, map_Kd with `-s` options, PBR keys), and `no-mtl.obj` whose mtllib points at nothing.
- FBX: `textured.fbx`, one material with an absolute texture path to a file that exists only by basename. Exported from Blender in a worker, never with the FBX SDK.
- Godot: `standard.tres`, `orm.tres`, `shader_material.tres` with its `.gdshader` (a test asserts the shader is never read), a `res://` reference and a `uid://` reference, shared with `fixtures/engines/godot4/`.
- Unreal: reuse `fixtures/engines/unreal5/` (Material, plus a MaterialInstanceConstant importing its parent and a Texture2D). These are made by the owner in a blank project, subject to the EULA check in `engine-file-types.md`.

Tests:
- Tag derivation per fixture against golden JSON.
- Resolution: relative path, `res://`, basename fallback (flagged), `outside-root` rejected, and a file added later flips `missing` to `resolved`.
- Overrides survive re-analysis.
- Fuzz: truncated GLB, corrupt JSON chunk, out-of-range indices, 1 MB strings, NaN factors, a million-line MTL, random bytes renamed `.mtl`/`.tres`. Each returns `ok: false` within the timeout, and no exception escapes.
- Boundary: a spy on the storage adapter asserts that no shader or script extension is read during material extraction.

## 10. Open questions for the owner

1. **Preview sphere in v1?** The Materials brief allows a glTF PBR sphere because it isn't a graph preview. `shader-files.md` lists "no material preview spheres" in v1 and keeps the sphere as an after-v1 option. Recommendation: allow it for glTF PBR materials only in v1, and leave everything else after v1.
2. Is one shared edge table (Materials, Shader Files and Engine-specific File Types) acceptable, or should references live inside each file's derived JSON?
3. Basename fallback for texture resolution: on (marked "guessed") or off? It fixes most broken FBX absolute paths but can match the wrong file.
4. Fixtures: may Khronos sample assets (CC-BY with attribution, or CC0) be committed, or only self-made fixtures?
5. Should texture-size warnings (for example "over 4k" or "non-power-of-two") be per-project settings, and should they badge the asset list?
