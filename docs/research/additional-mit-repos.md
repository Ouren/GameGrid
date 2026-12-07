# GameGrid — Additional MIT-Compatible Open-Source Repository Audit

**Status:** Supplemental primary-source research audit (2026-12-05), verified against [`package.json`](../../package.json) (`v1.2.0`), `package-lock.json`, [`electron/openable.ts`](../../electron/openable.ts), [`scripts/check-licenses.mjs`](../../scripts/check-licenses.mjs), [`scripts/third-party-notices.mjs`](../../scripts/third-party-notices.mjs), [`scripts/check-no-code-parsing.mjs`](../../scripts/check-no-code-parsing.mjs), and [`docs/decisions.md`](../decisions.md). Companion to [`docs/research/v1.3-mit-libraries.md`](./v1.3-mit-libraries.md) (which already covers `@mantine/spotlight`, `@tanstack/react-virtual`, `zod`, `@leeoniya/ufuzzy`, `perfect-freehand`, `ag-psd`, `tex-decoder`, `MD2Loader`/`TDSLoader`/`LWOLoader`/`TGALoader`/`DDSLoader`/`KTX2Loader`, Gantt/DAG libraries, Unity YAML, Quake BSP/MDL/PAK/PK3, LZ4, `uasset-reader-js`, and app-hardening helpers).

> [!IMPORTANT]
> **Baseline discoveries in `package-lock.json` & `node_modules`:**
> 1. **Zero-install 3D, viewport & glob modules already on disk (`dev: false`):**
>    - `meshoptimizer@1.1.1` (`MIT`, 0 deps, ships `LICENSE.md`) **and** `three@0.187.0`'s inline-WASM decoder `three/examples/jsm/libs/meshopt_decoder.module.js` (`29.2 KB`, 0 external `.wasm` fetches) are already installed—yet `GLTFLoader` in [`loadModel.ts`](../../src/components/preview/loadModel.ts) and [`buildGodotScene.ts`](../../src/components/preview/godot/buildGodotScene.ts) leaves `meshoptDecoder = null` today, causing `gltfpack` GLBs to fail in the 3D viewer.
>    - `three@0.187.0` (`MIT`, 0 external deps) already ships Node-24-compatible `HDRLoader.js` (`RGBELoader.js` is `@deprecated, r180`), `EXRLoader.js`, `VOXLoader.js`, and `DRACOLoader.js` (`libs/draco/gltf/*`). Meanwhile, `sharp@0.35.5` (`libvips 8.18.7`) omits both OpenEXR (`sharp.format.exr === undefined`) and Radiance `.hdr` (`sharp.format.rad.input.buffer === false`) on Windows while supporting UltraHDR JPEG (`uhdr: 2.0.2`).
>    - `@react-three/drei@10.7.9` (`MIT`) already pulls **`three-mesh-bvh@0.8.3`** (`MIT`, 0 deps, ships `LICENSE`), **`camera-controls@3.1.2`** (`MIT`, 0 deps, ships `LICENSE`), `troika-three-text@0.52.5` (`MIT`, ships `LICENSE`), and `three-stdlib@2.36.1` -> `draco3d@1.5.9` (`Apache-2.0`, **ships NO `LICENSE` file in its npm tarball**—direct import fails `check:licenses`!).
>    - **`picomatch`** is installed at both `2.3.2` (root) and `4.0.7` (nested under `tinyglobby`), **`@vscode/diff@0.0.2-145`** (`MIT`, 0 deps) is installed under `monaco-editor`, and **`react-transition-group@4.4.5`** (`BSD-3-Clause`) is installed in production `node_modules`.
> 2. **Lockfile & peer traps uncovered:**
>    - **Direct-import gate ([`scripts/third-party-notices.mjs`](../../scripts/third-party-notices.mjs)):** Any package imported directly by name in `src/` or `electron/` must be promoted into [`package.json`](../../package.json) `dependencies` (unless accessed via an already-listed direct dependency such as `three/examples/jsm/*` or `@react-three/drei`).
>    - **Mantine v9 lockstep peers:** Installed `@mantine/core@9.8.2` pins exact sibling version `9.8.2` and `react: ^19.2.0` in `peerDependencies`; every added `@mantine/*` module must match `9.8.2` in lockstep.
>    - **Hoisted `react-is` mismatch:** `node_modules/react-is` is hoisted at `16.13.1` alongside `react@19.3.1`, breaking libraries that inspect React 19 elements via `react-is` (such as `recharts`).
>    - **Hidden remote CDN imports inside `three@0.187.0`:** `three/examples/jsm/loaders/TTFLoader.js` and `three/examples/jsm/libs/demuxer_mp4.js` hardcode `https://cdn.jsdelivr.net/...` ESM imports, failing offline Electron packaging and `default-src 'self'` CSP.

---

## Executive Summary Matrix

| Priority Tier | Candidate / Target | Domain | License & Runtime Deps | Est. Savings vs. Key Guardrail |
|---|---|---|---|---|
| **Tier 1: High-Impact v1.3 Quick Wins** | `three` `meshopt_decoder.module.js` / `meshoptimizer@^1.1.1` | 3D glTF | `MIT` (`LICENSE.md`) · 0 deps (installed) | Saves ~1,500+ LOC SIMD codec; unblocks `gltfpack` GLBs; cap `count * byteStride <= 256 MiB` |
| | `three` `HDRLoader.js` + `EXRLoader.js` (behind `hdrExrGuard.ts`) | 3D / HDR-EXR | `MIT` (+ BSD-3-Clause notices) · 0 new deps (installed) | Saves ~3,500+ LOC PIZ/B44/DWA/RGBE; fixes `sharp` Windows EXR/HDR gap; run server `EXRLoader` in `workerPool.ts` |
| | `three-mesh-bvh` (`^0.8.3`, via Drei / promoted) | 3D Review Pins | `MIT` (`LICENSE`) · 0 deps (installed) | Saves ~1,500+ LOC SAH BVH; `<0.2 ms` raycast on 1M-tri sculpts; keep `useSharedArrayBuffer: false` |
| | `pixelmatch` (`^8.0.0`) | 2D Visual Diff | `ISC` (`LICENSE`) · 1 dep (`pngjs@^7.0.0`, `MIT`, tree-shaken in client) | Saves ~250 LOC YIQ + AA pixel diff for `/compare` heatmaps; cap `<= 4096x4096` |
| | `opentype.js` (`^2.0.0`) | Fonts (Track D2) | `MIT` (`LICENSE`) · 0 deps in `2.0.0` | Saves ~1,500+ LOC SFNT/CFF/WOFF + `OS/2.fsType` license audits; add 44-byte `wOFF` `totalSfntSize <= 64 MiB` guard + `{ lowMemory: true }` |
| | `@tonejs/midi` (`^2.0.28`) | Audio / MIDI (D3) | `MIT` (`LICENSE`) · 2 MIT deps (`midi-file`, `array-flatten`) | Saves ~400 LOC SMF tempo/program/note parsing; guard 14-byte `MThd` + `size <= 1 MiB`, `tracks <= 128` |
| | `diff` (`kpdecker/jsdiff`, `^8.0.0`) | Text / Sync Diff | `BSD-3-Clause` (`LICENSE`) · 0 deps | Saves ~500 LOC Myers patch/line diff on `.tscn`/`.yy`/`.ent` & task Markdown; enforce `maxEditLength` + `timeout` |
| | `@mantine/hooks` (`useHotkeys`, `9.8.2`) | Production UI | `MIT` (`LICENSE`) · 0 deps (installed) | Saves ~150 LOC shortcut wiring; wrap with `openModalCount() === 0` + explicit `ctrl+k` (`!e.metaKey`) |
| | `ignore` (`^7.0.16`) / `picomatch` (`^4.0.7`) | Glob / Budgets | `MIT` (`LICENSE`) · 0 deps (installed) | Reuse `ignore` (`buildIgnoreMatcher`) or promote `picomatch@^4.0.7` with `{ noextglob: true, maxLength: 256 }` |
| **Tier 2: Strong v1.4+ Roadmap Adoptions** | `three` `DRACOLoader` + `libs/draco/gltf/*` static copy | 3D glTF Draco | `MIT` (`three`) + `Apache-2.0` (`draco` wasm) · 0 new npm deps | Unblocks `KHR_draco_mesh_compression` GLBs via `/draco/gltf/` static copy + Apache-2.0 notice; cap `<= 10M` verts |
| | `three` `VOXLoader.js` (behind `src/engine/mesh/vox.ts` guard) | Voxel `.vox` | `MIT` · 0 deps (installed) | Saves ~400 LOC greedy meshing; pre-scan **must** block `VOXLoader`'s 64 GiB `SIZE` bomb & scene-graph cycles |
| | `@mantine/dates` (`9.8.2`) + `dayjs` (`^1.11.x`) | Production UI | `MIT` (`LICENSE` on both) · `dayjs` 0 deps | Saves ~500 LOC WCAG calendar/range picker; keep strict `YYYY-MM-DD` string mode to avoid UTC day shift |
| | `@mantine/notifications` (`9.8.2`) | Production UI | `MIT` (`LICENSE`) · `@mantine/store` + installed `react-transition-group` | Saves ~250 LOC toast queue for non-critical confirmations; never auto-dismiss errors or sync conflicts |
| | `microdiff` (`^1.5.0`) | Object Diff | `MIT` (`LICENSE`) · 0 deps | Optional nested JSON path deltas beyond `metadataDiff.ts`; pre-cap depth & `MAX_DIFF_ROWS = 500` |
| | `@rive-app/canvas-single` (`rive-wasm`) | 2D Vector `.riv` | `MIT` (`LICENSE`) · 0 deps | Safe inline-WASM `.riv` playback (standard `@rive-app/canvas` hits `unpkg.com`!); cap `<= 16 MiB` |
| | `@lottiefiles/dotlottie-web` (`ThorVG` WASM) | 2D Vector Lottie | `MIT` (`LICENSE` on wrapper + ThorVG) · 0 deps | Renders Lottie via WASM `<canvas>` without `eval()` or SVG XSS; pin local `DotLottie.setWasmUrl()` |
| | `ssim.js` (`^3.5.0`) | Automated QA | `MIT` (`LICENSE`) · 0 deps | Perceptual SSIM score budgets for v1.4+ regression suites (`pixelmatch` is better for interactive `/compare`) |
| | `chiptune3` (`DrSnuggles/chiptune`) + `mpg123`-free `libopenmpt` | Tracker Playback | `MIT` + `BSD-3-Clause` · client-only WASM | Lazy `AudioWorklet` tracker preview post-1.3 (keep server strictly header-only per `decisions.md`) |
| | `mp4box` (`gpac/mp4box.js`, `^2.6.0`) | Client Video | `BSD-3-Clause` (`LICENSE`) · 0 deps | Optional v1.4+ client WebCodecs scrub demuxer only (keep `src/analysis/video.ts` on server) |
| **Tier 3: Build Clean-Room Instead** | Aseprite `.ase`/`.aseprite` (`src/engine/aseprite/`) | 2D Pixel Art | Clean-room TS + `node:zlib` + `sharp` (0 deps) | ~320 LOC; maps frames/tags/layers/slices straight into `SpriteViewer` (`ase-parser` has zip-bomb & no compositing) |
| | Krita `.kra` & OpenRaster `.ora` (`src/engine/image/kraOra.ts`) | 2D Layered Art | Clean-room ZIP (`node:zlib`) + `dae.ts`-style XML + `sharp` | ~120 LOC; extracts `mergedimage.png` + layer counts with 0 new deps and 0 XML entity expansion |
| | LDtk (`.ldtk`), Tiled (`.tmj`/`.tmx`), Ogmo (`.ogmo`) | 2D Tilemaps | Clean-room TS + `zod` + `node:zlib` + `pixi.js` | ~80–220 LOC each; `ldtk@0.8.7` is stale (v0.7), `tmx-parser` uses `sax` + `node:fs` |
| | Spine / DragonBones JSON & `.atlas` fact scanners | 2D Skeletal | Clean-room `zod` + text scanner (0 deps) | ~70–100 LOC each; extracts bone/slot/anim facts & atlas PNG `references` without Spine runtime license |
| | Blockbench `.bbmodel` (`zod` + Three cuboid builder) | Indie 3D | Clean-room TS + `zod` + `three` (0 deps) | ~200 LOC; upstream `JannisX11/blockbench` is `GPL-3.0` |
| | 3D Camera Pose Lerp (on existing `OrbitControls` + `CameraState`) | 3D Bookmarks | Clean-room TS (~30 LOC) | Preserves `render-idle` e2e gate (`SETTLE_FRAMES = 4`) & `SyncBus` (`camera-controls` damping risks stray frames) |
| | FMOD (`.bank`/`.fsb`), Wwise (`.bnk`/`.wem`/`.pck`), CRI (`.adx`/`.acb`) | Audio Middleware | Clean-room `readRange` + `audioRiff.ts` (0 deps) | ~200 LOC header/subsong/codec scanner; respects 2026-12-02 zero-server-decode rule (`music-metadata` skipped) |
| | ITU-R BS.1770-4 / EBU R128 LUFS (`src/preview/audioLoudness.ts`) | Audio Budgets | Clean-room Web Worker TS (0 deps) | ~130 LOC K-weighting biquad + gating; avoids deprecated `ScriptProcessorNode` (`needles`) & WASM plumbing |
| | Tracker headers (`.mod`/`.xm`/`.s3m`/`.it`), BMFont `.fnt`, `.woff2` tables | Audio & Fonts | Clean-room `readRange` + `node:zlib` Brotli (0 deps) | ~80–150 LOC each; avoids `fontkit` (8 deps), `wawoff2` (500 KB WASM), and `parse-bmfont-xml` (`xml2js`) |
| | Extend `src/analysis/video.ts` (`.mkv`, audio tracks) + Bink `.bik`/`.bk2` | Video Metadata | Clean-room TS (~45 + ~50 LOC, 0 deps) | Enables `.mkv` already supported by `video.ts` EBML + 44-byte Bink 1/2 header specs |
| | Keep `RichTextEditor.tsx`, `csvCell()`, `workerPool.ts`, & main Tracker Brokers | UI & Infra | Existing clean-room TS + `fetch` + `zod` (0 deps) | Preserves `isSafeHref`, CSV-injection guard, worker `terminate()` DoS recovery, and main-only token TCB (skip `@mantine/tiptap`, `@mantine/charts`, `fast-diff`, `PapaParse`, `comlink`, `devalue`/`superjson`, `@linear/sdk`, `@gitbeaker/rest`, `jira.js`) |
| **Tier 4: Disqualified License / Packaging Traps** | `@esotericsoftware/spine-*` & `pixi-spine` | 2D Skeletal | **Spine Runtimes License** (Proprietary) | Requires every end user to hold a paid Spine Editor license; fails `check:licenses` |
| | `airbnb/lottie-web` | 2D Vector | `MIT` — **Security Disqualified** | Executes untrusted JSON expressions via `eval()` / `new Function()` (renderer XSS) |
| | `dmtrKovalenko/odiff` (`odiff-bin`) | 2D Diffing | `MIT` — **Native Binary Trap** | Spawns OS `.exe` on disk paths (`src/storage` & ASAR violation; platform subpackages risk missing `LICENSE`) |
| | `JannisX11/blockbench`, `aseprite/aseprite`, `mapeditor/tiled` (`src/tiled`) | 2D/3D Editors | **`GPL-3.0` / Proprietary EULA / `GPL-2.0+`** | Disqualified code sources; never read or port editor C++/TS implementation code |
| | Standalone `draco3d` / `draco3dgltf` npm packages | 3D glTF Draco | `Apache-2.0` — **Missing `LICENSE` File** | Published npm tarball omits `LICENSE`/`COPYING`, failing `scripts/check-licenses.mjs` `L82–83` |
| | `Vanilagy/mediabunny` (`MPL-2.0`) & `colxi/midi-parser-js` (`GPL-3.0`) | Media / MIDI | **`MPL-2.0` / `GPL-3.0` Copyleft** | Rejected by `CLAUDE.md` and `scripts/check-licenses.mjs` |
| | FMOD / Wwise / CRI SDKs, `bnnm/wwiser`, `vgmstream`, stale `libxmp` npm | Audio Middleware | **Proprietary / No `LICENSE` / `LGPL-2.1+`** | Non-MIT licenses, native C++ binaries (`npmRebuild: false`), and server compressed-codec policy violations |
| | `three` `TTFLoader.js` & `three/libs/demuxer_mp4.js` | Fonts / Video | `MIT` — **Hardcoded Remote CDN Trap** | Hardcodes `https://cdn.jsdelivr.net/...` ESM imports; breaks offline Electron & `default-src 'self'` CSP |

---

## Hard Constraints Applied Across All Four Tracks

Every repository below was audited directly against primary sources (`github.com` source trees, `LICENSE`/`COPYING` files, `package.json` manifests, and local `node_modules`) under five non-negotiable GameGrid gates:

1. **License allowlist & notice gate ([`scripts/check-licenses.mjs`](../../scripts/check-licenses.mjs), [`scripts/third-party-notices.mjs`](../../scripts/third-party-notices.mjs)):** Every package and all runtime transitive dependencies must declare an allowlisted license (`MIT`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `Apache-2.0`, `0BSD`, `BlueOak-1.0.0`, `CC0-1.0`, `Unlicense`, `Python-2.0`, `Zlib`, `CC-BY-4.0`) **and** ship a matching `LICENSE`/`COPYING` file inside its published npm tarball.
2. **Packaging & native-addon gate ([`package.json`](../../package.json)):** `"npmRebuild": false` and `asar: true` disqualify `node-gyp` native addons and unpacked CLI `.exe` wrappers unless explicitly justified.
3. **Code-parsing & XML-entity gates ([`scripts/check-no-code-parsing.mjs`](../../scripts/check-no-code-parsing.mjs), [`docs/decisions.md`](../decisions.md) 2026-12-04):** Zero third-party AST/code/shader parsers; zero XML entity-expanding parser dependencies (`sax`, `xml2js`, `@xmldom/xmldom`).
4. **Audio server codec gate ([`docs/decisions.md`](../decisions.md) 2026-12-02):** Compressed audio is **never** decoded in the server process; server indexing reads bounded container headers (`<= 40 MiB` reads), while playback/loudness decoding runs in the renderer/Web Worker.
5. **Storage & token-broker boundaries (`CLAUDE.md`):** Zero `node:fs` outside `src/storage/`; tracker tokens never leave Electron main (`dist-electron/main.cjs`); all file, archive, font, mesh, and diff inputs enforce explicit byte, dimension, ratio, and time caps.

---

## 1. 2D Art, Pixel Art (`.aseprite`), Tilemaps (`LDtk`/`Tiled`), 2D Skeletal Traps & Visual Diffing (`pixelmatch`)

### 1.1 Visual Image Diffing (`/compare` & Room/Poster Compare)

#### `mapbox/pixelmatch` (`pixelmatch@8.0.0`)
- **Official URLs:** [github.com/mapbox/pixelmatch](https://github.com/mapbox/pixelmatch) · [npmjs.com/package/pixelmatch](https://www.npmjs.com/package/pixelmatch)
- **License (+ `LICENSE` check):** `ISC` (on `ALLOW` list); ships `LICENSE` file matching `TEXT_HINT.ISC`.
- **Runtime Dependencies:** **1 declared dependency:** `pngjs@^7.0.0` ([github.com/pngjs/pngjs](https://github.com/pngjs/pngjs), `MIT`, 0 runtime deps, ships `LICENSE` file). `pixelmatch/index.js` (~200 LOC, pure ESM, bundled `index.d.ts`) has **0 imports** and operates purely on `Uint8Array` / `Uint8ClampedArray` RGBA buffers; `pngjs` exists only for the CLI `bin/pixelmatch`. Next.js/esbuild tree-shakes `pngjs` out of client bundles, while `third-party-notices.mjs` cleanly records `pngjs` (`MIT`) in `THIRD_PARTY_NOTICES.txt`.
- **Maintenance & Stack Compatibility:** Active v8 pure ESM + TypeScript definitions; works in Electron renderer (`OffscreenCanvas` / `ImageData`), Web Workers, and Node 24 (`sharp().ensureAlpha().raw()`), with `npmRebuild: false` safety and zero React 19 / Mantine v9 coupling.
- **Security / DoS / Bounds Traps:** Synchronous `O(width * height)` pass over three RGBA buffers (`12 bytes/px`). In [`CompareView.tsx`](../../src/components/preview/CompareView.tsx) (which already computes `useSameSize` for `SplitSlider`), enforce `width * height <= 16_777_216` (`4096x4096`, max 64 MiB per buffer) before decoding and offload diffs `> 1024x1024` to a Web Worker so the UI stays responsive.
- **Concrete LOC / Risk Savings:** Saves ~200–250 LOC of YIQ perceptual color-delta math and V. Vniauskas anti-aliased pixel detection (preventing false-positive diff noise along subpixel AA edges of 3D turntable posters and rotated sprites). Unlocks 1-click **"Diff heatmap"** + changed-pixel percentage alongside `Side by side` and `Split slider`.
- **Verdict:** **Tier 1 — Adopt (v1.3).**

#### `dmtrKovalenko/odiff` (`odiff-bin`)
- **Official URLs:** [github.com/dmtrKovalenko/odiff](https://github.com/dmtrKovalenko/odiff) · [npmjs.com/package/odiff-bin](https://www.npmjs.com/package/odiff-bin)
- **License (+ `LICENSE` check):** Root repo is `MIT` (`LICENSE` present), **but** binary-only platform subpackages (`@odiff/win32-x64`, `@odiff/darwin-*`, `@odiff/linux-*`) risk omitting standalone `LICENSE` files inside platform tarballs, failing `check-licenses.mjs`.
- **Runtime Dependencies:** Precompiled platform-specific native Zig executables.
- **Maintenance & Stack Compatibility:** Actively maintained CLI/Node tool, **incompatible** with in-memory browser `CompareView.tsx`, Electron `asar: true` (without `asarUnpack`), and `src/storage/` (`check:fs-boundary`).
- **Security / DoS / Bounds Traps:** Spawns native OS child processes against filesystem paths rather than bounded in-memory buffers.
- **Concrete LOC / Risk Savings:** Zero advantage over in-memory `pixelmatch` for interactive single-pair asset comparison.
- **Verdict:** **Tier 4 — Disqualified (Native Binary / Packaging Trap).**

#### `obartra/ssim` (`ssim.js@3.5.0`)
- **Official URLs:** [github.com/obartra/ssim](https://github.com/obartra/ssim) · [npmjs.com/package/ssim.js](https://www.npmjs.com/package/ssim.js)
- **License (+ `LICENSE` check):** `MIT`; ships `LICENSE` file.
- **Runtime Dependencies:** **0 runtime dependencies.**
- **Maintenance & Stack Compatibility:** Stable pure JS + TypeScript types; Node 24 and browser compatible (`npmRebuild: false` safe).
- **Security / DoS / Bounds Traps:** Multi-pass sliding-window Gaussian/box float matrices allocate multiple `Float32Array`/`Float64Array` planes (`O(width * height)` RAM amplification on 4K images).
- **Concrete LOC / Risk Savings:** ~300 LOC saved if automated perceptual regression scoring (`SSIM < 0.98`) is added to v1.4+ render budgets; less useful than `pixelmatch` for pixel-exact artist inspection.
- **Verdict:** **Tier 2 — Defer (v1.4+).**

---

### 1.2 Pixel Art & Layered 2D Source Files (`.aseprite`, `.kra`, `.ora`)

> [!CAUTION]
> **Aseprite clean-room boundary:** Aseprite's C++ editor repository ([github.com/aseprite/aseprite/blob/main/EULA.txt](https://github.com/aseprite/aseprite/blob/main/EULA.txt)) is governed by the proprietary **Aseprite EULA** (**Tier 4 Disqualified** as an implementation source—never read or port Aseprite C++ code). Implement strictly from the public binary format specification ([ase-file-specs.md](https://github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md)).

#### `TheCyberRonin/ase-parser` (`ase-parser@0.0.19`), `jyoung4242/aseprite-parser`, `@excaliburjs/plugin-aseprite` & `@kayahr/aseprite`
- **Official URLs:**
  - [github.com/TheCyberRonin/ase-parser](https://github.com/TheCyberRonin/ase-parser) · [npmjs.com/package/ase-parser](https://www.npmjs.com/package/ase-parser)
  - [github.com/jyoung4242/aseprite-parser](https://github.com/jyoung4242/aseprite-parser) · [npmjs.com/package/aseprite-parser](https://www.npmjs.com/package/aseprite-parser)
  - [github.com/excaliburjs/excalibur-aseprite](https://github.com/excaliburjs/excalibur-aseprite) · [github.com/kayahr/aseprite](https://github.com/kayahr/aseprite)
- **License (+ `LICENSE` check):** `MIT` (`ase-parser`, `aseprite-parser`, `@kayahr/aseprite`) and `BSD-2-Clause` (`@excaliburjs/plugin-aseprite`); `LICENSE` / `LICENSE.md` files present.
- **Runtime Dependencies:** `ase-parser`: 0 external npm deps (Node `Buffer` + `node:zlib`); `aseprite-parser`: pulls `pako` (duplicates GameGrid's pinned `pako@1.0.11`); `@excaliburjs/plugin-aseprite`: coupled to `excalibur` engine peer; `@kayahr/aseprite`: 0 deps (JSON spritesheet schema only, **not** binary `.ase`/`.aseprite`).
- **Maintenance & Stack Compatibility:** `ase-parser@0.0.19` is pre-1.0 Node `Buffer`-only and omits layer/cel compositing; `aseprite-parser` depends on browser DOM `<canvas>` and cannot generate server-side `sharp` thumbnails.
- **Security / DoS / Bounds Traps:** **`ase-parser` zip-bomb vulnerability:** calls `zlib.inflateSync()` on compressed Cel (`0x2005` type 2) and Tileset (`0x2023`) chunks **without `maxOutputLength`**, allowing a tiny `.aseprite` file to exhaust server RAM.
- **Concrete LOC / Risk Savings:** None—`ase-parser` still leaves ~200+ LOC of RGBA/Indexed/Grayscale/Tilemap cel compositing, blend modes, and linked-cel resolution unimplemented. Writing a clean-room `src/engine/aseprite/` (~300–350 LOC) over `FileAccess` + `zlib.inflateSync(buf, { maxOutputLength: celW * celH * bpp })` (`width, height <= 4096`, `frames <= 1024`, `layers <= 256`, cumulative inflation `<= 128 MiB`) feeds frame 0 to `sharp` and maps `0x2018` Tags, `0x2004` Layers, and `0x2022` 9-slice/pivot chunks straight into GameGrid's existing `SpriteViewer` (`kind: 'sprite'`) with **0 new dependencies**.
- **Verdict:** **Tier 3 — Build Clean-Room TS (v1.3; Do Not Adopt npm `.ase` parsers).**

#### Krita (`.kra` / `.krz`) & OpenRaster (`.ora`)
- **Official Format Specs:** [docs.krita.org — `.kra` File Format](https://docs.krita.org/en/general_concepts/file_formats/file_kra.html) · [openraster.org](https://www.openraster.org/)
- **License & Ecosystem Check:** [`electron/openable.ts`](../../electron/openable.ts) already allowlists `'kra'`. Zero dedicated MIT npm packages exist; generic `jszip` + `fast-xml-parser` combinations violate [`docs/decisions.md`](../decisions.md) (2026-12-04: zero XML parser dependencies) and add zip-bomb surface.
- **Runtime Dependencies:** **0 new dependencies** (reuses v1.3 clean-room `zipDirectory.ts` + `node:zlib` `zipMember.ts` + `sharp`).
- **Security / DoS / Bounds Traps:** Both `.kra` (`mimetype` = `application/x-krita`) and `.ora` (`mimetype` = `image/openraster`) are ZIP containers storing a flattened RGBA `mergedimage.png`, `preview.png` / `Thumbnails/thumbnail.png`, and `maindoc.xml` / `stack.xml`. Enforce `zipMember.ts` `maxOutputLength` + ratio caps and scan `maindoc.xml` / `stack.xml` with a `dae.ts`-style DOCTYPE-skipping attribute reader (zero entity expansion).
- **Concrete LOC / Risk Savings:** ~120 LOC (`src/engine/image/kraOra.ts`) unlocks full `sharp` thumbnails, `/files/:id/image` previews, canvas dimensions, color space, layer counts, and Krita animation frame ranges with **0 dependencies**.
- **Verdict:** **Tier 3 — Build Clean-Room TS (v1.3 High-Impact Win).**

---

### 1.3 2D Tilemap & Level Editors (`LDtk`, `Tiled`, `Ogmo`)

#### LDtk (`.ldtk` / `.ldtkl`) — `deepnight/ldtk` Schema vs `jprochazk/ldtk-ts` (`ldtk@0.8.7`)
- **Official URLs:** [github.com/deepnight/ldtk](https://github.com/deepnight/ldtk) (`docs/JSON_SCHEMA.json`) · [github.com/jprochazk/ldtk-ts](https://github.com/jprochazk/ldtk-ts) · [npmjs.com/package/ldtk](https://www.npmjs.com/package/ldtk)
- **License (+ `LICENSE` check):** Both `deepnight/ldtk` and `jprochazk/ldtk-ts` are `MIT` with root `LICENSE` files.
- **Runtime Dependencies:** `ldtk@0.8.7`: 0 deps; engine loaders ([excaliburjs/excalibur-ldtk](https://github.com/excaliburjs/excalibur-ldtk) `BSD-2-Clause`, [pixijs-userland/pixi-ldtk-loader](https://github.com/pixijs-userland/pixi-ldtk-loader) `BSD-3-Clause`, [kaplayjs/ldtk](https://github.com/kaplayjs/ldtk) `MIT`) couple to engine runtimes.
- **Maintenance & Stack Compatibility:** `ldtk@0.8.7` is frozen at **LDtk `0.7.2`**, missing LDtk `1.0–1.5.3+` multi-worlds, `iid` entity references, Tileset custom data, TOC, and external `.ldtkl` level layout changes.
- **Security / DoS / Bounds Traps:** Untrusted `.ldtk` JSON requires pre-caps on byte size (`<= 64 MiB`), `levels <= 512`, and tiles per layer (`<= 1_000_000`) before materializing tile arrays.
- **Concrete LOC / Risk Savings:** ~120 LOC of clean-room `zod@^4.6.7` schemas derived from MIT `deepnight/ldtk`'s `JSON_SCHEMA.json` + installed `pixi.js@^8.23.0` / Canvas2D renders previews and populates `references.ts` (`.ldtkl` + tileset PNGs) for Level Readiness with **0 new dependencies**.
- **Verdict:** **Tier 3 — Build Clean-Room TS (`zod` + `pixi.js`, Do Not Adopt stale `ldtk@0.8.7`).**

#### Tiled (`.tmj` / `.tsj` JSON & `.tmx` / `.tsx` XML) — `@kayahr/tiled`, `tmx-parser` & `pixi-tiledmap`
- **Official URLs:**
  - [github.com/mapeditor/tiled](https://github.com/mapeditor/tiled) (`COPYING` — **split license: `src/tiled` editor is `GPL-2.0+` Disqualified; `src/libtiled` & format specs are `BSD-2-Clause`**)
  - [github.com/kayahr/tiled](https://github.com/kayahr/tiled) · [npmjs.com/package/@kayahr/tiled](https://www.npmjs.com/package/@kayahr/tiled)
  - [github.com/andrewrk/node-tmx-parser](https://github.com/andrewrk/node-tmx-parser) · [npmjs.com/package/tmx-parser](https://www.npmjs.com/package/tmx-parser)
  - [github.com/riebel/pixi-tiledmap](https://github.com/riebel/pixi-tiledmap) · [npmjs.com/package/pixi-tiledmap](https://www.npmjs.com/package/pixi-tiledmap)
- **License (+ `LICENSE` check):** `@kayahr/tiled`, `tmx-parser`, and `pixi-tiledmap` are `MIT` (`LICENSE` / `LICENSE.md` present); `mapeditor/tiled` editor code is **`GPL-2.0+`** (never read editor code).
- **Runtime Dependencies:** `@kayahr/tiled@0.0.1`: 0 deps (compile-time `.tmj` types only); `tmx-parser@1.5.0`: `sax` + `pend`; `pixi-tiledmap`: peer `pixi.js@^8` (requires `@xmldom/xmldom` on Node).
- **Maintenance & Stack Compatibility:** `tmx-parser` uses `node:fs` directly (violating `check:fs-boundary`); `pixi-tiledmap` cannot parse `.tmx` on Node without injecting `@xmldom/xmldom` (violating the 2026-12-04 zero-XML-parser decision).
- **Security / DoS / Bounds Traps:** `tmx-parser` exposes `sax` XML entity expansion (Billion Laughs) and runs unbounded `zlib` inflation on `<data encoding="base64" compression="zlib|gzip">` tile payloads.
- **Concrete LOC / Risk Savings:** ~220 LOC clean-room TS (`zod` for `.tmj`/`.tsj` + `dae.ts`-style DOCTYPE-skipping XML tokenizer for `.tmx`/`.tsx` + `node:zlib` `inflateSync`/`gunzipSync` with `maxOutputLength: width * height * 4` capped at `4096x4096` cells) tracks external `.tsx`/`.tsj` and atlas PNGs safely with **0 new dependencies**.
- **Verdict:** **Tier 3 — Build Clean-Room TS (`tmx-parser` & `mapeditor/tiled` editor code Disqualified).**

#### Ogmo Editor 3 (`.ogmo` & `.json`)
- **Official URL:** [github.com/Ogmo-Editor-3/OgmoEditor3-CE](https://github.com/Ogmo-Editor-3/OgmoEditor3-CE) (`MIT`, `LICENSE` present; Haxe Electron app, no npm parser package)
- **Runtime Dependencies & Compatibility:** **0 new dependencies**; plain JSON validated via installed `zod@^4.6.7`.
- **Security / DoS / Bounds Traps:** Cap JSON size (`<= 32 MiB`) and grid/tile cell counts (`<= 1_000_000`).
- **Concrete LOC / Risk Savings:** ~80 LOC clean-room `zod` analyzer extracts `ogmoVersion`, dimensions, layers, and tileset PNG `references`.
- **Verdict:** **Tier 3 — Build Clean-Room TS (`zod`).**

---

### 1.4 2D Skeletal & Vector Animation Formats (Spine, DragonBones, Rive, Lottie)

#### Esoteric Spine (`@esotericsoftware/spine-*` & `pixijs-userland/spine`)
- **Official URLs:** [github.com/EsotericSoftware/spine-runtimes/blob/4.2/LICENSE](https://github.com/EsotericSoftware/spine-runtimes/blob/4.2/LICENSE) · [github.com/pixijs-userland/spine/blob/master/SPINE-LICENSE](https://github.com/pixijs-userland/spine/blob/master/SPINE-LICENSE)
- **License (+ `LICENSE` check):** **Proprietary Spine Runtimes License** (`LicenseRef-LICENSE` / `SEE SPINE-LICENSE`) — **NOT MIT and NOT OSI-approved**. Grants integration/redistribution rights **only if every user of the software holds a paid commercial Spine Editor License**, failing `CLAUDE.md` and `scripts/check-licenses.mjs`.
- **Runtime Dependencies & Compatibility:** Disqualified regardless of `pixi.js@^8.23.0` compatibility.
- **Security / DoS / Bounds Traps:** Clean-room alternative must never copy Spine runtime code; cap Spine `.json` size (`<= 32 MiB`) and keyframe/bone counts.
- **Concrete LOC / Risk Savings:** Write ~100 LOC clean-room TS (`zod` over Spine `.json` `skeleton` version/dimensions/fps + `bones`/`slots`/`skins`/`animations`/`events` counts, plus `.atlas` page header scanner emitting `.png` links into `references.ts` to catch missing Spine atlas pages!).
- **Verdict:** **Tier 4 — Disqualified (Proprietary License Trap) -> Tier 3 Clean-Room JSON/Atlas Fact Scanner.**

#### `DragonBones/DragonBonesJS`
- **Official URL:** [github.com/DragonBones/DragonBonesJS](https://github.com/DragonBones/DragonBonesJS)
- **License (+ `LICENSE` check):** `MIT` (`LICENSE` present).
- **Runtime Dependencies & Compatibility:** Dormant upstream repository built on legacy TypeScript `namespace` globals without maintained ESM npm packages targeting `pixi.js@^8.23.0`.
- **Security / DoS / Bounds Traps:** Unvetted community npm republishes; cap `*_ske.json` / `*_tex.json` size (`<= 32 MiB`).
- **Concrete LOC / Risk Savings:** ~70 LOC clean-room `zod` scanner extracts armature/bone/slot/animation facts and atlas PNG `references` with **0 dependencies**.
- **Verdict:** **Tier 3 — Build Clean-Room JSON Fact Scanner.**

#### Rive (`rive-app/rive-wasm` — `@rive-app/canvas-single` & `@rive-app/react-canvas`)
- **Official URLs:** [github.com/rive-app/rive-wasm](https://github.com/rive-app/rive-wasm) · [github.com/rive-app/rive-react](https://github.com/rive-app/rive-react) · [npmjs.com/package/@rive-app/canvas-single](https://www.npmjs.com/package/@rive-app/canvas-single)
- **License (+ `LICENSE` check):** `MIT`; ships `LICENSE` file.
- **Runtime Dependencies & Compatibility:** `@rive-app/canvas-single` has **0 external npm dependencies**; `@rive-app/react-canvas` explicitly supports `react: "^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0"` (`npmRebuild: false` safe).
- **Security / DoS / Bounds Traps:** **Offline network trap:** standard `@rive-app/canvas` and `@rive-app/webgl2` fetch `rive.wasm` from `https://unpkg.com/...` at runtime by default! Must use **`@rive-app/canvas-single`** (inlined WASM, 0 network requests, Canvas2D avoids WebGL context exhaustion) and cap `.riv` payloads (`<= 16 MiB`).
- **Concrete LOC / Risk Savings:** Saves a full C++ vector/state-machine runtime if `.riv` UI asset preview is scheduled in v1.4+.
- **Verdict:** **Tier 2 — Defer (`@rive-app/canvas-single`, v1.4+).**

#### Lottie (`airbnb/lottie-web` vs `LottieFiles/dotlottie-web`)
- **Official URLs:**
  - [github.com/airbnb/lottie-web](https://github.com/airbnb/lottie-web) · [npmjs.com/package/lottie-web](https://www.npmjs.com/package/lottie-web)
  - [github.com/LottieFiles/dotlottie-web](https://github.com/LottieFiles/dotlottie-web) · [github.com/thorvg/thorvg](https://github.com/thorvg/thorvg) · [npmjs.com/package/@lottiefiles/dotlottie-web](https://www.npmjs.com/package/@lottiefiles/dotlottie-web)
- **License (+ `LICENSE` check):** `MIT` across `lottie-web` (`LICENSE.md`), `@lottiefiles/dotlottie-web` (`LICENSE`), and embedded `ThorVG` (`LICENSE`).
- **Runtime Dependencies & Compatibility:** Both have **0 runtime npm dependencies** and are React 19 compatible.
- **Security / DoS / Bounds Traps:**
  - **`lottie-web` XSS / `eval()` trap:** `ExpressionManager.js` executes Adobe After Effects expressions (`"x"` strings inside `.json`) via `eval()` / `new Function()`, turning any untrusted `.json` in a tracked game folder into **renderer XSS**!
  - **`dotlottie-web` offline WASM trap:** Renders `.json`/`.lottie` purely to `<canvas>` pixels via MIT `ThorVG` WASM (eliminating both `eval()` and SVG DOM XSS), **provided** `DotLottie.setWasmUrl()` points to a local bundled `.wasm` asset rather than a remote CDN.
- **Concrete LOC / Risk Savings:** `dotlottie-web` provides a memory-bounded, XSS-free vector animation renderer if Lottie UI previews are prioritized in v1.4+.
- **Verdict:** **`lottie-web`: Tier 4 — Disqualified (XSS/`eval()` Trap)** · **`@lottiefiles/dotlottie-web`: Tier 2 — Defer (v1.4+).**

---

## 2. 3D Mesh Compression/Diagnostics (`meshoptimizer`, `draco`), Voxel/Indie 3D (`.vox`, `.bbmodel`), HDR/EXR & Viewport Spatial Helpers (`three-mesh-bvh`, `camera-controls`)

### 2.1 Mesh Optimization & glTF Diagnostics

#### `zeux/meshoptimizer` (`MeshoptDecoder` & Mesh Analyzers)
- **Official URLs:** [github.com/zeux/meshoptimizer](https://github.com/zeux/meshoptimizer) · [npmjs.com/package/meshoptimizer](https://www.npmjs.com/package/meshoptimizer) (`v1.1.1` installed on disk, plus `three/examples/jsm/libs/meshopt_decoder.module.js`)
- **License (+ `LICENSE` check):** `MIT`; ships `LICENSE.md` in npm tarball (verified on disk; passes `check-licenses.mjs`).
- **Runtime Dependencies:** **0 runtime dependencies.** Already present in `package-lock.json` (`1.1.1`) **and** bundled inside direct dependency `three@0.187.0` (`29,256 B`).
- **Maintenance & Stack Compatibility:** Actively maintained; embeds base + SIMD WASM inline as ASCII strings (`WebAssembly.instantiate`), requiring **0 external `.wasm` fetches and 0 `asarUnpack` rules** in Electron and Node 24. Currently, [`loadModel.ts`](../../src/components/preview/loadModel.ts) and [`buildGodotScene.ts`](../../src/components/preview/godot/buildGodotScene.ts) leave `meshoptDecoder = null`, so `GLTFLoader` throws `'THREE.GLTFLoader: setMeshoptDecoder must be called before loading compressed files'` on every `gltfpack` `.glb`.
- **Security / DoS / Bounds Traps:**
  1. **Decompression bomb:** `GLTFLoader.js` (`L1709`) allocates `new ArrayBuffer(extensionDef.count * extensionDef.byteStride)` from untrusted JSON integers. Pre-check summed `count * byteStride <= 256 MiB` across meshopt `bufferViews` before calling `GLTFLoader.parse()`, and keep `useWorkers(0)`.
  2. **Missing JS analyzer exports:** Verified in `node_modules/meshoptimizer/*.d.ts`: C++ `meshopt_analyzeVertexCache` and `meshopt_analyzeOverdraw` are **not exported** in the npm JS/WASM bundle. Write a ~25 LOC clean-room TS FIFO/LRU cache simulator if ACMR/ATVR Artist Spec Card metrics are added.
- **Concrete LOC / Risk Savings:** Saves ~1,500+ LOC of SIMD vertex/index/filter codecs and immediately unblocks `EXT_meshopt_compression` / `KHR_meshopt_compression` GLBs with **0 new `package.json` dependencies** (via `three/examples/jsm/libs/meshopt_decoder.module.js` or promoting `meshoptimizer@^1.1.1`).
- **Verdict:** **Tier 1 — Adopt (v1.3 Quick Win).**

#### `google/draco` (`draco3d` / `draco3dgltf` vs `three` `DRACOLoader`)
- **Official URLs:** [github.com/google/draco](https://github.com/google/draco) · [npmjs.com/package/draco3dgltf](https://www.npmjs.com/package/draco3dgltf) (`node_modules/draco3d@1.5.9` & `node_modules/three/examples/jsm/libs/draco/gltf/`)
- **License (+ `LICENSE` check):** `Apache-2.0` (on `ALLOW`), **CRITICAL TRAP:** `draco3d@1.5.9` (and `draco3dgltf`) on npm ships **NO `LICENSE` or `COPYING` file** inside its published tarball—promoting or directly importing `draco3d`/`draco3dgltf` **fails [`scripts/check-licenses.mjs`](../../scripts/check-licenses.mjs) (`L82–83`)**! Conversely, `node_modules/three/examples/jsm/libs/draco/gltf/` already ships `draco_decoder.wasm` (`192 KB`) + `draco_wasm_wrapper.js` (`58 KB`) inside `three@0.187.0`.
- **Runtime Dependencies & Stack Compatibility:** 0 deps. `DRACOLoader` fetches `.js` + `.wasm` over HTTP via `FileLoader` and spawns `Blob` Workers; for Next.js standalone + Electron ASAR, copy `three/examples/jsm/libs/draco/gltf/*` to `public/draco/gltf/` at build time (`dracoLoader.setDecoderPath('/draco/gltf/')`, shared singleton with `setWorkerLimit(2)`), **and carry Google's `Apache-2.0` license notice alongside `public/draco/gltf/` and in [`scripts/third-party-notices.mjs`](../../scripts/third-party-notices.mjs)**.
- **Security / DoS / Bounds Traps:** Draco geometry bomb—a tiny `.glb` can expand into tens of millions of vertices/faces; cap summed JSON `accessors[].count <= 10_000_000` vertices before `GLTFLoader.parse()`.
- **Concrete LOC / Risk Savings:** Unblocks `KHR_draco_mesh_compression` GLBs with 0 new npm packages and avoids ~700 KB of duplicate decoders.
- **Verdict:** **Tier 2 — Partial-Adopt `three` `DRACOLoader` + `public/draco/gltf/` static copy (+ Apache-2.0 notice)** · **Tier 4 — Disqualified for standalone `draco3d`/`draco3dgltf` npm import (missing `LICENSE` file).**

#### `KhronosGroup/glTF-Validator` (`gltf-validator@2.0.0-dev.3.10`)
- **Official URLs:** [github.com/KhronosGroup/glTF-Validator](https://github.com/KhronosGroup/glTF-Validator) · [npmjs.com/package/gltf-validator](https://www.npmjs.com/package/gltf-validator)
- **License (+ `LICENSE` check):** `Apache-2.0` (`LICENSE` present).
- **Runtime Dependencies & Compatibility:** **0 runtime deps**, compiled from Dart (`dart2js`) to a ~374 KB monolithic `gltf_validator.dart.js` published on perpetual `2.0.0-dev.3.x` prerelease tags.
- **Security / DoS / Bounds Traps:** Full binary accessor validation spikes V8 heap and CPU on 100–512 MiB `.glb` files, and `externalResourceFunction` must be restricted to `FileAccess.resolveSibling`.
- **Concrete LOC / Risk Savings:** Minimal for routine indexing—[`src/analysis/gltf.ts`](../../src/analysis/gltf.ts) (`344 LOC`) already checks GLB chunk bounds, UTF-8, `data:` URI caps, path traversal (`checkRef`), and missing images in `O(JSON)` RAM.
- **Verdict:** **Tier 2/3 — Defer (v1.4+ optional on-demand worker audit only; keep `src/analysis/gltf.ts` in indexer).**

---

### 2.2 Voxel & Indie 3D Formats (`.vox`, `.bbmodel`)

#### MagicaVoxel `.vox` (`three` `VOXLoader.js` vs `vox-reader` / `vox-parser`)
- **Official URLs:** `three/examples/jsm/loaders/VOXLoader.js` ([github.com/mrdoob/three.js](https://github.com/mrdoob/three.js)) · Format spec: [github.com/ephtracy/voxel-model](https://github.com/ephtracy/voxel-model) (`MIT`) · Standalone: [github.com/FlorianFe/vox-reader.js](https://github.com/FlorianFe/vox-reader.js) (`MIT`), [github.com/straku/vox-parser](https://github.com/straku/vox-parser) (`MIT`)
- **License (+ `LICENSE` check):** `MIT` across `three` (`LICENSE` verified) and standalone packages.
- **Runtime Dependencies & Compatibility:** `VOXLoader.js` (`922 LOC`, `three@0.187.0`) has **0 dependencies** and works in Node 24 and R3F; standalone `vox-reader` / `vox-parser` unpack raw chunks without greedy meshing.
- **Security / DoS / Bounds Traps (6 bugs verified in `VOXLoader.js` on disk):**
  1. `L305–317`: Logs `console.error` and returns `undefined` instead of throwing on bad magic/version.
  2. `L619` **64 GiB allocation bomb:** `new Uint8Array(sx * sy * sz)` trusts raw uint32 `SIZE` (`4096^3 = 64 GiB` OOM from a 24-byte header; MagicaVoxel's real chunk cap is `256^3 = 16 MiB`).
  3. `L152–204` **Stack overflow / dangling node crash:** `buildObject()` recurses over `nTRN`/`nGRP` with **no cycle check or depth cap** and throws `TypeError` on missing `nodes[childNodeId]` or `modelId >= chunks.length`.
  4. `L394`: Throws `TypeError` if `XYZI` precedes `SIZE`, or `RangeError` if `numVoxels * 4` overruns the buffer.
  5. `L628`: Writes `volume[...]` without checking `x < sx && y < sy && z < sz`.
  6. `L529`: Sets `result.scene = null` on single-chunk v150 `.vox` files lacking `nTRN` chunks (must fall back to `result.chunks`).
- **Concrete LOC / Risk Savings:** Writing a ~120 LOC clean-room pre-scan validator (`src/engine/mesh/vox.ts`: `sx,sy,sz <= 256`, `maxChunks <= 1024`, `x < sx`, `modelId < chunks.length`, acyclic `nTRN`/`nGRP` depth `<= 32`) in front of `VOXLoader.js` saves ~400 LOC of greedy meshing and Z-up matrix transforms with **0 new npm dependencies**.
- **Verdict:** **Tier 2 — Partial-Adopt `three` `VOXLoader.js` behind Clean-Room `src/engine/mesh/vox.ts` Guard (Do Not Adopt `vox-reader`/`vox-parser`).**

#### Blockbench `.bbmodel` (`JannisX11/blockbench` vs Clean-Room TS)
- **Official URLs:** [github.com/JannisX11/blockbench](https://github.com/JannisX11/blockbench) · [github.com/JannisX11/blockbench-types](https://github.com/JannisX11/blockbench-types)
- **License (+ `LICENSE` check):** **`JannisX11/blockbench` is `GPL-3.0` — DISQUALIFIED** (never read or port Blockbench `.bbmodel` serializer/loader source). `blockbench-types` is `MIT` ambient plugin `.d.ts` definitions only, not a runtime parser.
- **Runtime Dependencies & Compatibility:** Clean-room implementation uses installed `zod@^4.6.7` + `three@0.187.0` (**0 new deps**).
- **Security / DoS / Bounds Traps:** Plain JSON format (`elements[]`, `outliner` tree, `textures[]` base64 PNGs/URIs, `animations[]`); cap JSON bytes (`<= 32 MiB`), `outliner` depth (`<= 32`), `elements <= 10_000`, and decoded `data:image/png;base64` bytes (`<= 64 MiB`).
- **Concrete LOC / Risk Savings:** ~150–250 LOC clean-room `zod` schema + Three.js cuboid/mesh builder supports low-poly/indie `.bbmodel` assets safely with zero GPL risk.
- **Verdict:** **Tier 4 — Disqualified (`JannisX11/blockbench` GPL-3.0) -> Tier 3 Build Clean-Room TS (`zod` + `three`, v1.4+).**

---

### 2.3 HDR & OpenEXR Environment / Texture Support (`exr`, `hdr` in `electron/openable.ts`)

#### `three` `HDRLoader.js` & `EXRLoader.js` (vs `RGBELoader.js`, `UltraHDRLoader.js`, `parse-exr`, `parse-hdr`, `exrs`)
- **Official URLs:**
  - `node_modules/three/examples/jsm/loaders/{HDRLoader,EXRLoader,RGBELoader,UltraHDRLoader}.js` ([github.com/mrdoob/three.js](https://github.com/mrdoob/three.js))
  - Standalone: [github.com/dmnsgn/parse-exr](https://github.com/dmnsgn/parse-exr) (`MIT`, 1 dep `fflate`), [github.com/vorg/parse-hdr](https://github.com/vorg/parse-hdr) (`MIT`, 0 deps), [github.com/johannesvollmer/exrs](https://github.com/johannesvollmer/exrs) (`MIT OR Apache-2.0` Rust WASM)
- **License (+ `LICENSE` check):** `MIT` (`three/LICENSE`), with `EXRLoader.js` preserving upstream `BSD-3-Clause` TinyEXR / ILM OpenEXR notices in its header.
- **Runtime Dependencies & Stack Compatibility:** **0 new dependencies** (`EXRLoader.js` imports `unzlibSync` from `three/examples/jsm/libs/fflate.module.js`). Verified directly in Node 24: both `new HDRLoader().parse(arrayBuffer)` and `new EXRLoader().parse(arrayBuffer)` execute natively in Node with **zero DOM globals**! (`RGBELoader.js` logs `@deprecated, r180`—use `HDRLoader.js`; `UltraHDRLoader.js` is browser-only via `DOMParser`/`createImageBitmap`, while `sharp` `uhdr: 2.0.2` already handles UltraHDR JPEGs on the server.)
- **Security / DoS / Bounds Traps (Mandatory Server Isolation):**
  1. **Dimension allocation bombs:** `HDRLoader.js` (`L257, L412`) allocates `12 * w * h` bytes with no dimension cap; `EXRLoader.js` (`L2898–2899, L3133–3147`) computes `width = xMax - xMin + 1` with no cap (`65535x65535` in a 100-byte header attempts a **34.3 GiB `Uint16Array`**, or throws `RangeError` if `xMax < xMin`) and trusts `deepFormat` sample totals (`L2688`).
  2. **Internal `unzlibSync` zip-bomb trap:** `EXRLoader.js` (`L12, L2615`) calls `fflate`'s `unzlibSync` internally **without `maxOutputLength`**.
  3. **Required two-layer defense:** (a) Gate both loaders behind a ~100 LOC clean-room header pre-scanner (`src/engine/image/hdrExrGuard.ts`: `0 < width, height <= 8192`, `width * height <= 33_554_432`, file size `<= 128 MiB`, reject `deepFormat` `spec & 8`, and validate EXR chunk offset table bounds); **and** (b) execute server-side `EXRLoader.parse()` inside [`src/jobs/workerPool.ts`](../../src/jobs/workerPool.ts) (`maxOldGenerationSizeMb` + `timeoutMs`) so any `unzlibSync` bomb terminates an isolated worker cleanly before tone-mapping to 8-bit sRGB `sharp` PNG/WebP thumbnails.
- **Concrete LOC / Risk Savings:** Saves **~3,500+ LOC** of PIZ wavelet/Huffman, PXR24, B44/B44A, DWAA/DWAB, tiled EXR, and RGBE codecs while closing prebuilt Windows `sharp`'s OpenEXR & Radiance `.hdr` gap with **0 new npm packages** (skip redundant `parse-exr`, `parse-hdr`, `exrs`).
- **Verdict:** **Tier 1 — Partial-Adopt `three` `HDRLoader.js` & `EXRLoader.js` behind `hdrExrGuard.ts` + `workerPool.ts` isolation.**

---

### 2.4 Three.js / R3F Spatial Review Helpers (Wave 3B 3D Camera Bookmarks & Pins)

#### `gkjohnson/three-mesh-bvh` (`three-mesh-bvh@0.8.3`)
- **Official URLs:** [github.com/gkjohnson/three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) · [npmjs.com/package/three-mesh-bvh](https://www.npmjs.com/package/three-mesh-bvh) (`node_modules/@react-three/drei/core/Bvh.js`)
- **License (+ `LICENSE` check):** `MIT`; `LICENSE` file verified on disk.
- **Runtime Dependencies & Stack Compatibility:** **0 runtime dependencies**; `peerDependencies: { "three": ">= 0.159.0" }`. Already installed under `@react-three/drei@10.7.9` (`<Bvh firstHitOnly>`); promote `"three-mesh-bvh": "^0.8.3"` to `package.json` `dependencies` if imported directly in `src/`.
- **Security / DoS / Bounds Traps:**
  1. Keep `useSharedArrayBuffer: false` (default; GameGrid does not set COOP/COEP headers).
  2. Build BVH lazily on entering 3D Pin mode and cap synchronous `computeBoundsTree()` (`<= 2_000_000` triangles) to avoid 100–400 ms main-thread hitches.
  3. `SkinnedMesh` BVH lives in bind-pose local space—place surface pins in rest/baked pose or refit.
  4. Call `geometry.disposeBoundsTree()` inside `disposeObject()` ([`loadModel.ts`](../../src/components/preview/loadModel.ts)).
- **Concrete LOC / Risk Savings:** Saves ~1,500+ LOC of SAH BVH construction/raycast math and cuts pointer surface-pin raycasting on 500k–2M triangle sculpts from 50–300 ms (UI freeze) to **`<0.2 ms`**.
- **Verdict:** **Tier 1 — Adopt (v1.3 Wave 3B — Already Installed).**

#### `yomotsu/camera-controls` (`camera-controls@3.1.2`)
- **Official URLs:** [github.com/yomotsu/camera-controls](https://github.com/yomotsu/camera-controls) · [npmjs.com/package/camera-controls](https://www.npmjs.com/package/camera-controls) (`node_modules/@react-three/drei/core/CameraControls.js`)
- **License (+ `LICENSE` check):** `MIT`; `LICENSE` file verified on disk.
- **Runtime Dependencies & Stack Compatibility:** **0 runtime deps**; `peerDependencies: { "three": ">=0.126.1" }` (transitively installed via `@react-three/drei@10.7.9`).
- **Security / Architectural Traps:**
  1. **`render-idle` E2E gate trap ([`docs/decisions.md`](../decisions.md) 2026-12-03 & [`MeshViewer.tsx`](../../src/components/preview/MeshViewer.tsx) `L309–323`):** Drei's `CameraControls` runs `controls.update(delta)` every frame with exponential damping (`smoothTime = 0.25`) and calls `invalidate()` on every `'update'`, risking stray frames 2.4 s after load/interaction (`MeshViewer` deliberately sets `<OrbitControls enableDamping={false} />` and `SETTLE_FRAMES = 4`).
  2. **State incompatibility:** `cameraControls.toJSON()` is library-internal and unnormalized by `loaded.radius`, breaking GameGrid's scale-independent `CameraState` (`{ position: Vec3, target: Vec3 }` in [`src/preview/sync.ts`](../../src/preview/sync.ts)) shared across Compare `SyncBus` and all 5 R3F viewers (`MeshViewer`, `SceneViewer`, `MaterialViewer`, `ShaderViewer`, `QuakeMapViewer`).
- **Concrete LOC / Risk Savings:** A ~30 LOC deterministic cubic-out pose lerp (`300 ms` hard stop) over existing `OrbitControls` + Zod-validated radius-normalized `CameraState` (`notes.annotation.camera3d`) keeps all 5 viewers and `render-idle` 100% unified with 0 new `package.json` entries.
- **Verdict:** **Tier 3 — Build Clean-Room Timed Pose Lerp (~30 LOC on `OrbitControls` + `CameraState`; Do Not Persist `camera-controls` `toJSON()`).**

---

## 3. Game Audio Middleware (FMOD/Wwise), Loudness/Waveforms, MIDI/Trackers, Fonts (`opentype.js`, BMFont) & Media Containers

### 3.1 Game Audio Middleware Metadata (FMOD `.bank`/`.fsb`, Wwise `.bnk`/`.wem`/`.pck`, CRI `.adx`/`.acb`/`.awb`)

#### Proprietary SDKs, `vgmstream`, `bnnm/wwiser` & `tutinoko2048/bedrock-fsb`
- **Official URLs:**
  - [github.com/vgmstream/vgmstream](https://github.com/vgmstream/vgmstream) (`COPYING`)
  - [github.com/bnnm/wwiser](https://github.com/bnnm/wwiser)
  - [github.com/audiokinetic/waapi-client](https://github.com/audiokinetic/waapi-client) (`Apache-2.0` live Wwise Authoring RPC client only—not a binary `.bnk`/`.wem` reader)
  - [github.com/tutinoko2048/bedrock-fsb](https://github.com/tutinoko2048/bedrock-fsb) · [npmjs.com/package/bedrock-fsb](https://www.npmjs.com/package/bedrock-fsb) (`v0.2.0`)
- **License (+ `LICENSE` check):**
  - **FMOD / Wwise / CRI SDKs:** Proprietary commercial EULAs + native C/C++ binaries (**Tier 4 Disqualified**).
  - **`bnnm/wwiser`:** **No `LICENSE`/`COPYING` file** in repo (all-rights-reserved default — **Tier 4 Disqualified**; never port code).
  - **`vgmstream`:** Core C is `ISC` (`COPYING`), **but** full/WASM builds link `ext_libs` under **`LGPL-2.1+`** (`FFmpeg`/`libavcodec`, `libmpg123`) and decode compressed audio (**Tier 4 Disqualified** for server/bundling).
  - **`bedrock-fsb`:** `MIT` (`LICENSE` present, 0 deps), **but** decodes compressed ADPCM samples on full `Uint8Array` buffers and omits `.bank` (`RIFF....FEV `) and Vorbis/Opus `FSB5`.
- **Security / DoS / Bounds Traps:** Per [`docs/decisions.md`](../decisions.md) (2026-12-02), GameGrid **never** decodes compressed audio in the server process.
- **Concrete LOC / Risk Savings:** Write ~180–220 LOC of clean-room header scanners (`src/analysis/audioMiddleware.ts`, bounded `readRange` `<= 256 KiB`, `playable: false`) reusing [`src/analysis/audioRiff.ts`](../../src/analysis/audioRiff.ts): FMOD `.bank` (`RIFF....FEV ` -> `FMT `/`SNDH`/nested `FSB5`) + 60-byte `FSB5` codec/rate/channels/duration/subsong names; Wwise `.wem` (`RIFF`/`RIFX` `WAVE` `fmt ` tags `0xFFFF` Vorbis, `0xAAC0` AAC, `0x3039`–`0x3041` Opus, `smpl` loops) + `.bnk` (`BKHD`/`DIDX`/`STID`) + `.pck` (`AKPK`); CRI `.adx` (`0x8000` `(c)CRI` header) + `.awb` (`AFS2`) / `.acb` (`@UTF`). *(Permissive MIT spec-verification references with `LICENSE` files if needed: [SamboyCoding/Fmod5Sharp](https://github.com/SamboyCoding/Fmod5Sharp), [HearthSim/python-fsb5](https://github.com/HearthSim/python-fsb5), [Thealexbarney/VGAudio](https://github.com/Thealexbarney/VGAudio).)*
- **Verdict:** **Tier 4 — Disqualified (SDKs, `wwiser`, `vgmstream`)** · **Tier 3 — Build Clean-Room Middleware Header Scanners (~200 LOC TS, 0 deps).**

---

### 3.2 Audio Metadata (`music-metadata`) & Client WebAudio EBU R128 / LUFS Loudness

#### `Borewit/music-metadata` (`music-metadata@11.x–13.x`)
- **Official URLs:** [github.com/Borewit/music-metadata](https://github.com/Borewit/music-metadata) · [npmjs.com/package/music-metadata](https://www.npmjs.com/package/music-metadata)
- **License (+ `LICENSE` check):** `MIT` (`LICENSE.txt` present across `music-metadata`, `strtok3`, `token-types`, `file-type`).
- **Runtime Dependencies & Compatibility:** ~12–16 transitive ESM packages (`strtok3`, `token-types`, `@tokenizer/token`, `@tokenizer/inflate`, `file-type`, `@borewit/text-codec`, `uint8array-extras`, `content-type`, `media-typer`, `debug`, `ms`); Node 24 compatible (`npmRebuild: false` safe).
- **Security / DoS / Bounds Traps:** Pulls `@tokenizer/inflate` for compressed ID3v2/MP4 atoms and allocates unbounded comment/cover-art arrays unless wrapped in a custom `ITokenizer` over `FileAccess.openRead`.
- **Concrete LOC / Risk Savings:** Zero game-audio gain—GameGrid's 0-dep [`src/analysis/audio*.ts`](../../src/analysis/audio.ts) already extracts WAV `smpl`/`cue `/BWF `bext`/RF64 `ds64`, AIFF `INST`/`MARK`, Ogg `LOOPSTART` + tail granule duration, FLAC `CUESHEET`, MP3 Xing/VBRI + LAME `encoderDelay`/`encoderPadding`, and 40 MiB bounded PCM peaks.
- **Verdict:** **Tier 3 — Do Not Adopt (Keep Clean-Room `src/analysis/audio*.ts`).**

#### Client-Side EBU R128 / LUFS Loudness (`@domchristie/needles`, `ebur128-wasm`, `libebur128`)
- **Official URLs:**
  - [github.com/domchristie/needles](https://github.com/domchristie/needles) · [npmjs.com/package/@domchristie/needles](https://www.npmjs.com/package/@domchristie/needles) (`MIT`, `LICENSE` present, 0 deps)
  - [github.com/streamonkey/ebur128_wasm](https://github.com/streamonkey/ebur128_wasm) (`Apache-2.0`, `LICENSE` present, Rust WASM)
  - [github.com/jiixyj/libebur128](https://github.com/jiixyj/libebur128) (`MIT` C library, not an npm JS package)
- **Maintenance & Stack Compatibility:** `needles@0.0.2-1` (~2020) uses **deprecated `ScriptProcessorNode`** on the audio thread and external `workerUri` scripts; `ebur128-wasm` adds `.wasm` static asset plumbing.
- **Security / DoS / Bounds Traps:** Loudness decoding of compressed audio **must** run in the renderer / Web Worker (`decodeAudioData`), capped at `<= 50 MiB` compressed input and `<= 15 min` duration to prevent `> 1 GB` `Float32Array` PCM exhaustion.
- **Concrete LOC / Risk Savings:** ~120–140 LOC clean-room TypeScript in a Web Worker (`src/preview/audioLoudness.ts`: analytical ITU-R BS.1770-4 K-weighting biquad coefficients for arbitrary `sampleRate`, 400 ms 75%-overlap windows, `-70 LUFS` / `-10 LU` gating, 4x-oversampled true peak) runs offline in `<30 ms` with **0 dependencies and 0 WASM**.
- **Verdict:** **Tier 3 — Build Clean-Room ITU-R BS.1770-4 / EBU R128 Web Worker (~130 LOC TS).**

---

### 3.3 Classic Game Music — MIDI (`.mid`) & Tracker Modules (`.mod`, `.xm`, `.s3m`, `.it`)

#### MIDI (`.mid` / `.midi` — Track D3): `@tonejs/midi` vs `colxi/midi-parser-js` & WebAudio Synths
- **Official URLs:**
  - [github.com/Tonejs/Midi](https://github.com/Tonejs/Midi) (`@tonejs/midi@2.0.28`) · [npmjs.com/package/@tonejs/midi](https://www.npmjs.com/package/@tonejs/midi)
  - [github.com/carter-thaxton/midi-file](https://github.com/carter-thaxton/midi-file) (`midi-file@1.2.4`) · [github.com/blakeembrey/array-flatten](https://github.com/blakeembrey/array-flatten) (`array-flatten@3.0.0`)
  - [github.com/colxi/midi-parser-js](https://github.com/colxi/midi-parser-js) · [npmjs.com/package/midi-parser-js](https://www.npmjs.com/package/midi-parser-js)
  - Optional synths: [github.com/g200kg/webaudio-tinysynth](https://github.com/g200kg/webaudio-tinysynth) (`Apache-2.0`), [github.com/spessasus/spessasynth_lib](https://github.com/spessasus/spessasynth_lib) (`Apache-2.0`)
- **License (+ `LICENSE` check):**
  - **`colxi/midi-parser-js`:** **`GPL-3.0`** — **Tier 4 Disqualified**.
  - **`@tonejs/midi`:** `MIT` (`LICENSE` present). Upstream `carter-thaxton/midi-file` ships `LICENSE.md` (`MIT`) and `array-flatten` ships `LICENSE` (`MIT`); **run `npm run check:licenses` on install to verify the published `midi-file` npm tarball includes `LICENSE.md`** (or record a `verified-upstream` entry in `scripts/license-exceptions.json`).
- **Runtime Dependencies & Compatibility:** `@tonejs/midi` pulls **only** `midi-file` (0 deps) and `array-flatten` (0 deps)—it does **not** pull `tone`, has 0 DOM/WebAudio globals, and runs cleanly in Node 24 & Electron (`npmRebuild: false` safe). (`spessasynth_lib` requires multi-MB `.sf2`/`.sf3` SoundFonts with separate sample licensing—do not bundle.)
- **Security / DoS / Bounds Traps:** Materializes every MIDI event/note as JS objects in RAM; a crafted 4 MiB `.mid` packed with 2-byte running-status `noteOn` events causes multi-hundred-MB object amplification. Pre-validate the 14-byte `MThd` header (`format` 0/1/2, `numTracks <= 128`, non-zero division) and cap `file.size <= 1 MiB` before `new Midi(bytes)`.
- **Concrete LOC / Risk Savings:** Saves ~350–500 LOC of multi-tempo tick-to-seconds integration, running-status SMF edge cases, GM instrument program naming, and note arrays for SVG piano-roll previews.
- **Verdict:** **`@tonejs/midi`: Tier 1 — Partial-Adopt (Track D3, with `MThd` + `<= 1 MiB` / `<= 128` tracks guard)** · **`midi-parser-js`: Tier 4 — Disqualified (`GPL-3.0`).**

#### Tracker Modules (`.mod`, `.xm`, `.s3m`, `.it` — Track D4)
- **Official URLs:**
  - [github.com/libxmp/libxmp](https://github.com/libxmp/libxmp) (`MIT` >= `v4.7.0`, **but stale npm WASM wrappers bundle pre-4.7 `LGPL-2.1+` builds**)
  - [github.com/OpenMPT/openmpt](https://github.com/OpenMPT/openmpt) (`BSD-3-Clause` core, **`LGPL-2.1` if compiled with `mpg123`**) · [github.com/DrSnuggles/chiptune](https://github.com/DrSnuggles/chiptune) (`chiptune3`, `MIT` `AudioWorklet`)
  - Pure JS partial players: [github.com/steffest/BassoonTracker](https://github.com/steffest/BassoonTracker) (`MIT`, `.mod`/`.xm` only), [github.com/martincameron/micromod](https://github.com/martincameron/micromod) (`BSD-3-Clause`, omits `.it`)
- **Security / DoS / Bounds Traps:** Server decompression/synthesis of tracker patterns/samples violates the 2026-12-02 audio rule.
- **Concrete LOC / Risk Savings:** Write ~150 LOC clean-room server header reader (`src/analysis/tracker.ts`, `readRange(0, 4096)` -> `.mod` `1080` magic, `.xm` `Extended Module: `, `.s3m` `0x2C` `SCRM`, `.it` `IMPM` channel/pattern/instrument/sample/tempo counts, `playable: false` in v1.3); defer client-only lazy `chiptune3` + `mpg123`-free `BSD-3-Clause` `libopenmpt.wasm` (~1.5–2 MB) to v1.4+.
- **Verdict:** **Server: Tier 3 — Build Clean-Room Header Reader (~150 LOC)** · **Client Playback: Tier 2 — Defer (`chiptune3`, v1.4+)** · **Stale `libxmp` npm wrappers: Tier 4 — Disqualified (`LGPL-2.1+`).**

---

### 3.4 Game Fonts (`.ttf`, `.otf`, `.woff`, `.woff2`, AngelCode BMFont `.fnt` — Track D2)

#### `opentypejs/opentype.js` (`opentype.js@^2.0.0`) — vs `fontkit`, `wawoff2` & `three` `TTFLoader.js`
- **Official URLs:**
  - [github.com/opentypejs/opentype.js](https://github.com/opentypejs/opentype.js) · [npmjs.com/package/opentype.js](https://www.npmjs.com/package/opentype.js)
  - Rejected alternatives: [github.com/foliojs/fontkit](https://github.com/foliojs/fontkit) (`MIT`, 8 runtime deps incl. 2017 `brotli`), [github.com/fontello/wawoff2](https://github.com/fontello/wawoff2) (`MIT`, dep `argparse`, ~500 KB sync WASM)
- **License (+ `LICENSE` check):** `MIT`; ships `LICENSE` file (`check-licenses.mjs` compliant).
- **Runtime Dependencies & Version Pin:** **Pin strictly to `opentype.js@^2.0.0`** (`dependencies: {}`, **0 external runtime deps**; do **not** treat `1.3.4` as equivalent—`1.3.4` declared external `tiny-inflate`, whereas `2.0.0` inlines MIT `tiny-inflate` directly). Pure JS ESM, Node 24 & Electron compatible (`npmRebuild: false` safe). Replaces `three/examples/jsm/loaders/TTFLoader.js` (which hardcodes `https://cdn.jsdelivr.net/npm/opentype.js@1.3.4/+esm` and fails offline/CSP).
- **Security / DoS / Bounds Traps:**
  1. **No hinting VM execution:** Converts quadratic/cubic Bézier outlines directly to SVG `<path>` (`font.getPath(...)`) without executing untrusted TrueType `fpgm`/`prep` bytecode programs in Node.
  2. **WOFF zlib-bomb pre-guard (required because `2.0.0`'s inlined `tiny-inflate` has no `maxOutputLength`):** Cap raw font size (`<= 32 MiB`), inspect the 44-byte `wOFF` (`0x774F4646`) header + table directory *before* `opentype.parse()` to enforce `totalSfntSize <= 64 MiB` and summed `origLength <= 64 MiB` (`ratio <= 100:1`), and pass **`{ lowMemory: true }`** so 65k-glyph CJK fonts do not eagerly materialize all glyph objects.
  3. **`.woff2` (`wOF2`) companion (~80 LOC clean-room TS, 0 deps):** Because WOFF2 leaves `name`, `OS/2` (`fsType`), `head`, `hhea`, and `maxp` (`numGlyphs`) untransformed inside the Brotli stream, inflate `wOF2` on the server with Node 24's built-in `zlib.brotliDecompressSync(slice, { maxOutputLength: 64 * 1024 * 1024 })` and render specimens via sandboxed Chromium `FontFace`.
- **Concrete LOC / Risk Savings:** Saves ~1,500+ LOC of SFNT/CFF/CFF2/WOFF/`cmap`/Bézier parsing and unlocks `OS/2.fsType` embedding-permission & `name` license-string audits (`Restricted License 0x0002` detection).
- **Verdict:** **`opentype.js@^2.0.0`: Tier 1 — Adopt (v1.3 / Track D2)** · **`.woff2`: Tier 3 — Clean-Room `node:zlib` Brotli (~80 LOC)** · **`fontkit` / `wawoff2` / `TTFLoader.js`: Do Not Adopt / Disqualified.**

#### AngelCode BMFont (`.fnt` ASCII, Binary `BMF\x03`, XML)
- **Official URLs:** [github.com/mattdesl/parse-bmfont-ascii](https://github.com/mattdesl/parse-bmfont-ascii) · [github.com/Experience-Monks/parse-bmfont-binary](https://github.com/Experience-Monks/parse-bmfont-binary) · [github.com/mattdesl/parse-bmfont-xml](https://github.com/mattdesl/parse-bmfont-xml) (plus installed `pixi.js` `bitmapFontTextParser.mjs` / `bitmapFontXMLStringParser.mjs`)
- **License (+ `LICENSE` check):** `MIT` (`LICENSE.md` present).
- **Runtime Dependencies & Compatibility:** `parse-bmfont-xml` pulls `xml2js` (`sax` + `xmlbuilder`), violating [`docs/decisions.md`](../decisions.md) (2026-12-04); `pixi.js`'s internal parsers lack `Object.hasOwn` guards (`TypeError` on unknown tags), require browser `DOMParser` for XML, and omit binary `BMF\x03`.
- **Security / DoS / Bounds Traps:** Uncapped `chars`/`kernings` arrays and XML entity expansion in `xml2js`.
- **Concrete LOC / Risk Savings:** ~140 LOC clean-room TS (`src/engine/font/bmfont.ts`) handles ASCII `info `, binary `BMF\x03`, and entity-free `<font` XML (`maxChars = 65_536`, `maxPages = 64`), cleanly refuses legacy Windows raster `.fnt` binaries, and emits `page file="..."` texture links into `references.ts` with **0 dependencies**.
- **Verdict:** **Tier 3 — Build Clean-Room TS (`parse-bmfont-xml` Disqualified).**

---

### 3.5 Bounded Video Container Metadata (`.mp4`, `.mov`, `.webm`, `.mkv`, Bink `.bik`/`.bk2`)

#### `Vanilagy/mediabunny`, `gpac/mp4box.js`, `ts-ebml`/`node-ebml` & `blennies/unbikit`
- **Official URLs:**
  - [github.com/Vanilagy/mediabunny](https://github.com/Vanilagy/mediabunny) · [npmjs.com/package/mediabunny](https://www.npmjs.com/package/mediabunny)
  - [github.com/gpac/mp4box.js](https://github.com/gpac/mp4box.js) · [npmjs.com/package/mp4box](https://www.npmjs.com/package/mp4box) (`v2.6.0`)
  - [github.com/legokichi/ts-ebml](https://github.com/legokichi/ts-ebml) · [github.com/node-ebml/node-ebml](https://github.com/node-ebml/node-ebml)
  - [github.com/blennies/unbikit](https://github.com/blennies/unbikit)
- **License (+ `LICENSE` check):**
  - **`Vanilagy/mediabunny`:** **`MPL-2.0`** (`LICENSE` in repo) — **Tier 4 Disqualified** (copyleft rejected by `CLAUDE.md` & `check-licenses.mjs`).
  - **`gpac/mp4box.js`:** `BSD-3-Clause` (`LICENSE` present, 0 runtime deps, active TS v2).
  - **`ts-ebml` / `node-ebml`:** `MIT` (`ts-ebml` unmaintained, pulls `commander`, `buffer@5`, `matroska-schema`).
  - **`blennies/unbikit`:** `MIT OR Apache-2.0` (0 deps; full Bink 1 bitstream decoder, omits Bink 2 `.bk2`).
- **Security / DoS / Bounds Traps:** Feeding a long 60fps capture's `moov` into `mp4box.js` materializes hundreds of thousands of `stsz`/`stco`/`ctts` sample objects in RAM, whereas GameGrid's shipped [`src/analysis/isoBmff.ts`](../../src/analysis/isoBmff.ts) + [`src/analysis/video.ts`](../../src/analysis/video.ts) (`274 LOC`) already enforces strict `4 MiB` / `20,000`-element bounds (and `three/examples/jsm/libs/demuxer_mp4.js` is **Tier 4 Disqualified** for hardcoding `https://cdn.jsdelivr.net/npm/mp4box@2.3.0/+esm`).
- **Concrete LOC / Risk Savings:**
  1. **Extend [`src/analysis/video.ts`](../../src/analysis/video.ts) (~45 LOC, 0 deps):** Register `'mkv'` in `video.ts`, [`classify-table.ts`](../../src/storage/classify-table.ts), and [`src/naming/classes.ts`](../../src/naming/classes.ts) (`video.ts` `L231` *already* parses `docType === 'matroska'`!), plus add overall bitrate and audio track count/codec/sampleRate/channels.
  2. **Clean-room Bink 1/2 header reader (`src/analysis/videoBink.ts`, ~50 LOC, 0 deps):** `readRange(0, 256)` over the fixed 44-byte `BIKb`–`BIKk` / `KB2a`–`KB2n` header extracts dimensions, frame count, FPS fraction, alpha flag, and audio track specs (`playable: false`, never copying LGPL `FFmpeg/libavformat/bink.c`).
- **Verdict:** **`mediabunny` & `three/demuxer_mp4.js`: Tier 4 — Disqualified** · **Server MP4/MOV/WebM/MKV & Bink: Tier 3 — Extend `video.ts` + Clean-Room `videoBink.ts`** · **`mp4box`: Tier 2 — Defer (client WebCodecs only, v1.4+).**

---

## 4. Mantine v9 Ecosystem, Structured Text/Object Diffing (`diff`, `microdiff`), Globbing (`picomatch`), CSV & Worker/Pipeline Utilities (`comlink`, v1.4+ Tracker SDKs)

### 4.1 Mantine v9 (`9.8.2`) First-Party Modules

All `@mantine/*` modules live in [github.com/mantinedev/mantine](https://github.com/mantinedev/mantine) (`MIT`, ship `LICENSE` files) and **must match exact version `9.8.2`** alongside `react@19.3.1`:

| Module | npm / Peer & Runtime Deps | React 19 / Mantine v9.8.2 & Security Traps | Savings & Verdict |
|---|---|---|---|
| **`@mantine/hooks` (`useHotkeys`)** *(no separate `@mantine/hotkey` pkg exists)* | [npmjs.com/package/@mantine/hooks](https://www.npmjs.com/package/@mantine/hooks) · `MIT` (`LICENSE` verified) · **0 runtime deps** (installed at `9.8.2`, uses React 19.2 `useEffectEvent`) | (1) Only skips `INPUT`/`TEXTAREA`/`SELECT`/`isContentEditable`—single-key shortcuts (`J`/`K`/`A`/`N`/`C`) **must** guard `openModalCount() === 0` ([`runtimeActivity.tsx`](../../src/components/app/runtimeActivity.tsx)), open overlays, `<button>`/`<a>` focus, and 3D WASD canvas focus; (2) `mod+k` matches `Win+K` (`metaKey`) on Windows—bind explicit `ctrl+k` (`!e.metaKey`). | ~150 LOC saved behind a ~20 LOC modal/focus guard · **Tier 1 — Reuse Installed `@mantine/hooks@9.8.2`** |
| **`@mantine/dates` + `dayjs`** | [npmjs.com/package/@mantine/dates](https://www.npmjs.com/package/@mantine/dates) & [github.com/iamkun/dayjs](https://github.com/iamkun/dayjs) ([npmjs.com/package/dayjs](https://www.npmjs.com/package/dayjs)) · Both `MIT` (`LICENSE` present) · `dayjs` has **0 deps** (~2 KB gz) | Converting GameGrid's `YYYY-MM-DD` date strings ([`src/tasks/providers/types.ts`](../../src/tasks/providers/types.ts)) via `new Date('YYYY-MM-DD')` shifts `-1` day in negative UTC offsets; stick strictly to Mantine v9's native `YYYY-MM-DD` string value mode and pin `9.8.2`. | ~400–700 LOC WCAG calendar/range grid saved · **Tier 2 — Optional / Adopt (`9.8.2`, v1.4+)** |
| **`@mantine/notifications`** | [npmjs.com/package/@mantine/notifications](https://www.npmjs.com/package/@mantine/notifications) · `MIT` (`LICENSE` present) · Deps: `@mantine/store` (`MIT`, 0 deps) + installed `react-transition-group@4.4.5` (`BSD-3-Clause`) | Never auto-dismiss errors or sync conflicts (WCAG 2.2.1 + `decisions.md` sync safety); restrict to transient non-critical confirmations ("Copied CSV") honoring `prefers-reduced-motion`. | ~250 LOC toast queue saved · **Tier 2 — Optional (`9.8.2`)** |
| **`@mantine/tiptap`** | [npmjs.com/package/@mantine/tiptap](https://www.npmjs.com/package/@mantine/tiptap) · `MIT` (`LICENSE` present) · `dependencies: {}` (built-in inline SVG controls; Mantine docs examples use `@tabler/icons-react`), peer `@tiptap/react@^3.0.0` & `react@^19.2.0` | Peer-compatible with GameGrid's `@tiptap/react@^3.35.0`, **but** GameGrid already built its 111-LOC hardened [`RichTextEditor.tsx`](../../src/components/app/RichTextEditor.tsx) (`immediatelyRender: false`, `isSafeHref()` `http/https/mailto` allowlist, `cleanNoteDoc()`, JSON-only `RichTextView`). Default `Link` control lacks `isSafeHref()`. | 0 LOC saved; avoids regressing `isSafeHref()` + `cleanNoteDoc()` XSS hardening · **Tier 3 — Do Not Adopt (Keep `RichTextEditor.tsx`)** |
| **`@mantine/charts` + `recharts`** | [npmjs.com/package/@mantine/charts](https://www.npmjs.com/package/@mantine/charts) & [github.com/recharts/recharts](https://github.com/recharts/recharts) ([npmjs.com/package/recharts](https://www.npmjs.com/package/recharts)) · Both `MIT` (`LICENSE` present) · **~20+ runtime deps** (`@reduxjs/toolkit`, `immer`, `d3-*`, `victory-vendor`, ~150+ KB gz) | Collides with GameGrid's hoisted `node_modules/react-is@16.13.1` vs `react@19.3.1` unless overridden; massive dependency footprint for simple budget bars. | Use `@mantine/core` `<Progress>`/`<RingProgress>` + ~80 LOC clean-room SVG bars · **Tier 3 — Do Not Adopt** |

---

### 4.2 Structured Text & Object Diffing (Non-Code Asset Descriptors & Task Sync Conflicts)

*(Hard gate: per `CLAUDE.md` and [`scripts/check-no-code-parsing.mjs`](../../scripts/check-no-code-parsing.mjs), code/shader files stay opaque and are never parsed, previewed, or diffed—text diffing applies strictly to non-code descriptors like Godot `.tscn`/`.tres`, GameMaker `.yy`, Quake `.ent`, and task Markdown.)*

#### `kpdecker/jsdiff` (`diff@^8.0.0`) — vs `jhchen/fast-diff` & `@vscode/diff`
- **Official URLs:**
  - [github.com/kpdecker/jsdiff](https://github.com/kpdecker/jsdiff) · [npmjs.com/package/diff](https://www.npmjs.com/package/diff)
  - [github.com/jhchen/fast-diff](https://github.com/jhchen/fast-diff) · [npmjs.com/package/fast-diff](https://www.npmjs.com/package/fast-diff) (`Apache-2.0`, `LICENSE` present, 0 deps)
  - [github.com/microsoft/vscode-packages](https://github.com/microsoft/vscode-packages/tree/main/vscode-diff) (`@vscode/diff@0.0.2-145` installed under `monaco-editor`, `MIT`, internal pre-release API)
- **License (+ `LICENSE` check):** `diff` is `BSD-3-Clause` (on `ALLOW` list); ships `LICENSE` file.
- **Runtime Dependencies & Compatibility:** **0 runtime dependencies**; v8 ships built-in TypeScript definitions; pure JS for browser and Node 24 (`npmRebuild: false` safe).
- **Security / DoS / Bounds Traps:** Myers `O((N + M) * D)` diff degrades to quadratic `O(N^2)` CPU/memory stalls on large, divergent `.tscn` or `.yy` files. **Mandatory wrapper caps:** enforce `MAX_DIFF_BYTES = 512 * 1024`, `MAX_DIFF_LINES = 10_000` (never run `diffChars` above `4 KB`), pass **`maxEditLength: 2500`** and **`timeout: 250`**, and handle the `undefined` return value with a deterministic `"Too many changes for inline diff"` fallback. (`fast-diff` strips `Diff_Timeout` and has **zero** `maxEditLength`/`timeout` protection—avoid.)
- **Concrete LOC / Risk Savings:** Saves ~450–600 LOC of unified patch/hunk Myers diffing for task conflict Markdown and `.tscn`/`.yy`/`.ent` version compare.
- **Verdict:** **`diff`: Tier 1 — Adopt (with `maxEditLength` + `timeout` wrapper)** · **`fast-diff`: Tier 3 — Do Not Adopt.**

#### `AsyncBanana/microdiff` (`microdiff@^1.5.0`)
- **Official URLs:** [github.com/AsyncBanana/microdiff](https://github.com/AsyncBanana/microdiff) · [npmjs.com/package/microdiff](https://www.npmjs.com/package/microdiff)
- **License (+ `LICENSE` check):** `MIT`; ships `LICENSE` file.
- **Runtime Dependencies & Compatibility:** **0 runtime dependencies** (`<1 KB` ESM/CJS, TS types included).
- **Security / DoS / Bounds Traps:** Has `cyclesFix: true` by default, **but lacks depth or output-row caps** and diffs arrays by index (`0..N`) rather than LCS. GameGrid already ships a 59-LOC bounded flat differ in [`src/components/app/metadataDiff.ts`](../../src/components/app/metadataDiff.ts) (`MAX_DIFF_ROWS = 500`, `MAX_DEPTH = 4`, `MAX_VALUE = 200`).
- **Concrete LOC / Risk Savings:** ~80 LOC saved only if deep nested `.yy` / `FileSpec` JSON path deltas are added beyond `metadataDiff.ts` (pre-cap depth and `MAX_DIFF_ROWS = 500`).
- **Verdict:** **Tier 2 — Optional / Partial-Adopt (otherwise keep `metadataDiff.ts`).**

---

### 4.3 Glob / Ignore & Path Matching (`.gamegrid/budgets.json`, Naming Rules & Audits)

#### `micromatch/picomatch` (`picomatch@^4.0.7`) vs Installed `kaelzhang/node-ignore` (`ignore@^7.0.16`)
- **Official URLs:**
  - [github.com/micromatch/picomatch](https://github.com/micromatch/picomatch) · [npmjs.com/package/picomatch](https://www.npmjs.com/package/picomatch)
  - [github.com/kaelzhang/node-ignore](https://github.com/kaelzhang/node-ignore) · [npmjs.com/package/ignore](https://www.npmjs.com/package/ignore)
- **License (+ `LICENSE` check):** Both `MIT` (`picomatch` ships `LICENSE`; `ignore` ships `LICENSE-MIT`).
- **Runtime Dependencies & Compatibility:** Both have **0 runtime dependencies**. `ignore@^7.0.16` is already a direct dependency used in [`src/storage/ignore.ts`](../../src/storage/ignore.ts) and [`src/naming/evaluate.ts`](../../src/naming/evaluate.ts) (alongside GameGrid's non-backtracking Pike VM in [`src/naming/compile.ts`](../../src/naming/compile.ts)); `picomatch@4.0.7` is already on disk under `tinyglobby` (plus `2.3.2` hoisted at root).
- **Security / ReDoS Traps:** Hand-rolled `globToRegExp` (`* -> .*`) introduces catastrophic backtracking ReDoS, while `picomatch < 4.0.4` / `< 2.3.2` suffered extglob quantifier ReDoS (`CVE-2026-33671`). Never import hoisted `2.3.2`; if single-string globs (`"Characters/**/*.glb"`) are adopted, promote `"picomatch": "^4.0.7"` to `package.json` and **always pass `{ noextglob: true, maxLength: 256, dot: true, windows: false }`** to eliminate extglob ReDoS completely.
- **Concrete LOC / Risk Savings:** Reuse `ignore@^7.0.16` (`buildIgnoreMatcher`, 0 new deps) if `.gamegrid/budgets.json` shares `{ folders, classes, extensions }` scopes with Naming Rules, or promote `picomatch@^4.0.7` (~150–200 LOC saved vs writing a safe glob compiler).
- **Verdict:** **Tier 1 — Reuse `ignore@^7.0.16` (or promote `picomatch@^4.0.7` with `noextglob: true`).**

---

### 4.4 CSV Export & Worker / Serialization / v1.4+ Tracker Utilities

#### `mholt/PapaParse` (`papaparse@^5.5.x`) vs Clean-Room `csvCell()`
- **Official URLs:** [github.com/mholt/PapaParse](https://github.com/mholt/PapaParse) · [npmjs.com/package/papaparse](https://www.npmjs.com/package/papaparse)
- **License (+ `LICENSE` check):** `MIT` (`LICENSE` present; **0 runtime deps**).
- **Security / CSV-Injection Traps:** `PapaParse` (~20 KB min) is 95% a CSV *parser* (whose blob `worker: true` mode conflicts with `worker-src 'self'` CSP), while its `unparse({ escapeFormulae: true })` uses `/^[=+\-@\t\r]/`—already implemented in 8 LOC in [`src/audits/export.ts`](../../src/audits/export.ts) (`csvCell`). **Hardening catch:** upgrade `csvCell()` to `/^[\s]*[=+\-@|]|^[\t\r\n]/` (blocking leading `\n`, whitespace-prefixed formulas, and legacy DDE `|`) and share it via `src/lib/csv.ts` (~15 LOC, 0 deps).
- **Verdict:** **Tier 3 — Keep & Harden Clean-Room `csvCell()` (defer `papaparse` unless v1.4+ imports user CSVs).**

#### `GoogleChromeLabs/comlink`, `sveltejs/devalue` & `flightcontrolhq/superjson`
- **Official URLs:**
  - [github.com/GoogleChromeLabs/comlink](https://github.com/GoogleChromeLabs/comlink) · [npmjs.com/package/comlink](https://www.npmjs.com/package/comlink) (`Apache-2.0`, `LICENSE` present, 0 deps, ~1.1 KB)
  - [github.com/sveltejs/devalue](https://github.com/sveltejs/devalue) (`MIT`, `LICENSE` present, 0 deps) · [github.com/flightcontrolhq/superjson](https://github.com/flightcontrolhq/superjson) (`MIT`, `LICENSE` present, 1 MIT dep `copy-anything` -> `is-what`)
- **Security / DoS / Pipeline Traps:**
  - **`comlink`:** Lacks per-call `timeoutMs`, `AbortSignal`, `worker.terminate()` + respawn on hung hostile files, and pool queueing—whereas GameGrid's 210-LOC [`src/jobs/workerPool.ts`](../../src/jobs/workerPool.ts) already provides all four plus zero-copy `ArrayBuffer` `transfer` lists.
  - **`devalue` / `superjson`:** Electron IPC and Workers already use native C++ `structuredClone` with zero-copy `ArrayBuffer` transfers (`devalue`/`superjson` copy/stringify buffers, and `devalue.uneval` emits JS source strings).
- **Concrete LOC / Risk Savings:** Mirror a ~40 LOC abortable browser Worker helper after `workerPool.ts` so hung client preview workers also `terminate()` cleanly; keep `structuredClone` + `JSON`/`zod`.
- **Verdict:** **Tier 3 — Do Not Adopt (Keep `src/jobs/workerPool.ts` & native `structuredClone`).**

#### v1.4+ Tracker SDKs (`@linear/sdk`, `@gitbeaker/rest`, `jira.js`) vs Thin Electron-Main Broker
- **Official URLs:**
  - [github.com/linear/linear](https://github.com/linear/linear) (`packages/sdk`) · [npmjs.com/package/@linear/sdk](https://www.npmjs.com/package/@linear/sdk) (`MIT`, `LICENSE` present, dep: `@graphql-typed-document-node/core` `MIT`)
  - [github.com/jdalrymple/gitbeaker](https://github.com/jdalrymple/gitbeaker) (`packages/rest`) · [npmjs.com/package/@gitbeaker/rest](https://www.npmjs.com/package/@gitbeaker/rest) (`MIT`, `LICENSE` present, deps: `@gitbeaker/core`, `@gitbeaker/requester-utils`, `camelcase-keys`, all `MIT`)
  - [github.com/MrRefactoring/jira.js](https://github.com/MrRefactoring/jira.js) · [npmjs.com/package/jira.js](https://www.npmjs.com/package/jira.js) (`MIT`, `LICENSE` present, 1 dep: `zod` `MIT`)
- **Security / Trust-Boundary Trap (`CLAUDE.md`):** Tracker tokens **never leave Electron main (`dist-electron/main.cjs`)**, where [`src/desktop/githubBroker.ts`](../../src/desktop/githubBroker.ts) enforces a closed set of ~8–12 operations with **strict host pinning, 3xx redirect refusal (preventing token leakage), `MIRROR_BODY_MAX` byte caps, ETag/rate-limit handling, and main's confirmation window on every write**. Bundling ~1.5+ MB SDKs (`@linear/sdk`, `@gitbeaker/rest`, `jira.js`) into privileged `dist-electron/main.cjs` bloats the main-process TCB and bypasses redirect-refusal and byte-cap invariants (note [`src/tasks/providers/tracker.ts`](../../src/tasks/providers/tracker.ts) already defines `gitlabDescriptor`, `forgejoDescriptor`, and `giteaDescriptor`).
- **Concrete LOC / Risk Savings:** ~300–500 LOC clean-room `fetch` + `zod@^4.6.7` broker per tracker preserves main-process security invariants; consult the MIT SDKs strictly as API schema documentation.
- **Verdict:** **Tier 3 — Build Clean-Room Electron-Main Broker (`fetch` + `zod`) per Tracker.**

---

## 5. Consolidated `package.json` Impact Summary

Beyond [`docs/research/v1.3-mit-libraries.md`](./v1.3-mit-libraries.md), this four-track audit identifies **4 zero-install capabilities already on disk** (`three`'s `meshopt_decoder.module.js`, `HDRLoader.js` + `EXRLoader.js`, `three-mesh-bvh`, and `@mantine/hooks` `useHotkeys` / `ignore@^7.0.16`) and **at most 4–5 small, allowlisted npm additions** across v1.3 and Classic Formats:

1. **Zero-install wire-ups (`0` new packages unless promoted for direct import):**
   - Wire `GLTFLoader.setMeshoptDecoder(MeshoptDecoder)` (`count * byteStride <= 256 MiB` pre-cap).
   - Wire `HDRLoader.js` + `EXRLoader.js` behind `hdrExrGuard.ts` + `workerPool.ts` server isolation to give `.hdr` and `.exr` thumbnails and previews on Windows.
   - Use Drei's `<Bvh firstHitOnly>` (or promote `three-mesh-bvh@^0.8.3`) for `<0.2 ms` 3D surface pins, `useHotkeys` behind `openModalCount() === 0`, and `ignore@^7.0.16` (or promoted `picomatch@^4.0.7` with `noextglob: true`) for `.gamegrid/budgets.json`.
2. **Targeted npm additions when their feature tracks land:**
   - **Visual Compare (`/compare`):** `pixelmatch@^8.0.0` (`ISC`, +`pngjs` `MIT` in notices, tree-shaken in client; `<= 4096x4096` guard).
   - **Structured Descriptor & Conflict Diffing:** `diff@^8.0.0` (`BSD-3-Clause`, 0 deps; `maxEditLength` + `timeout` wrapper).
   - **Track D2 Fonts (`.ttf`/`.otf`/`.woff`):** `opentype.js@^2.0.0` (`MIT`, 0 deps; 44-byte `wOFF` `totalSfntSize <= 64 MiB` guard + `{ lowMemory: true }`), paired with ~80 LOC `node:zlib` Brotli for `.woff2` and ~140 LOC clean-room BMFont `.fnt`.
   - **Track D3 MIDI (`.mid`):** `@tonejs/midi@^2.0.28` (`MIT`, `midi-file` + `array-flatten`; 14-byte `MThd` + `<= 1 MiB` / `<= 128` tracks guard; verify `check:licenses` on install).
3. **Everything else stays clean-room TypeScript** (`.aseprite`, `.kra`/`.ora`, `LDtk`/`Tiled`/`Ogmo`, Spine/DragonBones JSON & `.atlas` facts, `.bbmodel`, 3D camera pose lerp, FMOD/Wwise/CRI headers, Web Worker EBU R128 LUFS, `.mod`/`.xm`/`.s3m`/`.it` headers, `.mkv`/Bink `.bik`/`.bk2` headers, hardened `csvCell()`, `workerPool.ts`, and Electron-main tracker brokers).
