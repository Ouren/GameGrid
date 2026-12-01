# Step 7 contract: previews in the app (GLB with Three.js, sprites with PixiJS)

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/preview.md](../architecture/preview.md), [docs/architecture/runtime.md](../architecture/runtime.md). Where they differ, the code and the architecture page win.

The lead owns this file; propose changes to the lead, don't edit it. Branch: `v1/step-7-preview`. Installed: @mantine/core and hooks 9.8.2, three 0.187.0, @react-three/fiber 9.8.2, @react-three/drei 10.7.9, pixi.js 8.23.0, @playwright/test 1.65.1 (dev), @types/three. No other installs; ask the lead.

Read first: `docs/areas/rendering.md`, `docs/areas/ux-ui.md`, `docs/contracts/step-5-analysis.md` (FileAccess, file-metadata), `docs/contracts/step-6-engine.md` (Godot/GameMaker metadata), `electron/main.ts`.

## Who writes what

| Session | Files (only these) |
|---|---|
| File IO | `src/runtime/*.ts`, `src/app/(frontend)/files/[id]/raw/route.ts`, `src/app/(frontend)/files/[id]/sibling/route.ts`, `src/app/(frontend)/runtime/status/route.ts`, `tests/int/runtime.int.spec.ts`, `tests/int/file-routes.int.spec.ts` |
| Rendering | `src/preview/*.ts` (server), `src/components/preview/*.tsx` (client), `tests/int/preview-source.int.spec.ts` |
| UX/UI | `src/app/(frontend)/layout.tsx`, `page.tsx`, `styles.css`, `src/app/(frontend)/files/page.tsx`, `src/app/(frontend)/files/[id]/page.tsx`, `src/app/(frontend)/sources/**`, `src/components/app/*.tsx` |
| Bug Fixing | `tests/e2e/**`, `playwright.config.ts`, `tests/helpers/fixturesPreview.ts` |
| Lead | `package.json` scripts, `electron/main.ts`, `src/payload.config.ts` (calling File IO's `startRuntime` and attaching its hooks), this file |

No commits, no branch switching, no npm install. Run `typecheck`, `lint`, `test`, `check:fs-boundary`, `check:no-code-parsing` before reporting. Message the owning session directly for anything in its files.

## 1. Runtime jobs (File IO), `src/runtime/`

- `startRuntime(payload)`: the lead calls it from Payload `onInit` **only when `process.env.GG_AUTOSTART === '1'`** (Electron sets it; tests don't). It starts one step-3 indexer per `folder-sources` doc (default watch mode `native`), runs `analyzePending` for that source after each `reconciled` event, and is idempotent.
- New, edited or deleted folder sources take effect without a restart: export `folderSourceHooks` (`{ afterChange, afterDelete }`) for the lead to attach to `folder-sources`. They call into the running runtime when it exists and do nothing otherwise.
- `getRuntimeStatus(): { sources: { id, state: 'starting'|'watching'|'offline'|'error', lastReconcile?: ReconcileReport, pendingAnalysis: number }[] }`, served at `GET /runtime/status`.
- Uses `GG_CACHE_DIR` for the CacheStore. Errors are logged, never crash the server.

## 2. File byte routes (File IO)

- `GET /files/:id/raw`: streams the file through `FileAccess.openRead`. Content-Type from the extension (glb `model/gltf-binary`, gltf `model/gltf+json`, png, jpeg, webp, gif; else `application/octet-stream`), `Content-Length`, `Cache-Control: private, max-age=0, must-revalidate`, `ETag` = checksum, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`. Supports a single `Range: bytes=a-b`. **Never serves code files (403), never `.svg` as `image/svg+xml` (use `application/octet-stream`), 404 for missing.**
- `GET /files/:id/sibling?ref=<uri>`: resolves through `FileAccess.resolveSibling`, then the same rules as `raw`. Refused refs: 400.
- No absolute paths, folder names or OS errors in responses or headers.

## 3. Preview sources (Rendering), `src/preview/`

```ts
export type PreviewSource =
  | { kind: 'mesh'; glbUrl: string; resolveBase: string /* `/files/<id>/sibling?ref=` for .gltf; '' for .glb */; fileRecordId: string | number }
  | { kind: 'sprite'; frames: string[] /* raw URLs */; fps: number; width?: number; height?: number }
  | { kind: 'image'; url: string }
  | { kind: 'none'; reason: string }
export function getPreviewSource(payload: Payload, fileRecordId: string | number): Promise<PreviewSource>
```

Amendment (Quake step 6, approved by the lead). Later steps added other kinds; these lines cover only the Quake map one (docs/engines/quake.md §2.8):
- `PreviewSource` gains `{ kind: 'quake-map'; url: string; fileRecordId: string | number; textures: { name: string; url: string }[]; wads: string[]; texturesIncomplete?: boolean }`. It is not a model source, so it gets no poster.
- `getPreviewSource(payload, fileRecordId, deps?: { access?: FileAccess; inCompare?: boolean })`. Without file access a map gives `none` ("preview unavailable"); in Compare it gives `none` ("maps are not available in Compare yet"). The file page calls `getFilePagePreview` (src/preview/filePage.ts), which uses file access of its own for one request; a page never calls `sharedFileAccess()`.
- One exception to "never reads file bytes": for a map, the `.map.import` file beside it is read through FileAccess.

Amendment (Quake 1b-3, approved by the lead; docs/engines/quake.md "As built (1b-3)"). It replaces the `wads: string[]` of the amendment above:
- The `quake-map` source has `name: string`, `textures: { name: string; url: string; configured?: true }[]` (`configured`: from the folder the map's FuncGodot settings name, which comes before a WAD texture of the same name), `wads: { name: string; url: string; afterUnsearched?: boolean }[]` (found, in list order), `paletteUrl?: string`, `paletteUnsearched?: boolean`, `missingWads: string[]`, `unsearchedWads: string[]`, `wadSearchStopped?: boolean` and `texturesIncomplete?: boolean`.
- `PreviewSource` gains `{ kind: 'quake-wad'; name: string; url: string; fileRecordId: string | number; paletteUrl?: string; paletteUnsearched?: boolean }`, the texture sheet of a `.wad`. Like `quake-map` it is not a model source. It needs file access, and in Compare it gives `none`.

Amendment (Quake 1b-4, approved by the lead; docs/engines/quake.md "As built (1b-4)"): the palette chosen for a project.
- `quake-map` and `quake-wad` gain three fields. The project that applies is the one that owns the folder source of the previewed file, never the current profile's. A map that lists no WAD has none of the three.
  - `paletteProject?: { id: string | number; name: string } | null` (null: that folder belongs to no project; absent: it could not be told);
  - `paletteChoice?: { state: 'used'; relPath: string; sourceName: string } | { state: 'unusable'; reason: 'invalid' | 'missing' | 'offline' | 'changed' | 'wrong-size' | 'not-in-project' | 'unknown' }` (absent: no choice is stored, or the project could not be told). `used`: `relPath` (the path inside its folder source) and `sourceName` (that source's name) are display text only, never a folder of this machine, and nothing takes them back as input; `paletteUrl` is the chosen file and no automatic search was made, so there is no `paletteUnsearched` or `paletteWrongSize`. `unusable`: the automatic search ran;
  - `paletteWrongSize?: { relPath: string; size: number }`: the automatic search met a `palette.lmp` it would otherwise take (not under `addons`), of another size, and found no good one.
- `GET /quake/palette?project=<id>` → `{ project: { id, name }, choice, candidates, more, hasFolders, unchecked }`.
  - `choice`: `null`, or `{ state: 'ok', fileRecordId, sourceName, relPath, addon?: true }`, or `{ state: 'unusable', reason, sourceName?, relPath?, size? }` (`reason` as above; the names only when the record is in the project; `size`, the record's size in bytes, only for `wrong-size`).
  - `candidates`: `{ fileRecordId, sourceName, relPath, size, selectable, addon?: true }[]` from the project's folder sources: indexed, present, non-code files with extension `lmp` that are named `palette.lmp` (any case) or hold 768 bytes. `selectable` means 768 bytes. At most 200, selectable ones first and `palette.lmp` first among them; `more` says there are others. The saved choice's record is always in the list when it passes these rules and is 768 bytes, whether or not it still matches the stored folder source and checksum (so a changed file can be chosen again): past the cap it is added at the end, as a 201st. `choice` is reported also when its file is not in the list. `addon`: under a folder named `addons`.
  - `hasFolders`: whether any folder source belongs to the project. `unchecked`: `{ name, why: 'offline' | 'scanning' | 'error' }[]`, the project's folder sources that the running indexers say are not fully known (state `offline` or `error`; otherwise state `starting` or phase `scanning` is `scanning`). A source the runtime has no entry for is not named. Names only, never paths.
  - An unknown project: 404.
- The previews link to the picker with `/settings?palette=<project id, digits only>#h-quake-palette`. Only the Quake palette section of Settings reads the parameter; anything but a known id means the current project.
- `PUT /quake/palette?project=<id>` with exactly `{ "fileRecordId": number | null }`; `null` removes the choice. It answers like `GET`. A request that is not same-origin: 403, before anything else. Any other body: 400. An unknown project or record: 404. A file that cannot be a palette (code, a link, another extension): 400. Another project's file, another size (by the record or by the bytes read) or a record without a checksum: 409. Offline, in error, or a file or folder that cannot be read: 503 (404 when the file has gone, also when it was deleted before a rescan: "that file is no longer there; rescan its folder"). Messages are fixed texts. No reply holds an OS path or a folder source's mappings.

- glb, gltf → `mesh` of that file.
- png, jpg, jpeg, webp, gif → `image`.
- GameMaker sprite `.yy` (file-metadata `gamemaker`, resourceType `sprite`) → `sprite` from `frameFiles[].fileRecordId` (skip nulls; `none` if no frames). fps from `playbackSpeed` when `playbackSpeedType` is 0 (frames per second), else 15, clamped 1–60.
- Godot `.tscn` with tag `has-mesh` → `mesh` of the first resolved ext resource ending `.glb`/`.gltf`. Godot `SpriteFrames` `.tres` or a `Sprite2D` scene → `sprite`/`image` from resolved `Texture2D` ext resources (first animation only, fps 5 unless known); otherwise `none`.
- Code files and everything else → `none`. Godot full scene composition, GameMaker rooms, particles and material graphs are out of v1 (`none` with a reason).

Client components (`'use client'`), `src/components/preview/`:
- `PreviewPanel({ source })` switches on kind.
- `MeshViewer`: React Three Fiber canvas, orbit controls, camera auto-fit to bounds, neutral lights (no network HDRs), animation clip picker and play/pause when the GLB has animations, wireframe toggle. For `.gltf`, `LoadingManager.setURLModifier` maps relative URIs to `resolveBase + encodeURIComponent(uri)`; absolute or scheme URIs are blocked. Disposes geometry, materials and textures on unmount; handles `webglcontextlost`.
- `SpritePlayer`: PixiJS `AnimatedSprite` at `fps`, play/pause, frame counter, nearest-neighbour scaling, transparent checkerboard background.
- Test hooks (Bug Fixing depends on them): the preview root has `data-testid="preview"` and `data-kind`; after the first frame with something drawn it sets `data-rendered="true"`; `SpritePlayer` exposes `data-frame` (current index); the mesh canvas uses `preserveDrawingBuffer: true` so screenshots aren't blank.

## 4. App shell (UX/UI)

Minimal, Mantine. The Payload admin stays at `/admin`, out of the main nav.
- `/`: overview of folder sources with runtime status (`/runtime/status`) and file counts by class.
- `/sources`: list plus an "Add folder" form (name, and a path for the current OS that becomes `mappings[currentOs]`; POST `/api/folder-sources`). A plain text path field is fine in v1 (no native picker yet; say so in the UI help text).
- `/files`: table of present non-code files (name, relPath, assetType, size, effective tags via `effectiveTags`), text and tag filters, links to detail.
- `/files/[id]`: `PreviewPanel` from `getPreviewSource`, metadata from `file-metadata`, effective tags with add/remove override buttons (REST `tag-overrides`, or a small server action calling `setTagOverride`).
- Nothing renders an SVG inline. Code files show "excluded (code)" and no preview.
- Accessible names on controls (`aria-label`), keyboard reachable.

## 5. Gate (runbook step 7): screenshot check in the packaged app (Bug Fixing)

`npm run test:e2e` (the lead adds the script) runs Playwright `_electron.launch` against the **packaged** app from `release/latest.txt`, with `GG_USER_DATA` pointing at a temp dir.
- Fixture project written by `tests/helpers/fixturesPreview.ts` into a temp folder: a GameMaker sprite (`.yy` with 3 PNG frames in clearly different solid colours), a Godot project with a `.tscn` `MeshInstance3D` scene whose ext resource is a coloured cube `.glb`, a plain PNG, and a `.gd` code file. All generated; no real engine files.
- Add the folder through the UI (`/sources` form), then wait for indexing and analysis via `/runtime/status`.
- GameMaker sprite page: `data-kind="sprite"`, `data-rendered="true"`; two screenshots taken at different times differ, and each one's dominant colour matches one of the three frame colours.
- Godot scene page: `data-kind="mesh"`, `data-rendered="true"`; the screenshot has the cube colour in a meaningful share of pixels and is not one flat colour.
- `.gd` page: no preview, "excluded (code)". Fetching `/files/<gd id>/raw` from the page returns 403.
- Screenshots go to `test-results/` (git-ignored). Pixel checks use sharp with tolerances, not baselines (SwiftShader may be rendering).
