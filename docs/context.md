# GameGrid 1.0: scope and constraints

This describes what GameGrid 1.0 ships. The planning text of 2026-11-23 that stood here, with its research notes, is in the git history of this file.

How the code is built, segment by segment (files, data flow, limits, tests), is in the architecture map: [architecture/README.md](architecture/README.md).

## 1. What GameGrid is

An MIT-licensed production tracker for game teams: a **Windows desktop app** for **one person per computer**, local-first, that indexes and shows the user's own folders. It has no hosted server, no GameGrid account and no cloud service, and it doesn't sync between computers.

## 2. Confirmed decisions

- **Audience:** games first.
- **Login:** no GameGrid login; the Windows account is the security boundary. Signing in to GitHub is optional.
- **Architecture:** Electron around a local Next.js server with Payload CMS; SQLite through Payload's SQLite adapter (libSQL). File access goes through a storage adapter, so another backend can be added later.
- **Custom fields:** runtime JSONB field definitions with Zod validation, not generated Payload collections.
- **Tags:** some are derived from file contents. A user's override is stored apart from the derived value, so re-analysis doesn't undo it.
- **Notes:** threaded notes, no realtime co-editing.
- **GitHub:** read-only in 1.0, through a GitHub App each user or team registers themselves. GameGrid signs in with the device flow and polls while it is open; there are no webhooks and no writes.
- **Code files** (scripts, C/C++ and language shader source such as `.gd`, `.gml`, `.cs`, `.cpp`, `.glsl`, `.hlsl`, `.usf`) are tracked, never parsed or previewed. (In 1.2, Godot 4 `.gdshader` and `.gdshaderinc` visual shader assets were carved out and read only by GameGrid's own bounded, clean-room TypeScript reader; see [decisions.md](decisions.md), 2026-12-04. In 1.5.x, listed scripting files gained bounded, read-only, viewer-only text preview via `GET /files/:id/text-preview` while analyzers, `/files/:id/raw`, Publish Vault, and agents stay strictly code-free; see [decisions.md](decisions.md), 2026-12-21.)

## 3. What 1.0 ships

- **Library:** folder sources with watching and offline handling; change history; a file browser with tree, grid, table, search, stacked filters, grouping, saved views and highlights; custom fields; profiles.
- **Analysis and previews:** glTF/GLB, FBX, OBJ, STL and PLY; PNG, JPEG, WebP and GIF; sprites; video playback; side-by-side compare. Godot scenes and resources (previews limited to their meshes or sprites), GameMaker projects (sprite previews), and a package summary of Unreal `.uasset` files (`.umap` as files only). The 3D, engine and Quake analyzers are GameGrid's own; images, Git, Markdown and 3D previews use open-source libraries.
- **Quake and TrenchBroom** (display only, clean-room): `.map` preview with WAD textures, thumbnails, fly camera, picking, entity list, overview, texture sheet, level facts, FuncGodot map and scene links, `.wad` texture sheets and a palette choice per project. Valve 220 faces use the alignment in the file; Standard-format alignment is approximate. No BSP or `.pak` reading. See [engines/quake.md](engines/quake.md).
- **Production:** assets and versions, review status and summaries, published outputs, stale exports, notes, tasks with list and board, milestones.
- **Tidiness:** naming rules, audits (naming, portability, duplicates, large files), project health.
- **Git and GitHub:** branches, tags and commits of local repositories with `GG-` and `GGT-` references; GitHub sign-in, commit checks (**Check now**), and reading, linking and importing GitHub issues.
- **Release:** an unsigned, per-user Windows installer; third-party notices in the app; sources of the copyleft libraries attached to releases made by the release workflow.

**Not in 1.0:** writing to GitHub and GitHub Projects (planned for 1.1; Projects owned by organisations only), AI agent access, macOS and Linux, hosts other than GitHub (GitLab, Gitea), Perforce, converters for other 3D formats (USD, Alembic, DAE, 3DS, 3MF), derived preview models and turntable videos, GameMaker room and full Godot scene previews, previews of Unreal assets, importing from other trackers, cloud features and multiple users.

**In 1.1:** audio. GameGrid's own header reader for WAV/RF64/BWF, AIFF/AIFC, Ogg Vorbis and Opus, MP3, FLAC and M4A (facts, loop and cue points, tags, PCM waveforms), and playback in the browser's own player. See [areas/audio.md](areas/audio.md).

**In 1.3:** Actionable Overview and lazy `Ctrl+K` Command Palette (`@mantine/spotlight`); soft-warn Game Budgets (`.gamegrid/budgets.json` + local overrides), UE per-package `AssetRegistryData` spec reads, and Level Readiness (`/readiness`); Review Queues (`/review`, `/review/[id]`) with `perfect-freehand` SVG vector draw-over, 3D camera pose bookmarks, and media timecode pins; Pipeline Steps, `/assets?view=matrix`, and Milestone timelines (`/milestones/[id]`); deeper Godot (CSG, `WorldEnvironment`, outliner, diagnostics, scene posters, `SpriteFrames` thumbnails) and GameMaker (`parentRoom`, Room Compare, animated tilesets, `GmSequenceViewer`, live room posters) support; and `>= 60%` faster startup with a clean `v1.3` SQLite baseline migration.

**In 1.4:** First-class Unity support (`.meta` GUIDs, `ProjectVersion.txt`/`manifest.json`, Force-Text YAML assets); the default `Classic` 2000s workstation theme + `Tournament` UT99 metallic variant (`Gold (Olive)` & `Ice (Blue)`) + persistent boot splash & styled NSIS/GitHub dialogs; bundled CC0 HDRI studio environments, automatic sibling PBR texture pairing + 3D Material Ball preview, My Tools DCC launcher, Build Ship Gate, `Working On` workbench pins, Spec Progression, `texture-hygiene`/`audio-hygiene`/`mesh-hygiene` audits, bulk multi-select export, searchable `/assets` catalog, safe server-side `.svg` PNG rasterization, and Godot inherited-scene / WebGL / `ShaderMaterial` fixes.

**In 1.5.x:** Opt-in loopback Agent API (`/agent/v1/*`) & stdio MCP server (read-only + opt-in audited reversible Phase 2 writes), headless/live `gamegrid-cli`, dedicated `/graph` explorer, 1-click `Starforge Arena (Demo)` project, read-only Binary VCS Locks (Git LFS, Perforce, Unity VCS), Smart Auto-Asset & Version Grouping, opt-in content-addressed Local Publish Vault, Alembic (`.abc`) & Localization (`.po`/`.pot`/`.locres`) analyzers, deep UE5 StaticMesh/Texture2D inspection, multi-tracker `TaskProvider` adapters (GitLab, Gitea/Forgejo/Codeberg, Linear, Jira — **untested against live servers**), historical project telemetry on `/readiness`, unified PBR Material Ball + 3D lookdev modes + advanced PBR lobes + `.mtl`/OpenUSD/`.blend` Material Ball previews, client-side compressed audio waveforms & clipping meter, and viewer-only bounded script & metadata text preview. Official GitHub Releases remain Windows-only; macOS/Linux self-build scripts are included.

## 4. Data model outline

- **Project:** name, folder sources, settings.
- **Folder source:** a local folder, with per-OS path mappings.
- **Asset:** a named group of files, such as a character or a prop.
- **Version:** a reviewable revision of an asset, linked to files, with review status and publish history.
- **File:** path, size, checksum, type and derived metadata.
- **Tag:** derived or manual; overrides are stored apart.
- **Task:** assignees, status, priority, due date, labels, milestone, comments, change log and links to assets, versions and files; optionally linked to a GitHub issue.
- **Note:** rich text with threaded replies, on assets, versions and tasks.

## 5. Open items after 1.0

- Two-way GitHub Issues and Projects.
- Whether and how to ship converters for other 3D formats or engine exports, and their licences (for example Blender is GPL; check the Unreal EULA before shipping anything that calls the engine).
- Quake BSP files.
- Interactive previews for Aseprite/PSD, KTX2 & BC6H/BC7 DDS, OpenUSD/Alembic 3D viewports, and Tiled/LDtk/Spine 2D map/rig formats (documented and tabled in [status.md](status.md#tabled-format-previews-documented-not-scheduled)).

## 6. Constraints

- Keep the core MIT. Check every new dependency's license before adding it. Flag anything GPL or proprietary.
- Don't copy code from Shotgun Pipeline Toolkit. Work from public docs only.
- Don't bundle the Autodesk FBX SDK.
- Don't parse or preview code files (scripts, C/C++, non-Godot shader source) or depend on third-party code/shader parser libraries. Track only visual assets (with Godot 4 `.gdshader`/`.gdshaderinc` handled solely by GameGrid's own bounded reader).
- Keep storage and file access behind adapter interfaces. No hard-coded local paths outside the adapter.
- Treat engine-file parsing as untrusted input: parsers should fail safely on malformed files.
- Don't let tag re-analysis overwrite user overrides.
- Keep Blender (GPL), FFmpeg, OpenUSD and the like out of the core; never bundle them as tools (Electron ships its own ffmpeg.dll: see third-party-notices.md). Avoid libgm, FModel and nodegit (GPL or GPL-linked terms).

## 7. Sources

- Planning docs in the GameGrid project: wayfinder/gamegrid-v1/map.md and the ticket docs (t1 through t7) and handoff.md.
- ShotGrid research report: task wf-5ff67ed1-cd11-8b30-accf-828bb14d4837.
- Original GameGrid brief (the owner's project instructions).
