<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/gamegrid-wordmark-dark.svg">
  <img alt="GameGrid" src="assets/brand/gamegrid-wordmark-light.svg" width="480">
</picture>

# GameGrid

### Production tracking built for game development, on your own machine.

Point GameGrid at your project folders. In minutes you'll know what every asset is, which version is current, what's been approved, and what changed since yesterday. You get all of that without a server, a subscription, an admin or a pipeline team.

**Free and open source (MIT).** Desktop app for Windows. No cloud. No login. It never changes your files.

---

## The problem

Film and VFX have mature production trackers. Game teams mostly have:

- spreadsheets that fell out of date three sprints ago,
- review feedback buried in chat threads,
- folders full of `hero_final_v3_REAL.fbx`,
- and a build that shipped the wrong export because nobody knew which one was current.

The big trackers assume a studio-sized setup: hosted servers, seat licences, accounts, admins, and someone whose job is to wire it all into the pipeline. Indie teams can't justify that, and mid-size studios often don't want to.

**GameGrid gives game teams the core of a production tracker, with none of the overhead.**

---

## Why teams choose GameGrid

### It works with the folders you already have
No importing, no migration, no "check in to the tracker". Add a folder (a local project, a git checkout, a shared drive) and GameGrid indexes it and keeps watching. Rename a file and its history, tags and notes follow it. Unplug a drive and nothing is lost: records go offline and come back when the drive does.

### It never touches your project
GameGrid reads your folders and **never writes into them**. Thumbnails, previews and its database live in its own app data. Uninstall it, and your project is exactly as you left it. That makes it safe to try on a live production today.

### It speaks game formats
Most trackers see a file name. GameGrid understands what's inside:

| | What GameGrid tells you |
|---|---|
| **3D: glTF/GLB, FBX, OBJ, STL, PLY** | Triangle counts, bounds, materials and textures, skeletons and skins, blend shapes, animations, FBX unit scale and up axis |
| **Images and textures** | Size, format, alpha, thumbnails |
| **Godot** `.tscn` / `.tres` | Scene and resource structure, and what each one references |
| **GameMaker** `.yy` / `.yyp` | Project and resource structure: sprites, rooms, objects |
| **Unreal** `.uasset` / `.umap` | Package summary: engine version, imports, exports (UE5) |
| **Video: MP4, M4V, WebM, MOV** | Length, frame rate, size and whether it has sound, read from the file header |

It turns all this into searchable tags (`animated`, `skinned`, `high-poly`, `missing-texture`, …), so questions like *"which characters are over 100k triangles and not approved yet?"* take one filter instead of an afternoon.

### See it without opening it
- A fast 3D viewer with orbit, pan, zoom, wireframe and auto-framing. It draws only when something changes, so a still model uses no GPU time while you read.
- Five studio lighting presets: Neutral, Studio softbox, Outdoor, Rim and Dark turntable.
- Sprite and flipbook playback.
- **Video review:** play captures and cutscenes with frame stepping, a scrubber, a time and frame readout, and loop.
- **Side-by-side compare:** pick two files, or two versions of an asset, and see them next to each other with a table of what changed. *Synced views* keeps the two cameras, the image zoom or the play position in step, and two images of the same size get a split slider.
- Rendered thumbnails for images and 3D models right in the file browser.

Producers, leads and QA can check an asset without a DCC licence or an engine install.

### Know what's current, and what's approved
- **Assets and versions:** group files into a character, level or prop, and track every version.
- **Published outputs:** mark the export the build should use. If someone edits it afterwards, GameGrid flags it **changed since publish**. Each version keeps its publish history.
- **Stale exports:** GameGrid links each export (FBX, GLB, PNG and more) to its likely source (`.blend`, `.ma`, `.psd`, `.kra`, `.aseprite` and more) by name and folder. It flags an export that is older than its source, and a *Stale exports* filter lists them all.
- **Review status:** *pending*, *needs changes* or *approved* on every version, with a full history of who decided what and why.
- **Review summaries:** export a clean Markdown summary of a review round to paste into your stand-up doc or chat.

### Keep feedback where the work is
- **Threaded notes** on assets and versions.
- **Tasks:** assignees, priority, due dates, labels, milestones and linked files, with comments and a full change log. Use a list or a board you can drive by mouse or keyboard. *My tasks* shows what's yours, due soon or overdue, and saved task views keep your usual filters.
- **Review to task:** marking a version *needs changes* offers to create a task for it. Approving it offers to close the linked tasks, but never closes them on its own.
- **Custom fields** for whatever your team tracks: owner, milestone, platform, LOD budget. They can be required.
- **Your tags win:** re-analysis never overwrites a tag you set by hand.

### Find the 12 files that matter today
- A file browser that stays fast with **50,000+ files**: a folder tree, grid and table views, and search.
- **Stacked filters** (all / any / not) over type, tags, review status, published state and more.
- **Group by** type, status, review, source or folder, with counts.
- **Saved views** in a searchable menu.
- **Highlights:** colour-code anything that matches a rule, like "high-poly and not approved".

- **Change history:** every file has a history of when it was added, changed and moved. *Recent changes* lists them across your folders: today, the last 7 days, or since a date.

### Keep the project tidy
- **Naming rules:** describe your conventions as patterns like `T_{asset:pascal}_{map:D|N}` and watch a live preview of which files pass. Breaking files get a badge and, where the fix is mechanical, a corrected name to copy. GameGrid reports; it never renames anything.
- **Rules in the repo:** commit `.gamegrid/naming.json` and the whole team checks against the same rules.
- **Audits:** check naming, portability (names that clash by case, Windows-reserved names, paths that are too long), duplicate files and the space they waste, and oversized files. Each finding is marked new, still there or fixed. You can waive one with a reason, and export the results as Markdown or CSV.
- **Project health** on the home page, from the latest audits.

### Connected to your code history, without a server
- See **branches, tags and commits** for each repo, and which commits touched which assets.
- `GG-123`-style references link commits to work.
- Connect **GitHub** and GameGrid keeps up to date in the background. The token stays in your OS keychain.

### Fits how real teams sit
- **Named profiles** for shared workstations, each with its own layout, viewport and lighting settings.
- **Resizable, collapsible panels** that adapt to a laptop or an ultrawide.
- **Background work:** indexing, analysis and thumbnails run quietly and pause while you're busy, so the app never freezes.
- **Diagnostics:** Settings shows the app's recent log, with tokens and your home folder removed, ready to copy into a bug report.

---

## Built to be trusted

Studios put unreleased work in GameGrid, so it's built defensively:

- **Local only.** The app's server listens only on your own machine and refuses requests from web pages or other origins.
- **Your code stays code.** Scripts and shaders (GDScript, GML, C#, C++, HLSL/GLSL, QuakeC and more) are fingerprinted, never read or previewed.
- **Safe with untrusted files.** Every file reader is our own code, with hard limits, tested against hundreds of deliberately broken files. A bad file shows an error; it doesn't crash the app.
- **Opening files is allowlisted.** "Open in default app" works for asset and document types only, never executables or scripts.
- **Clean licensing.** MIT throughout. No GPL code and no vendor SDKs bundled, with automated licence checks on every build. That makes it safe to adopt inside a commercial studio.

---

## Who it's for

- **Solo and indie developers** who want to know what's done, what's approved and what shipped, without running infrastructure.
- **Small and mid-size studios** that need shared visibility for artists, leads and producers, without seat licences or a pipeline team.
- **Producers and leads** who need answers ("what's blocked?", "what changed this week?", "is the hero rig approved?") without opening Maya, Blender or the engine.
- **Larger studios** looking for a lightweight, auditable tool for a single team, an outsourcing partner or a game jam.

---

## Coming next

- **Tasks with GitHub:** link tasks to GitHub issues and Projects boards.
- **Quake / TrenchBroom:** preview and fly through `.map` levels, with thumbnails.
- **AI agent access:** a secure, read-only connection so assistants can report on and triage your library.
- macOS and Linux builds.

---

## Get started

Requirements: Windows 10/11, Node.js 24 and npm. macOS and Linux are not supported yet.

```sh
npm ci
cp .env.example .env       # local-only settings; change PAYLOAD_SECRET
npm run package:dir        # builds the desktop app into release/<timestamp>/
```

To build a Windows installer instead, run `npm run package:installer`. It is unsigned, so Windows SmartScreen warns about it; see [docs/installer.md](docs/installer.md).

Every build writes the license notices of the packages it ships; see [docs/third-party-notices.md](docs/third-party-notices.md).

Run the app from `release/<timestamp>/`, click **Add folder**, and point it at your project.

For development, `npm run dev` serves the web UI at http://localhost:3000. Desktop-only features such as the folder picker and opening files aren't available there.

<details>
<summary><b>For contributors: checks, architecture and docs</b></summary>

### Checks

| Command | What it checks |
|---|---|
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm run ci:local` | **The local gate.** Runs the checks below, but only the tests affected by what changed since the last commit that passed on this machine. It says what it skipped and why. `-- --dry-run` only lists the plan |
| `npm run ci:local:full` | Every check and every test. Run it before a release |
| `npm run ci:local:report` | The local gate, then a green *local gate (windows)* status on the pushed commit on GitHub. It posts only what ran and the test counts, nothing about the machine or the person |
| `npm test` | 1,600+ Vitest unit and integration tests |
| `npm run test:e2e` | Playwright against the packaged desktop app (170+ tests) |
| `npm run check:secrets` | No committed tokens or secrets. It runs first, every time |
| `npm run smoke:packaged` | The packaged app starts and serves its UI |
| `npm run check:no-code-parsing` | Nothing parses code files |
| `npm run check:fs-boundary` | Only `src/storage` touches the file system |
| `npm run check:licenses` / `check:asset-licenses` | Dependency licences and artwork credits |

On a machine with two monitors, the e2e test windows open on the second one without taking focus. `GG_E2E_DISPLAY=primary` keeps them on the main monitor.

**CI** (GitHub Actions, Windows): every push to `main` or a `v1/*` branch, and every pull request to them, runs the checks and the tests affected by its changes. A docs-only push takes about 2 minutes. When the app changed, the push also builds the app and runs a short set of key app tests. The full e2e suite runs on a major version tag (`v1.0.0`, `v2.0.0`), where it must pass, or in a manual run with `full_e2e` turned on, where it only reports. See [docs/ci.md](docs/ci.md).

Optional tests run against real projects or sample models when you set `GG_REAL_GODOT`, `GG_REAL_GAMEMAKER`, `GG_REAL_UNREAL` or `GG_SAMPLES_DIR`. They check that the folder is left byte-for-byte unchanged.

### Architecture

Electron runs a Next.js + Payload CMS server in a utility process, bound to `127.0.0.1` on a random port. Data is stored in SQLite (libSQL), with Three.js and PixiJS for previews and Mantine for the UI. File access goes only through `src/storage`. Indexing and analysis live in `src/indexer` and `src/analysis`, and background jobs and live updates in `src/runtime`.

### Docs

- [docs/context.md](docs/context.md): goals, scope and constraints
- [docs/ci.md](docs/ci.md): the local gate, change-based testing and CI
- [docs/contracts/](docs/contracts/): feature contracts
- [docs/engines/](docs/engines/): format and engine notes
- [docs/agents/](docs/agents/README.md): AI agent integration plan

</details>

---

**GameGrid is MIT licensed.** See [LICENSE](LICENSE). Bundled artwork is credited in the app under Settings > Credits.

The logo files in [assets/brand/](assets/brand/LICENSE) are excluded from the MIT grant: the GameGrid name and logo are trademarks of the GameGrid owner, all rights reserved, not covered by the MIT license. Forks must replace them.
