<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/gamegrid-wordmark-dark.svg">
  <img alt="GameGrid" src="assets/brand/gamegrid-wordmark-light.svg" width="480">
</picture>

# GameGrid

### Production tracking built for game development, on your own machine.

Point GameGrid at your project folders and see what every asset is, which version is current, what's been approved and what changed. No server, no subscription, no admin, no pipeline team.

Free and open source (GameGrid's own code is MIT). Windows desktop app. No GameGrid account and no cloud service; signing in to GitHub is optional. It never writes into your project folders.

**[Download the latest release](../../releases/latest)**: a Windows installer or portable `.zip`, unsigned (see [Get started](#get-started)).

<p align="center"><img src="assets/readme/gamegrid-3d-preview.png" alt="GameGrid showing a 3D model of six material test spheres in its viewer, with the library sidebar on the left and the file&#39;s tags, tasks and details on the right" width="900"></p>

---

## Why

Film and VFX have mature production trackers. Game teams mostly have spreadsheets that went stale three sprints ago, review feedback buried in chat, and folders full of `hero_final_v3_REAL.fbx`. The big trackers assume hosted servers, seat licences and someone to wire them into a pipeline. GameGrid gives game teams the core of a production tracker without that overhead.

It is made for **solo and indie developers**, **small and mid-size studios**, and the **producers and leads** who need answers ("what's blocked?", "what changed this week?", "is the hero rig approved?") without opening Maya, Blender or the engine. One person uses it per computer; a team shares work through GitHub issues.

---

## What it does

### Works with the folders you already have
- Add a folder (a local project or a git checkout) and GameGrid indexes it and keeps watching. No import, no check-in.
- A renamed or moved file keeps its history, tags and notes when GameGrid can match it without doubt. A folder that goes offline is marked offline, not deleted.
- Thumbnails, previews and the database live in GameGrid's own app data.

### Reads game formats
| Format | What you get |
|---|---|
| glTF/GLB, FBX, OBJ, COLLADA (DAE), STL, PLY | Triangle counts, bounds, materials and textures; skeletons, blend shapes and animations where the format has them |
| PNG, JPEG, WebP, GIF, TGA, BMP, DDS, PCX, TIFF | Size, format, alpha, thumbnails; mips, cube maps and compression for DDS |
| Godot `.tscn` / `.tres` / `.gdshader`, GameMaker `.yy` / `.yyp` | Scene, room, material, shader or project structure, and what refers to what |
| Unreal `.uasset` / `.umap` / `.uproject` / `.uplugin` | UE 5.0–5.7 package summaries, embedded thumbnails, `/Game/...` and plugin links, and `.umap` actor counts |
| Video (MP4, M4V, WebM, MOV), audio (WAV, Ogg, Opus, MP3, FLAC, M4A, AIFF) | Length, size, frame rate or sample rate, channels, loop and cue points |
| Quake `.map` and `.wad` | 3D map preview with your textures, entity list, texture sheets, FuncGodot links ([docs/engines/](docs/engines/)) |

Facts become searchable tags (`animated`, `skinned`, `high-poly`, `looping` and more), so "which high-poly files aren't approved yet?" is two filters.

### See it without opening it
- **3D viewer** with orbit, pan, zoom, wireframe, auto-framing and five lighting presets.
- **Sprite, video and audio players**, with frame stepping, loop and waveforms. Audio never starts by itself.
- **Side-by-side compare** of two files or two versions, with synced views and a split slider for images.

Engine previews cover Godot 3D scenes, `.tres` materials, `.gdshader` shaders and `SpriteFrames`; GameMaker rooms, sprites, tilesets, fonts, paths and curves; and Unreal embedded thumbnails.

### Know what's current and what's approved
- **Assets and versions:** group files into a character, level or prop and track its versions.
- **Published outputs:** mark the export a build should use; GameGrid flags it if it changes afterwards.
- **Stale exports:** an export older than its likely source (`.blend`, `.psd`, `.kra` and more) is flagged.
- **Review status** (pending, needs changes, approved) with a history, and a Markdown review summary to paste into chat.
- **Tasks and notes:** threaded notes, assignees, priority, due dates, labels, milestones, a list or board, custom fields, saved task views. A version marked *needs changes* offers to create a task.

### Find and tidy
- Folder tree, grid and table views, resizable columns, search, stacked filters (all / any / not) and group-by. Filtering is tested on libraries of 50,000 files.
- Saved views, colour-coded highlights ("high-poly and not approved") and a change history of what was added, changed or moved.
- **Naming rules** as patterns like `T_{asset:pascal}_{map:D|N}`, shareable with your team in `.gamegrid/naming.json`.
- **Audits** for naming, portability (case clashes, reserved names, long paths), duplicates and oversized files; waive a finding with a reason, export as Markdown or CSV.

### Git and GitHub
- See the branches, tags and commits of local repositories and which commits touched which assets. `GG-123` in a commit message links it to a version, `GGT-12` to a task.
- **GitHub issues, comments and milestones, both ways, optional.** Sign in through your own GitHub App ([docs/integrations/github-sign-in.md](docs/integrations/github-sign-in.md)). A linked task is one task and one issue: edit it offline, opt individual task notes in as GitHub comments, and **Send to GitHub** after you confirm in GameGrid's own window. Changes, comments and read-only issue history on GitHub come in by themselves; where both sides changed a field or comment, you choose. Issue Fields, milestones (read and write), pull request status/checks, versions and review state are carried across. Nothing goes to GitHub until you send it.
- The sign-in token is encrypted with your operating system's secure storage and never leaves the app's main process.

### Fits how teams sit
Named profiles for shared workstations, resizable and collapsible panels, background indexing that pauses thumbnails while you work, and a log in Settings with known token formats and your home path removed.

### Desktop themes & boot splash
Switch between **Classic** (default 2000s beveled workstation look), **Tournament** (Unreal Tournament ’99 inspired metallic chrome in **Gold (Olive)** and **Ice (Blue)**), and **Modern**, each with Light and Dark modes. Your selection persists to the boot splash screen.

| Tournament — Gold (Olive, Light) | Tournament — Ice (Blue, Light) |
|---|---|
| <img src="assets/readme/gamegrid-tournament-gold-light.png" alt="GameGrid Settings in Tournament Gold (Olive) Light theme" width="440"> | <img src="assets/readme/gamegrid-tournament-ice-light.png" alt="GameGrid Settings in Tournament Ice (Blue) Light theme" width="440"> |
| **Tournament — Gold (Olive, Dark)** | **Tournament — Ice (Blue, Dark)** |
| <img src="assets/readme/gamegrid-tournament-gold-dark.png" alt="GameGrid Settings in Tournament Gold (Olive) Dark theme" width="440"> | <img src="assets/readme/gamegrid-tournament-ice-dark.png" alt="GameGrid Settings in Tournament Ice (Blue) Dark theme" width="440"> |

<p align="center"><img src="assets/readme/gamegrid-splash-classic.png" alt="GameGrid Classic startup splash screen with blueprint grid banner and progress bar" width="420"></p>

---

## Built to be trusted

- **Local only.** The server listens only on your machine and refuses other host names and other web origins.
- **Your code stays code.** Scripts and language shader source (`.gd`, `.gml`, `.cs`, `.cpp`, `.glsl`, `.hlsl`, `.usf`, …) are fingerprinted to track changes, never parsed or previewed. Godot 4 `.gdshader` and `.gdshaderinc` visual shader assets are read only by GameGrid's own bounded, clean-room reader.
- **Untrusted files are handled with limits.** GameGrid's own 3D, engine and Quake readers have hard limits and are tested on hundreds of broken files; images, Git history, Markdown and video use established open-source libraries. "Open in default app" works only for a fixed list of asset and document types.
- **Clear licensing.** GameGrid's code is MIT. It ships third-party software under its own licences, including **LGPL** libraries (libvips and others) and one under the **MPL** (cairo). No vendor SDKs are bundled. The notices ship with the app, in **Settings > Credits**, with pinned upstream source URLs, commits and SHA-256 checksums for those LGPL and MPL libraries. Automated licence checks run when the app is packaged by the test gate or CI.

---

## Releases

Each release is a version tag with a Windows installer and portable zip on the Releases page. [CHANGELOG.md](CHANGELOG.md) lists every change.

| Release | Date | Highlights |
|---|---|---|
| **v1.4.2** | 2026-12-15 | Refined Unreal Tournament ’99 **Tournament** theme with smooth metallic gradients and selectable **Gold (Olive)** and **Ice (Blue)** color sets across Settings, Setup Wizard, Command Palette, status bar, boot splash persistence, and beveled scrollbars in GitHub confirmation dialogs, plus 1440×900 sidebar spacing and WCAG 2.2 AA readability E2E checks across all 8 theme combinations. |
| **v1.4.1** | 2026-12-15 | Initial `Tournament` Classic variant, Classic theme coverage across Asset Viewer tabs, warning badge beside task sync notices, Godot 3D/WebGL texture & `ShaderMaterial` fixes, `.svg` PNG previews, and faster Overview SSR + V8 compile cache startup. |
| **v1.4.0** | 2026-12-14 | First-class Unity `.meta`/YAML support, Classic 2000s workstation default theme & boot splash, bundled offline CC0 HDRI environment presets + 3D Material Ball PBR inspection, My Tools DCC launcher, Build Ship Gate & Spec Progression tables, audio/texture/mesh hygiene audits, and bulk File Browser actions. |
| **v1.3.1** | 2026-12-07 | Live shell/project sync across Settings & Command Palette, `.gdignore`/dotfile filtering and `.gdshader` transitive `#include` transpiler improvements, and GitHub commit poller repo-switch safety. |
| **v1.3.0** | 2026-12-07 | >=60% faster cold & warm startup (`bench:startup`), Actionable Overview & `Ctrl+K` Command Palette, Review Queues (`/review`) with `perfect-freehand` SVG draw-over / 3D camera pose bookmarks / timecode pins, Game Budgets & Level Readiness (`/readiness`) with UE `AssetRegistry.bin` specs, Pipeline Steps & `/assets?view=matrix` & Milestone Timelines, Godot CSG/WorldEnvironment/outliner/scene posters/`SpriteFrames` thumbnails, GameMaker `parentRoom`/Room Compare/animated tilesets/`GmSequenceViewer`/live room posters, Project Delete guard recreating `"My project"`, security hardening, idempotent `v1.3` SQLite baseline migration (seamless 1.0–1.2 upgrades), and portable Windows `.zip` release artifact. |
| **v1.2.0** | 2026-12-05 | GitHub two-way issue comments, read-only issue history, milestone writes, PR status/checks, repo labels, offline resend queue and online-first tasks. Godot 3D `.tscn` scenes, `.tres` materials, `.gdshader` previews and `SpriteFrames`. GameMaker rooms, posters, tilesets, fonts, paths, curves and sprite-set grouping. Unreal 5.0–5.7 thumbnails, links and `.umap` actors. TGA/BMP/DDS/PCX/TIFF and COLLADA `.dae`. Safe folder removal, inline version preview/`v(n-1)` compare, `+ New version`, new audits and startup splash. |
| **v1.1.4** | 2026-12-04 | People and cached avatars in the Assignees column when a tracker is connected, a search box on Tasks and My tasks, and a fix for tasks whose status already matches GitHub. |
| **v1.1.3** | 2026-12-04 | GitHub issues both ways: one task, one issue, with Issue Fields, built-in status, milestones and versions. Audio preview and compare. Godot scene cards and Uses / Used by links. GameMaker links. Engine-generated files hidden by default. Deleting assets and versions. Resizable columns and an icon for each kind of file. |
| **v1.0.0** | 2026-11-30 | The first release: indexing without writing into your folders, format readers, 3D / sprite / video viewers, versions, publishing and review, tasks and notes, filters and saved views, naming rules and audits, git history, GitHub read-only. |

**Coming next:** GitHub Projects (organisation-owned only) and additional issue trackers; a secure read-only connection for AI assistants; macOS and Linux builds.

---

## Get started

**Installer or portable zip.** Download `GameGrid-Setup-<version>.exe` (installs for the current user, without administrator rights) or `GameGrid-<version>-win.zip` (extract into its own folder and run `GameGrid.exe` directly) from the latest release. Both are **unsigned**, so Windows SmartScreen warns ("Windows protected your PC"): choose **More info**, then **Run anyway**. See [docs/installer.md](docs/installer.md).

**From source.** Windows 10 or 11 and Node.js 24 with npm. macOS and Linux are not supported yet.

```sh
npm ci
cp .env.example .env       # local-only settings; change PAYLOAD_SECRET
npm run package:dir        # builds the desktop app into release/<timestamp>/
```

Run `release/<timestamp>/win-unpacked/GameGrid.exe`, click **Add folder**, and point it at your project. `npm run package:installer` builds `release/installer/GameGrid-Setup-<version>.exe` and `GameGrid-<version>-win.zip`. `npm run dev` serves the web UI at http://localhost:3000, without desktop-only features such as the folder picker.

---

## For contributors

<details>
<summary><b>Checks, CI, architecture and docs</b></summary>

### Checks

| Command | What it checks |
|---|---|
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm run ci:local` | **The local gate:** the always-on checks and the tests affected by what changed since a commit that passed here. It says what it skipped. `-- --dry-run` lists the plan |
| `npm run ci:local:full` | Every check and every test. Run it before a release |
| `npm run ci:local:report` | The local gate, then a green *local gate (windows)* status on the pushed commit on GitHub, with only what ran and the test counts |
| `npm test` | The Vitest unit and integration tests |
| `npm run test:e2e` | Playwright against the packaged desktop app |
| `npm run check:secrets` | No committed tokens or secrets. The gate runs it first |
| `npm run smoke:packaged` / `npm run smoke:installer` | The packaged app starts and serves its UI; the installer installs a separate test app, checks it and uninstalls it |
| `npm run check:no-code-parsing` | Nothing parses code files |
| `npm run check:fs-boundary` | Within `src/`, only `src/storage` imports the file system modules |
| `npm run check:licenses` / `check:asset-licenses` | Dependency licences, the notices file and artwork credits |

On a machine with two monitors, the e2e windows open on the second one without taking focus; `GG_E2E_DISPLAY=primary` keeps them on the main monitor. Optional tests run against real projects or sample files when you set `GG_REAL_GODOT`, `GG_REAL_GAMEMAKER`, `GG_REAL_UNREAL`, `GG_REAL_QUAKE` or `GG_SAMPLES_DIR`; they leave those folders untouched.

**CI** (GitHub Actions): pushes to `main` or a `v1/*` branch, and pull requests to them, run the checks and the tests affected by the changes. A docs-only push runs only the cheap checks. When the app changed, CI also builds it and runs a short set of key app tests. A release tag (such as `v1.1.3`) runs the full suite, which must pass before the installer is built; a manual run with `full_e2e` turned on only reports. See [docs/ci.md](docs/ci.md).

### Architecture

Electron runs a Next.js + Payload CMS server in a utility process, bound to `127.0.0.1` on a random port. Data is stored in SQLite (libSQL), with Three.js and PixiJS for previews and Mantine for the UI. The server's access to your files goes through `src/storage`; the Electron shell handles its own app data. Indexing and analysis live in `src/indexer` and `src/analysis`, and background jobs and live updates in `src/runtime`.

### Docs

[docs/context.md](docs/context.md) (scope), [docs/ci.md](docs/ci.md) (gate and CI), [docs/contracts/](docs/contracts/) (feature contracts), [docs/engines/](docs/engines/) (format and engine notes), [docs/agents/](docs/agents/README.md) (AI agent plan).

</details>

---

**GameGrid's code is MIT licensed.** See [LICENSE](LICENSE). Third-party notices and artwork credits are in the app under Settings > Credits.

The logo files in [assets/brand/](assets/brand/LICENSE) are excluded from the MIT grant: the GameGrid name and logo are trademarks of the GameGrid owner, all rights reserved, not covered by the MIT license. Forks must replace them.
