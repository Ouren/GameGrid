# Analysis

Analysis reads each indexed, non-code file once per checksum and stores what it found: one `file-metadata` row per file and analyzer, derived tags, and for some formats a 256 px WebP thumbnail in the app cache.

Checked against the code at commit b8a6e26 (2026-12-06).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/analysis/index.ts` | Exports every analyzer and `defaultAnalyzers`, the registry, in run order: image, gltf, fbx, obj, dae, stl, ply, godot, godot-shader, godot-sidecar, gamemaker, unreal, unreal-project, video, audio, quake-map, quake-wad. | `src/runtime/index.ts` builds `rt.analysis` from it (each analyzer wrapped by `withDebugTiming`). |
| `src/analysis/types.ts` | `Analyzer` (including declarative `exts`, `projectScoped`, `companionExts` invalidation declarations), `AnalysisResult` (`tags`, `metadata`, `thumbnail?`, `thumbnailFailed?`, `notApplicable?`), `RunReport`, `UnjudgedFileError`. | Every analyzer, the runner, `src/runtime/sourceLifecycle.ts`, `src/jobs/analysis.ts`. |
| `src/analysis/readRange.ts`, `src/analysis/isoBmff.ts` | Shared bounded range reader (`readRange()`: returns empty for `length <= 0`, drains bounded streams without cancelling) and ISO-BMFF box helper (`isoBmff()`: timescale `0` becomes `undefined` to avoid divide-by-zero). | `gamemaker.ts`, `unreal.ts`, `video.ts`, `audioM4a.ts`, `quakeRead.ts`. |
| `src/model/references.ts` | Not an analyzer. Stores the `references` and `keys` an analyzer returns, resolves them and answers Used by (see [references.md](references.md)). The runner replaces them after the metadata row and deletes them on `notApplicable`. | The runner; the runtime after each scan. |
| `src/analysis/runner.ts` | `runAnalysis()` for one file record, `analyzePending()` for many, thumbnail key handling, `BIG_FILE_BYTES`. | `src/jobs/analysis.ts` `enqueueAnalysis()`; tests. |
| `src/jobs/analysis.ts` | Puts `runAnalysis()` behind the job queue. Lane by size: `analysis-small` up to `SMALL_FILE_BYTES` (8 MiB), `analysis`, or `analysis-big` over `BIG_FILE_BYTES`. | The runtime (see [runtime.md](./runtime.md)). |
| `src/analysis/image.ts` | sharp metadata, selected EXIF via exifr, WebP thumbnail. Older formats (BMP, TGA, PCX, DDS) through `imageDecode.ts`; `.hdr`/`.exr` via 64 KiB ranged header read (`src/engine/image/hdrExr.ts`); `.ktx2`/`.psd`/`.psb`/`.ase`/`.aseprite` via 64 KiB ranged header read (`src/engine/image/productionHeaders.ts`). | Runner. |
| `src/analysis/imageDecode.ts` | `openImage()`: picks sharp or one of our decoders from the content (the extension only breaks ties for TGA) and returns a sharp pipeline. Re-exports the extension sets from `src/engine/image/exts.ts`. | `image.ts`; `src/runtime/fileResponse.ts` `handleDecodedImage()`. |
| `src/engine/image/` | Not an analyzer. Our own BMP, TGA, PCX and DDS decoders (header reads and RGBA decoding, no fs, no DOM), `sniffLegacyFormat()`, `ImageDecodeError`, `LEGACY_IMAGE_LIMITS`. | `imageDecode.ts`; the 3D viewer's `legacyTextureLoader.ts`. |
| `src/analysis/dae.ts` | Calls `scanDae()` (`src/engine/mesh/dae.ts`, our own XML scanner) and resolves the image references like OBJ textures. | Runner. |
| `src/analysis/gltf.ts` | Reads glTF JSON (GLB or `.gltf`) itself and counts from it; loads buffers through `resolveSibling`. | Runner. |
| `src/analysis/obj.ts`, `ply.ts`, `stl.ts` | Call the scanners in `src/engine/mesh`; OBJ also reads its MTL files and resolves textures. | Runner. |
| `src/analysis/fbx.ts` | Calls `offloadFbxScan()` (`src/jobs/offload.ts`), which runs `scanFbx()` in a worker when `GG_WORKER_DIR` is set. | Runner. |
| `src/analysis/godot.ts`, `godotShader.ts`, `godotSidecar.ts`, `gamemaker.ts`, `unreal.ts`, `unrealProject.ts` | Engine metadata through the readers in `src/engine/`; `godotShader.ts` analyzes `.gdshader`/`.gdshaderinc` without storing raw source; `unrealThumbnail.ts` encodes embedded Unreal thumbnails to 256 px WebP with sharp; `unrealKinds.ts` and `gamemakerKinds.ts` register reference kind labels. | Runner. |
| `src/analysis/video.ts` | MP4/MOV box tree or WebM/Matroska EBML headers; no media is decoded. The content, not the extension, picks the parser. | Runner. |
| `src/analysis/audio.ts` (`audioBytes.ts`, `audioPeaks.ts`, `audioRiff.ts`, `audioOgg.ts`, `audioFlac.ts`, `audioMp3.ts`, `audioM4a.ts`) | Bounded header reader for WAV/RF64/BWF, AIFF/AIFC, Ogg Vorbis/Opus, FLAC, MP3 and M4A; reads uncompressed PCM for 256-bin `peaks` and a waveform WebP thumbnail, never decoding compressed audio. | Runner. |
| `src/analysis/font.ts` | Calls `readFontHeader()` (`src/engine/font/header.ts`), bounded 256 KiB header read for SFNT (`.ttf`/`.otf`), WOFF1, and WOFF2. | Runner. |
| `src/analysis/quakeMap.ts` | Judges a `.map` by name and head, then `offloadQuakeMap()`; encodes the thumbnail. | Runner. |
| `src/analysis/quakeWad.ts` | WAD2/WAD3 header, directory and miptex headers; by ranges for big files. | Runner. |
| `src/analysis/quakeRead.ts` | Shared helpers: `notApplicable()`, `readRange()`, `readHeadToJudge()`, `withoutPaths()`. | The Quake analyzers. |
| `src/analysis/quakeThumbnail.ts` | `encodeQuakeThumbnail()`: 512 px raw RGBA to 256 px WebP with sharp, on the main side so the worker bundle has no sharp. | `quakeMap.ts`. |
| `src/analysis/quakeFuncGodot.ts` | Not an analyzer. `findFuncGodotScenes()`: which Godot scenes were built from a map. Reads only the map's `.map.import`. | `src/preview/quake.ts`, `src/preview/quakeLinks.ts`. |
| `src/analysis/quakeFuncGodotReverse.ts` | Not an analyzer. `findFuncGodotMaps()`: which maps a scene was built from. | `src/preview/quakeLinks.ts`. |

## Analyzers

Every analyzer has `version` 1 unless noted. Extensions are compared lower-case, without the dot. "Thumbnail" means a WebP in the cache at `thumbnails/<checksum hex>-256.webp`.

| id (version) | Extensions | Metadata (main fields) | Tags | Thumbnail |
|---|---|---|---|---|
| `image` | png, jpg, jpeg, webp, gif, tif, tiff (sharp); bmp, dib, tga, targa, icb, vda, vst, pcx, dds (our decoders); hdr, exr, ktx2, psd, psb, ase, aseprite (header-only) | `width`, `height`, `format`, `channels`, `hasAlpha`, `frames`, `exif` (selected fields, never GPS); older formats add `bitsPerPixel`, `compression`, and for DDS `mipmaps`, `cubemap`, `depth`, `arraySize`, `dxgiFormat`, `decodable: false`; `.hdr`/`.exr` add `hdr: true`, `bitsPerPixel`, `compression`, `pixelFormat`, `channelNames?`, `exposure?`, `tiled?`, `multipart?`, `deep?`; `.ktx2`/`.psd`/`.psb`/`.ase`/`.aseprite` add `bitsPerPixel`, `bitDepth?`, `compression?`, `pixelFormat?`, `colorMode?`, `mipmaps?`, `cubemap?`, `depth?`, `arraySize?`, `layerCount?`, `colorCount?`, `gridWidth?`, `gridHeight?` | `image`, `animated`, `alpha`, `power-of-two`, `oversize` (a side over 4096), `mipmaps`, `cubemap`, `hdr`, `ktx2`, `psd`, `aseprite` | Yes, fit inside 256x256 (none for un-decoded DDS or header-only formats) |
| `gltf` | glb, gltf | `animations`, `animationNames`, `skins`, `joints`, `morphTargets`, `materials`, `textures`, `meshes`, `primitives`, `vertices`, `triangles`, `bounds`, `missingImages?`, `meshopt?`, `draco?` | `gltf`, `animated`, `skinned`, `morph-targets`, `textured`, `high-poly`, `draco` | No (3D posters: [preview.md](./preview.md)) |
| `fbx` | fbx | `fbxVersion`, `animations`, `animationNames`, `skins`, `bones`, `boneMethod`, `morphTargets`, `materials`, `textures`, `meshes`, `vertices`, `triangles`, `bounds`, `unitScaleCm`, `upAxis`, `parser` | `fbx`, `animated`, `skinned`, `morph-targets`, `textured`, `high-poly` | No |
| `obj` | obj | `vertices`, `faces`, `triangles`, `objects`, `groups`, `materials`, `usedMaterials`, `mtlMaterials`, `mtlLibs`, `textures` (each with `fileRecordId` or null), `bounds` | `obj`, `textured`, `high-poly`, `missing-textures` | No |
| `dae` | dae | `version`, `authoringTool`, `upAxis`, `unitMeter`, `unitName`, `geometries`, `meshes`, `primitives`, `vertices`, `triangles`, `materials`, `materialNames`, `effects`, `textures` (each with `fileRecordId` or null, `viaBasename` when found by name only), `embeddedImages`, `controllers`, `skins`, `joints`, `morphTargets`, `animations`, `animationChannels`, `animationNames` (clips), `nodes`, `cameras`, `lights`, `bounds` (mesh-local) | `collada`, `textured`, `missing-textures`, `animated`, `skinned`, `morph-targets`, `high-poly` | No |
| `stl` | stl | `format`, `triangles`, `vertices`, `bounds` | `stl`, `high-poly` | No |
| `ply` | ply | `format`, `elements`, `vertices`, `faces`, `triangles`, `bounds`, `hasColors`, `hasNormals`, `hasUVs` | `ply`, `high-poly` | No |
| `godot` (7) | tscn, tres, material | `kind`, `nodeCount`, `rootType`, `nodeTypes`, `extResources` (each may carry `uid`), `subResourceTypes`, `embeddedCodeSkipped`; optional `format`, `uid`, `rootInstancesScene`, `resourceType`, `scriptClass`, `scene3d` (pruned 3D `.tscn` node hierarchy, primitive meshes, 3D lights and inline PBR materials from `extractGodotScene3d()`), `material` (structured PBR/Canvas/Sky/`ShaderMaterial`/`VisualShader` summary and procedural texture defs), `spriteFrames` (ordered animations with `speed`, `loop`, per-frame `duration` and `AtlasTexture` `region`), `mapNodes`, `funcGodot`, `rejectedReferences`, `truncated`. Also `references` (`inherits`, `instances`, `script`, `shader`, `material`, `texture`, `uses`) and `keys` (its own project-scoped `uid`) for the [reference store](references.md) | `godot`, `godot-scene` or `godot-resource`, `has-mesh`, `has-sprite`, `animated`, `material`, `godot-material`, `material:pbr`, `material:orm`, `material:canvas`, `material:sky`, `material:shader-backed`, `material:visual-shader`, `material:unlit`, `material:alpha-blend`, `material:alpha-mask`, `material:double-sided`, `material:missing-textures` | No |
| `godot-shader` | gdshader, gdshaderinc | `isInclude`, `shaderType`, `renderModes`, `includes`, `uniforms` (name, type, qualifier, hints, range, default), `entryPoints`, `usesTime`, `usesScreenTexture`, `compatibility`, `compatibilityNotes`, `truncated?` (never stores raw shader source); `references` (`include`) | `godot`, `godot-shader`, `shader:include` or `shader:<type>`, `shader:animated`, `shader:unshaded`, `shader:screen-reading` | No |
| `godot-sidecar` | import, uid | `kind` (`import` or `uid`), `uid`, and for `.import` `importer`, `type`, `sourceFile`; `keys` (uid, owner = the file beside it) and `references` (`import-of`, `uid-of`). Reads 64 KiB at most; `notApplicable` when the file is not a Godot sidecar | none (the files are hidden) | No |
| `gamemaker` (6) | yy (`notApplicable` unless it starts like JSON), yyp | `name`, `resourceType`, `folder` (`parent.path`) across all 16 GM resource kinds: sprite (`frames`, `frameFiles`, `layers`, `bbox`, `nineSlice`, `playbackSpeed`, `playbackSpeedType`, `playback`, per-frame durations, sprite type), room (legacy & `$GMR*` nested layers, instances, `objectsUsed`, views, `parentRoom`), object (sprite, parent, mask, flags, variables, `eventList`), tileset, sound, font (`atlasFileRecordId`, glyphs), path, animcurve, sequence, particles, shader (type enum only), timeline, script, note, extension, and `.yyp` project (`resources`, `ideVersion`, room order, groups); `references` (`sprite`, `mask`, `parent-object`, `collision`, `instance`, `background`, `tileset`, `tileset-sprite`, `sound`, etc.; wording in `analysis/gamemakerKinds.ts`) | `gamemaker`, `gm-sprite`, `gm-room`, `gm-object`, `gm-project`, `gm-tileset`, `gm-sound`, `gm-font`, `gm-path`, `gm-animcurve`, `gm-sequence`, `gm-particles`, `gm-shader`, `gm-timeline`, `gm-script`, `gm-note`, `gm-extension`, `animated` | No (`GET /files/:id/thumbnail` delegates `.yy` sprites, fonts, tilesets and objects to the resolved image's 256 px WebP via `src/runtime/gmThumbnail.ts`) |
| `unreal` (3) | uasset, umap | `supported`, `unsupportedReason?`, versions (UE5 `1000..1018`, UE 5.0–5.7), `packageName`, `packageFlags`, `names`, `imports`, `exports`, `assetClass`, `assetName`, `importClasses`, `textureRefs`, `hasThumbnail`, `isMap`, `hasWorldPartition`, `headerTruncated?`, `rejectedReferences?`; for `.umap` also `actorCount` and `actorClasses` (direct exports of `PersistentLevel`, top `LIMITS.storedKeys`); also `references` (`material`, `texture`, `mesh`, `animation`, `audio`, `blueprint`, `level`, `soft-ref`, `uses`) for `/Game/...` and `/<Plugin>/...` hard imports and `SoftPackageReferences` (wording in `analysis/unrealKinds.ts`) | `unreal`, one `ue-*` class tag from `unrealClassTag()` (including `ue-map` and `ue-redirector`), or `unreal-unsupported-version` | Yes, when the package embeds a valid PNG, JPEG or raw BGRA `FObjectThumbnail` (256 px WebP) |
| `unreal-project` | uproject, uplugin | `kind`, `fileVersion`, `engineAssociation` (or `EngineVersion`), `friendlyName`, `versionName`, `category`, `description`, `canContainContent`, `isBetaVersion`, `modules` (names/types only, never reads `Source/`), `plugins` (enabled state) | `unreal`, `ue-project` or `ue-plugin` | No |
| `unity` | unity, prefab, mat (`notApplicable` outside a Unity project unless starting with `%YAML 1.`), asset, anim, controller, overridecontroller, playable, spriteatlas, rendertexture, physicmaterial | `assetKind`, `serialized` (`text` or `binary`), `objectCount`, `gameObjects?`, `prefabInstances?`, `meshRenderers?`, `skinnedMeshRenderers?`, `lights?`, `cameras?`, `animators?`, `audioSources?`, `colliders?`, `monoBehaviours?`, `name?`, `sampleRate?`, `durationS?`, `textureSlotCount?`, `truncated?`; plus GUID `references` (`prefab`, `material`, `texture`, `mesh`, `audio`, `animation`, `script`, `shader`, `uses`) resolved strictly against indexed `.meta` keys (`analysis/unityKinds.ts`) | `unity`, `unity-<assetKind>`, `unity-binary`, `has-mesh`, `has-animator` | No |
| `unity-meta` | meta | `guid`, `fileFormatVersion?`, `folderAsset?`, `importer?`, `textureType?`, `spriteMode?`, `maxTextureSize?`, `crunchCompression?`, `isReadable?`, `meshCompression?`, `animationType?`, `truncated?`; `keys` (`guid`, `ownerPath`, project-scoped) and `references` (`meta-of`). Reads 64 KiB at most; `notApplicable` outside a Unity project | none | No |
| `unity-project` | txt (`ProjectSettings/ProjectVersion.txt`) | `renderPipeline` (`URP`, `HDRP`, or `Built-in` from sibling `Packages/manifest.json`), `editorVersion?`, `editorRevision?`, `packageCount?`, `packages?` | `unity`, `unity-project`, `unity-urp`, `unity-hdrp` | No |
| `video` (2) | mp4, m4v, mov, webm | `container`, `durationS`, `width`, `height`, `rotation?` (`90`/`180`/`270` from `tkhd` matrix, swapping portrait `width`/`height`), `fps`, `codec`, `hasAudio` | `video`, `has-audio` | No |
| `audio` | wav, wave, ogg, opus, mp3, flac, aif, aiff, aifc, m4a | `container`, `codec`, `durationS`, `sampleRate`, `channels`, `bitDepth?`, `bitrateKbps?`, `lossless`, `loop?`, `cueCount?`, `peaks?` (uncompressed PCM), `peaksSampled?` | `audio`, `mono` / `stereo` / `multichannel`, `lossless` / `lossy`, `looping`, `has-cues`, `short`, `long` | Yes, for uncompressed PCM waveforms (256 px WebP) |
| `font` | ttf, otf, woff, woff2 | `format`, `outline`, `tables`, `glyphs?`, `unitsPerEm?`, `weightClass?`, `bold?`, `italic?`, `variable?`, `family?`, `subfamily?`, `fullName?`, `version?`, `uncompressedBytes?` | `font`, `ttf` / `otf` / `woff` / `woff2`, `variable-font`, `bold`, `italic` | No |
| `quake-map` (3) | map | `kind: 'quake-map'`, `format`, `variant`, entity/brush/face counts, `textures` and more (`QuakeMapMetadata` in `src/engine/quake/analyze.ts`); or `tooLarge` / `tooComplex` | `quake`, `quake-map`, `quake-standard`, `valve220`, `<variant>-map`, `has-player-start`, `has-brush-entities`, `has-patches`, `has-linked-groups`, `uses-wad` | Yes: drawn at 512 px in the worker, scaled to 256 px |
| `quake-wad` (2) | wad | `kind: 'quake-wad'` and the description from `describeQuakeWad()` | `quake`, `quake-wad`, `wad2` or `wad3` | No |

`high-poly` means more than 100,000 triangles in every mesh analyzer (`HIGH_POLY_TRIANGLES`, `MESH_HIGH_POLY_TRIANGLES`, `FBX_HIGH_POLY_TRIANGLES`).

## How data flows

1. The job queue runs `src/jobs/analysis.ts` `enqueueAnalysis()`, keyed by the file record id. It calls `runner.ts` `runAnalysis()` with an abort signal.
2. `runAnalysis()` loads the `files` record. A code file (`class: 'code'` or `isCodeFile(name)`) or a file whose status is not `present` gets an empty report. No analyzer sees it.
3. For each analyzer in `defaultAnalyzers` order that `accepts()` the file: no checksum means skipped. A stored row with the same `checksum` and `analyzerVersion` and no `error` is a cache hit, also skipped.
4. `runOne()` calls `analyze({ file, access, signal, previousError })`. All bytes come through `FileAccess` (`readBytes`, `openRead` with a range, `resolveSibling`, `resolveSiblings`).
5. On a result: a thumbnail and the row are written in one turn per cache key (`inTurn()`), then `applyDerivedTags()` (`src/model/tags`) replaces this analyzer's tags.
6. `notApplicable` (a `.map` that is not a Quake map, a `.wad` with Doom's magic): any old row and its tags are removed and the run counts as skipped.
7. On a throw: the row keeps its last good `data` and tags and only gets `error` (capped at 2000 characters). `UnjudgedFileError` stores nothing, so the file is tried again.
8. When a stored result no longer has a thumbnail, `releaseThumbnail()` deletes the cache file only if no `file-metadata` row still refers to that key.

`analyzePending()` runs files directly (default concurrency 2, big files one at a time). `src/jobs/analysis.ts` `enqueueAnalysisPending()` is the job-queue version of it.

## Invariants and limits

- No file here imports `fs`. `npm run check:fs-boundary` (`scripts/check-fs-boundary.mjs`) fails any `fs` import outside `src/storage/`.
- Code files are never read (step 2 above). `quake-map` also refuses the map of a code file, such as `app.js.map`. GameMaker event `.gml`/`.vsh`/`.fsh` files and Godot embedded scripts (`GDScript`, `VisualShaderNodeExpression`, etc.) are never decoded ([engine.md](./engine.md)); Godot 4 `.gdshader`/`.gdshaderinc` visual shader assets are carved out and read only by `godotShader.ts` without storing raw source ([../decisions.md](../decisions.md) 2026-12-04). `npm run check:no-code-parsing` checks that no code or shader parser package is imported.
- User folders are only read. Thumbnails go to the `CacheStore` in the app-data folder ([storage.md](./storage.md)), never into a source folder.
- References read from files (glTF URIs, MTL textures, `res://` paths, frame names) are untrusted. They resolve only through `FileAccess.resolveSibling(s)`, which refuses anything outside the source root. `gltf.ts` `checkRef()` refuses scheme URIs, absolute paths and `..` before asking.
- Engine root scoping and invalidation declarations live declaratively on `matchProjectRoot()` (`src/lib/engineFiles.ts`, matching `project.godot`, nested `ProjectSettings/ProjectVersion.txt`, and `*.uproject`/`*.uplugin`) and on `Analyzer.exts` / `projectScoped` / `companionExts` (`src/analysis/types.ts`), wired into `src/runtime/sourceLifecycle.ts`.
- Caps, as found:
  - `image.ts`: `MAX_READ_BYTES` 256 MiB; sharp `limitInputPixels` left at its default; `THUMB` 256. Our decoders: `LEGACY_IMAGE_LIMITS.maxPixels` 8192 x 8192 decoded (the header is still read above it), `maxSide` 65535.
  - `dae.ts`: `DAE_MAX_BYTES` 256 MiB (decoded whole as text), at most 200 image lookups; scanner `DAE_LIMITS` depth 256, tag 1 MiB; never expands entities (a DOCTYPE is skipped whole); declared counts are cut to the data there is.
  - `gltf.ts`: `MAX_FILE_BYTES` 512 MiB for the file and all its buffers together; `MAX_JSON_BYTES` 64 MiB; at most 16 GLB chunks; `MAX_NAMES` 100; `MAX_NAME_LENGTH` 200.
  - `obj.ts`: `MESH_MAX_BYTES` 512 MiB (STL and PLY use it too), `MTL_MAX_BYTES` 32 MiB, `MAX_MTLLIBS` 8, `MAX_MTLLIB_TOKENS` 16, `MAX_TEXTURE_RESOLVES` 200.
  - `fbx.ts`: `FBX_MAX_BYTES` 400 MiB; at most 100 `animationNames`, each cut to `LIMITS.storedString`. Worker limit `FBX_SCAN_TIMEOUT_MS` 120,000 (`src/jobs/offload.ts`).
  - `godot.ts`: `LIMITS.textBytes` 32 MiB, `MAX_RESOLVED` 500, `MAX_LISTED` 1000, `MAX_PROJECT_CLIMB` 32. `godotShader.ts`: `SHADER_LIMITS.maxBytes` 256 KiB.
  - `gamemaker.ts`: `LIMITS.textBytes`, `MAX_FRAMES_LISTED` 1024, `MAX_LAYER_RESOLVES` 2048.
  - `audio.ts`: `AUDIO_HEAD_BYTES` 64 KiB, `AUDIO_MAX_READ_BYTES` 40 MiB, `PEAKS_STREAM_MAX_BYTES` 32 MiB.
  - `unreal.ts`: at most `LIMITS.unrealHeaderBytes` (8 MiB) from the start of the file (degrading to `headerTruncated: true` on huge map headers), plus up to two bounded ranged reads for `FThumbnailTable` (`256 KiB`, `256` entries) and `FObjectThumbnail` (`4 MiB`, max `2048 px` side); ranged streams drain to EOF without cancelling. `unrealProject.ts`: `UNREAL_PROJECT_MAX_BYTES` (256 KiB).
  - `video.ts`: `VIDEO_HEAD_BYTES` 4 MiB, `VIDEO_MOOV_MAX_BYTES` 4 MiB, `MAX_TOP_BOXES` 64, `MAX_ELEMENTS` 20,000.
  - `quakeMap.ts`: `QUAKE_LIMITS.sniffBytes` 64 KiB head; `QUAKE_LIMITS.mapBytes` 64 MiB (larger gives `tooLarge`). Worker (`src/jobs/offload.ts`): `QUAKE_DEADLINE_MS` 45,000, `QUAKE_WORKER_TIMEOUT_MS` 90,000, `QUAKE_WORKER_HEAP_MB` 1024. A map stopped twice the same way (time or memory) is stored as `tooComplex`.
  - `quakeWad.ts`: `QUAKE_WAD_WHOLE_BYTES` 64 MiB; above it at most `QUAKE_STORE_LIMITS.rangedMiptexHeaders` (512) ranged reads.
  - `quakeFuncGodotReverse.ts`: `REVERSE_LIMITS` 500 imports, 5000 maps, 500 records per page.
  - `runner.ts`: `BIG_FILE_BYTES` 64 MiB.

## How it is tested

- Runner and queue: `tests/int/analysis-runner-unit.int.spec.ts`, `analysis-thumbnail-release.int.spec.ts`, `analysis.int.spec.ts`, `jobs-analysis.int.spec.ts`, `jobs-cancel.int.spec.ts`.
- Per analyzer (`tests/int/`): `analysis-image-unit`, `legacy-images` (BMP, TGA, PCX, DDS decoders, TIFF), `dae` (scanner, analyzer, preview source, URI policy), `analysis-gltf-unit`, `analysis-mesh-unit`, `analysis-fbx-unit`, `analysis-video`, `analysis-audio`, `analysis-quake`, `analysis-quake-thumbnail`, `quake-analyzers-unit`, `engine.int.spec.ts`, `engine-godot-unit`, `engine-godot-scene3d`, `engine-godot-material`, `engine-godot-shader`, `godot-spriteframes`, `engine-gamemaker-unit`, `engine-unreal-unit`, `fbx.int.spec.ts`.
- FuncGodot joins: `quake-funcgodot-join`, `quake-funcgodot-parse`, `quake-links`.
- Real files (the owner's projects, read-only): `real-godot-gm`, `real-unreal`, `real-quake`, `real-quake-funcgodot`, `samples.int.spec.ts`.
- End to end: `tests/e2e/quake-analyzers.e2e.spec.ts`, `tests/e2e/samples.e2e.spec.ts`.

## Known gaps

- `gltf.ts` checks only that images exist; it never reads pixels. A missing image goes into `missingImages`; a missing buffer is an error.
- glTF and FBX `bounds` are mesh-local: node transforms, skinning and unit scale are not applied (comments in `gltf.ts`, `fbx.ts`).
- Only `image`, `unreal` (embedded package thumbnails), `audio` (uncompressed PCM waveforms) and `quake-map` write cached thumbnails here; GameMaker `.yy` resources reuse their resolved image's cached thumbnail via `src/runtime/gmThumbnail.ts`, and 3D posters are drawn in a browser window and uploaded ([preview.md](./preview.md)).
- DDS: only the first mip of the first face is decoded, and BC6H, BC7, signed BC4/BC5 and float formats are not decoded at all. PSD, EXR, HDR, KTX2 and Klei/other `.tex` containers have no analyzer.
- Whether anything outside tests still calls `analyzePending()` **(unverified)**: a search of `src/` found only a mention in a comment in `src/jobs/analysis.ts`.

## Where the design docs differ from the code

- Step 5 §3 lists `defaultAnalyzers` as `[imageAnalyzer, gltfAnalyzer]`; there are 17. `AnalysisResult` gained `thumbnailFailed` and `notApplicable`, `analyze()` gained `previousError`, `RunReport` gained `removed`.
- Step 5 §3: `analyzePending` "runs files lacking a current row". The code lists every present non-code file and relies on the cache-hit check in `runAnalysis()`.
- [Step 6 contract](../contracts/step-6-engine.md) §2: `res://` resolves by looking up `project.godot` in `files`. `godot.ts` `projectDepth()` climbs with `resolveSibling` and `../` prefixes, up to 32 folders.
- Step 6 §4 scoped Unreal to `.uasset` only without thumbnails or references; `unreal.ts` (v3) now analyzes `.uasset` and `.umap`, extracts embedded thumbnails, emits `/Game/...` and `/<Plugin>/...` references, and `unrealProject.ts` parses `.uproject`/`.uplugin` JSON metadata.

## Related docs

- [engine.md](./engine.md), [preview.md](./preview.md), [runtime.md](./runtime.md), [storage.md](./storage.md)
- [Step 5 contract](../contracts/step-5-analysis.md), [Step 6 contract](../contracts/step-6-engine.md), [FBX support contract](../contracts/fbx-support.md)
- [2D files](../areas/2d-files.md), [3D files](../areas/3d-files.md), [Engine file types](../areas/engine-file-types.md), [Materials](../areas/materials.md)
- [Quake](../engines/quake.md) (§5 tags and metadata), [Godot](../engines/godot.md), [GameMaker](../engines/gamemaker.md), [Unreal](../engines/unreal.md), [FBX](../engines/fbx.md)
