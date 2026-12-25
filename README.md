<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/gamegrid-wordmark-dark.svg">
  <img alt="GameGrid" src="assets/brand/gamegrid-wordmark-light.svg" width="480">
</picture>
</p>

# GameGrid

**A local-first production tracker made for game devs — on your own machine.**

Point it at your project folders and immediately see every model, texture, scene, audio clip, review decision, and linked task in one place. No cloud servers, no per-seat subscriptions, no pipeline setup, and **zero writes into your project folders**.

Free and open source (MIT) for Windows (build from source on macOS and Linux). No GameGrid account required — GitHub and issue-tracker sync is completely optional.

**[Download for Windows](../../releases/latest)** · **[Engine support](#native-engine--asset-file-support)** · **[Themes](#desktop-themes)** · **[Get started](#get-started)** · **[Changelog](CHANGELOG.md)**

<p align="center"><img src="assets/readme/gamegrid-3d-preview.png" alt="GameGrid showing a 3D model of six material test spheres in its viewer, with the library sidebar on the left and the file&#39;s tags, tasks and details on the right" width="880"><br><em>Inspect 3D models, materials, budgets, tags, and tasks side by side — without opening Blender or your engine.</em></p>

---

## What GameGrid does

GameGrid sits alongside your project folders, leaves your project files untouched, and tracks review status, stale exports, and tasks blocking a build.

| Area | Details |
|---|---|
| **Zero-touch folder indexing** | Point it at any folder or git repo. File moves keep their history and notes; offline drives stay marked offline instead of disappearing. Tested up to 50,000 files. |
| **Native 3D, engine & Quake previews** | Orbit glTF/GLB (`EXT_meshopt_compression`, `KHR_draco_mesh_compression`, `KHR_texture_basisu`), FBX, OBJ/MTL, DAE, STL, PLY, MagicaVoxel `.vox`, Blockbench `.bbmodel`, and OpenUSD (`.usd`/`.usda`/`.usdc`/`.usdz`) with stats, wireframes, and 3D lookdev modes. Inspect **Unity** `.meta`/YAML + 3D scenes & materials, **Godot** 3D `.tscn`/`.escn`/`.tres`/`.gdshader`/`SpriteFrames` + **2D/UI/TileMap**, **Blender** `.blend`, **Alembic** `.abc`, **Tiled** (`.tmx`/`.tmj`/`.tsj`), **LDtk** (`.ldtk`/`.ldtkl`), **Spine** (`.json`/`.skel`), **Localization** (`.po`/`.pot`/`.locres`), **Wwise/FMOD**, **GameMaker**, **Unreal 5.0–5.7** assets & `.umap` actor counts, **Quake** `.map`/`.wad`, sprites, HDR/EXR, KTX2, BC6H/BC7 DDS, composited **PSD/PSB**, animated **Aseprite** (`.ase`/`.aseprite`), video, compressed audio waveforms, and bounded read-only text/config/script previews (`Ctrl+F` search, syntax themes, line numbers). |
| **Material ball & technical hygiene** | Offline CC0 HDRI studio lighting, lookdev modes (albedo, roughness, metalness, AO, texel density), advanced PBR lobes (transmission, sheen, anisotropy, detail maps, GL/DX normal flip), 3D Material Ball previews for `.mtl`/OpenUSD/`.blend`, automatic sibling PBR set pairing, RGB/Alpha isolation, `Tile 2x2` seam checks, diff heatmaps, naming rules, and texture/audio/mesh budget audits. |
| **Versions, Review Packs & Team Ledger** | Track asset versions with Smart Auto-Asset grouping, opt-in Local **Publish Vault** snapshots, binary **VCS lock** visibility (Git LFS, Perforce, Unity VCS), historical project telemetry, draw-overs & camera pins, offline **HTML5 Review Packs**, **Team Production Ledgers** on an isolated Git branch, and Markdown/JSON **Build Ship Gate** reports. |
| **Interactive graph, Demo & AI / CLI** | Explore upstream impact and downstream dependencies in the full-screen **`/graph`** view, try GameGrid in one click with **`Starforge Arena (Demo)`**, run headless CI checks via **`gamegrid-cli`**, or connect AI assistants through the opt-in **`/agent/v1/*`** API and stdio **MCP server** (`gamegrid-mcp`, read-only by default with opt-in audited writes, dry-run, and Settings undo). |
| **Tasks & issue-tracker sync** | Local boards, milestones, saved views, and custom fields — plus optional two-way GitHub sync (built into the **New Project Wizard** with opt-in auto-import and a live sync bar; [GitHub setup](docs/integrations/github-sign-in.md)). Additional issue-tracker adapters for **GitLab**, **Gitea/Forgejo (Codeberg)**, **Linear**, and **Jira** are included (**untested against live servers**). Nothing leaves your PC until you confirm in GameGrid's own dialog. |
| **Local & read-only** | Localhost-only server, OS-encrypted tokens, strict bounds on untrusted file readers, zero parsing of `.gd`/`.cs`/`.cpp`/`.gml` scripts, and bundled LGPL/MPL/MIT notices in **Settings > Credits**. |

---

## Native engine & asset file support

GameGrid reads native project and asset formats directly — no engine installation or vendor SDKs required.

| Engine / Format | Native files covered | What GameGrid reads & previews |
|---|---|---|
| **Unity** | `ProjectVersion.txt`, `Packages/manifest.json`, `.meta`, `.unity`, `.prefab`, `.mat`, `.asset`, `.anim`, `.controller`, `.overridecontroller`, `.playable`, `.spriteatlas`, `.rendertexture`, `.physicmaterial` | Editor version & URP/HDRP/Built-in pipeline detection, `.meta` GUID indexing & importer settings, interactive Three.js `.mat` Material Ball & `.unity`/`.prefab` 3D scene previews, text-format YAML dependency graphs (`Uses` / `Used by`), scene readiness, and one-click `Assets/…` path copy (non-YAML `.mat` files outside Unity stay untouched). |
| **Blender, OpenUSD & Audio Middleware** | `.blend`; `.usd`, `.usda`, `.usdc`, `.usdz`; Wwise (`.wproj`, `.wwu`, `.bnk`); FMOD (`.fspro`, `.bank`) | Blender header/scene/mesh/material/collection/packed-image specs, embedded `.blend` thumbnails, library links & interactive **3D Material Ball previews**; USD stage metadata, prim counts, variants, sublayers/payloads/references, `.usdz` archives, **3D mesh previews** (with bounded ZIP-bomb guard) & **3D Material Ball previews**; Wwise events/SoundBanks & FMOD FSB5 sample tables. |
| **Godot 4** | `project.godot`, `.tscn`, `.escn`, `.tres`, `.material`, `.gdshader`, `.gdshaderinc`, `.import` | Interactive 3D scene & CSG/`WorldEnvironment` composition, **2D/UI/TileMap** canvas viewer (`TileMapLayer`), `MultiMeshInstance3D` GPU instancing, `GridMap`, `Sprite3D`/`Label3D`/`Decal`/`CollisionShape3D` overlays, Godot 3 aliases, inherited-scene child material overrides, PBR `ShaderMaterial` + transitive `#include` live previews, `SpriteFrames` playback & thumbnails, `Sky` HDR/EXR panoramas, `res://` reference graphs, and `.gdignore`/dotfile hiding. |
| **Unreal Engine 5 (5.0–5.7)** | `.uproject`, `.uplugin`, `.uasset`, `.umap` | Package summaries, embedded WebP thumbnails, `/Game/…` & plugin dependency links, `.umap` actor counts & World Partition OFPA hiding, and deep StaticMesh/Texture2D `AssetRegistryData` inspection (triangles, materials, LODs, and **GPU VRAM estimation**). |
| **GameMaker** | `.yyp`, `.yy` | IDE folder tree layout, composited room previews & `parentRoom` compare, sprites, animated tilesets, sequences, fonts, paths, curves, and loose-image sprite-set grouping. |
| **Quake & TrenchBroom** | `.map`, `.wad`, `palette.lmp` | Textured 3D `.map` fly/orbit preview with Valve 220 UVs, entity inspector & picking, WAD texture sheets, and FuncGodot map/scene links ([engine notes](docs/engines/)). |
| **3D, 2D, audio, video & fonts** | glTF/GLB (`EXT_meshopt_compression`, `KHR_draco_mesh_compression`, `KHR_texture_basisu`), FBX, OBJ/MTL, DAE, STL, PLY, MagicaVoxel (`.vox`), Blockbench (`.bbmodel`), Alembic (`.abc`); PNG, JPEG, WebP, GIF, SVG, TGA, BMP, DDS (BC1–BC7 & BC6H), PCX, TIFF, HDR/EXR, KTX2, PSD/PSB, Aseprite (`.ase`/`.aseprite`); Tiled (`.tmx`/`.tmj`/`.tsj`), LDtk (`.ldtk`/`.ldtkl`), Spine (`.json`/`.skel`); WAV/RF64/BWF, Ogg/Opus, MP3, FLAC, M4A, AIFF; MP4/M4V/WebM/MOV; TTF/OTF/WOFF/WOFF2; `.po`/`.pot`/`.locres` | 3D stats/rigs/animations/wireframe, lookdev modes, Material Ball (including `.mtl`/OpenUSD/`.blend`), channel isolation & `Tile 2x2`, DDS mips/cubemaps & BC6H/BC7 decoding, interactive KTX2 preview (mip/cubemap selectors), tone-mapped HDR/EXR, composited PSD/PSB previews & thumbnails, animated Aseprite playback with layer toggles & tags, interactive Tiled/LDtk map canvases & Spine 2D bone rig viewer, header metadata for Alembic/Localization, client-side Web Audio waveforms & peak/clipping meter, loop & cue points, and font specimens. |
| **Structured text, configs & scripts** | JSON, YAML, XML, TOML, INI/CFG, CSV/TSV, Markdown, CSS/USS, SQL; read-only viewer for GDScript, C#, Lua, GML, Python, JS/TS, C/C++, Shaders | Bounded `256 KiB` sandboxed text viewer with syntax highlighting, selectable themes, line-number toggle, word wrap, and inline `Ctrl+F` search. |

Code and script source files (`.cs`, `.gd`, `.cpp`, `.gml`, `.glsl`, `.hlsl`, `.usf`) are never parsed by analyzers, served raw, stored in Publish Vault, or exposed to agents — they are view-only inside the bounded text viewer.

---

## Desktop themes

Work in **Classic** (default 2000s beveled workstation), **Tournament** (Unreal Tournament ’99 inspired brushed metallic chrome in **Gold (Olive)** and **Ice (Blue)**), or **Modern**, each tuned for Light and Dark modes and carried all the way through to the startup splash screen.

| Classic (Light — Default) | Modern (Dark) |
|---|---|
| <img src="assets/readme/gamegrid-skin-classic.png" alt="GameGrid Settings in Classic Light theme" width="440"> | <img src="assets/readme/gamegrid-skin-modern.png" alt="GameGrid Settings in Modern Dark theme" width="440"> |
| **Tournament — Gold (Olive)** | **Tournament — Ice (Blue)** |
| <img src="assets/readme/gamegrid-skin-tournament-gold.png" alt="GameGrid Settings in Tournament Gold (Olive) Light theme" width="440"> | <img src="assets/readme/gamegrid-skin-tournament-ice.png" alt="GameGrid Settings in Tournament Ice (Blue) Light theme" width="440"> |

<p align="center"><img src="assets/readme/gamegrid-splash-classic.png" alt="GameGrid Classic startup splash screen with blueprint grid banner and progress bar" width="400"></p>

---

## Get started

1. Grab **`GameGrid-Setup-<version>.exe`** (per-user installer, no admin needed) or the portable **`GameGrid-<version>-win.zip`** from the **[Releases page](../../releases/latest)**.
2. Both are **unsigned**, so Windows SmartScreen warns ("Windows protected your PC"): click **More info** then **Run anyway** ([installer notes](docs/installer.md)).
3. Click **Add folder**, point GameGrid at your project, and explore.

<details>
<summary><b>Build from source (Windows 10/11 + Node.js 24)</b></summary>

```sh
npm ci
cp .env.example .env       # local-only settings; change PAYLOAD_SECRET
npm run package:dir        # builds into release/<timestamp>/win-unpacked/GameGrid.exe
```

`npm run package:installer` builds the NSIS installer and portable `.zip`; `npm run dev` runs the web UI at `http://localhost:3000`.

</details>

### Building on macOS and Linux

Prebuilt GitHub Release binaries are for **Windows** only. On macOS and Linux, build GameGrid from source on that machine:

```sh
git clone https://github.com/Ouren/GameGrid.git
cd GameGrid
npm ci
cp .env.example .env       # local-only settings; change PAYLOAD_SECRET

# macOS (.dmg + .zip, defaults to host arch)
npm run package:installer:mac

# Linux (.AppImage + .tar.gz, x64)
npm run package:installer:linux

# Or build an unpacked directory only
npm run package:dir
```

`npm run cli` runs `gamegrid-cli` (`dist-cli/gamegrid-cli.cjs`), and `npm run mcp` runs the stdio MCP server (`dist-cli/gamegrid-mcp.cjs`, read-only by default; opt-in audited writes in Settings). See [docs/agents/api.md](docs/agents/api.md) for `/agent/v1/*`, MCP tools, and CLI flags.

---

## Releases

Full details are in [CHANGELOG.md](CHANGELOG.md).

| Release | Date | Highlights |
|---|---|---|
| **v1.5.5** | 2026-12-25 | Added glTF Draco/BasisU, interactive KTX2, BC6H/BC7 DDS, MagicaVoxel (`.vox`), Blockbench (`.bbmodel`), OpenUSD 3D, composited PSD/PSB, animated Aseprite, Tiled (`.tmx`/`.tmj`/`.tsj`), LDtk (`.ldtk`/`.ldtkl`), and Spine (`.json`/`.skel`) previews and analyzers, plus decoder/security hardening and shared 2D canvas viewport controls. |
| **v1.5.4** | 2026-12-22 | Lighter startup (lazy-loaded collection write hooks, isolated text-viewer stylesheet, and deferred Overview binary-lock checks when folders exist) plus a cleaner, plain-language README. |
| **v1.5.3** | 2026-12-21 | Hide generated Godot `{GUID}.tres` middleware files by default; faster large-folder browsing, task lists, and matrix/readiness pagination; reliable background thumbnail generation and lower-overhead issue-tracker sync; plus rendering and preference-saving fixes. |
| **v1.5.1** | 2026-12-21 | Binary **VCS lock** visibility (Git LFS, Perforce, Unity VCS) & Smart Auto-Asset grouping; opt-in Local **Publish Vault**; **Alembic** (`.abc`), **Localization** (`.po`/`.pot`/`.locres`) & deep UE5 specs; multi-tracker adapters (GitLab, Gitea/Codeberg, Linear, Jira — **untested against live servers**) & opt-in **MCP Phase 2** audited writes; **3D Material Ball**/lookdev/advanced PBR lobes; compressed audio waveforms; bounded script & metadata text preview with search/themes/line numbers; plus performance and architecture hardening. |
| **v1.5.0** | 2026-12-20 | Read-only loopback **`/agent/v1/*`** API & stdio **MCP server** (`gamegrid-mcp`); headless/live **`gamegrid-cli`**; dedicated interactive **`/graph`** explorer; one-click **`Starforge Arena (Demo)`** project; and local macOS/Linux self-build scripts (official GitHub Releases remain Windows-only). |
| **v1.4.3** | 2026-12-20 | Structured **XML/JSON/YAML/config** text preview + syntax settings; **New Project Wizard** GitHub sync, auto-import & `TasksSyncBar` with consolidated onboarding/Cancel rollback; expanded **Godot v10** (`.escn`, 2D/UI/TileMap viewer, GPU-instanced `MultiMesh`/`GridMap`, `Sprite3D`/`Label3D`/`Decal`/colliders/Godot 3 aliases); **Unity 3D posters** + queue-scoped atomic Review Packs + 19 stability fixes. |
| **v1.4.2** | 2026-12-16 | UT99 **Tournament** metallic gradients (**Gold (Olive)** & **Ice (Blue)**, Light & Dark), persistent boot splash theming, beveled scrollbars & themed Classic/Tournament sliders, Tournament Light contrast fixes; native **Blender**, **OpenUSD**, and **Wwise/FMOD** analyzers; interactive Three.js **Unity** `.mat` Material Ball & `.unity`/`.prefab` 3D scene previews; **Portable HTML5 Review Packs** + **Git-native Team Production Ledger**; and 12 stability fixes. |
| **v1.4.1** | 2026-12-15 | Initial `Tournament` Classic variant, Classic theme parity in Asset Viewer, task-sync warning badge, Godot 3D/WebGL & `ShaderMaterial` texture fixes, `.svg` PNG previews, and faster Overview SSR + V8 cache startup. |
| **v1.4.0** | 2026-12-14 | First-class Unity `.meta`/YAML support, Classic 2000s workstation default theme & boot splash, bundled CC0 HDRI studio lighting + 3D Material Ball PBR pairing, My Tools DCC launcher, Build Ship Gate & Spec Progression tables, hygiene audits, and bulk File Browser actions. |

<details>
<summary><b>Earlier releases (v1.0.0 – v1.3.1)</b></summary>

| Release | Date | Highlights |
|---|---|---|
| **v1.3.1** | 2026-12-07 | Live shell/project sync, `.gdignore`/dotfile filtering, `.gdshader` transitive `#include` fixes, and GitHub commit poller safety. |
| **v1.3.0** | 2026-12-07 | >=60% faster startup, Actionable Overview & `Ctrl+K` Command Palette, Review Queues (`/review`) with draw-overs & camera pins, Budgets & Level Readiness (`/readiness`), Godot & GameMaker preview upgrades, and portable `.zip` builds. |
| **v1.2.0** | 2026-12-05 | Two-way GitHub issue comments/milestones/PR checks, Godot 3D `.tscn`/`.tres`/`.gdshader`, GameMaker rooms/tilesets, Unreal 5.0–5.7 previews, TGA/BMP/DDS/PCX/TIFF/DAE support, and startup splash. |
| **v1.1.4** | 2026-12-04 | Assignee avatars, task search, and GitHub status sync polish. |
| **v1.1.3** | 2026-12-04 | Two-way GitHub issues, audio preview/compare, Godot/GameMaker asset links, and resizable columns. |
| **v1.0.0** | 2026-11-30 | First release: non-destructive indexing, 3D/sprite/video viewers, versions/review, tasks, naming rules, audits, and git history. |

</details>

**Coming next:** Windows code signing and auto-updating (requires a signing certificate), plus live-server validation of the additional issue-tracker adapters.

---

## For contributors

<details>
<summary><b>Checks, CI, architecture and docs</b></summary>

| Command | What it checks |
|---|---|
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm run ci:local` / `npm run ci:local:full` | Incremental affected-test gate (`ci:local:full` runs everything) |
| `npm test` / `npm run test:e2e` | Vitest unit/integration suite and packaged Electron Playwright E2E |
| `npm run check:secrets` | No committed tokens or secrets |
| `npm run smoke:packaged` / `npm run smoke:installer` | Packaged startup and Windows installer install/uninstall smoke tests |
| `npm run check:no-code-parsing` / `check:fs-boundary` | Code files stay unparsed; filesystem access stays inside `src/storage` |
| `npm run check:licenses` / `check:asset-licenses` | Dependency licences, third-party notices (LGPL/MPL), and artwork credits |

**Architecture:** Electron hosts a Next.js + Payload CMS server on `127.0.0.1` backed by SQLite (libSQL), Three.js/PixiJS previews, and Mantine UI; file access runs through `src/storage`, indexing/analysis through `src/indexer` and `src/analysis`, and background jobs through `src/runtime`.

**Docs:** [docs/context.md](docs/context.md) · [docs/ci.md](docs/ci.md) · [docs/contracts/](docs/contracts/) · [docs/engines/](docs/engines/) · [docs/agents/README.md](docs/agents/README.md)

</details>

---

**GameGrid's code is MIT licensed.** See [LICENSE](LICENSE). Third-party software notices (including LGPL and MPL libraries with source URLs and checksums) and artwork credits are in **Settings > Credits**.

The logo files in [assets/brand/](assets/brand/LICENSE) are excluded from the MIT grant: the GameGrid name and logo are trademarks of the GameGrid owner, all rights reserved, not covered by the MIT license. Forks must replace them.
