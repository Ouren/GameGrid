# Changelog

All notable changes to GameGrid. Dates are release dates.

## 1.5.5 (2026-12-25)

- **3D & texture format previews (`b23e43a`):** Added glTF `KHR_draco_mesh_compression` and `KHR_texture_basisu` decoding with bundled Apache-2.0 Draco/BasisU WASM decoders (`public/decoders/`), interactive KTX2 preview (`Ktx2Viewer` with mip/cubemap selectors), clean-room BC6H/BC7 DDS decoding (DXGI 94–99), MagicaVoxel (`.vox`) and Blockbench (`.bbmodel`) analyzers/facts/3D previews, and bounded OpenUSD (`.usd`/`.usda`/`.usdc`/`.usdz`) 3D previews with USDZ ZIP-bomb and path-traversal guards.
- **2D production & indie format previews (`56a79f4`):** Added clean-room PSD/PSB v1/v2 composite decoding, layer facts, and thumbnails; multi-frame Aseprite (`.ase`/`.aseprite`) playback with live layer visibility toggles and tag animations; and bounded analyzers, facts cards, and interactive Canvas 2D viewers for Tiled (`.tmx`/`.tmj`/`.tsj`), LDtk (`.ldtk`/`.ldtkl`), and Spine 2D (`.json`/`.skel`).
- **Hardening sweep (`fd2c1c9`):** Fixed Spine >4 KiB head-range reads, `AsepriteViewer` relative frame-duration weights and abort/blob cleanup, cumulative Aseprite cel pixel budget and streaming `boundedUnzlib` zip-bomb guard, PSD depth/colorMode pairing and undecodable-composite fallback, BPTC `ANCHOR3_3[19]` and BC6H Mode 14 bit reversal, USDZ STORE/data-descriptor guards, KTX2 depth/array/level-index caps, VOX strict chunk/diamond-DAG/root-node guards, Blockbench hidden-group/sparse-texture/disposal fixes, OpenUSD `.usdc`/`.usdz` preview & poster routing plus animation clip forwarding, and transient Draco/KTX2 singleton recovery; migrated `TiledMapViewer`, `LdtkViewer`, and `SpineViewer` to the shared `useCanvas2dViewport` hook with viewport tile culling, LDtk hidden-layer seeding, and Spine mirrored-bone rendering.

## 1.5.4 (2026-12-22)

- **Startup footprint & Overview polish (`c9e5658`):** Lazy-loaded write-only collection hooks (`Profiles`, `Playlists`, `Projects`, `Model`, and `src/tasks/hooks.ts`) out of eager server boot, isolated text-viewer CSS into `src/components/preview/textDocument.css` (-7.2 KB minified global inline CSS), and gated/deferred the Overview `VcsLocksCard` fetch when a project has no folders — cutting startup `uniqueFilesOpened` from 421 to 409 (62% below the v1.2.0 baseline).
- **Documentation cleanup (`2c912a7`):** Removed marketing phrasing and internal implementation jargon from `README.md`.

## 1.5.3 (2026-12-21)

- **SSR & preference persistence fixes (`952e443`):** Moved `firstFileId` out of `'use client'` `FileThumb.tsx` into `src/model/relationIds.ts` so `/assets` and `/versions` Server Components render reliably in production Next.js builds (with a regression test preventing lowercase helper imports from client components); flushed optimistic `PrefsProvider` writes immediately for lazy Zod-backed sections (Highlights, Naming presets, Saved Views) so edits persist before navigation; and stabilized CI E2E timing (`render-idle` settle window and awaiting the profile PATCH in `browse-extras`).
- **Godot middleware filtering (`05f08e1`):** Generated `{GUID}.tres` middleware resources (such as WwiseEvent wrappers) are now hidden by default under **Show engine files** while remaining indexed.
- **High-scale Files, Tasks, Tables & SQLite performance (`00c9b69`, `4b81d3d`, `344b210`, `3e7ddf1`):** Eliminated SSR prefetch storms, thumbnail 404 storms, and scroll stalls in `/files`; trimmed `/tasks` DOM/long-tasks, batched `scene-breakdown`, parallelized `peopleForRows`, and switched ledger counts to a single query; added additive SQLite performance index migration (`20261221_210000_v1_5_perf_indexes.ts`) and 100-row pagination for `AssetMatrix` and `ReadinessView`.
- **Reliable background thumbnails & faster multi-tracker auto-sync (`6bf2a36`, `d54eefa`):** Improved background thumbnail/poster generation and live refresh; eliminated steady-state 304 HTTP storms and added bounded concurrency and fast catch-up for GitHub and multi-tracker auto-sync.
- **16-bug perf-sweep fix & 8 Strong architecture deepenings (`a4a278c`, `68bd784`, `468baac`, `fb690dd`):** Fixed 16 confirmed bugs across sync/pagination, posters, file browser, GameMaker thumbnails, references, and table styling; deepened 8 core seams (non-destructive resend queue + check-only background ticks while keeping strict single-use write arming and `syncNow()` draining, connection-scoped tracker runtime, waiver-aware audit reads, single-pass chunked sync summary, unified thumbnail keys & visual `.yy` gating, Electron `shellLauncher`/`posterLoop`/`userDataFiles`, server page read-models in `src/model/` preserving lazy Overview imports, and unified `preview/loader.ts` + `preview/godot.ts` + shared PBR finalization).

## 1.5.1 (2026-12-21)

- **Binary VCS Lock Visibility & Smart Auto-Asset Grouping:** Read-only lock/checkout badges across Git LFS, Perforce (`p4 -ztag opened -a ...`), and Unity VCS / Plastic (`cm lock list`) in Files, Inspector, File Detail, Asset Detail, and Overview, plus 1-click dry-run/apply auto-grouping of version chains, PBR texture sets, and authoring-source links.
- **Opt-in Local Publish Vault:** Off-by-default content-addressed snapshots under `userData/publish-vault/` with disk cap, LRU eviction, attachment download, and non-overwriting `flag: 'wx'` sibling copy-restore.
- **Alembic, Deep UE5 Specs & Localization:** Added clean-room bounded analyzers and facts cards for Alembic (`.abc` Ogawa/HDF5) and Localization (`.po`/`.pot`/`.locres`), plus deep Unreal Engine 5 StaticMesh/Texture2D `AssetRegistryData` inspection (`unrealAnalyzer` v6) and GPU VRAM estimation.
- **Multi-Tracker Adapters & Scoped Agent Writes (MCP Phase 2):** Added `TaskProvider` adapters for GitLab, Gitea/Forgejo (Codeberg), Linear, and Jira **(untested against live servers; mock-HTTP unit tests only)**; added opt-in, audited, reversible MCP Phase 2 write actions (`POST /agent/v1/{tags,review-queues,ship-gate/report,actions/:id/undo}`) behind a separate Settings toggle; and added historical project telemetry sparklines on `/readiness`.
- **v1.5.0 bug sweep & deepening:** Fixed 10 confirmed v1.5.0 bugs and completed 6 post-`b3651a7` architectural deepenings (`0feac58`).
- **3D Material Ball, Lookdev & Advanced PBR:** Unified `PbrMaterialBall` onto `MaterialViewer` (height, opacity, GL/DX normal flip), added 3D lookdev modes (albedo, roughness, metalness, AO, texel density) and advanced PBR lobes (transmission, sheen, anisotropy, detail maps), and added standalone Material Ball previews for `.mtl`, OpenUSD, and `.blend`.
- **Client-side compressed audio waveforms:** Added Web Audio waveform rendering and peak/clipping metering for compressed audio formats (MP3, Ogg/Opus, FLAC, M4A).
- **Viewer-only script & metadata text preview:** Added bounded read-only text preview via `GET /files/:id/text-preview` (`256 KiB` slice, `nosniff`, sandboxed CSP) for listed scripting files alongside expanded metadata/config/dialogue formats, clean-room script tokenizers, inline `Ctrl+F` search, language/theme selectors, and a line-numbers toggle. Analyzers, `/files/:id/raw`, Publish Vault, and Local Agent Interface remain strictly code-free.
- **1.5.x architecture deepenings & bug sweeps:** Completed 5 Strong deepenings (`396f500`: Material Preview assembly, VRAM seam, agent dispatch, `userDataFiles`, VCS locks seam inversion), resolved confirmed preview/audio (`b7fcfc3`) plus VCS/VRAM/agent/text-preview/CLI bugs (`f795647`), and completed a second batch of 5 Strong deepenings (File Inspection wire types & `depth: 0` tags, unified 3D `threeMedia` fixing an `ImageBitmap` abort leak, shared `expandSceneGraph` & cached `SpriteFrames`/Unity ref resolution, unified streaming `/runtime/*` HTTP safety seam across 12 routes, and deepened multi-tracker provider core fixing ETag persistence, C1 stripping, GraphQL errors, Gitea path encoding, and Jira `since` JQL).
- **Pre-release audit, performance & final architecture polish:** Fixed 13 confirmed audit bugs (`ed34a61`) across text preview, shader cleanup, runtime HTTP, VCS locks, agent dispatch, and trackers; completed a performance sweep (`7d03814`) across 3D/WebGL, audio, UI, SQLite queries, background loops, and parsers; delivered 7 final architecture deepenings (`ad1c45a`: zero-Zod viewport/prefs core & synchronous `PrefsProvider`, cached `fileBrowser` model, `src/runtime/workspaceContext` & `src/model/projectCounts`, unified `posterPolicy`/streaming HTTP, shared `Viewport3dCanvas` stage including `QuakeMapViewer`, multi-tracker `resolveConnectionRuntime` & `updateConnection`, and unified `getAppPayload()`/`jsonRoute` routes); and finished with pre-release polish & CI area-map sync (`9252f3d`).

## 1.5.0 (2026-12-20)

- **Read-only Agent API & stdio MCP server:** Added opt-in loopback `/agent/v1/*` endpoints behind a Settings toggle with bearer token auth, origin/method guards, OS-path/code-content stripping, and untrusted-text sanitization, plus a zero-dependency stdio MCP server (`gamegrid-mcp`) and agent skill guide (`docs/agents/SKILL.md`).
- **Headless & live `gamegrid-cli`:** Added standalone `dist-cli/gamegrid-cli.cjs` for CI folder checks (`check` with budget evaluation, texture hygiene, missing Godot/Unity refs, filename portability, `--max-file-mb`, `--fail-on`, and text/JSON/Markdown output) plus live loopback queries (`status`, `readiness`, `audits`, `review`).
- **Interactive visual dependency graph:** Upgraded the file dependency graph with pan/zoom viewport controls, search and status/edge-kind filtering, cycle-safe transitive upstream impact and downstream dependency highlighting, an inline node inspector with in-place re-centering and focus breadcrumbs, and a dedicated `/graph` explorer linked from `/files`.
- **1-click built-in demo project:** Added **Load demo project** (Overview empty state, Setup Wizard, and project picker) generating a synthetic, zero-code `Starforge Arena (Demo)` Godot 4 project outside `GG_USER_DATA_DIR` with valid textures, glTF unit cube, WAV tone, materials/scenes (including an intentional missing reference), and idempotently seeded assets, versions, review queue, and tasks.
- **macOS & Linux local self-build scripts & docs:** Added `package:installer:mac` and `package:installer:linux` targets, generalized `scripts/installer.mjs` and non-Windows self-build libvips notices in `scripts/third-party-notices.mjs`, and documented building from source in `README.md` (official GitHub Releases remain Windows-only).

## 1.4.3 (2026-12-20)

- **Structured text preview & syntax settings:** Added an in-app viewer for JSON, YAML, XML, TOML, INI/CFG, CSV/TSV, Markdown, and engine config files with configurable syntax highlighting themes, font size, line numbers, and word wrap, plus an expanded safe OS Open allowlist (keeping `.xml`/`.xsd`/`.xsl`/`.xslt` preview-only and gating `.uproject`/`.uplugin`/`.godot` as script-capable).
- **Online & GitHub sync UX + consolidated onboarding:** Integrated GitHub issue connection directly into the New Project Wizard, added opt-in automatic open-issue import and a live sync status bar (`TasksSyncBar`) with dismissal tracking on unlink/delete, collapsed `serviceRegistry` into `src/model/projectOnboarding.ts` (single-write project and staged folder creation with clean Cancel rollback), and unified sidebar/Settings project selection sync.
- **Expanded Godot v10 scene & 2D/UI/TileMap support:** Added `.escn` support, an interactive 2D/UI/TileMap canvas viewer (`GodotScene2dViewer`) with Godot 4.3+ `TileMapLayer` base64 decoding and frustum culling, expanded 3D scene nodes (`Sprite3D`, `AnimatedSprite3D`, `Label3D`, `TextMesh`, `TubeTrailMesh`/`RibbonTrailMesh`, `Decal`, `MultiMeshInstance3D` GPU instancing via `THREE.InstancedMesh`, `GridMap`, `CollisionShape3D` toggle, CSG subtraction, Godot 3 aliases), and FuncGodot `.tscn` delegation.
- **Architecture, posters, review packs & stability hardening:** Unified engine-neutral Poster Policy unlocking Unity `.mat`/`.unity`/`.prefab` 3D posters (`POSTER_RENDERER_VERSION = 3`) with content-hashed engine thumbnail ETags, deepened Team Ledger and Godot Reference Resolver, enforced queue-scoped atomic Review Pack imports (`ellipse` tool parity, dynamic queue scoping, merged Markdown summary notes), and resolved 19 verified parser, 3D bounds/disposal, React StrictMode WebGL, 2D canvas, and review-pack bugs.

## 1.4.2 (2026-12-16)

- **UT99 Tournament Gold (Olive) & Ice (Blue) color sets, themed sliders & contrast fixes:** Refined the `Tournament` theme to use smooth multi-stop Unreal Tournament '99 UWindow metallic gradients and added a **Tournament color set** selector (**Gold (Olive)** and **Ice (Blue)**) across Settings, Setup Wizard, Command Palette (`Ctrl+K`), status bar, boot splash (`userData/splash-appearance.json`), and GitHub confirmation dialogs (with beveled scrollbars); applied Classic and UT99 Tournament recessed-track/beveled-thumb styling to all Mantine and native range sliders; fixed 1440x900 sidebar footer spacing; and fixed WCAG 2.2 AA contrast for Tournament Light active file rows and light-variant badges.
- **Native Blender, OpenUSD & Wwise/FMOD analyzers + Unity 3D scene/material previews:** Added clean-room bounded readers for `.blend` (headers, scene/object/mesh/material/collection/packed-image metadata, embedded thumbnails, library links), OpenUSD (`.usd`/`.usda`/`.usdc`/`.usdz` stage metadata, prim counts, variants, sublayers/payloads/references/textures), and Wwise (`.wproj`/`.wwu`/`.bnk`) + FMOD (`.fspro`/`.bank` FSB5) audio middleware; plus interactive Three.js Unity `.mat` Material Ball and `.unity`/`.prefab` 3D scene composition previews built on an engine-neutral 3D IR.
- **Portable HTML5 Review Packs & Git-Native Team Production Ledger:** Export any Review Queue as a self-contained single-file HTML5 offline screening room (embedded WebP thumbnails, spec chips, notes, and vector draw-overs) and import `.gg-review-reply.json` feedback; sync deterministic project ledgers (assets, versions, review history, notes, waivers, tag overrides) on an isolated orphan `refs/heads/gamegrid-state` branch without touching `HEAD` or working files (plus JSON export/import and conflict strategies).
- **Architecture & stability hardening:** Unified file inspection (`FactsCard`), engine-neutral 3D preview IR, shared appearance contract & `skin-tokens.css` (`confirm:appearance` IPC), and 12 bug fixes across cross-machine ledger note deduplication/portable annotations, tag-override conflicts, corrupt `gamegrid-state` recovery, linked Git worktree commits, review pack stroke/note limits, 3D preview pose gating, Unity `_MetallicGlossMap`/model-limit/`+Z` light alignment, FOV pose preservation, `ImageBitmap` cleanup on failure, FMOD `SND ` preamble scanning, and multi-line `.usda` arrays.

## 1.4.1 (2026-12-15)

- **Tournament (UT99) Classic theme variant:** Added the `Tournament` style (selectable in Settings, Setup Wizard, sidebar footer, and `Ctrl+K`) with two WCAG 2.2 AA color sets inspired by Unreal Tournament ’99 brushed metallic controls: **UT99 Gold** in Light mode (warm brushed pewter and forged bronze-gold) and **UT99 Metal** in Dark mode (brushed gunmetal steel, cobalt-steel primary buttons, and amber-gold dividers), including matching Tournament skins for the GitHub confirmation dialog.
- **Classic theme polish & visual consistency:** Applied the Classic 2000s workstation theme across asset viewer tabs, toolbars, and plain HTML controls, GitHub confirmation dialogs, the NSIS setup wizard, and the harmonized blueprint boot splash screen; added a yellow-and-black warning triangle beside sidebar task sync notices and aligned the sidebar `Theme` / `Style` footer toggles.
- **Godot 3D preview & WebGL fixes:** Allowed `blob:` and `data:` in CSP `connect-src` so embedded glTF/GLB textures load reliably in Electron, prevented placeholder `subNodePath` overrides from shadowing inherited scene textures, added Godot inherited-scene child material overrides, `ShaderMaterial` texture extraction, glTF UV fixes, `Sky` `.tres`/HDR/EXR panorama support, and 1 MiB `.import` sidecars, plus server-side `.svg` PNG previews and font MIME types on `/files/:id/raw`.
- **Faster startup:** Reduced Overview SSR payload weight, enabled the V8 compile cache, and isolated Setup Wizard CSS from app routes.

## 1.4.0 (2026-12-14)

### Features & Improvements
- **First-class Unity engine support**: added bounded clean-room readers and analyzers for Unity `.meta` sidecars (GUID indexing and importer settings), `ProjectSettings/ProjectVersion.txt` + `Packages/manifest.json` (editor version and URP/HDRP/Built-in render pipeline detection), and Force-Text YAML assets (`.unity`, `.prefab`, `.mat`, `.asset`, `.anim`, `.controller`, etc.) with project-scoped GUID reference resolution, readiness level detection for `.unity` scenes, file specs integration, `UnityFactsCard` + "Imported by Unity" views, and desktop open allowlist updates (protecting non-YAML MATLAB `.mat` files outside Unity projects).
- **Classic 2000s Workstation Default Theme & Splash Screen**: made the restrained `Classic` 2000s desktop workstation theme (`#ece9d8` light / `#232834` dark chrome, status bar, installer-styled splash banner) the default style while keeping `Modern` selectable in Settings, Setup Wizard, and the `Ctrl+K` Command Palette.
- **Offline CC0 HDRI Lighting & Automatic PBR Material Sets + 3D Material Ball**: bundled 5 CC0 Radiance `.hdr` environment maps (`neutral`, `studio-softbox`, `outdoor`, `rim`, `dark-turntable`) with `Environment source`, `Sky brightness`, and `Sky blur` viewport controls; added sibling PBR texture set detection (`Albedo`, `NormalGL/DX`, `ORM`, `Roughness`, `Metallic`, `AO`, `Emissive`, `Height`, `Opacity`), resolution-mismatch and missing-channel checks, an interactive Three.js **3D Material Ball** preview, and 1-click **Create Asset from Set**.
- **My Tools DCC Launcher & 1-Click Engine Path Copy**: added custom external tool launcher configuration (`ToolsSettings`, **Open in &lt;Tool&gt;** actions in Settings and File pages) plus 1-click clipboard buttons for relative paths, Godot `res://`, Unity `Assets/…`, and Unreal `/Game/…` paths.
- **Build Ship Gate, Scene Breakdown, Asset Activity & Version Spec Progression**: added a project-wide **Build Ship Gate** on `/readiness` with Markdown/JSON ship reports, blocker review-queue generation, and latest audit findings rollup; added `scene-breakdown` outdated dependency detection and audit; added `Working On` workbench pins surfaced in `Ctrl+K`, a unified asset activity timeline, and a **Spec Progression** table showing `v1 → vN` disk size, triangle, and estimated VRAM deltas on asset pages.
- **Technical Artist Inspectors & Audio / 3D Mesh Hygiene Audits**: upgraded image previews with `RGBA / R / G / B / A` channel isolation, `Tile 2x2` seam checking, eyedropper, dominant **Palette** swatches with 1-click `#HEX` copy, and live **Sprite Sheet** slicing/playback; added `Onion skin` and `Diff heatmap` (`1x/4x/16x`) on `/compare`; added `Scale 1.8m`, `Turntable`, `Stats`, and `Bones` overlays to the 3D viewer; added `texture-hygiene`, `audio-hygiene`, and `mesh-hygiene` DB-only audits plus inline `<audio>` audition in the docked File Inspector and the `Storage footprint` summary on `/audits`.
- **Bulk Operations, Quick Filters, Manifest Export & Interactive Assets Catalog**: added bulk `Tag…`, `Review…`, `Export CSV`, and `Export JSON` actions to the File Browser multi-select bar, 1-click quick-filter pills (`Stale exports`, `Needs changes`, `Unreviewed`, `Naming fails`, `Audio`), and a live searchable/filterable/sortable `/assets` catalog with CSV export.
- **Expanded Media Format Support**: added HDR/EXR tone-mapped viewer and pan-zoom compare, KTX2/PSD/Aseprite header specs, TTF/OTF/WOFF/WOFF2 font specimen viewer, `EXT_meshopt_compression` glTF support, `TaskBoard` assignees, immediate GitHub issue comment hydration, and automatic `GG_TEST_HEADLESS` local E2E execution.
- **Installer, Godot Preview & WebGL Polish**: styled the NSIS setup wizard to match the Classic 2000s theme and enforced WCAG AA contrast across themes; added Godot inherited-scene child material overrides, `ShaderMaterial` PBR texture extraction, glTF UV orientation fixes, `Sky` `.tres`/HDR/EXR panoramas with relative `./` refs, and 1 MiB `.import` sidecar support; added safe server-side `.svg` PNG previews (`/files/:id/image`) and font MIME types on `/files/:id/raw`; and hardened WebGL/3D viewers (subject-only Normals/UV/Wireframe overrides, `SkinnedMesh` frustum culling fix, consistent `fitBounds` framing, `HDRLoader` PMREM disposal, and `subNodePath` visibility toggling).

## 1.3.1 (2026-12-07)

- **Live shell, settings & source synchronization:** Switching, renaming, creating, or deleting projects in Settings now keeps the sidebar project selector and Command Palette cache in sync without reloading; importing or resetting preferences flushes pending saves immediately; removing a folder source refreshes Git repositories live; and changing projects from a source picker respects external reverts.
- **Godot hidden files & shader `#include` improvements:** `.gdignore` and dotfiles (`.editorconfig`, `.gitignore`, `.gitattributes`, etc.) inside Godot project folders are now hidden by default under **Show engine files** while keeping assets inside `.gdignore` folders visible; the `.gdshader`/`.gdshaderinc` live preview transpiler now supports transitive and diamond `#include` trees with implicit `#pragma once`, missing Godot 4 spatial built-ins, billboard vertex matrix updates, fragment-only guards, and `hint_depth_texture` defaults.
- **Task search narrowing in "Match any" mode:** Typing in the **Search tasks** box now narrows matching tasks even when the filter bar is switched to **Match any**.
- **GitHub poller safety & clearer hold wording:** Background GitHub commit polling now verifies the repository row did not change (worktree switch, unlink, or relink) before saving commits or cursors, and held-field notices now distinguish oversized/incomplete issue descriptions from custom text-field length, line-break, and hidden-character limits.

## 1.3.0 (2026-12-07)

- **60%+ faster startup & lighter runtime:** Removed `@payloadcms/richtext-lexical` from the runtime while keeping `/admin` working, disabled eager entry preloading, pre-warmed the single-writer thread (`writerPrewarm`), added direct `NextNodeServer` boot and `GG_WARMUP_HOME`, deferred post-paint autostart, parallelized Electron startup with 150 ms splash deferral, added warm-DB `ensureMigrated()` fast-path, unified React `cache()` request workspace context across RSC pages and actions, and squashed all database schema history into the single idempotent `20261206_200000_v1_3_baseline` SQLite migration that initializes fresh databases and upgrades existing `1.0`, `1.1` and `1.2` databases losslessly in place (verified by `npm run bench:startup`).
- **Actionable Overview & Command Palette (`Ctrl+K`):** Added `Action Needed`, `Ready to Approve`, and `My Assigned Tasks` panels to the Overview page (`src/model/overviewSummary.ts`) and a lazy-loaded `CommandPalette` (`@mantine/spotlight`) in the app shell searching assets, versions, tasks, review queues, milestones, and routes.
- **Game Budgets & Level Readiness (`/readiness`):** Added per-project soft-warn triangle, material, bone, LOD, texture dimension/VRAM, audio, and video budgets (`src/model/budgets.ts`, `.gamegrid/budgets.json` team baseline with local overrides, **Game budgets** Settings card, and `budgets` audit) plus `/readiness` approval percentages, stale/missing reference checks, UE World Partition OFPA actor counts, UE per-package `AssetRegistryData` spec ingestion (`src/engine/unreal/assetRegistry.ts`), and 1-click "Send unapproved to Review Queue".
- **Review Queues (`/review`, `/review/[id]`), Spatial Pins & Vector Draw-Over:** Added screening-room review queues (`review-playlists`, saved dynamic filter queues or manual version lists) with keyboard triage (`A`/`N`/`C`/`J`/`K`), side-by-side `/versions` workspace (`Unified Filter Harness`), `perfect-freehand` SVG vector draw-over (`AnnotationOverlay`), 3D camera pose bookmarks (`camera3d`), and video/audio timecode/frame pins (`timeS`/`frame`) stored on notes and jumped to on click.
- **Pipeline Steps, Asset Matrix & Milestone Timelines:** Added per-asset-type pipeline step templates (`projects.settings.pipeline`), warning-only `blockedBy` dependencies with cycle detection, `/assets?view=matrix` grid with roving keyboard focus and 1-click **"Generate steps"**, and `/milestones/[id]` grouped progress & SVG schedule bars (`MilestoneTimeline`).
- **Deepened Godot & GameMaker Analysis & Previews:**
  - **Godot:** CSG primitives (`CSGBox3D`/`CSGSphere3D`/`CSGCylinder3D`/`CSGTorus3D`/`CSGPolygon3D`) and `WorldEnvironment` cues in `SceneViewer`, collapsible scene-tree outliner, `project.godot`/`.import` diagnostics, `.tscn` 3D scene posters, and `SpriteFrames` `.tres` delegated thumbnails.
  - **GameMaker:** `parentRoom` inheritance chain (cycle-guarded) in `GmRoomViewer` and thumbnails, side-by-side Room Compare, animated tileset playback in `GmTilesetViewer`, `$GMSequence` timeline viewer (`GmSequenceViewer`), and live room-poster cache-key invalidation when referenced sprite PNGs change.
- **Security, Lifecycle & Storage Polish:** Hardened CSP and response headers (`next.config.ts`), `openExternalGuarded` (`github.com`/`*.github.com` auto-allow, confirmation dialog for other `https://` hosts), `serverEnv` allowlist, `O_NOFOLLOW` + `(dev, ino)` fd verification in `LocalRoot`, bounded image decode slots (`withDecodeSlot`), typed storage error codes, and `"Really Delete?"` project cleanup automatically recreating empty `"My project"` when deleting the last project.
- **Portable Windows zip on releases:** Every GitHub Release now attaches `GameGrid-<version>-win.zip` alongside `GameGrid-Setup-<version>.exe`. Extract into its own folder and run `GameGrid.exe` directly with no installer, Start menu shortcut or uninstall entry; it uses the same `%APPDATA%\GameGrid` data folder.

## 1.2.0 (2026-12-05)

### GitHub issues, comments, history & milestones
- **Two-way issue comments:** Comments on linked GitHub issues sync into the task's note thread (mapping matched logins to profiles, keeping others' comments and complex HTML/table/image or >64 KB comments read-only, and offering mention-safe **Quote** replies). Local studio notes stay private until you tick **Comment on GitHub**; opted-in creates, edits and deletes go out with **Send to GitHub** (up to 10 comments per Send), with side-by-side edit conflict choices, a choice between **Delete here only** and **Delete here and on GitHub at next Send**, and local text preserved as **Deleted on GitHub** when removed remotely.
- **Read-only issue history:** Linked tasks show an **Issue history from GitHub (read-only)** timeline (up to the newest 200 issue events, deduplicating changes GameGrid itself sent and clearing on unlink) without ever posting GameGrid's local change log to GitHub.
- **Writing milestones to GitHub:** Create, edit and delete milestones on GitHub with **Send to GitHub** on the Milestones pages, confirmed one milestone at a time in GameGrid's window (never created behind the scenes when sending a task — tasks with a local-only milestone offer **Send milestone to GitHub first**). Supports multi-repository opt-in checkboxes, **Already on GitHub** / **Retry** recovery if a create response was lost, and a three-way delete choice (**Delete here only**, **Remove from GitHub (keep here)**, or **Delete here and on GitHub**).
- **Pull request status, repository labels & offline resend:** Linked pull requests show their state (**Open**, **Draft**, **Merged**, **Closed**), review status, and CI checks, with calm rate-limit back-off; task label pickers suggest the connected repository's labels and colours; and pressing **Send** while offline remembers the task across restarts and offers the confirmation window again once you are back online.
- **Online-first tasks & unified tracker controls:** New tasks in a connected project tick **Create on GitHub** by default when a default repository is set (or one repository is granted); one **Tracker** badge and card appear across Tasks, boards and pickers; and files and tasks can be linked from either **Files** or `/tasks/[id]`.

### Engine scenes, rooms, materials & Unreal 5.7
- **Godot 3D scenes, materials, shaders & `SpriteFrames`:** Compose and preview 3D `.tscn` scenes in Three.js (nested sub-scenes, external 3D models, primitive meshes, inline and external PBR materials, a **Studio lights** / **Scene lights** toggle, and 3D composition counts on the Godot card); preview `StandardMaterial3D` / `ORMMaterial3D` `.tres` materials on a lit 3D mesh; live-preview `.gdshader` and `ShaderMaterial` shaders in WebGL2 with uniform controls; and play `SpriteFrames` animations with their real frame order, fps, loop mode and `AtlasTexture` regions.
- **GameMaker rooms, posters, viewers & sprite sets:** Interactive 2D viewers for GameMaker rooms, tilesets, fonts, paths and animation curves, with composited 256 px room overview thumbnails and delegated asset thumbnails; upgraded sprite playback with animation selector, loop toggle, clickable frame strip and layer fallback; plus **Group sprite sets** in **Files** to fold numbered frame sequences (`hero_run_01..08.png`) and strips into one row with a flipbook preview without touching files on disk.
- **Unreal Engine 5.0–5.7:** Read UE 5.0–5.7 `.uasset` and `.umap` headers, extract embedded WebP thumbnails for **Files**, **Preview** and **Compare**, resolve `/Game/...` and plugin `Uses` / `Used by` links, count `.umap` `PersistentLevel` actors by class, read `.uproject` and `.uplugin` metadata, hide UE5 OFPA and cooked companion files by default, and show a structured Unreal facts card.

### More 2D & 3D formats
- **Older images:** TGA, BMP, DDS, PCX and TIFF files get size, alpha and power-of-two facts, thumbnails and previews; DDS files also report BC1–BC5 / DXT1–DXT5 or uncompressed formats, mip counts and cube maps (`mipmaps`, `cubemap` tags; BC6H/BC7 described).
- **COLLADA (`.dae`) & legacy model textures:** COLLADA models report triangle/vertex counts, bounds, materials, images, skins, joints, morph targets, animation clips, unit and up-axis, with textured 3D preview, animation playback and 3D poster thumbnails. FBX, OBJ and Godot material previews now load TGA, DDS, PCX, BMP and TIFF textures.

### Sources, versions, audits & desktop polish
- **Safer Sources management:** Unassign a tracked folder from its project, or stop watching and remove its indexed entries from GameGrid with an inline impact preview while keeping assets, versions and tasks intact and never touching files on disk. Unreadable folders during a scan are reported clearly on **Sources**.
- **Faster version review:** Version pages (`/versions/[id]`) embed an interactive file preview with a multi-file switcher and a 1-click toggle to compare against `v(n-1)` inline, and asset pages add **+ New version** with quick file picking and search.
- **New project audits:** Added **Missing references**, **Possibly unused** (skipping Godot, Unity, GameMaker and Unreal folders because scripts are never read), and **Stale or unpublished exports**.
- **Tidier UI & startup splash:** Moved task search into the filter bar (`?q=`), added **Modified** and header-click sorting to **Files**, folded raw analyzer JSON under **Technical details**, added a themed Windows startup splash window while the local server starts, and added `npm run release:tag` for release tagging.

## 1.1.4 (2026-12-04)

- The **Assignees** column shows people when a tracker is connected: a linked task's GitHub assignees, by the name of the profile Settings matched or by login, and you, as your signed-in GitHub account instead of "Default". Each has a small avatar, fetched from GitHub's avatar host by the app without your token and kept in GameGrid's own data; offline or signed out, initials show.
- A **Search** box beside the new-task title on Tasks and My tasks filters the list by title and description. It sets the list's "text contains" filter, so it shows in the filter bar and saved views keep it.
- Fix: a task whose status already matches GitHub (such as Backlog) no longer waits as a change to send, and a Send with nothing left to send says so instead of "the value isn't allowed". A refused or empty send now notes why in the debug log (status code only).

## 1.1.3 (2026-12-04)

The first published build of 1.1. The `v1.1.0`, `v1.1.1` and `v1.1.2` tags were made, but their release builds stopped on failing or overloaded tests, so none has an installer. 1.1.3 has the features listed below, plus one fix found by those tests: turning **Ask who is using GameGrid at launch** back on in Settings no longer opens the profile picker over the page on a slow machine; it asks from the next launch.

### Godot links
- A Godot scene's page has a readable card: root node type (or inherited scene), node count, resource type, uid, and the most common node types. A `.import` file's facts show on the file it imports.
- File pages list what a file **uses** and what it is **used by** (instanced by, inherited by, used as a script by) when anything is indexed; Godot files always show Used by. The Uses list notes a link found by its Godot id after the file moved. Links survive moves and renames. Scripts are never read, so a file with nothing listed is never called unused.

### GameMaker
- A GameMaker object's or room's page lists its sprite, parent, collision mask, placed objects, backgrounds and tilesets once, in the Uses panel, with moved, renamed and missing links marked. The card above keeps the facts (size, events, "12 instances of 3 objects").

### Engine files out of the way
- Files an engine writes by itself, such as Godot's `.import` and `.uid` and Unity's `.meta`, `Library`, `Temp` and `obj`, are hidden by default from Files, its counts and search, the Overview numbers, Recent changes and audits. Files says how many it hid (“1,443 engine files hidden · Show”).
- **Show engine files**, in the Files toolbar and in Settings, brings them back. It is saved on your profile. Saved views don't store it, and audits always leave engine files out.
- They stay indexed and tracked: links, tags, tasks and versions on them still work. A file you attached a task, asset, version or tag to is never hidden. Content such as scenes, resources and prefabs is never touched, and only files inside a Godot or Unity project folder count.

### One task, one issue
- A task linked to a GitHub issue has one set of fields: title, description, status, assignees, labels, milestone, priority, start date, due date, effort and asset. Edit them on the task, as with any task. There is no separate GitHub copy to keep in step.
- Edits are saved at once, online or offline, and kept until you press **Send to GitHub**, the button that floats on the task. It sends every change in one confirmation in GameGrid's own window, and only when you press it, never by itself on reconnect.
- A task not linked yet has **Create on GitHub…**, which creates the issue with the task's fields.
- Changes made on GitHub come in by themselves, where you haven't changed the same field. If both sides changed a field, GameGrid shows both and you choose **Keep mine** or **Use GitHub’s**; the other changes can still be sent. Before you send, **Undo** puts GitHub's value back.
- A connected project's GitHub milestones come in by themselves: title, description, due date, open or closed, and issue counts. Changes you make to them stay in GameGrid in 1.1; where both sides changed a value, you choose.
- Two new task statuses, **Backlog** and **In review**. The step of open work goes into GitHub's built-in issue status (Backlog, Todo, In progress, In review); **Blocked** is In progress with the label “blocked”.
- Priority, start date, due date, effort and the linked asset's name go into GitHub Issue Fields, found by name (Priority, Start date, Due date, Effort, Asset). A field GitHub doesn't have stays in GameGrid, and says so. If GameGrid can't read your fields, Settings says why. Their values are sent with the task's own Send, like any other field.
- A new status, **Cancelled**: it closes the issue as not planned. **Done** closes it as completed.
- Turn edits on per project with **Allow edits to GitHub** in Settings. Your GitHub App needs **Issues: Read and write**, and **Issue fields: Read and write** for Issue Fields.
- If GitHub's answer is lost, GameGrid reads the issue again and shows what landed. It never sends again by itself.
- A version's tasks carry it to GitHub: each linked issue gets the version's name in a **Version** issue field and its review in **Art Review** (Pending, Needs changes, Approved), sent with each task's own Send. Changing a review marks its linked tasks as having changes to send; GitHub's Art Review is shown, never applied to the review. The version page lists its linked tasks with their issues and what's left to send, asks "Approve this version?" when they're all done, and a review's new task offers **Create on GitHub…**. Settings names any of these issue fields GitHub doesn't have.
- A repository you connect or add to a project is read at once. **Import N issues as tasks** then appears whenever issues read from GitHub aren't tasks yet; nothing is imported until you click it. Each repository shows when it last synced, or why it couldn't, and **Not read yet** with **Sync now** before its first read.
- All the GitHub settings are in one place: **Settings, Connections, GitHub**. The account, and under it the project's issues (repositories, **Allow edits to GitHub**, import), no longer sit in Settings, Tasks. Labels and milestones stay under Tasks.

### Audio
- WAV, Ogg Vorbis and Opus, MP3, FLAC and M4A (AAC) files play in the file page, in the app's own player. AIFF and AIFC, and ADPCM and ALAC audio, show their details with a note that the app can't play them.
- Each file lists its length, format, sample rate, channels, bit depth or bitrate, cue points, and the loop points it states (WAV `smpl`, `LOOPSTART`/`LOOPEND` comments, AIFF sustain loops). An MP3 also shows the silence its encoder added, which is why MP3 loops can click.
- The player never starts by itself. It has play and pause, a position slider, a time readout, Loop, **Loop region** for a file's own loop, Sound and Volume. Volume starts at 25% and is remembered on your profile. Every control works from the keyboard, with names a screen reader can say.
- Uncompressed files (WAV, AIFF) get a waveform, in the player and as their thumbnail.
- New tags: *audio*, *mono*, *stereo*, *multichannel*, *lossless*, *lossy*, *looping*, *has-cues*, *short* (under 2 seconds) and *long* (a minute or more). They work in filters, saved views and highlights.
- Compare two audio files to see which details differ. With **Synced views** they play together, and **Listen to A / B** chooses which one you hear.
- The large-files audit has an audio limit, 100 MB by default.
- `.opus`, `.wave`, `.aifc` and `.m4a` files are now indexed as audio and can be opened with your default app.
- GameGrid reads the files' headers with its own code and never decodes compressed audio itself; playing is left to the app's built-in player. Each file's check reads at most 40 MB, however large the file.

### Linked folders on Sources
- A folder whose Git repository you linked to GitHub now shows **linked** beside its status on Sources, with the repository's name on hover and for screen readers, and a link to its entry in Git repositories below. With several linked repositories it reads **linked (2)**. A folder with nothing linked shows nothing, and a suggestion taken from the Git remote doesn't count until you confirm it. The badge follows linking and unlinking at once.

### Deleting assets and versions

- You can delete an asset or a version from its page. GameGrid first counts what goes with it (versions, review changes, publish records, notes, tags) and what stays (tasks, unlinked; every file). It removes only GameGrid's own record: no file on your computer is deleted or changed.
- If something changes between the question and the answer, the delete refuses and asks you to check again.
- A version number is never used twice, so deleting the newest version does not free its name.
- Each file on an asset page has a Remove button that takes it out of the asset and leaves the file in your library.

### A refreshed look
- New colours, surfaces and type in light and dark, plain icons, and a sidebar grouped by area.
- Bigger thumbnails, with a preview column on Assets and Versions and grid cards on their own surface. Transparent images sit on a checkerboard that suits dark mode.
- Clearer empty states and table headers, plain tag chips, shortened source paths, and due dates that stand out.
- Overview shows task counts as number tiles. Settings keeps its section list in view as you scroll, and no longer shows an internal profile number.
- A page that doesn't exist now shows GameGrid's own Not found page.
- Drag the edge of any table heading, or of the Files list header, to resize a column (arrow keys work too; double-click resets). Widths are kept with your profile.
- The Files list shows a distinct icon for each kind of file: images, 3D models, audio, video, fonts, scenes, materials, animations, archives, documents, data, engine project files and code.
- Headings about GitHub show the GitHub mark beside their name.
- GitHub's confirmation window no longer leaves **Send** turned off after the window loses and regains focus.

## 1.0.0 (2026-11-30)

The first release. GameGrid is a local production tracker for game projects: it indexes the folders you already have, understands game file formats, and tracks versions, reviews and tasks, all on your own machine. It reads your project folders and never writes into them.

Windows only. It's tested on Windows 11; Windows 10 hasn't been tested. The installer is not code-signed yet, so Windows SmartScreen will warn the first time you run it: choose **More info → Run anyway**.

### Your folders
- Add local folders, git checkouts or shared drives. GameGrid indexes them and keeps watching for changes.
- Stays fast with 50,000+ files: a folder tree, grid and table views, search, stacked filters, group by, saved views and highlights.
- Renamed and moved files keep their history, tags and notes. A drive that goes offline keeps its records until it comes back.
- Every file has a change history, and *Recent changes* lists what changed across your folders.

### Game formats
- 3D: glTF/GLB, FBX, OBJ, STL and PLY, with triangle counts, bounds, materials, textures, skeletons, blend shapes, animations, and FBX unit scale and up axis.
- Images and textures, sprites and flipbooks, and video (MP4, M4V, WebM, MOV).
- Godot `.tscn`/`.tres`, GameMaker `.yy`/`.yyp` and Unreal `.uasset`/`.umap` structure.
- **Quake and TrenchBroom maps:**
  - previews of Valve 220 `.map` files, with WAD textures and angled thumbnails;
  - a fly camera, crosshair picking and an entity list;
  - a top-down overview, level facts and a texture sheet;
  - a viewer for `.wad` texture files, and a palette you can choose per project;
  - links between maps and the Godot scenes FuncGodot builds from them.
  - Maps saved in the older Standard format show "approximate texture alignment".
- Code and shader files are fingerprinted, never read or previewed.

### Seeing assets
- A 3D viewer with orbit, pan, zoom, wireframe, auto-framing and five lighting presets. It draws only when something changes.
- Video review with frame stepping, and side-by-side compare of two files or two versions, with synced views.
- Rendered thumbnails in the file browser.

### Versions, reviews and tasks
- Assets and versions, published outputs with "changed since publish", and stale exports flagged against their source files.
- Review status (pending, needs changes, approved) with full history, and Markdown review summaries.
- Threaded notes, custom fields, and tags you set by hand that re-analysis never overwrites.
- Tasks with assignees, priority, due dates, labels, milestones, linked files, comments and a change log; a list and a keyboard-friendly board; *My tasks*; and saved task views. Marking a version *needs changes* offers to create a task.

### Keeping the project tidy
- Naming rules as patterns, with a live preview and suggested fixes. Failures are warnings by default. Rules can live in your repo as `.gamegrid/naming.json`.
- Audits for naming, portability, duplicates and oversized files, with waivers and Markdown or CSV export. Project health shows on the home page.

### Git and GitHub
- Branches, tags and commits for each repo found in your folders, including a folder whose top level is a repo, and which commits touched which assets. `GG-123` and `GGT-123`-style references link commits to versions and tasks.
- **GitHub, read-only:**
  - sign in with your own GitHub App (device flow); your token stays in the desktop app and is encrypted by Windows;
  - *Check now* checks linked repositories for new commits and reports what it found; *Sync now* refreshes linked issues;
  - link tasks to GitHub issues, with issue text shown safely.
- GameGrid never writes to GitHub in this release.

### Built to be trusted
- The app's server listens only on your machine, and refuses changes requested by web pages or by other hosts.
- Game file formats are read by GameGrid's own code, with hard limits and time limits; images, photo metadata, git history and Markdown use well-known open-source libraries. Readers are tested against deliberately broken files.
- Saving is protected against silent data loss:
  - a failed database commit is reported, never treated as saved;
  - a busy database no longer loses later saves;
  - two settings saved at once both survive;
  - quitting finishes pending saves first.
- Database writes run on a background thread, so even the first naming pass over 50,000 files keeps the app responsive.
- GameGrid's own code is MIT licensed. Some bundled libraries use other open-source licences (including LGPL and MPL parts of the image library). Their notices ship with the app and are shown in **Settings → Credits**, and the matching source code is attached to each major release on GitHub.
- In the installed app, Ctrl+W, reload and the developer tools are switched off.

### Known limits
- Windows only; macOS and Linux are planned.
- For a git repo with more than 2,000 branches or 2,000 tags, GameGrid reads the first 2,000 of each and marks the repo "Too many refs".
- Two-way GitHub sync (editing issues, comments, assignees and organisation-owned Projects) is planned for 1.1.
- The fly camera's keyboard and mouse behaviour has automated tests but hasn't yet been checked by hand on every keyboard layout.
