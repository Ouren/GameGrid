<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/gamegrid-wordmark-dark.svg">
  <img alt="GameGrid" src="assets/brand/gamegrid-wordmark-light.svg" width="480">
</picture>
</p>

# GameGrid

**A local-first production tracker made for game devs — on your own machine.**

Point it at your project folders and immediately see every model, texture, scene, audio clip, review decision, and linked task in one place. No cloud servers, no per-seat subscriptions, no pipeline setup, and **zero writes into your project folders**.

Free and open source (MIT) for Windows. No GameGrid account required — GitHub issue & milestone sync is completely optional.

**[Download for Windows](../../releases/latest)** · **[Themes](#desktop-themes)** · **[Get started](#get-started)** · **[Changelog](CHANGELOG.md)**

<p align="center"><img src="assets/readme/gamegrid-3d-preview.png" alt="GameGrid showing a 3D model of six material test spheres in its viewer, with the library sidebar on the left and the file&#39;s tags, tasks and details on the right" width="880"><br><em>Inspect 3D models, materials, budgets, tags, and tasks side by side — without opening Blender or your engine.</em></p>

---

## Stop hunting through chat threads and stale spreadsheets

Most game teams outgrow sticky notes and spreadsheets long before they want to pay for and maintain a film-style tracker. GameGrid sits quietly alongside your folders, keeps your project files untouched, and answers `"is the hero rig approved?"`, `"which export went stale?"`, and `"what's blocking Friday's build?"` in seconds.

| What you get | Built for real game pipelines |
|---|---|
| **Zero-touch folder indexing** | Point it at any folder or git repo. File moves keep their history and notes; offline drives stay marked offline instead of disappearing. Tested up to 50,000 files. |
| **Native 3D, engine & Quake previews** | Orbit glTF/GLB, FBX, OBJ, DAE, STL, and PLY with stats & wireframes. Inspect **Unity** `.meta`/YAML, **Godot** 3D `.tscn`/`.tres`/`.gdshader`/`SpriteFrames`, **GameMaker** rooms/tilesets, **Unreal 5.0–5.7** assets & `.umap` actor counts, **Quake** `.map`/`.wad`, sprites, HDR/EXR, video, and audio. |
| **Material ball & technical hygiene** | Offline CC0 HDRI studio lighting, automatic sibling PBR set pairing with 1-click asset creation, RGB/Alpha channel isolation, `Tile 2x2` seam checks, diff heatmaps, naming rules, and texture/audio/mesh budget audits. |
| **Versions, stale exports & Ship Gate** | Track asset versions, mark published build outputs, catch exports older than `.blend`/`.psd`/`.kra` sources, run review queues with draw-overs & camera pins, and export Markdown/JSON Build Ship Gate reports. |
| **Tasks & two-way GitHub sync** | Local boards, milestones, saved views, and custom fields — plus optional two-way sync with GitHub issues, comments, labels, and milestones ([GitHub setup](docs/integrations/github-sign-in.md)). Nothing leaves your PC until you confirm in GameGrid's own dialog. |
| **Private & predictable by design** | Localhost-only server, OS-encrypted tokens, strict bounds on untrusted file readers, zero parsing of `.gd`/`.cs`/`.cpp`/`.gml` scripts, and bundled LGPL/MPL/MIT notices in **Settings > Credits**. |

---

## Desktop themes

Work in **Classic** (default 2000s beveled workstation), **Tournament** (Unreal Tournament ’99 inspired brushed metallic chrome in **Gold (Olive)** and **Ice (Blue)**), or **Modern**, each tuned for Light and Dark modes and carried all the way through to the startup splash screen.

| Tournament — Gold (Olive, Light) | Tournament — Ice (Blue, Light) |
|---|---|
| <img src="assets/readme/gamegrid-tournament-gold-light.png" alt="GameGrid Settings in Tournament Gold (Olive) Light theme" width="440"> | <img src="assets/readme/gamegrid-tournament-ice-light.png" alt="GameGrid Settings in Tournament Ice (Blue) Light theme" width="440"> |
| **Tournament — Gold (Olive, Dark)** | **Tournament — Ice (Blue, Dark)** |
| <img src="assets/readme/gamegrid-tournament-gold-dark.png" alt="GameGrid Settings in Tournament Gold (Olive) Dark theme" width="440"> | <img src="assets/readme/gamegrid-tournament-ice-dark.png" alt="GameGrid Settings in Tournament Ice (Blue) Dark theme" width="440"> |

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

---

## Releases

Full details are in [CHANGELOG.md](CHANGELOG.md).

| Release | Date | Highlights |
|---|---|---|
| **v1.4.2** | 2026-12-15 | UT99 **Tournament** metallic gradients with selectable **Gold (Olive)** and **Ice (Blue)** color sets (Light & Dark), persistent boot splash theming, beveled Classic/Tournament scrollbars in GitHub confirmation dialogs, 1440×900 sidebar spacing fix, and WCAG 2.2 AA readability E2E checks across all 8 style combinations. |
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

**Coming next:** Organization-owned GitHub Projects and additional issue trackers, a read-only connection for AI assistants, and macOS/Linux builds.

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
