# FBX plan (open question A11: ufbx WASM or Three.js FBXLoader in v1)

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/engine.md](../architecture/engine.md), [docs/architecture/analysis.md](../architecture/analysis.md), [docs/architecture/preview.md](../architecture/preview.md). Where they differ, the code and the architecture page win.

Status: plan only, nothing built. Written after running the real pipeline on the owner's samples
(`tests/int/samples.int.spec.ts`, run with `GG_SAMPLES_DIR`). Builds on `docs/areas/3d-files.md` §3.2
(bone-count caveat) and §6 (hardening).

## 1. What happens today

Verified on `samples/Meshes`:

| File | Size | FBX header | Index | Analyzer rows | Tags | Preview |
|---|---|---|---|---|---|---|
| `bird_sword.fbx` | 0.5 MiB | binary, version 7700 | class `asset`, type `fbx`, present | none | none | `none` ("no preview for this file type") |
| `alien_decimated.fbx` | 3.9 MiB | binary, version 7500 | same | none | none | `none` |
| `alien_HP.fbx` | 359 MiB | binary, version 7500 | same (hashed in the scan) | none | none | `none` |

So FBX files are tracked and hashed, nothing more. No analyzer accepts them and `getPreviewSource`
only knows `glb`/`gltf`. Nothing crashes; the feature is simply absent. All three are modern binary
FBX, so the ASCII dialect is not needed for these files.

## 2. What A11 needs

### 2.1 Analyzer (`src/analysis/fbx.ts`, id `fbx`)

Same shape as `gltfAnalyzer`; same tags (`fbx`, `animated`, `skinned`, `morph-targets`, `textured`,
`high-poly`) and the same metadata keys where they make sense (`animations`, `animationNames`,
`skins`, `bones` in place of `joints`, `morphTargets`, `materials`, `textures`, `meshes`,
`vertices`, `triangles`, `bounds`), plus `fbxVersion`, `upAxis`, `unitScaleCm`, `boneMethod` and
`parser`. Bounds stay "mesh-local, no node transforms", as for glTF.

Two routes were considered:

**A. FBXLoader under Node (the "FBXLoader only" answer to A11).** `three/examples/jsm/loaders/FBXLoader.js`, MIT.
- It builds a full scene graph and loads textures through `ImageLoader`, which needs `document`.
  Under Node that throws unless we stub DOM pieces or intercept every texture with a
  `LoadingManager` URL modifier. It also trusts the counts in the file.
- Memory: it inflates every array and builds JS objects, so a 359 MiB file is likely several GB.
  Not verified; the spike below would measure it.
- It reads bytes we give it (`parse(ArrayBuffer)`), so it can sit behind `FileAccess`, but it can
  only be bounded by size and wall-clock, not by element counts.

**B. Our own small binary-FBX node scanner (recommended for the analyzer).** MIT, ours, no new
dependency. A binary FBX file is a tree of node records, each with a name, a property list and
children; array properties declare their length up front.
- Counts need no decompression: `Vertices` array length / 3 = vertices; objects named
  `Geometry`, `Model` (LimbNode), `Material`, `Texture`/`Video`, `AnimationStack`,
  `Deformer` (`Skin`, `Cluster`, `BlendShape`/`BlendShapeChannel`) give meshes, materials,
  textures, animations, skins, bone clusters and morph channels.
- Triangles and bounds need the `PolygonVertexIndex` and `Vertices` arrays inflated (zlib via
  Node's `zlib`, with an output cap). Polygons end at a negative index; a polygon of k vertices
  gives k-2 triangles. Inflate one array at a time and drop it, so peak memory is one array.
- Hardening is natural: bound node depth, node count, property count, declared array length and
  inflated size, and check every record offset against the file length. Failure throws a normal
  Error, like the glTF analyzer.
- It supports binary 7.x with the 32-bit (<7500) and 64-bit (>=7500) record headers; the samples
  are 7500 and 7700. ASCII FBX is **not** supported by this route; those files stay tracked with
  an "unsupported ASCII FBX" error row. Decision for the owner (§6).

Bone counting follows `3d-files.md` §3.2: distinct nodes linked by skin clusters; fall back to
LimbNode count with `boneMethod: 'limb-nodes'` when there are no skin deformers; store both raw
numbers.

Recommendation: B for the analyzer; FBXLoader only in the browser for preview (§2.2). If the owner
wants A for the analyzer too, a half-day spike must show it runs under Node on
`alien_decimated.fbx` and what it costs on `alien_HP.fbx`.

### 2.2 Preview

1. **Browser FBXLoader (recommended for v1).** Add an `fbx` kind to `getPreviewSource`
   (`{ kind: 'fbx', url: /files/:id/raw, resolveBase }`) and load `FBXLoader` in the existing R3F
   viewer. Textures go through the same URI policy as glTF (`mapGltfUri` generalised), via a
   `LoadingManager.setURLModifier`. FBX is usually centimetres, Y-up or Z-up; apply `unitScaleCm`
   and the axis from GlobalSettings, then auto-frame from bounds. Gate on size: don't fetch or
   parse above a cap (suggest 128 MiB) and show "too large to preview" instead. `alien_HP.fbx`
   (359 MiB) would hit that cap. Parsing runs in the renderer; the existing preview error
   boundary must catch a bad file.
2. **Convert to a preview GLB (Tier 0, after v1).** A worker runs FBXLoader then `GLTFExporter`,
   then glTF-Transform optimise/meshopt, cached by content hash. This also fixes the big-file case
   (a decimated preview). `GLTFExporter` needs `Blob`/`FileReader`, so it needs a headless browser
   window or polyfills; unverified. Out of v1 unless the owner wants it.

### 2.3 Not in scope here

Poster images, turntables, FBX animation playback in the viewer, FBX writing, ASCII FBX parsing,
embedded-media extraction.

## 3. Licence and safety notes

- **Never use the Autodesk FBX SDK** (proprietary), nor Autodesk's FBX converter, and never bundle
  either. FBX is read through our own scanner or Three.js FBXLoader, neither of which uses the SDK.
- Three.js and its `examples/jsm` loaders: MIT. FBXLoader inflates with `fflate` (MIT, shipped
  inside three's examples). `three` is already a dependency (^0.187.0). Re-check licences with
  `npm run check:licenses` when anything is added.
- ufbx (MIT or public domain) is a valid alternative but has no official WASM build; adopting it
  means owning an emscripten build. Not recommended for v1.
- Untrusted input: the main FBX risk is a zip-bomb array (small compressed size, huge declared
  length). Cap declared and inflated sizes; refuse arrays whose declared length is implausible for
  the file size; cap total inflated bytes per file; run big files in a worker with `resourceLimits`
  and a wall-clock timeout; cap node depth and count against stack and loop abuse.
- Code files: FBX can embed media only as opaque bytes; we never read or execute scripts or
  shaders.
- The analyzer reads through `FileAccess` only (no fs import), like the glTF one.
- Size caps: glTF uses 512 MiB. For FBX suggest 400 MiB for analysis (so `alien_HP.fbx` is analysed
  by route B, one array at a time) and 128 MiB for preview.

## 4. Fixtures and tests (no real assets in the repo)

- A hand-built minimal binary-FBX byte builder in the test helpers (nodes, arrays, zlib), about
  150 lines, for exact-count tests, plus malformed variants: truncated, bad offsets, huge declared
  array, deep nesting, wrong magic, 32-bit and 64-bit record headers.
- Extend `tests/int/samples.int.spec.ts` (still skipped without `GG_SAMPLES_DIR`) to cross-check
  our counts against FBXLoader in the test, as an independent route, for `bird_sword` and
  `alien_decimated`.
- `getPreviewSource` unit cases for `fbx`; a viewer check with the small sample only when the env
  var is set.

## 5. Size estimate

| Piece | Size | Notes |
|---|---|---|
| Spike: FBXLoader under Node on the three samples (memory, time, texture stubbing) | 0.5 day | decides A vs B |
| `fbx.ts` scanner + analyzer (route B) | 1.5-2 days | about 500-700 lines |
| Fixture byte builder + unit and malformed tests | 1 day | about 400-600 lines |
| `getPreviewSource` `fbx` kind + browser FBXLoader in the viewer + size gate | 1-1.5 days | touches preview and UI areas |
| Sample cross-check test and docs | 0.5 day | |
| **Total** | **about 4.5-5.5 days** | route A alone for analysis: about 3 days, with the memory and DOM risks above |

## 6. Open questions for the owner

1. Route B (own scanner, safer, binary FBX only) or route A (FBXLoader under Node, simpler
   wording, riskier on memory)? Recommendation: B for analysis, FBXLoader for browser preview.
2. ASCII FBX: skip in v1 (tracked, no analysis)? Recommendation: yes.
3. `alien_HP.fbx` (359 MiB): analyse it (route B, in a worker) and show "too large to preview", or
   skip it with an error row? What is the largest FBX you expect?
4. Do you want the derived preview GLB (Tier 0) for FBX before 1.0, which would also give previews
   for the large files?
5. Units: show FBX counts and bounds raw, or normalised to metres using the file's unit scale?
