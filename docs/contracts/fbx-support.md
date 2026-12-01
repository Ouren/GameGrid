# FBX contract: analysis (own scanner) and preview (Three.js FBXLoader)

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/engine.md](../architecture/engine.md), [docs/architecture/analysis.md](../architecture/analysis.md), [docs/architecture/preview.md](../architecture/preview.md). Where they differ, the code and the architecture page win.

The lead owns this file; propose changes to the lead, don't edit it. Branch: `v1/fbx`. No new dependencies: the scanner uses Node's `zlib`; the preview uses `three/examples/jsm/loaders/FBXLoader.js` (MIT; inflates with the bundled `fflate`, MIT). **Never** the Autodesk FBX SDK or its converter.

Source plan: `docs/areas/fbx-plan.md`. Owner decisions (2026-11-24, taking the plan's recommendations):
1. Route B: our own binary-FBX scanner for analysis; FBXLoader only in the browser for preview.
2. ASCII FBX: tracked, not analysed in v1 (analysis error row "unsupported ASCII FBX", no tags).
3. Large files: analyse up to 400 MiB one array at a time; preview only up to 128 MiB, above that "too large to preview". `alien_HP.fbx` (359 MiB) must analyse and must show the too-large message.
4. Derived preview GLB (Tier 0) for FBX: after v1.
5. Units: store counts and bounds raw plus `unitScaleCm`, `upAxis`; the viewer applies scale and axis for display only.

## Who writes what

| Session | Files (only these) |
|---|---|
| 3D Files | `src/engine/fbx/*.ts` (scanner), `src/analysis/fbx.ts` (analyzer `fbxAnalyzer`), `tests/int/analysis-fbx-unit.int.spec.ts`, and extend `tests/int/samples.int.spec.ts` |
| Rendering | `src/preview/*.ts` (add the `fbx` kind), `src/components/preview/*.tsx` (FBX in the viewer), `tests/int/preview-source.int.spec.ts` |
| Bug Fixing | `tests/helpers/fixturesFbx.ts` (byte builder), `tests/int/fbx.int.spec.ts` (end to end), `tests/int/fbx-fuzz.int.spec.ts`, and extend `tests/e2e/samples.e2e.spec.ts` |
| Lead | registering `fbxAnalyzer` in `src/analysis/index.ts`, this file |

No commits, no branch switching, no npm install. Run `typecheck`, `lint`, `test`, `check:fs-boundary`, `check:no-code-parsing` before reporting. Message the owning session directly for anything in its files.

## 1. Scanner (3D Files), `src/engine/fbx/`

`scanFbx(bytes: Uint8Array, opts?: { maxInflatedBytesPerArray?: number; maxTotalInflatedBytes?: number }): FbxScan`
- Magic `Kaydara FBX Binary  \0` then version (uint32). 32-bit record headers below 7500, 64-bit at 7500 and up. Text files starting with `; FBX` throw `EngineParseError('fbx', 'ascii fbx unsupported')`; anything else without the magic throws `bad magic`.
- Walks node records with every offset checked against the byte length; caps on depth (64), node count (2,000,000), properties per node (100,000), and declared array length (compressed length checked against the bytes; uncompressed length = declared count × element size, which must be ≤ the per-array cap).
- Inflates (zlib with `maxOutputLength`) only the `Vertices` and `PolygonVertexIndex` arrays, one at a time, dropping each after use. Defaults: 256 MiB per array, 1 GiB total per file.
- Returns counts from object nodes: geometries, models (meshes / LimbNodes), materials, textures, videos, animation stacks (+ names), skins, clusters (bones = distinct models linked by clusters; fallback LimbNode count with `boneMethod: 'limb-nodes'`), blend shape channels; vertices (Vertices length / 3), triangles (each polygon of k vertices, terminated by a negative index, gives k−2), bounds (min/max of Vertices, raw, mesh-local); `GlobalSettings` `UnitScaleFactor` and `UpAxis` when present.
- Uses `EngineParseError` from `src/engine/errors.ts`. Adding `'fbx'` to its format union is the one edit allowed there; tell Engine-specific File Types you made it.

## 2. Analyzer (3D Files), `src/analysis/fbx.ts`, id `fbx`

Accepts ext `fbx`. Reads via `access.readBytes(id, 400 MiB)` (no fs, no paths). Same tag set as glTF: `fbx`; `animated` (at least one animation stack reaches a keyed curve: Stack ← AnimationLayer ← AnimationCurveNode ← AnimationCurve with declared `KeyTime` length > 0; empty default takes don't count, and the raw count is kept as `animationStacks`); `skinned` (skins > 0); `morph-targets` (blend shape channels > 0); `textured` (textures > 0); `high-poly` (triangles > 100,000). Metadata keys: `fbxVersion`, `animations`, `animationNames`, `skins`, `bones`, `boneMethod`, `morphTargets`, `materials`, `textures`, `meshes`, `vertices`, `triangles`, `bounds`, `unitScaleCm`, `upAxis`, `parser: 'gamegrid-fbx-scan'`. Strings capped like step 6 (`LIMITS.storedString`). No thumbnail.

## 3. Preview (Rendering)

- `getPreviewSource` returns `{ kind: 'fbx'; url: '/files/<id>/raw'; resolveBase: '/files/<id>/sibling?ref='; unitScaleCm?: number; upAxis?: number; fileRecordId }` for `.fbx` files up to 128 MiB (file record size), and `{ kind: 'none', reason: 'too large to preview (over 128 MB)' }` above that. If the file's FBX analysis recorded an error (for example ASCII FBX, a version below 7000, or a refused/malformed file), the viewer shows that message instead of handing the file to FBXLoader (review decision, 2026-11-24), so ASCII FBX does not preview in v1.
- The viewer loads FBXLoader in the browser for `fbx`, with the same URI policy as glTF (`setURLModifier`: relative refs through `resolveBase`, absolute or scheme refs blocked, embedded textures fine). It applies unit scale and up axis for display, auto-frames, keeps the existing test hooks (`data-testid="preview"`, `data-kind="fbx"`, `data-rendered`), disposes on unmount, and catches load errors in the preview error boundary ("could not preview this file", no crash).
- No FBX animation playback in v1.

## 4. Gate

- Byte-built fixtures (no real assets): a triangle, a quad (2 triangles), a pentagon (3), two meshes, a skinned mesh with 3 clusters, a mesh with 2 blend shape channels, 2 animation stacks, textures, 32-bit (7400) and 64-bit (7500/7700) headers, compressed and uncompressed arrays, an ASCII file. Exact tags and metadata asserted end to end (folder source → indexer → `analyzePending`).
- Malformed (fuzz, at least 200 seeded cases): truncation, flipped bytes, bad offsets, huge declared array length, zip bomb (a small compressed array declaring a huge length), deep nesting, wrong magic. Each case returns or throws `EngineParseError` within 2 s, never another error type, with bounded memory.
- With `GG_SAMPLES_DIR` set: all three sample FBX analyse; `bird_sword` and `alien_decimated` counts are cross-checked against FBXLoader run in the test; `alien_HP` analyses within 60 s and its page shows "too large to preview"; `bird_sword` and `alien_decimated` render in the packaged app (`data-kind="fbx"`, `data-rendered="true"`, non-flat screenshot).
