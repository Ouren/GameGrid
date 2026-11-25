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

It turns all this into searchable tags (`animated`, `skinned`, `high-poly`, `missing-texture`, …), so questions like *"which characters are over 100k triangles and not approved yet?"* take one filter instead of an afternoon.

### See it without opening it
- A fast 3D viewer with orbit, pan, zoom, wireframe and auto-framing.
- Five studio lighting presets: Neutral, Studio softbox, Outdoor, Rim and Dark turntable.
- Sprite and flipbook playback.
- Rendered thumbnails right in the file browser.

Producers, leads and QA can check an asset without a DCC licence or an engine install.

### Know what's current, and what's approved
- **Assets and versions:** group files into a character, level or prop, and track every version.
- **Published outputs:** mark the export the build should use. If someone edits it afterwards, GameGrid flags it **changed since publish**.
- **Review status:** *pending*, *needs changes* or *approved* on every version, with a full history of who decided what and why.
- **Review summaries:** export a clean Markdown summary of a review round to paste into your stand-up doc or chat.

### Keep feedback where the work is
- **Threaded notes** on assets and versions.
- **Tasks** with status.
- **Custom fields** for whatever your team tracks: owner, milestone, platform, LOD budget. They can be required.
- **Your tags win:** re-analysis never overwrites a tag you set by hand.

### Find the 12 files that matter today
- A file browser that stays fast with **50,000+ files**: a folder tree, grid and table views, and search.
- **Stacked filters** (all / any / not) over type, tags, review status, published state and more.
- **Group by** type, status, review, source or folder, with counts.
- **Saved views** in a searchable menu.
- **Highlights:** colour-code anything that matches a rule, like "high-poly and not approved".

### Connected to your code history, without a server
- See **branches, tags and commits** for each repo, and which commits touched which assets.
- `GG-123`-style references link commits to work.
- Connect **GitHub** and GameGrid keeps up to date in the background. The token stays in your OS keychain.

### Fits how real teams sit
- **Named profiles** for shared workstations, each with its own layout, viewport and lighting settings.
- **Resizable, collapsible panels** that adapt to a laptop or an ultrawide.
- **Background work:** indexing, analysis and thumbnails run quietly and pause while you're busy, so the app never freezes.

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

- **Logs and diagnostics** inside the app.
- **Video review:** an in-app player with frame stepping for captures and cutscenes.
- **Side-by-side compare:** two versions with synced cameras, to see exactly what changed.
- **Stale export detection:** links each FBX or PNG to its `.blend` or `.psd` and flags exports older than their source.
- **Change history:** "what changed since yesterday?" for any file or folder.
- **Quake / TrenchBroom:** preview and fly through `.map` levels, with thumbnails.
- **AI agent access:** a secure, read-only connection so assistants can report on and triage your library.
- macOS and Linux builds.

---

## Get started

Requirements: Windows 10/11, Node.js 24 and npm.

```sh
npm ci
cp .env.example .env       # local-only settings; change PAYLOAD_SECRET
npm run package:dir        # builds the desktop app into release/<timestamp>/
```

Run the app from `release/<timestamp>/`, click **Add folder**, and point it at your project.

For development, `npm run dev` serves the web UI at http://localhost:3000. Desktop-only features such as the folder picker and opening files aren't available there.

<details>
<summary><b>For contributors: checks, architecture and docs</b></summary>

### Checks

| Command | What it checks |
|---|---|
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm test` | 1,200+ Vitest unit and integration tests |
| `npm run test:e2e` | Playwright against the packaged desktop app |
| `npm run smoke:packaged` | The packaged app starts and serves its UI |
| `npm run check:no-code-parsing` | Nothing parses code files |
| `npm run check:fs-boundary` | Only `src/storage` touches the file system |
| `npm run check:licenses` / `check:asset-licenses` | Dependency licences and artwork credits |

Optional tests run against real projects or sample models when you set `GG_REAL_GODOT`, `GG_REAL_GAMEMAKER`, `GG_REAL_UNREAL` or `GG_SAMPLES_DIR`. They check that the folder is left byte-for-byte unchanged.

### Architecture

Electron runs a Next.js + Payload CMS server in a utility process, bound to `127.0.0.1` on a random port. Data is stored in SQLite (libSQL), with Three.js and PixiJS for previews and Mantine for the UI. File access goes only through `src/storage`. Indexing and analysis live in `src/indexer` and `src/analysis`, and background jobs and live updates in `src/runtime`.

### Docs

- [docs/context.md](docs/context.md): goals, scope and constraints
- [docs/contracts/](docs/contracts/): feature contracts
- [docs/engines/](docs/engines/): format and engine notes
- [docs/agents/](docs/agents/README.md): AI agent integration plan

</details>

---

**GameGrid is MIT licensed.** See [LICENSE](LICENSE). Bundled artwork is credited in the app under Settings > Credits.
