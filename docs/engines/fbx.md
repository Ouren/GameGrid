# FBX: format notes, exporter differences, traps, reviewer checklist

> **Status (2026-12-05): built in 1.0–1.2.** FBX binary/ASCII scanning (`src/engine/fbx/scan.ts`), worker offload, texture resolution (including TGA/DDS/PCX in 1.2) and Three.js preview are documented in [../architecture/engine.md](../architecture/engine.md), [../architecture/analysis.md](../architecture/analysis.md), and [../architecture/preview.md](../architecture/preview.md). This page preserves the format reference notes.

Owner: FBX Czar session. Audience: 3D Files (scanner, analyzer), Rendering (preview), Bug Fixing (fixtures, fuzz).
Companion docs: `docs/contracts/fbx-support.md` (what we build), `docs/areas/fbx-plan.md` (why).

**Provenance and trust.** FBX is closed and has no public spec. Everything here comes from the public reverse-engineered notes (Blender's FBX importer/exporter docs, the ufbx and Three.js FBXLoader readers) as I remember them, written in my own words, with no code copied. Only items marked **[verified]** were checked against something in this repo (the installed `three` FBXLoader source, `docs/contracts/fbx-support.md`). Everything marked **[unverified]** is from memory: confirm it against the owner's sample files or a reference before relying on it. Never use, bundle or copy the Autodesk FBX SDK or its converter.

---

## 1. Binary layout

### 1.1 Header (27 bytes)
| Offset | Size | Content |
|---|---|---|
| 0 | 21 | `Kaydara FBX Binary  ` (20 chars, two trailing spaces) then `0x00` |
| 21 | 2 | `0x1A 0x00` (reserved; readers skip it) |
| 23 | 4 | version, uint32 LE (7400 = 7.4, 7500 = 7.5, 7700 = 7.7) |

- **Contract gap:** `fbx-support.md` §1 names the magic as `Kaydara FBX Binary  \0` (21 bytes). The version is at offset **23**, not 21; the two bytes `1A 00` sit between. Check the scanner reads the version at 23. **[verified]** FBXLoader skips 23 bytes before the version (`BinaryParser.parse`).
- Everything is little-endian. Version = `major*1000 + minor*100 + patch`.
- ASCII FBX begins with `; FBX x.y.z project file`.
- The installed FBXLoader rejects binary < 6400 and ASCII < 7000 **[verified]**. Decide the scanner's minimum version and test it (Q1).

### 1.2 Node record
| Field | < 7500 (32-bit) | ≥ 7500 (64-bit) |
|---|---|---|
| EndOffset | u32 | u64 |
| NumProperties | u32 | u64 |
| PropertyListLen (bytes) | u32 | u64 |
| NameLen | u8 | u8 |
| Name | NameLen bytes (ASCII, unterminated) | same |
| Properties | PropertyListLen bytes | same |
| Children | nested records until EndOffset | same |

Header is 13 bytes (32-bit) or 25 bytes (64-bit) plus the name. `EndOffset` is an **absolute file offset** to the byte after this node and its children. **[unverified]** from memory, but consistent across every reader I know.

- **Null record (sentinel):** all-zero header (13 or 25 zero bytes, `EndOffset == 0`). It ends a child list and the top-level list. Detect it by `EndOffset == 0`, with width taken from the file version.
- A node with children has properties, then children, then a closing null record. Leaves usually have none. Exporters differ, so the reader rule is: after properties, if `pos < EndOffset` parse children until a null record or `pos >= EndOffset`, then **jump to `EndOffset`**. Never trust the cursor alone.
- After the last top-level node: a null record, then a **footer** (16-byte fixed ID, padding to 16-byte alignment, 4 zero bytes, version again, 120 zero bytes, 16-byte trailing magic **[unverified]**). Never require it; exporters vary and truncated files lose it.
- Names repeat freely (`C`, `P`, `Geometry`). Treat children as a list, not a map.

### 1.3 Property type codes
| Code | Type | Payload |
|---|---|---|
| `Y` | int16 | 2 bytes |
| `C` | bool | 1 byte (bit 0) |
| `I` | int32 | 4 |
| `F` | float32 | 4 |
| `D` | float64 | 8 |
| `L` | int64 | 8 |
| `f` `d` `l` `i` `b` | arrays of float32 / float64 / int64 / int32 / bool | array header, then data |
| `S` | string | u32 length + bytes |
| `R` | raw bytes | u32 length + bytes (embedded media `Content`) |

Any other code is invalid: stop that node, never guess a width.

**Object name strings** use an in-band separator: `Name\x00\x01Class` (`Cube\x00\x01Model`). Display name is before `\x00\x01`. Not unique, not guaranteed ASCII; cap stored length.

### 1.4 Array encoding
Array header (12 bytes): `ArrayLength` u32 (element count), `Encoding` u32, `CompressedLength` u32 (bytes that follow).

- `Encoding 0`: raw; `CompressedLength` should equal `ArrayLength * elemSize`. Trust neither.
- `Encoding 1`: **zlib stream with its 2-byte header** (`78 9C` / `78 01`), not raw deflate. Inflated size must equal `ArrayLength * elemSize`.
- Element sizes: `f`/`i` 4, `d`/`l` 8, `b` 1.
- `ArrayLength` stays u32 even in 64-bit files, so one `d` array can declare 32 GiB.
- Array data is **not aligned**. Do not build `Float64Array`/`Int32Array` views over the file buffer at arbitrary offsets (RangeError); copy or use `DataView`.
- Peak memory for the 359 MiB sample = file buffer + one inflated array. This is why the contract inflates only `Vertices` and `PolygonVertexIndex`.
- Some exporters use raw for everything, others zlib above a size threshold **[unverified]**. Both must work.

---

## 2. Object model

A scene is a flat pool of objects plus a connection graph. Top-level nodes **[unverified]**: `FBXHeaderExtension`, `FileId`, `CreationTime`, `Creator`, `GlobalSettings`, `Documents`, `References`, `Definitions`, `Objects`, `Connections`, `Takes` (legacy).

- `Creator` names the exporting app. Free text: diagnostics only, never a trust signal.
- Each object in `Objects` has properties `[id: L, "Name\x00\x01Class": S, subclass: S]`, e.g. `Geometry: 123456, "Cube\x00\x01Geometry", "Mesh"`. In 6.x files ids are absent (objects keyed by name); out of scope unless Q1 says otherwise.
- **IDs are int64** and can exceed 2^53 **[unverified]** which exporters. In JS, `Number` silently collides. Use `BigInt` or string keys. `0` = implicit scene root.
- **Connections** (`C` nodes), always `child, parent`:
  - `["OO", childId, parentId]` object to object.
  - `["OP", childId, parentId, "PropName"]` object to a property of the parent (texture → material `DiffuseColor`, curve node → model `Lcl Translation`).
  - `PO`, `PP` rare; ignore safely.
  - Connections may dangle, repeat, or cycle (§5).

### 2.1 Object types
| Object / subclass | Meaning | Contract count |
|---|---|---|
| `Geometry` / `Mesh` | polygon mesh data | `geometries` |
| `Geometry` / `Shape` | blend-shape target (delta shape) | **not** a mesh |
| `Geometry` / `NurbsCurve`, `Line`, `NurbsSurface`, `Patch` | non-polygon | no triangles |
| `Model` / `Mesh` | scene node instancing a Geometry | `meshes` |
| `Model` / `LimbNode` | bone/joint | fallback `bones` |
| `Model` / `Null`, `Root`, `Camera`, `Light` | other nodes | ignore |
| `NodeAttribute` | attribute data for limb/camera/light | ignore |
| `Material` | params in `Properties70` | `materials` |
| `Texture` | image reference and usage | `textures` |
| `Video` / `Clip` | image payload (path, optional `Content` raw) | diagnostic |
| `Deformer` / `Skin` | links geometry to clusters | `skins` |
| `Deformer` / `Cluster` | one bone's weights | `clusters` |
| `Deformer` / `BlendShape`, `BlendShapeChannel` | morph container, channels | channels |
| `AnimationStack`, `AnimationLayer`, `AnimationCurveNode`, `AnimationCurve` | animation | stacks → `animations` |
| `Pose` / `BindPose` | bind matrices | ignore |

### 2.2 Wiring (**[unverified]**, consistent across readers)
- Mesh: `Geometry --OO--> Model`; `Model --OO--> parent Model` (parent `0` = scene).
- Material: `Material --OO--> Model` (onto the Model, not Geometry). Slot order follows connection order and `LayerElementMaterial` indices.
- Texture: `Texture --OP("DiffuseColor"|"NormalMap"|"Bump"|...)--> Material`; `Video --OO--> Texture`.
- Skin: `Skin --OO--> Geometry`; `Cluster --OO--> Skin`; `bone Model --OO--> Cluster`. A bone may be `LimbNode`, `Null` or `Mesh` depending on exporter, so the contract rule (distinct models linked by clusters; LimbNode count only as fallback) is right.
- Blend shapes: `BlendShape --OO--> Geometry`; `BlendShapeChannel --OO--> BlendShape`; `Shape geometry --OO--> BlendShapeChannel`. One channel can own several shapes (in-betweens with `FullWeights`), so channels ≠ shapes. Contract counts channels.
- Animation: `AnimationLayer --OO--> AnimationStack`; `AnimationCurveNode --OO--> AnimationLayer`; `AnimationCurveNode --OP("Lcl Translation"|"Lcl Rotation"|"Lcl Scaling"|"DeformPercent")--> Model/Channel`; `AnimationCurve --OP("d|X"|"d|Y"|"d|Z")--> AnimationCurveNode`. `KeyTime` is an `l` array in ticks (46,186,158,000 per second), `KeyValueFloat` an `f` array.

### 2.3 Geometry arrays
- `Vertices` (`d`, xyz triples). `length % 3` may be wrong in corrupt files; use `floor(length/3)`.
- `PolygonVertexIndex` (`i`). **The last index of each polygon is stored bitwise-NOT** (`~i = -i-1`, negative). A triangle is `[a, b, ~c]`, a quad `[a, b, c, ~d]`.
  - Triangles for k vertices = `k-2`, clamped to 0 for k < 3 (lines and points exist).
  - A **trailing unterminated run** is malformed. Count nothing for it, consistently, and test it.
  - Real indices must be in `[0, vertexCount)`. Counting triangles needs no dereference, so counting negatives and run lengths is cheapest and safest.
- `Edges` (`i`) index into `PolygonVertexIndex`, not vertices. Ignore.
- Layer elements: `LayerElementNormal`, `UV`, `Color`, `Tangent`, `Binormal`, `Material`, `Smoothing`, plus a `Layer` node listing active ones. Each has `MappingInformationType` and `ReferenceInformationType`:
  - Mapping: `ByPolygonVertex` (most common for normals/UVs), `ByPolygon`, `ByVertice` (also spelled `ByVertex`), `ByEdge`, `AllSame`.
  - Reference: `Direct`, or `IndexToDirect` (index arrays `NormalsIndex`, `UVIndex`, `ColorIndex`, `Materials`). Old files say `Index`.
  - Multiple UV sets = multiple `LayerElementUV` nodes.
- **Material count caveat:** `Material` objects can outnumber those a mesh actually uses (unused/default materials, Max sub-materials).

### 2.4 GlobalSettings (`GlobalSettings` → `Properties70` → `P`)
`P` = `[name, type, label, flags, value...]`; scalar value at property index 4. **[unverified]** except where noted.

| Property | Meaning |
|---|---|
| `UpAxis` | 0 = X, 1 = Y, 2 = Z |
| `UpAxisSign` | 1 or -1 |
| `FrontAxis`, `FrontAxisSign` | axis toward viewer |
| `CoordAxis`, `CoordAxisSign` | third axis; with the two above fixes **handedness** |
| `OriginalUpAxis`, `OriginalUpAxisSign` | authoring scene's up before export conversion |
| `UnitScaleFactor` (double) | **centimetres per file unit** (1.0 = cm, 100.0 = m, 2.54 = inch) |
| `OriginalUnitScaleFactor` | authoring unit |
| `TimeMode`, `TimeSpanStart/Stop`, `CustomFrameRate` | frame rate, take range |

- **Absent GlobalSettings** is common in stripped/hand-built files. Store null, not an assumed Y-up cm. The viewer may assume Y-up, 1.0.
- `UpAxis` alone does not give handedness; only the sign triplet does.
- **The installed FBXLoader already rotates the scene −90° about X when `UpAxis === 2`, and only stores `UnitScaleFactor` in `sceneGraph.userData.unitScaleFactor` without scaling** **[verified]** (`FBXLoader.js` ~l.1035–1045, ~l.1681). The contract says the viewer "applies unit scale and up axis". If Rendering also rotates for Z-up, the model is rotated twice. See RISK-R1.

---

## 3. Exporter differences

All cells **[unverified]**, from memory of exporter behaviour. The owner's three binary samples are the only ground truth here and I have not read them yet (`Creator` + `GlobalSettings` of each would settle this table; Q3).

| | Maya | 3ds Max | Blender | Mixamo | Unreal | Unity |
|---|---|---|---|---|---|---|
| Typical version | 7400–7700 | 7400–7700 | 7400 default, 7500 optional | 7400 older, 7500 newer | 7400 | 7400+ |
| Up axis | Y (Z if scene is Z-up) | Y default, Z by option | Y by default, see below | Y | Z | Y |
| Unit | scene unit, cm default | system unit; default inches (2.54) unless set | usually 1.0 regardless of scene unit | cm (characters ~170 high) | cm | m internally; written cm |
| Winding | CCW front, right-handed | CCW, right-handed | CCW; changes with axis conversion | CCW | engine left-handed; mirrored on export | engine left-handed; mirrored on export |
| Triangulated | no (quads/n-gons kept) | optional | optional, off by default | usually yes | yes | optional |
| Normals | ByPolygonVertex, Direct | ByPolygonVertex | ByPolygonVertex, Direct | | | |
| Bones | LimbNode | Biped/CAT bones can be Mesh or Null | LimbNode plus armature Null; optional leaf bones | LimbNode, 65 joints, `mixamorig:` | LimbNode | |
| Animation | stack `Take 001`, may be written even if empty | `Take 001` | one stack per action | single stack `mixamo.com` | one stack | |
| Media | external or embedded (Video `Content`) | same | "Copy + Embed" embeds | external, absolute `C:\Users\...` | separate | |

Rules that survive even if some cells are wrong:
1. **Absolute and foreign-OS texture paths** (`C:\Users\artist\tex.png`, `/Users/x/`). The contract's policy (relative via `resolveBase`, absolute blocked) is right. Add: try `RelativeFilename` first, then the **basename** of `FileName` (backslashes normalised) under `resolveBase`, or Mixamo/Max textures never resolve. `sibling?ref=` must reject `..`.
2. **Winding** has no flag in the format. Handedness is in the sign triplet, which FBXLoader ignores. Mirrored exports can render inside-out; that is cosmetic and never affects counts. Do not flip faces in the scanner.
3. **Negative-index termination** is universal; triangulation is not. `triangles` is the *triangulated* count, not the DCC's face count. Label it so.
4. **Layer mapping** varies (`ByPolygonVertex` vs `ByVertice`). Irrelevant to counts; matters for a derived GLB and FBXLoader parity checks.
5. **Units/axes combine oddly.** Blender can write `UnitScaleFactor 1` with ×100 and −90° X baked into armature/node transforms **[unverified]**. Bounds from raw `Vertices` are mesh-local, pre-transform. Label them "mesh-local" everywhere in UI.
6. **Instancing:** one Geometry can serve many Models. Summing geometry triangles = unique triangles; summing over models = rendered triangles. Contract counts geometries; don't call it scene triangles.
7. Also written: bind `Pose`, legacy `Takes`, pivot `Null` models, zero-vertex Geometry. All must parse without special-casing.

Unity/Unreal export through the Autodesk SDK or a port **[unverified]**; treat as SDK-style files.

---

## 4. ASCII FBX and why v1 skips it

ASCII FBX is a text tree: `; FBX 7.4.0 project file` header, `Name: prop, prop { children }`, arrays as `*N { a: ... }`, quoted strings, no zlib, embedded media as base64 in `Content`. Same object model as binary.

Why skip in v1:
- A second parser (tokenizer, braces, `*N { a: }`, locale-sensitive numbers, ill-defined string escaping) with the same security traps and far less real-world use. Current game pipelines are binary.
- It is large and memory-hungry as text.
- FBXLoader can still preview it (≥ 7000 **[verified]** ~l.173), so no scanner is needed for preview.
- Adding later is cheap if the scanner's output tree is independent of the byte format.

Required behaviour: detect by `; FBX` prefix (tolerate UTF-8 BOM and leading whitespace), return the row "unsupported ASCII FBX". Sniff the first 1–2 KB; never read a 400 MiB file into a string.

---

## 5. Security traps (FBX is untrusted)

Each needs a fixture. The scanner must throw only `EngineParseError`.

1. **Zip bomb.** Tiny zlib stream inflating to GBs, or inflating to a size different from `ArrayLength*elemSize`. Use `maxOutputLength`, then **require actual == declared**. Enforce the per-file total cap. Reject absurd declared/compressed ratios before allocating.
2. **Declared vs actual lengths.** Huge `ArrayLength` with tiny payload; `CompressedLength` past EOF or past `EndOffset`; `PropertyListLen` ≠ parsed sum; `NameLen`, `S`/`R` length past EOF; `EndOffset` ≤ node start (infinite loop), < cursor, or past EOF; children overrunning the parent. Check every read against `min(fileEnd, parentEnd)`; require `EndOffset > start`. In 64-bit files, reject u64 values above 2^53 instead of converting to `Number` (precision loss can slip past a bounds check).
3. **Deep nesting.** Recursion overflow throws `RangeError`, not `EngineParseError`. Enforce the depth cap (64) with an iterative parser or counter; test a 10,000-deep input (~130 kB).
4. **Node/property/name floods.** Millions of empty nodes; cap counts and retained memory. Don't keep every property of every node.
5. **Connection cycles and fan-in.** `A→B`, `B→A`, self-links, a million `C` to one parent, looping bone chains. Any graph walk needs a visited set and a step cap; prefer counting by class over walking.
6. **Dangling and duplicate IDs.** Deterministic duplicate policy; connections to missing ids; id `0`. Use `Map`, never `obj[fileControlledName]` (`__proto__`).
7. **Embedded media.** `Video.Content` can be hundreds of MB. Scanner must skip `R` and unneeded arrays by advancing `PropertyListLen`. Analyzer must not decode embedded images. In preview, FBXLoader decodes them via blob in the renderer: accept (renderer is sandboxed), keep it sandboxed, never hand embedded bytes elsewhere. `FileName` is a lookup key relative to the file's folder, never a disk path.
8. **Path strings.** May contain `..`, UNC `\\server\share`, `file:`, `http:`, `data:`, NULs. Allow only normalised relative paths in `resolveBase`. Block UNC and network always (UNC fetch can leak NTLM hashes in some Chromium setups **[unverified]**).
9. **Metadata injection.** Names can be megabytes, with control/bidi chars or markup. Cap count and length (`LIMITS.storedString`), render as text.
10. **Time budget.** The scan is synchronous; a non-progressing loop on a crafted `EndOffset` is a hang. Keep a progress guard and run in a job. The fuzz gate's 2 s applies to small inputs; the 400 MiB path reads once.
11. **Preview memory.** FBXLoader inflates every array into JS and builds a full graph. The 128 MiB cap is on file size, not inflated size; a 20 KB zip bomb loads fine as a file and then blows the renderer. Gate preview on analysis (RISK-R2).
12. **Version/width confusion.** A 7400 header with 64-bit records (or reverse) parses garbage with plausible offsets. Sanity-check that the first top-level node is `FBXHeaderExtension`, else `EngineParseError`.

---

## 6. Reviewer checklist

Findings are reported as BUG / RISK / NIT with `file:line`, why, and a proving fixture.

### Scanner (`src/engine/fbx/`)
- [ ] Version at offset **23**, 27-byte header, LE.
- [ ] 32-bit records < 7500, 64-bit ≥ 7500. Fixtures: 7400, 7499, 7500, 7700; 7400 header with 64-bit body must fail cleanly.
- [ ] Null record width follows version; closes child lists and top level.
- [ ] All reads bounded by `min(fileEnd, parentEnd)`; `EndOffset > start`, jump to `EndOffset` after children.
- [ ] u64 > 2^53 or > file length rejected before arithmetic (`EndOffset = 0xFFFFFFFFFFFFFFFF`, `PropertyListLen = 2^63`).
- [ ] Arrays: raw; zlib; `CompressedLength` mismatch; `ArrayLength×elemSize` overflow; inflated ≠ declared (smaller and larger); non-zlib under Encoding 1; Encoding ≥ 2.
- [ ] Bomb: ~1 KB deflate of zeros declaring 10^9 elements, rejected before allocation, bounded memory.
- [ ] Unaligned data: `Vertices` at an odd offset parses.
- [ ] Polygons: triangle, quad, pentagon, 2-gon, 1-gon, **trailing unterminated run**, empty index array, `Vertices.length % 3 ≠ 0`, index ≥ vertex count.
- [ ] Depth 64 ok, 65 rejected, no RangeError.
- [ ] Node/property count caps; non-ASCII/NUL names; duplicate names.
- [ ] IDs `2^53` and `2^53+1` stay distinct and a connection to the second lands correctly (cluster and bone counts right).
- [ ] Cycles: `A OO B`, `B OO A`, self-link, bone-chain loop; terminates, counts correct.
- [ ] Dangling connection, duplicate id, `C` with too few or wrongly typed properties.
- [ ] `__proto__`/`constructor` as names: no pollution.
- [ ] `R`/`Content` skipped: memory flat with a large `Content`.
- [ ] Only `EngineParseError` escapes (wrap zlib errors, `Invalid array length`, RangeError).
- [ ] Blend shapes counted by `BlendShapeChannel` deformers: 1 channel with 3 shapes → 1; `BlendShape` with 0 channels → 0.
- [ ] Bones: distinct models via clusters, same bone in two skins counted once; `Null`-model bone counted; cluster with no bone not counted; fallback sets `boneMethod`.
- [ ] Empty `AnimationStack` (no layers/curves) still counted as a stack: documented (RISK-A1).
- [ ] GlobalSettings: present/absent, `UnitScaleFactor` 0/negative/NaN/huge, `UpAxis` outside 0–2 → stored as null, not coerced.
- [ ] NaN/Infinity vertices never reach metadata; empty mesh gives no bounds, not `[Infinity,-Infinity]`.
- [ ] 359 MiB sample within budget **and** bounded peak RSS.

### Analyzer (`src/analysis/fbx.ts`)
- [ ] ASCII → "unsupported ASCII FBX" error row, no tags; BOM/whitespace tolerated.
- [ ] Tags and thresholds exact (`high-poly` is `> 100,000`).
- [ ] `animated` from stacks > 0 can flag empty stacks from Maya/Max; consider curves > 0 (RISK-A1, Q4).
- [ ] `textured` counts Texture objects including unused ones; Video-only/embedded without Texture is not textured.
- [ ] Strings capped; `animationNames` capped in count too.
- [ ] No fs/paths; 401 MiB file gives a clean error row, not OOM.
- [ ] No module-level mutable state.
- [ ] `unitScaleCm` is **cm per unit**; name and doc it so Rendering doesn't read it as metres.

### Preview
- [ ] **RISK-R1** double Z-up rotation: a tall Z-up box must render upright. Loader already rotates `UpAxis === 2` **[verified]**.
- [ ] Unit scale is only in `userData.unitScaleFactor` **[verified]**; viewer scales; auto-frame after scale/rotation using the final object's box.
- [ ] X-up and negative-sign axes: unsupported by the loader; don't crash.
- [ ] URI policy: absolute, UNC, `file:`, `http:`, `data:`, `..`, backslashes, basename fallback. Server `sibling?ref=` canonicalises and refuses escape (`ref=..%2F..%2Fsecret`).
- [ ] Loader throws (ASCII < 7000, binary < 6400, corrupt) are caught by the boundary; no unhandled rejection.
- [ ] Dispose geometries, materials, textures, skeleton; revoke blob URLs on unmount and file switch.
- [ ] **RISK-R2** preview memory: 20 KB file declaring 10^9 doubles. Gate on analysis (present, no error, counts under cap).
- [ ] `data-rendered` set only after a frame with geometry is drawn.
- [ ] Loader console warnings (Z-up, missing textures) do not fail e2e.
- [ ] 128 MiB fetch not duplicated several times (fetch → ArrayBuffer → fflate → arrays).
- [ ] Loader `animations` not auto-played.
- [ ] Geometry-less FBX (animation-only, Mixamo "Without Skin") shows a message, not a blank panel.

### Fixtures and gate (Bug Fixing)
- [ ] Fuzz: a seed class per §5 item; truncate at every header boundary (27, +13, +25); flip each field; assert time, memory, error type.
- [ ] Cross-check with FBXLoader on `bird_sword` and `alien_decimated` with tolerance (it triangulates itself and may drop degenerates); investigate every difference.
- [ ] Byte builder emits null records for both widths and has a "lie" knob per length field.

---

## 7. Open questions for the owner

1. **Minimum version.** FBXLoader supports binary ≥ 6400. Should 6.x report "unsupported version" in analysis? Recommend yes.
2. **Meaning of `triangles`.** Unique geometry triangles (contract) vs scene triangles with instancing. Recommend geometry sum, labelled.
3. **Sample exporters.** May we record `Creator`, `GlobalSettings` and first objects of the three samples (structure only, no content) in a "samples observed" section? Owner decision because licenses are unknown.
4. **Empty animation stacks.** `animated` = stack exists, or curves with keys exist? Recommend curves.
5. **Missing textures.** Auto-resolve by basename next to the FBX (recommended) or show untextured?
6. **Embedded media.** List count and total bytes (no decoding) in metadata? Recommend yes.
7. **Handedness.** Record all six axis ints now for a future mirrored-export fix? Recommend yes.
8. **Preview memory gate.** Gate preview on analysis, so analysis-failed files get no preview (recommended), versus always try ≤ 128 MiB?
9. **Names.** Store bone/morph names (capped) or counts only?
10. **ASCII.** Stays out until a real sample appears?
11. **Derived GLB (Tier 0).** Decide scope now so the scanner keeps `Properties70` and skin data cheaply?

---

## 8. Sources and what is unverified

- Blender `io_scene_fbx` notes, ufbx docs: remembered, not re-read this session.
- Three.js `FBXLoader.js` from this repo's `node_modules/three`: **[verified]** for items marked; other items from memory of its structure.
- A "samples observed" section waits on Q3.

---

## 9. Code review log (2026-11-24)

Read-only review. Findings were checked by reading code; the app and the test suite were not run for this log. The working tree was on `v1/completion` with uncommitted edits (including preview files), so preview line numbers can move.

**Fixed since the first pass:** double Z-up rotation (RISK-R1; `src/preview/fbxDisplay.ts`), stale mesh-geometry flag, versions below 7000 now rejected, ASCII detection after a BOM, non-positive `UnitScaleFactor`, silent connection cap, and `animated` now requires a curve with keys (RISK-A1). `fbx-support.md` §2 still says "animation stacks > 0"; the lead should update it.

**Open, product:**
- BUG `src/engine/fbx/scan.ts` (bounds): "saw a finite value" is tracked once, not per axis, so an axis that is never finite leaves ±Infinity in `bounds`. Fixture: every y is NaN, x and z finite.
- BUG `MeshViewer.tsx` (first frame): a geometry-less FBX shows an empty canvas with `data-rendered="true"` and no message.
- RISK preview memory is still not gated on analysis (RISK-R2). A crash was not reproduced.
- RISK blob URLs that FBXLoader creates for embedded images are never revoked.
- RISK FBXLoader cuts backslash texture paths to the basename, so textures in subfolders are not found.
- RISK a file truncated exactly on a top-level node boundary scans successfully with partial counts.
- RISK (low) several maximum-size arrays make a long synchronous scan; memory stays bounded.

**Open, test coverage:** inflated larger or smaller than declared (the "zip bomb" case is stopped by the per-array cap before inflation); u64 > 2^53 and 7400 header with 64-bit body (helpers exist, unused); ids 2^53 and 2^53+1; the depth 64/65 boundary and 10,000 deep; unaligned arrays and a 3-shape channel (knobs unused); separate 1-gon, 2-gon, open-tail and empty-index cases; cycles and duplicate ids; fuzz has no memory or result-sanity check; some sample and e2e checks pass or skip when FBX files are missing.
