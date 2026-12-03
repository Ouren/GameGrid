# GameGrid v1: open questions from the 13 area briefs

> **Status (2026-11-30): historical.** These questions were gathered before the code; most were answered while building 1.0. For what was built, see [docs/architecture/](../architecture/README.md).

Gathered on 2026-11-23. The first section covers questions that come up in several briefs, so one answer settles all of them. The second section lists questions that belong to one area only, with a pointer to the brief that raised them.

## A. Decide once (they affect several areas)

| # | Question | Raised in | Recommendation from the briefs |
|---|---|---|---|
| A1 | **Godot and Unreal parsing:** write small clean-room TypeScript parsers, or depend on godot_parser (Python) and UAssetAPI/CUE4Parse (.NET)? | python-handler Q1–2, engine-file-types Q1, shader-files Q3 | Write TS parsers. v1 then needs no Python or .NET. Fallback: track .uasset by metadata only, the same way as .umap. |
| A2 | **sharp / libvips (LGPL-3.0):** ship it as a dynamically linked library with its license notice, or use jimp (MIT, slower)? | 2d-files Q7, 3d-files Q5, building-mastering Q3 | Accept it: dynamically linked, notice included, kept replaceable. |
| A3 | **SQLite drivers:** use libSQL only (through Payload), or also better-sqlite3 with a separate `index.db`? | building-mastering Q4, optimizer Q1 | The two briefs disagree. Building suggests one driver; Optimizer suggests a separate `index.db` written only by the utility process. Settle it with a step-1 benchmark. |
| A4 | **Preview GLB compression:** Meshopt, Draco, KTX2? Simplify above a triangle threshold? | optimizer Q2–4, rendering Q6, 3d-files Q3 | Meshopt only, 2048 px textures, simplify above about 500k triangles, and keep skinned and morph meshes at full detail. KTX2 after v1. |
| A5 | **Code files:** may we hash their bytes to detect changes and moves? Show them in the UI as "excluded", or hide them? | file-io Q3 & Q7, shader-files Q1, engine-file-types Q7 | Hash the bytes, but never parse them. Show them as "excluded" (path and size only). |
| A6 | **Material preview sphere in v1?** The Materials and Shader Files briefs conflict. | materials Q1, shader-files (scope) | Allow it for glTF PBR materials only. Everything else after v1. |
| A7 | **Particles:** the context package contradicts itself. It says both "approximated" and "not previewed in v1". | rendering Q1 | Leave them out of v1, with a stub in the interface. |
| A8 | **FFmpeg and turntables:** drop them from v1, use an optional worker, or use only a user-installed FFmpeg? | 3d-files Q4, python-handler Q6, rendering Q2 | WebM made in the browser for v1. MP4 only through a user-installed FFmpeg. Never distribute a GPL build. |
| A9 | **Engine fixtures:** may we commit small .uasset, .umap and GameMaker files exported from your installs, and Khronos samples (CC-BY or CC0)? | bug-fixing Q3, engine-file-types Q4, materials Q4 | Needs your EULA check. Until then those fixtures stay git-ignored and their tests are skipped. |
| A10 | **CI and pushing:** gates run only locally, or also on GitHub Actions for 3 operating systems? May step branches be pushed? | bug-fixing Q4–5, building-mastering Q7, rendering Q8 | Your call. The runbook currently says nothing is pushed without your go-ahead. |
| A11 | **FBX:** build and maintain a ufbx WASM build, or use only Three.js FBXLoader in v1? | 3d-files Q1 | Not decided. FBXLoader is less work, but its bone and blend-shape detail is weaker. |
| A12 | **Read-only roots:** confirm that v1 never writes, renames or deletes anything inside your folders. | file-io Q10 | Yes. The adapter has no write methods. |

## B. Single-area questions (see each brief)

- **2D Files** ([2d-files.md](2d-files.md)) Q1–6, Q8: TGA and PSD, KTX2/DDS placeholders, EXIF GPS (proposed: never read), what alpha means, a 4096 budget, Aseprite, grouping frame sequences.
- **3D Files** ([3d-files.md](3d-files.md)) Q2, 6–9: a spike on the validator report, world-space bounds, Tier 2 formats treated as track-only, units, size and time limits.
- **Bug Fixing** ([bug-fixing.md](bug-fixing.md)) Q1–2, 6–7: which tracker, which logger, the crash dialog, the fuzz budget.
- **Building/Mastering** ([building-mastering.md](building-mastering.md)) Q1–2, 5–6, 8: signing budget, auto-update, platforms, app ID and publisher, release channel.
- **Connections/Online** ([connections-online.md](connections-online.md)) Q1–9: who owns the GitHub App, device flow, the commit-linking convention, poll interval, simple-git, linking remotes, smart commits out, the relay model, loopback checks.
- **Engine-specific File Types** ([engine-file-types.md](engine-file-types.md)) Q2–3, 5–6: GameMaker and Unreal versions, the @bscotch/yy license and EULA, how to run the Unreal export.
- **File IO** ([file-io.md](file-io.md)) Q1–2, 4–6, 8–9, 11: chokidar or @parcel/watcher, network shares, purging missing files, symlinks, .gitignore, unknown files, audio and video (audio support for 1.1.1 is planned in [audio.md](audio.md)), the first cloud backend.
- **Materials** ([materials.md](materials.md)) Q2–3, 5: a shared edge table, basename fallback for textures, texture warnings.
- **Optimizer** ([optimizer.md](optimizer.md)) Q5–7: performance targets, cache location, hash algorithm.
- **Python Handler** ([python-handler.md](python-handler.md)) Q3–5: Unreal export timing, Blender scripts, how workers are distributed.
- **Rendering** ([rendering.md](rendering.md)) Q3–5, 7: a hidden poster window, GPU budgets, HDR environments, Godot sprites in v1.
- **Shader Files** ([shader-files.md](shader-files.md)) Q2, 4–6: Unity files, Godot .res files, widening scope after v1, badges for broken links.
- **UX/UI** ([ux-ui.md](ux-ui.md)) Q1–12: a UI step 9, the Payload admin, axe-core (MPL-2.0), extra MIT packages, what notes support, annotation, kanban, the custom field editor, scale, window size, branding, localization.

## Note on licenses

Most briefs wrote their licenses from memory. Each dependency's license must still be checked against its source when it is installed. The runbook's license gate does this.
