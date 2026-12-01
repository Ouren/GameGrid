# Area: Rendering (in-app preview runtime)

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/preview.md](../architecture/preview.md). Where they differ, the code and the architecture page win.

Owner session: Rendering. Status: design only, no code. Source of truth: `docs/context.md` (copy of `gamegrid-context-package.md`, 2026-11-23) and `.claude/plans/v1-loop-runbook.md`.

Rendering draws what other areas have already decoded. It never reads files from disk, never parses source formats, and never touches code files. It gets ready-to-draw data from the 3D Files and 2D Files areas through the interfaces in section 3.

## 1. Scope

### In v1
- **3D viewer** (React Three Fiber + Drei + Three.js), running in the Next.js renderer inside Electron:
  - Loads the Tier 0 **preview GLB** for every 3D version. FBX, OBJ, STL, and PLY reach the viewer as a GLB that 3D Files has already converted. The viewer loads only GLB, so it has one code path.
  - Animation: list clips, pick one, play, pause, scrub, loop, and set speed. Uses `THREE.AnimationMixer`.
  - Toggles: skeleton (`SkeletonHelper`), wireframe, bounds box, grid, and axes.
  - Camera: orbit controls, frame-to-fit from the bounds, reset, and preset views (front, side, top).
  - Lighting: a neutral default rig, plus a small set of HDR environments **bundled with the app** (CC0 only). Drei's `Environment` presets fetch from a CDN, which breaks local-first, so they are not used; only local files are passed in.
- **2D sprite player** (PixiJS): GameMaker sprites (frames from the .yy, PNG frames next to it) and Godot sprites/SpriteFrames (see Q7). Covers frame stepping, fps (default from the source, user can change it), loop and ping-pong, onion skin (N frames before and after, tinted, alpha falloff), origin/pivot marker, background (checker or solid colour), and pixel-perfect zoom (nearest filtering, integer zoom steps).
- **Godot mesh preview:** the scene's mesh resources only, through the same GLB path. Not the full scene composition.
- **Approximated particles:** only if the owner confirms (see Q1). If confirmed, a small, fixed CPU emitter (Three.js `Points` or Pixi `ParticleContainer`) driven by a handful of normalized parameters, labelled "approximate" in the UI.
- **Poster thumbnails:** an offscreen render of the GLB at a fixed camera and size, returned as PNG for the caller to save through the storage adapter. Deterministic: fixed frame (first clip, t = 0), fixed light rig, no random input.
- **Turntable capture:** in-app with `canvas.captureStream()` + `MediaRecorder`, which gives WebM (VP8/VP9) built into Chromium, so no FFmpeg in the core. MP4 conversion is an optional FFmpeg worker job outside this area.
- **WebGL context loss:** handle `webglcontextlost` / `webglcontextrestored`, show a "preview paused" overlay, rebuild the scene from the cached decoded data, and fall back to the poster image if the context won't come back.
- **Memory and GPU budgets:** see section 5.

### Out of v1
- Material graphs, shader previews, and anything that compiles user shader source (code files are never parsed or previewed).
- Full engine runtimes (Godot/GameMaker web exports), GameMaker rooms, and Godot full scene composition.
- Exact particle simulation (Niagara, Godot GPUParticles, GameMaker particle systems).
- Tier 2 formats (USD, Alembic, DAE, 3DS, 3MF), and loading FBX/OBJ/STL/PLY directly in the viewer.
- Review tools: annotation drawing, A/B compare, frame-accurate video review. These belong to a later Review area.
- Normals and UV-checker debug views (cheap to add later).
- Server-side or headless GPU rendering. All rendering happens in an Electron window, visible or hidden.
- Shared realtime viewing.

## 2. Modules

All modules are client-only (`'use client'`, loaded with `next/dynamic` and `ssr: false`). Suggested layout: `src/preview/`.

| Module | Job |
|---|---|
| `preview/host` | `<PreviewHost>` picks the viewer by `PreviewDescriptor.kind` and shows the poster → live viewer → fallback states. |
| `preview/three/Viewer` | R3F `<Canvas>`, scene, controls, toggles, and clip UI. |
| `preview/three/loadGlb` | Wraps `GLTFLoader` (plus Draco/KTX2/meshopt decoders if 3D Files emits them) behind a byte-buffer input. Never takes a path. |
| `preview/three/environments` | The bundled HDR list and light rigs. |
| `preview/pixi/SpritePlayer` | Pixi `Application`, frame textures or atlas, playback clock, onion skin. |
| `preview/particles` | Approximate emitter (only if Q1 = yes). |
| `preview/capture` | `renderPoster()` and `recordTurntable()`. Runs in a hidden window or offscreen canvas. |
| `preview/gpu` | `GpuBudget`: counts live contexts and texture/geometry bytes, evicts least recently used, owns the context-loss handlers. |
| `preview/errors` | A typed `PreviewError` (`decode-failed`, `too-large`, `context-lost`, `unsupported`) and the fallback UI. |

## 3. Interfaces

### 3.1 What Rendering consumes (3D Files and 2D Files provide)

```ts
// Shared contract. The 3D Files and 2D Files sessions confirm the field names.
type PreviewDescriptor =
  | { kind: 'mesh';   versionId: string; mesh: MeshPreviewSource }
  | { kind: 'sprite'; versionId: string; sprite: SpritePreviewSource }
  | { kind: 'particle-approx'; versionId: string; particle: ParticleApprox } // only if Q1 = yes
  | { kind: 'none'; versionId: string; reason: 'tracked-only' | 'code-file' | 'unsupported' | 'failed' };

interface MeshPreviewSource {
  /** Opens the derived Tier 0 preview GLB. Bytes come through the storage adapter, never a path. */
  openGlb(): Promise<ArrayBuffer>;
  byteSize: number;
  /** From tag derivation (step 5), so the viewer can check budgets before loading. */
  stats: {
    triangles: number; vertices: number; textures: number; textureBytesEstimate: number;
    bounds: { min: [number, number, number]; max: [number, number, number] };
    clips: { name: string; durationSec: number }[]; skinned: boolean; morphTargets: number;
  };
  compression?: { draco?: boolean; meshopt?: boolean; ktx2?: boolean };
  upAxis: 'Y';        // 3D Files normalizes to the glTF convention (Y-up, metres)
  posterId?: string;  // existing poster, if any
}

interface SpritePreviewSource {
  width: number; height: number;          // per-frame size in px
  origin: { x: number; y: number };       // pivot in px
  fps: number;                            // 2D Files resolves GameMaker's speed type to fps
  frames: { openImage(): Promise<Blob>; durationMs?: number }[]; // in playback order
  atlas?: { openImage(): Promise<Blob>; rects: { x: number; y: number; w: number; h: number }[] };
  filtering: 'nearest' | 'linear';
  loop: 'loop' | 'once' | 'pingpong';
}

interface ParticleApprox {
  rate: number; lifetimeSec: [number, number]; speed: [number, number]; spreadDeg: number;
  gravity: [number, number, number]; colorStart: string; colorEnd: string;
  sizeStart: number; sizeEnd: number; texture?: () => Promise<Blob>; maxParticles: number;
  sourceEngine: 'godot' | 'gamemaker' | 'unreal'; fidelityNote: string;
}
```

Rules for providers: every descriptor is validated with Zod before it reaches Rendering, and bad input becomes `kind: 'none', reason: 'failed'` instead of an exception. Rendering still treats GLB and image bytes as untrusted: loads run inside try/catch, with a size check before loading and a timeout.

### 3.2 What Rendering provides

```ts
<PreviewHost descriptor={PreviewDescriptor} mode={'inline' | 'full'} onError={(e: PreviewError) => void} />

renderPoster(src: MeshPreviewSource | SpritePreviewSource,
             opts: { width: number; height: number; background: string }): Promise<Blob>; // PNG

recordTurntable(src: MeshPreviewSource,
                opts: { seconds: number; fps: 24 | 30; width: number; height: number }): Promise<Blob>; // WebM

interface GpuBudget {
  request(bytes: number, owner: string): 'ok' | 'evict' | 'deny';
  release(owner: string): void;
}
```

The callers (thumbnail jobs, step 5) save the returned blobs through the storage adapter. 3D posters need a GPU, so the job calls `renderPoster` in a hidden Electron `BrowserWindow` (see Q3). sharp can't render 3D. 2D posters can stay with sharp; `renderPoster` for sprites is only for onion-skin or contact-sheet posters.

## 4. Dependencies and licenses

Check each version's license again at install time (runbook rule). Nothing below is installed yet.

| Package | Use | License | Note |
|---|---|---|---|
| three | Core 3D, GLTFLoader, AnimationMixer, helpers | MIT | `examples/jsm` loaders are MIT too |
| @react-three/fiber | React renderer for Three | MIT | |
| @react-three/drei | OrbitControls, Bounds, Environment (local files), Grid, Html | MIT | No CDN presets |
| pixi.js (v8) | Sprite player | MIT | |
| @pixi/react | Optional React binding | MIT | Can mount Pixi imperatively instead |
| Draco decoder (shipped with three) | Only if preview GLBs use Draco | Apache-2.0 | Ship the wasm locally; keep the NOTICE |
| meshoptimizer decoder | Only if glTF-Transform emits meshopt | MIT | |
| Basis/KTX2 transcoder (shipped with three) | Only if KTX2 textures are emitted | Apache-2.0 | Ship the wasm locally; keep the NOTICE |
| HDR environment files | Lighting | CC0 (for example Poly Haven) | Check each file; keep a source list in the repo |
| MediaRecorder / captureStream | Turntable | Built into Chromium | No FFmpeg in the core |
| @playwright/test (dev only) | Screenshot gates, Electron driver | Apache-2.0 | |

Avoided: anything GPL, any CDN fetch at runtime, the FBX SDK (FBX arrives as GLB from 3D Files), and FFmpeg in the core.

## 5. Memory and GPU budgets (proposed defaults, see Q4)

- **At most one live WebGL context per viewer kind** (one 3D, one Pixi). Grids and lists show **poster images**, never live canvases. Chromium caps live contexts at about 16 and drops the oldest.
- Live preview limits: preview GLB ≤ 200 MB, ≤ 5 M triangles, estimated texture memory ≤ 512 MB. Over a limit, the viewer shows the poster with a "too large for live preview" note and a "load anyway" button.
- Sprite player: ≤ 256 MB decoded RGBA for all frames. Textures are capped at 4096 px per side.
- On close or switch, `dispose()` every geometry, material, texture, and render target. A dev-only leak check compares `renderer.info.memory` before and after.
- The decoded data of the last 2 previews is cached, so a context restore doesn't reload from disk.
- Frame loop (3D viewer, built): always `frameloop="demand"`. A change draws a short burst of frames (`SETTLE_FRAMES`); a playing clip asks for each next frame itself, and not while offscreen or hidden. Anything that changes the three.js scene imperatively must be a dependency of the viewer's redraw effect or call `invalidate()`. `data-frames` stops rising on a still model; `tests/e2e/render-idle.e2e.spec.ts` checks that idle means no draw calls. The sprite player's Pixi ticker still runs while paused.

## 6. Runbook mapping

| Step | What Rendering does |
|---|---|
| 1 (scaffold) | Check that WebGL2 is available and hardware-accelerated in the packaged Electron renderer. |
| 5 (metadata, thumbnails) | Provide `renderPoster` for 3D posters. The glTF `stats` from tag derivation feed the budgets. |
| 6 (engine parsers) | Consume the GameMaker sprite and Godot mesh descriptors. No parsing in this area. |
| **7 (preview)** | **Main step:** GLB viewer, sprite player, context loss, budgets, turntable, and the screenshot gate. |

## 7. Tests and gates

Step 7 gate from the runbook: **the GameMaker sprite and Godot mesh fixtures render in the app (screenshot check).** In detail:

1. **Screenshot tests**: Playwright drives Electron (`_electron.launch`) at a fixed window size, device scale factor 1, with playback paused at a fixed time.
   - `gm-sprite-basic`: frame 0, frame N, and onion skin on.
   - `godot-mesh-basic`: default view, wireframe on.
   - `glb-skinned-animated`: skeleton on, clip 2 at t = 0.5 s.
   - Compare with `toHaveScreenshot` and a small tolerance (for example `maxDiffPixelRatio: 0.01`), since GPU drivers differ. Baselines are per OS. CI uses SwiftShader (`--use-angle=swiftshader`) so results are repeatable (see Q8).
2. **Non-blank check**: each preview canvas has more than a set share of non-background pixels. This catches the silent black-canvas failure.
3. **Context loss**: `WEBGL_lose_context.loseContext()` shows the overlay; `restoreContext()` brings back a matching screenshot.
4. **Budgets** (unit): a descriptor over a limit gives the poster-only state; `GpuBudget` evicts the least recently used owner.
5. **Leaks**: opening and closing the viewer 20 times returns `renderer.info.memory` geometries and textures to the baseline.
6. **Bad input**: a truncated GLB, a zero-frame sprite, NaN bounds, and an oversized texture each give a `PreviewError` and the fallback UI, never a crash or a white screen.
7. **Poster determinism**: rendering the same fixture twice gives the same image, within tolerance.
8. **License check** passes for every package in section 4.

Fixtures, shared with 3D Files and 2D Files, all made by us or CC0: a small GameMaker sprite (.yy + 4 PNG frames), a Godot scene with one mesh, a skinned and animated GLB, and a broken GLB.

## 8. Open questions for the owner

1. **Particles in or out of v1?** The context package says both "particle effects approximated" (preview depth) and "not previewed in v1: particle systems". Suggestion: out of v1, keep `particle-approx` in the interface as a stub.
2. **Turntable format:** is browser-made WebM fine for v1, with MP4 only through the optional FFmpeg worker?
3. **Poster rendering:** may thumbnail jobs open a hidden Electron window to render 3D posters?
4. **Budgets:** do the section 5 defaults fit your target machines (integrated-GPU laptop or workstation)?
5. **Environments:** which bundled CC0 HDRs, and how many? Each adds about 1–5 MB to the installer.
6. **Preview GLB compression:** should 3D Files emit Draco, meshopt, or KTX2? It saves disk but adds wasm decoders and Apache-2.0 notices.
7. **Godot sprites:** are Godot SpriteFrames/AnimatedSprite2D in v1 along with GameMaker sprites, or GameMaker first?
8. **Screenshot CI:** is SwiftShader in CI fine, with real-GPU checks left to manual runs?
