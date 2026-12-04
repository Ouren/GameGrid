<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/gamegrid-wordmark-dark.svg">
  <img alt="GameGrid" src="assets/brand/gamegrid-wordmark-light.svg" width="480">
</picture>

# GameGrid

### Production tracking built for game development, on your own machine.

Point GameGrid at your project folders and see what every asset is, which version is current, what's been approved, and what changed. You get that without a server, a subscription, an admin or a pipeline team.

**Free and open source: GameGrid's own code is MIT.** Desktop app for Windows. No GameGrid account and no cloud service; signing in to GitHub is optional. It doesn't write into your project folders.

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
No importing, no migration, no "check in to the tracker". Add a folder (a local project or a git checkout, for example) and GameGrid indexes it and keeps watching. When it can match a renamed or moved file without doubt, the file keeps its history, tags and notes. If a folder goes offline, its records are marked offline rather than deleted.

### It doesn't write into your project
GameGrid reads your folders and **does not write into them**. Thumbnails, previews and its database live in its own app data.

### It speaks game formats
Most trackers see a file name. GameGrid looks inside:

| | What GameGrid tells you |
|---|---|
| **glTF/GLB and FBX** | Triangle counts, bounds, materials and textures, skeletons and skins, blend shapes and animations; for FBX, unit scale and up axis too |
| **OBJ** | Triangle counts, bounds, materials and textures |
| **STL and PLY** | Triangle and vertex counts, and bounds |
| **PNG, JPEG, WebP, GIF** | Size, format, alpha, thumbnails |
| **Godot** `.tscn` / `.tres` | Scene and resource structure, and what they reference |
| **GameMaker** `.yy` / `.yyp` | Project and resource structure |
| **Unreal** `.uasset` | A package summary: package version numbers, asset class, imports and exports (UE5 object versions 1000 to 1013). `.umap` files are tracked as files only |
| **Video: MP4, M4V, WebM, MOV** | Details read from the file header, such as length, size, frame rate and sound |
| **Quake** `.map` and `.wad` | See below |

It turns this into searchable tags (`animated`, `skinned`, `high-poly` for over 100,000 triangles, and more), so *"which high-poly files aren't approved yet?"* takes two filters instead of an afternoon.

### See it without opening it
- A 3D viewer with orbit, pan, zoom, wireframe and auto-framing. It redraws only when something changes.
- Five studio lighting presets: Neutral, Studio softbox, Outdoor sun and sky, Rim / back light and Dark turntable.
- Sprite and flipbook playback.
- **Video review:** play captures and cutscenes with frame stepping, a scrubber, a time and frame readout, and loop.
- **Audio preview** (1.1): WAV, Ogg Vorbis and Opus, MP3, FLAC and M4A play in the app; AIFF shows its facts. Each file lists its length, sample rate, channels, bit depth or bitrate, and the loop points and cue points it states. Tags such as *looping*, *mono* and *long* work in filters. The player never starts by itself, and its volume starts low and is remembered. Uncompressed files get a waveform.
- **Side-by-side compare:** two files, or two versions of an asset. *Synced views* keeps the two sides in step, and two images of the same size get a split slider.
- Thumbnails in the file browser for PNG, JPEG, WebP and GIF images, and rendered ones for 3D models (up to a size limit).

Producers, leads and QA can look at supported assets without a DCC tool or an engine install. Engine previews are partial: Godot scenes show their meshes or sprites, and GameMaker shows sprites.

### Quake and TrenchBroom maps
GameGrid reads and shows Quake maps; it doesn't edit them.

- **3D preview of `.map` files** with textures from your WAD files or loose images. A missing texture shows as a magenta and grey checker. Patches and brush primitives are not drawn, very large or complex maps may be shown in part, and `.bsp` and `.pak` files aren't read.
- **Angled thumbnails:** a shaded, untextured view from above and to the south-west (very large maps may have none).
- **Fly camera** (without collision) as well as orbit, with **crosshair picking** and a filterable **entity list** that can take you to an entity.
- An **overview from above**, a **texture sheet** and **facts about the level**.
- **FuncGodot links** between maps and the Godot scenes built from them, in both directions. Binary scenes aren't read.
- A **texture sheet for `.wad` files** (WAD2 and WAD3).
- **Palette choice** per project in Settings: automatic, or a palette file you pick. GameGrid can't read `.pak` files yet.
- **Texture alignment:** faces in Valve 220 maps use the alignment stored in the file. In the **Standard** format, alignment is only approximate and textures may be visibly misplaced; the viewer says *"Texture alignment is approximate on N face(s) in the Standard format."*

### Know what's current, and what's approved
- **Assets and versions:** group files into a character, level or prop, and track its versions.
- **Published outputs:** mark the export the build should use. If someone edits it afterwards, GameGrid flags it **changed since publish**. Each version keeps its publish history.
- **Stale exports:** GameGrid links exports (FBX, GLB, PNG and more) to their likely source (`.blend`, `.ma`, `.psd`, `.kra`, `.aseprite` and more) by name and folder. It flags an export that is older than its source, and a *Stale exports* filter lists them.
- **Review status:** *pending*, *needs changes* or *approved* on a version, with a history of decisions.
- **Review summaries:** export a Markdown summary of a review round to paste into your stand-up doc or chat.

### Keep feedback where the work is
- **Threaded notes** on assets, versions and tasks.
- **Tasks:** assignees, priority, due dates, labels, milestones and linked files, with comments and a change log. Use a list or a board you can drive by mouse or keyboard. *My tasks* shows what's yours, due soon or overdue, and saved task views keep your usual filters.
- **Review to task:** marking a version *needs changes* offers to create a task for it. Approving it offers to close the linked tasks, but doesn't close them on its own.
- **Custom fields** for whatever your team tracks: owner, platform, LOD budget. They can be required when something is created.
- **Your tags win:** re-analysis doesn't overwrite a tag you set by hand.

### Find the files that matter today
- A file browser with a folder tree, grid and table views, and search. Filtering is tested on libraries of 50,000 files.
- **Stacked filters** (all / any / not) over type, tags, review status, published state and more.
- **Group by** type, class, status, review, published state, source or folder, with counts.
- **Saved views** in a searchable menu.
- **Highlights:** colour-code what matches a rule, like "high-poly and not approved".
- **Change history:** files have a history of when they were added, changed and moved. *Recent changes* lists them across your folders: today, the last 7 days, or since a date.

### Keep the project tidy
- **Naming rules:** describe your conventions as patterns like `T_{asset:pascal}_{map:D|N}` and watch a preview of which files pass. Breaking files get a badge and, where the fix is mechanical, a corrected name to copy. GameGrid reports; it doesn't rename anything.
- **Rules in the repo:** commit `.gamegrid/naming.json` and the whole team checks against the same rules.
- **Audits:** check naming, portability (names that clash by case, Windows-reserved names, paths that are too long), duplicate files and the space they waste, and oversized files. Findings are marked new, still there or fixed. You can waive one with a reason, and export the results as Markdown or CSV.
- **Project health** on the home page, from the latest audits.

### Connected to your code history
- See **branches, tags and commits** of local repositories, and which commits touched which assets.
- `GG-123`-style references link commits to versions, and `GGT-12` to tasks.

### GitHub issues, both ways
GitHub is optional. Nothing goes to GitHub until you press **Send to GitHub** and confirm in GameGrid's own window.

- **Sign in through your own GitHub App**, which you register and install on the repositories you choose ([docs/integrations/github-sign-in.md](docs/integrations/github-sign-in.md)). The sign-in token is encrypted with your operating system's secure storage and saved in GameGrid's data folder, and never leaves the app's main process.
- **One task, one issue:** a linked task has one set of fields (title, description, status, assignees, labels, milestone, priority, dates, effort and asset). Edit it online or offline; changes made on GitHub come in by themselves, and where both sides changed a field you choose which to keep.
- **Issue Fields:** priority, dates, effort, the asset's name, and a version's name and review (**Version**, **Art Review**) go into GitHub Issue Fields of the same names.
- **Import** a repository's issues as tasks, with a preview first. Each repository shows when it last synced, and **Sync now** reads it at once. Turn edits on per project with **Allow edits to GitHub**.
- While the app is open it looks for new commits on linked repositories, and a linked task lists the pull requests and commits that mention it.
- **Issue text is shown safely:** it is rebuilt from a short list of allowed formatting, never inserted as web page code. Pictures aren't loaded.

### Fits how real teams sit
- **Named profiles** for shared workstations, each with its own layout, viewport and lighting settings.
- **Resizable, collapsible panels** that adapt to a laptop or an ultrawide.
- **Background work:** indexing, analysis and thumbnails run in the background, and thumbnail rendering pauses while you're busy.
- **Diagnostics:** Settings shows the app's recent log with known token formats and your home folder path removed. Read it before you share it.

---

## Built to be trusted

Studios put unreleased work in GameGrid, so it's built defensively:

- **Local only.** The app's server listens only on your own machine, rejects other host names, and refuses changes requested from other web origins. Other programs on your PC can still read from it.
- **Your code stays code.** Scripts and shaders (GDScript, GML, C#, C++, HLSL/GLSL, QuakeC and more) are read only to compute a fingerprint that tracks changes. They aren't parsed or previewed.
- **Careful with untrusted files.** GameGrid's own 3D, engine and Quake readers have hard limits and are tested on hundreds of broken files. Images, Git history, Markdown, 3D previews and video use established open-source libraries.
- **Opening files is limited.** "Open in default app" works only for a fixed list of asset and document extensions; program and script file types aren't on it. The file then opens in whatever app Windows associates with it.
- **Clear licensing.** GameGrid's code is MIT. It ships third-party software under its own licences, including **LGPL** libraries (libvips and others inside it) and one under the **MPL** (cairo). No vendor SDKs are bundled. The licence notices ship with the app and are shown in **Settings > Credits**. Releases made by the release workflow (version tags such as `v1.1.0`) also carry the source of those LGPL and MPL libraries. Automated licence checks run when the app is packaged by the test gate or CI.

---

## Who it's for

- **Solo and indie developers** who want to know what's done, what's approved and what shipped, without running infrastructure.
- **Small and mid-size studios** that want a clear view for artists, leads and producers, without seat licences or a pipeline team.
- **Producers and leads** who need answers ("what's blocked?", "what changed this week?", "is the hero rig approved?") without opening Maya, Blender or the engine.
- **Larger studios** looking for a lightweight, auditable tool for a single team, an outsourcing partner or a game jam.

GameGrid is used by one person per computer. It doesn't sync between computers; a team shares its work through GitHub issues.

---

## Releases

Each release is a version tag with a Windows installer on the repository's Releases page. [CHANGELOG.md](CHANGELOG.md) lists every change.

| Release | Date | Highlights |
|---|---|---|
| **v1.1.0** | 2026-12-03 | GitHub issues both ways: one task, one issue, edited offline and sent with **Send to GitHub**, with Issue Fields, GitHub's built-in status, milestones read in, and versions carried to GitHub as **Version** and **Art Review**. Audio preview, player, waveforms and compare. Godot scene cards and Uses / Used by links. GameMaker object and room links. Engine-generated files hidden by default. Deleting assets and versions. A refreshed look, with resizable table columns and an icon for each kind of file. |
| **v1.0.0** | 2026-11-30 | The first release. Indexing of your own folders without writing into them; readers for glTF, FBX, OBJ, images, video, Godot, GameMaker, Unreal and Quake; the 3D, sprite and video viewers; assets, versions, publishing and review; tasks, notes and custom fields; filters, saved views and highlights; naming rules and audits; git history; GitHub read-only. |

---

## Coming next

- **Comments and history both ways** with GitHub issues, and writing milestones (1.2).
- **GitHub Projects** (Projects owned by organisations only).
- **AI agent access:** a secure, read-only connection so assistants can report on and triage your library.
- **macOS and Linux** builds.

---

## Get started

**Installer.** A release carries a Windows installer, `GameGrid-Setup-<version>.exe`. It installs for the current user, without administrator rights. It is **unsigned**, so Windows SmartScreen warns about it ("Windows protected your PC"); to continue, choose **More info**, then **Run anyway**. See [docs/installer.md](docs/installer.md).

**From source.** Requirements: Windows 10 or 11, Node.js 24 and npm. macOS and Linux are not supported yet.

```sh
npm ci
cp .env.example .env       # local-only settings; change PAYLOAD_SECRET
npm run package:dir        # builds the desktop app into release/<timestamp>/
```

Then run `release/<timestamp>/win-unpacked/GameGrid.exe`, click **Add folder**, and point it at your project. To build the installer yourself, run `npm run package:installer`. An installer you build has no library sources beside it, so don't hand it out to others. [docs/third-party-notices.md](docs/third-party-notices.md) explains this and the licence notices every build writes.

For development, `npm run dev` serves the web UI at http://localhost:3000. Desktop-only features such as the folder picker and opening files aren't available there.

<details>
<summary><b>For contributors: checks, architecture and docs</b></summary>

### Checks

| Command | What it checks |
|---|---|
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm run ci:local` | **The local gate.** Runs the always-on checks, and the tests affected by what changed since a commit that passed here. It says what it skipped and why. `-- --dry-run` only lists the plan |
| `npm run ci:local:full` | Every check and every test. Run it before a release |
| `npm run ci:local:report` | The local gate, then a green *local gate (windows)* status on the pushed commit on GitHub. It posts only what ran and the test counts, nothing about the machine or the person |
| `npm test` | The Vitest unit and integration tests |
| `npm run test:e2e` | Playwright against the packaged desktop app |
| `npm run check:secrets` | No committed tokens or secrets. The gate runs it first |
| `npm run smoke:packaged` | The packaged app starts and serves its UI |
| `npm run smoke:installer` | Installs a separate test app, checks it, and uninstalls it |
| `npm run check:no-code-parsing` | Nothing parses code files |
| `npm run check:fs-boundary` | Within `src/`, only `src/storage` imports the file system modules |
| `npm run check:licenses` / `check:asset-licenses` | Dependency licences, the notices file, and artwork credits |

On a machine with two monitors, the e2e test windows open on the second one without taking focus. `GG_E2E_DISPLAY=primary` keeps them on the main monitor.

**CI** (GitHub Actions): pushes to `main` or a `v1/*` branch, and pull requests to them, run the checks and the tests affected by the changes. A docs-only push runs only the cheap checks. When the app changed, CI also builds it and runs a short set of key app tests. The full e2e suite runs on a release tag (`v1.0.0`, `v1.1.0`, `v1.0.1`), where it must pass, or in a manual run with `full_e2e` turned on, where it only reports. See [docs/ci.md](docs/ci.md).

Optional tests run against real projects or sample files when you set `GG_REAL_GODOT`, `GG_REAL_GAMEMAKER`, `GG_REAL_UNREAL`, `GG_REAL_QUAKE` or `GG_SAMPLES_DIR`. They are meant to leave those folders untouched.

### Architecture

Electron runs a Next.js + Payload CMS server in a utility process, bound to `127.0.0.1` on a random port. Data is stored in SQLite (libSQL), with Three.js and PixiJS for previews and Mantine for the UI. The server's access to your files goes through `src/storage`; the Electron shell handles its own app data. Indexing and analysis live in `src/indexer` and `src/analysis`, and background jobs and live updates in `src/runtime`.

### Docs

- [docs/context.md](docs/context.md): scope and constraints
- [docs/ci.md](docs/ci.md): the local gate, change-based testing and CI
- [docs/contracts/](docs/contracts/): feature contracts
- [docs/engines/](docs/engines/): format and engine notes
- [docs/agents/](docs/agents/README.md): AI agent integration plan

</details>

---

**GameGrid's code is MIT licensed.** See [LICENSE](LICENSE). Third-party notices and artwork credits are in the app under Settings > Credits.

The logo files in [assets/brand/](assets/brand/LICENSE) are excluded from the MIT grant: the GameGrid name and logo are trademarks of the GameGrid owner, all rights reserved, not covered by the MIT license. Forks must replace them.
