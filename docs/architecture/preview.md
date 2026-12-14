# Preview

The preview decides, on the server, what the browser should draw for a file (a "preview source"), and draws it in the browser: 3D models and composed Godot 3D `.tscn` scenes with three.js, Godot materials and shaders in WebGL2, sprites with PixiJS, GameMaker rooms/tilesets/fonts/paths/curves on 2D canvas, images (including decoded TGA/DDS/PCX/BMP/TIFF and Unreal embedded thumbnails), video, audio with waveforms, and Quake maps and WAD texture sheets. It also renders 3D poster thumbnails in a hidden window.

Checked against the code at commit 4c6cdd3 (2026-12-05).

## Main files and entry points

Server side, `src/preview/` (no three.js):

| File | What it does | Who calls it |
|---|---|---|
| `index.ts` | `getPreviewSource(payload, id, deps?)`: picks a `PreviewSource` from the `files` record and stored `file-metadata` rows. `MODEL_PREVIEW_MAX_BYTES`. | `filePage.ts`, `src/app/(frontend)/compare/page.tsx`, `src/app/(frontend)/posters/[id]/page.tsx`. |
| `types.ts` | The `PreviewSource` union (including `GodotSceneSource`, `GodotMaterialSource`, `GodotShaderSource`, `gm-*` kinds, `audio`) and `ModelSource` (mesh, fbx, obj, stl, ply, dae). | Server and client. |
| `audio.ts`, `audioPlayback.ts` | `audioSource()` from stored `audio` metadata (`peaks`, `loop`, `facts`, `playable`) and playback helpers. | `index.ts`, `AudioPlayer.tsx`. |
| `gamemaker.ts` | `gamemakerPreviewSource()`: builds `sprite` (sprites and objects, with layer fallback, bbox/origin/9-slice, durations), `gm-room`, `gm-tileset`, `gm-font`, `gm-path`, `gm-curve` or `audio` (`GMSound`) sources. | `index.ts`. |
| `godotScene.ts`, `godotMaterial.ts`, `godotShader.ts` | `godotSceneSource()` (expands nested `.tscn` sub-scenes with cycle protection up to depth 4 / 32 sub-scenes / 512 nodes, resolving external `.glb`/`.gltf`/`.fbx`/`.obj`/`.stl`/`.ply`/`.dae` models and inline/external PBR materials + textures), `godotMaterialSource()`, `godotShaderFileSource()`, `godotShaderMaterialSource()`. | `index.ts`. |
| `clipLibrary.ts`, `clipMatches.ts`, `usedBy.ts` | Skeleton/joint clip matching across project glTFs (`GET/POST /files/:id/clip-matches`, reading `.glb.import` names via `glbImport.ts`) and paged `GET /files/:id/used-by`. | Routes; `MeshViewer.tsx`, `UsedByMore`. |
| `filePage.ts` | `getFilePagePreview()` and `getFilePreviews()` (batch preview resolution for `/versions/[id]`), each with a request-scoped `FileAccess` of its own; `getFilePageWithLinks()` adds the FuncGodot links. | `src/app/(frontend)/files/[id]/page.tsx`, `src/app/(frontend)/versions/[id]/page.tsx`. |
| `uri.ts` | `mapGltfUri()`, `mapFbxUri()`, `mapDaeUri()` (drops `file:` and uses the base name): the URL policy for sub-resources (textures, buffers, MTL, COLLADA images). | `src/components/preview/loadModel.ts`, `loadSimpleModels.ts`. |
| `viewport.ts` | Zod schema, defaults and `parseViewport()` for the viewport preferences (camera speeds, grid, background, view mode, FOV, tone mapping, exposure, lighting, fly camera). | `src/prefs/schema.ts`, the viewers. |
| `lightingPresets.ts` | `LIGHTING_PRESET_DATA`: five procedural light rigs. | `src/components/preview/Lighting.tsx`. |
| `poster.ts` | `POSTER_SIZE` 512, `POSTER_TIMEOUT_MS` 60,000, `posterCacheKey()`, `isPosterable()`. | `PosterRenderer.tsx`, `src/runtime/poster.ts`, `src/runtime/posters.ts`, the posters page. |
| `sync.ts` | `createSyncBus()`, `createViewSync()`: keeps two Compare viewers in step (camera, pan and zoom, play position). `zoomAt()`, `MIN_ZOOM` 0.25, `MAX_ZOOM` 32. | `CompareView.tsx`, `MeshViewer.tsx`, `VideoPlayer.tsx`. |
| `videoTime.ts` | Frame and time arithmetic: `usableFps()` (default 30), `frameAt()`, `stepTime()`, `formatTime()`. | `VideoPlayer.tsx`. |
| `fbxPaths.ts` | `normalizeFbxPathStrings()` turns `\` into `/` in binary FBX file-name strings (same length); `captureObjectUrls()` records object URLs FBXLoader makes, so they can be revoked. | `loadModel.ts`. |
| `fbxDisplay.ts` | `wrapFbxForDisplay()`: unit scale (clamped to 1e-4 to 1e4 cm) and X-up rotation; `hasGeometry()`. | `loadModel.ts`. |
| `objFaces.ts` | `dropLinesAndPointsFromFacedObj()`: removes `l` and `p` lines from an OBJ that has faces, so three.js OBJLoader keeps the faces. | `loadSimpleModels.ts`. |
| `quake.ts` | `quakeMapSource()`, `quakeWadSource()`: textures, WADs and palette for a map or WAD. `QUAKE_TEXTURE_LOOKUP`. | `index.ts`. |
| `quakeWads.ts` | `findQuakeTextureFiles()`, `findQuakePalette()`: finds a map's WADs and a `palette.lmp` near it. `QUAKE_WAD_LOOKUP`. | `quake.ts`. |
| `quakePaletteChoice.ts`, `quakePaletteHttp.ts` | The palette chosen per project: stored value, checks, and `GET`/`PUT /quake/palette`. | `quake.ts`; `src/app/(frontend)/quake/palette/route.ts`. |
| `quakeLinks.ts` | FuncGodot links for the file page; `GET /files/:id/quake-links` (`handleQuakeLinks()`). | `filePage.ts`; the quake-links route. |
| `quakeDeadline.ts` | `deadline()`, `within()`, `YIELD_MS` 15: time limits for searches inside a page request. | `quake.ts`, `quakeLinks.ts`. |

Client side, `src/components/preview/` (`'use client'`):

| File | What it does | Who calls it |
|---|---|---|
| `PreviewPanel.tsx` | Switches on `source.kind`; loads the WebGL viewers with `next/dynamic` and `ssr: false`. Test hooks: `data-testid="preview"`, `data-kind`, `data-rendered` (`true` or `empty`), `data-frame`. | `src/components/app/PreviewWithPrefs.tsx`, `CompareView.tsx`. |
| `MeshViewer.tsx` | React Three Fiber canvas for every `ModelSource`: orbit controls, auto-fit, view modes, tone mapping, clip picker. `frameloop="demand"`, `SETTLE_FRAMES` 4, `preserveDrawingBuffer`, a `webglcontextlost` handler. | `PreviewPanel.tsx`. |
| `loadModel.ts` | `loadModel()`: fetches the main file, sets the `LoadingManager` URL modifier, adds the legacy texture handler, picks GLTFLoader, FBXLoader, ColladaLoader (DAE: its unit and Z-up are applied by the loader; its clips are played) or the simple loaders, stages the model on the ground. `fitCamera()`, `disposeObject()`. | `MeshViewer.tsx`, `PosterRenderer.tsx`. |
| `legacyTextureLoader.ts` | `LegacyTextureLoader` (a `DataTextureLoader` over `src/engine/image`) for TGA, DDS and PCX textures, registered by extension so FBXLoader and MTLLoader use it. ColladaLoader keeps three.js's own TGALoader. | `loadModel.ts`. |
| `loadSimpleModels.ts` | OBJ (+ MTL), STL and PLY loaders. `TEXTURE_WAIT_MS` 20,000. Runs `scanStl()`/`scanPly()` first, so a file the analyzer refuses is not drawn. | `loadModel.ts`. |
| `Lighting.tsx` | Turns a lighting preset into a RoomEnvironment or drei Lightformers, a key light and a ground. | `MeshViewer.tsx` (the poster uses its own fixed lights). |
| `ViewportControls.tsx`, `useViewportPrefs.ts` | The viewer's toolbar; the saved `viewport` preferences, applied live. | `MeshViewer.tsx`. |
| `SpritePlayer.tsx` | PixiJS sprite viewer: nearest-neighbour scaling, play/pause, frame stepping and clickable frame strip, animation picker (`animations`), live loop/once/ping-pong toggle, variable `frameDurations`, `AtlasTexture` `frameRegions`, `gridSlice` strips/sheets, missing-composite layer compositing, Origin/Collision/Mask/9-slice overlays, and Compare `sync.play`. Also powers `src/components/app/SpriteSetFlipbook.tsx` for loose-image sprite sets (`src/lib/spriteSets.ts`). | `PreviewPanel.tsx`, `SpriteSetFlipbook.tsx`. |
| `AudioPlayer.tsx` | `<audio>` over `/files/:id/raw` (never autoplays; profile volume default 25%), waveform scrub bar, loop markers, and Compare sync. | `PreviewPanel.tsx`. |
| `VideoPlayer.tsx` | The browser's `<video>` with frame stepping; follows frames with `requestVideoFrameCallback` when there is one. | `PreviewPanel.tsx`. |
| `godot/` | `SceneViewer.tsx` (`buildGodotScene.ts`: composed 3D `.tscn` viewer supporting CSG primitives & `WorldEnvironment` cues, collapsible `godot-scene-outliner`, `ViewportControls`, Compare `SyncBus`, `Studio lights` / `Scene lights` toggle and unresolved-asset notices), `MaterialViewer.tsx` (`buildGodotMaterial.ts`, `proceduralTextures.ts`: lit 3D sphere/cube/quad preview for `StandardMaterial3D`, `ORMMaterial3D`, `CanvasItemMaterial` and Sky, supporting TGA/DDS/BMP/TIFF textures via `/files/:id/image`) and `ShaderViewer.tsx` (`buildGodotShader.ts`: live WebGL2 preview via `shaderTranspile.ts` with interactive uniform controls and linked `ShaderMaterial` presets). | `PreviewPanel.tsx`. |
| `gamemaker/` | `GmRoomViewer.tsx` (`gmRoomViewer.worker.ts`, `runGmRoomWorker.ts`: worker-decoded 2D room viewer for `$GMR*` and legacy layers with `parentRoom` inheritance & Compare support), `GmTilesetViewer.tsx` (with animated playback), `GmFontViewer.tsx`, `GmPathViewer.tsx`, `GmCurveViewer.tsx`, `GmSequenceViewer.tsx` (timeline & tracks). | `PreviewPanel.tsx`. |
| `CompareView.tsx` & `AnnotationOverlay.tsx` | Side-by-side compare (`CompareWithPrefs`) plus `perfect-freehand` SVG vector draw-over, 3D camera pose bookmarks (`camera3d`), and video/audio timecode/frame pins (`timeS`/`frame`) in `VersionPreview`/`ReviewQueuePlayer` and `NoteThread`. | `src/components/app/{CompareWithPrefs,ReviewQueuePlayer,VersionPreview}.tsx`. |
| `PosterRenderer.tsx` | Renders one model to a square WebP and POSTs it. Publishes `data-poster-state`. | `src/components/app/PosterHost.tsx`. |
| `quake/` | The Quake map viewer (`QuakeMapViewer.tsx`), the WAD sheet (`QuakeWadViewer.tsx`), their worker (`quakeViewer.worker.ts`, `runQuakeWorker.ts`), fly camera, panels and texture loading. | `PreviewPanel.tsx`. |

## Preview sources

`getPreviewSource()` in `src/preview/index.ts`, by extension. Every byte URL is an app route; see [runtime.md](./runtime.md) for `/files/:id/raw`, `/files/:id/sibling`, `/files/:id/thumbnail` and `/files/:id/poster`.

| Extension | Source | Notes |
|---|---|---|
| glb, gltf | `mesh` | `glbUrl` is `/files/<id>/raw`; `resolveBase` is `/files/<id>/sibling?ref=` for `.gltf`, empty for `.glb`. |
| png, jpg, jpeg, webp, gif | `image` | The raw URL. |
| hdr, exr | `hdr-image` | Raw URL decoded client-side via three.js `HDRLoader` / `EXRLoader` into `HdrExrViewer` with exposure EV slider and ACES / Reinhard / Linear / Alpha views; `none` over 128 MiB. |
| ttf, otf, woff, woff2 | `font` | Raw URL loaded via browser `FontFace` into `FontViewer` with size/tracking controls, editable sample text, and HUD size waterfall; `none` over 32 MiB. |
| tga, dds, pcx, bmp, tif, tiff (and dib, targa) | `image` | `/files/<id>/image`, a PNG decoded on request ([http-routes.md](./http-routes.md)). `none` over 256 MiB, or when the `image` row says `decodable: false` (DDS BC7 and others). |
| mp4, m4v, webm, mov | `video` | Raw URL (Range requests, no size cap). `fps`, `width`, `height`, `durationS` from the `video` row when present. |
| wav, wave, ogg, opus, mp3, flac, aif, aiff, aifc, m4a | `audio` | Raw URL (Range requests), with `peaks`, `loop`, `durationS`, `facts` and `playable` from the `audio` row when present. |
| fbx | `fbx` | `none` over 128 MiB, or when the `fbx` row has an error; `unitScaleCm` and `upAxis` from the row. |
| obj, stl, ply, dae | `obj` / `stl` / `ply` / `dae` | `none` over 128 MiB. |
| yy | `sprite`, `gm-room`, `gm-tileset`, `gm-font`, `gm-path`, `gm-curve`, `gm-sequence` or `audio` | Sprites and objects (with inherited sprite + mask) use `sprite`; rooms (with `parentRoom` inheritance, also enabled in Compare), tilesets (animated), fonts, paths, animation curves, sequences (`GmSequenceViewer`) and sounds use their matching viewer (`src/preview/gamemaker.ts`). `/files/:id/thumbnail` delegates `.yy` sprites, fonts, tilesets and objects to the underlying image's 256 px WebP and hashes sprite PNG checksums into `gm-room` poster keys so room thumbnails refresh automatically on sprite edits (`src/runtime/gmThumbnail.ts`). |
| tscn, tres, material | `godot-scene`, `godot-material`, `godot-shader`, `mesh`, `sprite` or `image` | Materials use `godot-material` (or `godot-shader` for `ShaderMaterial`); a 3D `.tscn` scene (`metadata.scene3d`, including CSG primitives and `WorldEnvironment`) uses `godot-scene` and generates 3D scene posters via `PosterRenderer` (`SpriteFrames` `.tres` also delegates `/files/:id/thumbnail` to its first frame texture). Otherwise `none`. |
| gdshader, gdshaderinc | `godot-shader` | Live WebGL2 shader preview with resolved `#include`s, uniform controls, and linked `ShaderMaterial` presets (`none` for `.gdshaderinc` includes alone when not directly previewable, showing compatibility notes). |
| uasset, umap | `image` | `/files/<id>/thumbnail`, the embedded WebP thumbnail cached by the `unreal` analyzer (works in File Detail and Compare); `none` when unanalyzed, unsupported, errored, or when the package embeds no thumbnail. |
| map | `quake-map` | Needs `deps.access`; see Quake below. |
| wad | `quake-wad` | Needs `deps.access`. |

Code files give `none` ("excluded (code)"), and so do files not present. Any thrown error gives `none` ("preview unavailable"). At most 1024 sprite frames (`MAX_FRAMES`).

## How data flows

1. The file page calls `filePage.ts` `getFilePageWithLinks()`. For a code file it returns no source at all. Otherwise `getFilePagePreview()` creates a `FileAccess` for this request only and calls `getPreviewSource()`. (The page must not use the shared `FileAccess`; the comment in `filePage.ts` explains a wrong 500 instead of 403 it caused.)
2. `getPreviewSource()` reads only the `files` record and `file-metadata` rows. It reads no file bytes, except a map's `.map.import` while looking for FuncGodot scenes.
3. `PreviewPanel` mounts the viewer for `source.kind`.
4. `MeshViewer` calls `loadModel()`, which fetches the main URL and loads sub-resources through `LoadingManager.setURLModifier()`. `mapGltfUri()` lets through only the main URL, `data:` and `blob:` URIs, and relative refs, which become `resolveBase + encodeURIComponent(ref)`. `mapFbxUri()` also maps an absolute texture path to its base name next to the model. A blocked ref loads `data:,`.
5. FBX: `normalizeFbxPathStrings()`, then FBXLoader inside `captureObjectUrls()`, then `wrapFbxForDisplay()`. FBX animation is not played (comment in `loadModel.ts`).
6. The model is placed with its centre on the origin and its lowest point at y = 0; the camera fits its bounds.

**Lighting and viewport.** Presets `neutral`, `studio-softbox`, `outdoor`, `rim`, `dark-turntable` are procedural: three.js RoomEnvironment or drei Lightformers, no HDR files and nothing from the network (`lightingPresets.ts` header). View modes: shaded, wireframe, normals, UV checker. Stored preferences go through `parseViewport()`, which replaces each bad field with its default and never throws.

**Posters.** `electron/main.ts` asks `/runtime/posters/pending` for a file and opens `/posters/<id>` in a hidden window. That page builds the source with `getPreviewSource()` and, if `isPosterable()`, `PosterRenderer` draws one fixed view (neutral light, solid background, 3/4 view, no animation) at 512 px and POSTs the WebP to `/files/<id>/poster`. The runtime stores it at `thumbnails/<checksum>-poster-512.webp` plus a 256 px copy. Details in [runtime.md](./runtime.md).

**Video time sync.** `videoTime.ts` aims each frame step at the middle of the target frame, so the browser cannot round into the previous one. In Compare, `VideoPlayer` applies the other side's play state and leaves positions within `SYNC_TOLERANCE_S` (0.08 s) alone while playing.

**Compare.** The Compare page calls `getPreviewSource(…, { inCompare: true })` with no `FileAccess`, so maps and WADs give `none` there. `createViewSync()` shares the camera (in units of model radius), pan and zoom, or play position.

**Quake map.** `quakeMapSource()` needs a `quake-map` row without error, `tooComplex` or `tooLarge`. Within `QUAKE_TEXTURE_LOOKUP.totalMs` (6000 ms) it finds the project's chosen palette (`QUAKE_PALETTE_CHOICE_MS` 750), the map's WADs (`QUAKE_WAD_LOOKUP`, 3000 ms, 64 WADs, 2000 refs, 4 parent folders), the FuncGodot texture folder (`joinMs` 2500), and loose images by texture name (2048 names; png, jpg, jpeg, webp, bmp). Every lookup goes through `FileAccess.resolveSiblings()`. A slow or failed lookup costs textures, never the preview. In the browser, `QuakeMapViewer` fetches the map with `fetchCapped()` (at most `QUAKE_LIMITS.mapBytes`, 64 MiB) and a browser worker parses it, reads WAD textures by HTTP ranges from `/files/<id>/raw` (`src/engine/quake/wadFetch.ts`), and builds the scene. Loose images are capped by `TEXTURE_LOAD_LIMITS` (6 at once, 16 MiB a file, 60 s for all, 256 MiB decoded in total). Watchdog `QUAKE_WORKER_WATCHDOG_MS` 90,000; worker deadline `QUAKE_WORKER_DEADLINE_MS` 60,000. Full design: [Quake](../engines/quake.md) §2.

**Quake WAD.** `quakeWadSource()` adds the palette; `QuakeWadViewer` asks the same worker for a texture sheet. No WebGL.

## Invariants and limits

- Nothing here imports `fs` (`npm run check:fs-boundary`). The browser gets bytes only from app routes; the server side gets them only through `FileAccess`.
- Code files are never previewed or served. `getPreviewSource()` returns `none` for them, the page skips them, and the raw routes refuse them with 403 ([runtime.md](./runtime.md)).
- User folders are only read. Posters are written to the cache by the runtime, never into a source folder.
- Every string from a file is shown as React text. No URL from a file is fetched as written: sub-resources go through `uri.ts`, Quake textures through `FileAccess` references.
- Palette and links routes answer fixed messages, never a path; `PUT /quake/palette` is same-origin only (`assertSameOrigin()`).
- Size caps: `MODEL_PREVIEW_MAX_BYTES` 128 MiB (FBX, OBJ, STL, PLY, DAE); no cap on GLB/glTF in `index.ts`, but the poster list uses `POSTER_MAX_BYTES` (512 MiB for glb/gltf, 128 MiB for the others, `src/runtime/posters.ts`); `QUAKE_LIMITS.mapBytes` 64 MiB for maps; video has none (streamed with ranges).
- Time caps: `POSTER_TIMEOUT_MS` 60,000; `TEXTURE_WAIT_MS` 20,000 for model textures (later textures are applied when they arrive); the Quake limits above.

## How it is tested

- Unit and integration: `tests/int/preview-source.int.spec.ts` (sources, `uri.ts`, `sync.ts`, `viewport.ts`, `videoTime.ts`, `fbxPaths.ts`, `fbxDisplay.ts`, `objFaces.ts`, lighting presets, `posterCacheKey()`), `preview-godot-scene.int.spec.ts`, `preview-godot-material.int.spec.ts`, `engine-godot-shader.int.spec.ts`, `godot-spriteframes.int.spec.ts`, `sprite-sets.int.spec.ts`, `legacy-images.int.spec.ts`, `dae.int.spec.ts`, `clip-library.int.spec.ts`, `clip-matches.int.spec.ts`, `server-page-file-access.int.spec.ts`, `posters-pending.int.spec.ts`, `thumbnail-route.int.spec.ts`, `prefs.int.spec.ts`.
- Quake: `quake-preview-source`, `quake-wad-lookup`, `quake-palette-choice`, `quake-palette-settings`, `quake-links`, `quake-viewer-page` (`fetchCapped`), `quake-viewer-scene`, `quake-viewer-notices`, `quake-wad-viewer`, `quake-browser-safety`, `quake-fly`, `quake-ui`, `quake-views`, `ui-quake-facts` (all `tests/int/`).
- End to end: `tests/e2e/preview.e2e.spec.ts`, `viewport.e2e.spec.ts`, `render-idle.e2e.spec.ts` (an idle model draws nothing), `quake-viewer.e2e.spec.ts`, `quake-palette.e2e.spec.ts`, `samples.e2e.spec.ts`. Fixtures: `tests/helpers/fixturesPreview.ts`, `fixturesQuakeRoom.ts`, `viewportOverlays.ts`.

## Known gaps

- FBX animation is not played; glTF and COLLADA `.dae` clips are.
- Quake maps, WADs and GameMaker rooms give `none` in Compare.
- 2D/UI Godot `.tscn` scene composition (`Node2D`, `Control`, `TileMapLayer`, CSG, `MultiMesh`) is not composed as a full 2D layout: 3D `.tscn` scenes compose via `godot-scene`, while 2D sprite scenes fall back to their resolved `Texture2D` resources.
- WebGL context loss shows "Preview paused" with a "Reload preview" button that remounts the canvas; there is no automatic restore.
- Not built (planned or dropped in the old design): turntable capture, onion skin, a GPU memory budget, particles. No code for any of them was found in `src/`.

## Where the design docs differ from the code

- [Rendering area](../areas/rendering.md) §1 says FBX, OBJ, STL and PLY reach the viewer as converted GLB. The viewer loads them directly with three.js FBXLoader, OBJLoader/MTLLoader, STLLoader and PLYLoader.
- Rendering §1 and §4 plan bundled CC0 HDR environments; the presets are procedural and ship no HDR files.
- Rendering §3.2 plans a PNG `renderPoster()`; posters are WebP, rendered by `PosterRenderer` in a hidden window and uploaded.
- Rendering §1 puts A/B compare and normals/UV views out of v1; both exist (`CompareView.tsx`, `VIEW_MODES`).
- Rendering §5 suggests a 200 MB live GLB limit; the code has no GLB cap in `getPreviewSource()`.
- [Step 7 contract](../contracts/step-7-preview.md) §3: a Godot `.tscn` with the `has-mesh` tag gives `mesh`. In v7+, a `.tscn` with `metadata.scene3d` builds a composed `godot-scene` source (falling back to the first resolved `.glb`/`.gltf` ext resource only on pre-v7 rows).
- Step 7 §3 lists four source kinds; the code adds `fbx`, `obj`, `stl`, `ply`, `video`, `quake-map` and `quake-wad` (the Quake ones are in the contract's amendments).

## Related docs

- [analysis.md](./analysis.md), [engine.md](./engine.md), [runtime.md](./runtime.md) (file routes, posters), [storage.md](./storage.md), [prefs-and-profiles.md](./prefs-and-profiles.md)
- [Step 7 contract](../contracts/step-7-preview.md), [FBX support contract](../contracts/fbx-support.md)
- [Rendering](../areas/rendering.md), [3D files](../areas/3d-files.md), [2D files](../areas/2d-files.md)
- [Quake](../engines/quake.md) §2 and §4, [FBX](../engines/fbx.md)
