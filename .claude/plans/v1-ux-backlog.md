# GameGrid v1 UX backlog (owner list, 2026-11-24)

Runs alongside runbook step 8 on one integration branch with strict file ownership (one checkout, many sessions). The lead owns this file, commits, merges and resolves overlaps.

## Owner decisions

- **Local profiles:** named, no passwords. Pick a profile at launch; each has its own preferences, display name and recent items. Not a security boundary (the OS account still is, per context §2). No login.
- **"Periodic polling from cloud"** means GitHub polling, which is runbook step 8 (poll the API; webhooks after v1). Cloud storage stays after v1.
- **Timing:** build now, in parallel with step 8.

## Items, owners and order

| # | Item | Owner (code) | Helpers | Depends on |
|---|---|---|---|---|
| B1 | User preferences for the UI: theme (light/dark/system, from `docs/areas/ux-ui-theme.md`), density, units, default viewport and lighting, file browser layout; stored per profile | UX/UI | ui-prefs doc `docs/areas/ux-ui-settings.md` | B2 |
| B2 | Local profiles: `profiles` collection (name, color, preferences json, recent items), current profile chosen at launch and remembered per machine | File IO (collection, migration, API) | UX/UI (picker) | — |
| B3 | 3D controls and viewport settings: orbit/pan/zoom speeds, invert, grid, axes, background, wireframe/normals/UV checker, FOV, exposure; saved in preferences | Rendering | UX/UI (settings UI) | B1 |
| B3a | Lighting presets in the style of studio look-dev viewers: studio softbox, neutral, outdoor, rim/back, turntable, all procedural (no network HDRs; CC0 HDRs only if bundled and noticed); exposure, rotation, shadow, ground | Rendering | Materials (PBR correctness) | B3 |
| B4 | File browser UX: grid and list views, folder tree, search, filters (type, tags, status), sort, keyboard navigation, virtualised lists for 50k files | UX/UI | — | — |
| B5 | Thumbnails in the browser: images from the step-5 cache (`/files/:id/thumbnail`); 3D posters (GLB/FBX) rendered in the background in a hidden window and cached by checksum | File IO (thumbnail route), Rendering (poster renderer), lead (Electron hidden window) | Optimizer | B4, B9 |
| B6 | Scan a folder for assets: add-folder flow with a native folder picker (Electron dialog), first-scan progress, manual rescan | UX/UI (flow), File IO (rescan + progress in status), lead (Electron picker IPC) | — | — |
| B7 | Live updates: the browser updates when files change on disk, via a server-sent events stream of indexer/analysis events | File IO (`/runtime/events`), UX/UI (subscribe) | — | — |
| B8 | Periodic GitHub polling | Connections/Online | — | runbook step 8 |
| B9 | Background work never disrupts the user: job queue with priorities (visible items first), concurrency limits, analysis and poster rendering off the server's request path (worker threads or a utilityProcess), pause when the app is busy | Optimizer | File IO, Rendering | — |
| B10 | ShotGrid gap research, then UX enhancements from it | UX/UI (research lead) | all areas review | — |

## B10 rules (clean room)

Research from public sources only: Autodesk's public product docs, help pages, release notes, and publicly posted screenshots and videos. Output is a **feature gap list** (what ShotGrid lets users do that GameGrid doesn't) and our own UX proposals. Never copy ShotGrid's or Shotgun Toolkit's code, UI layout, icons, names, branding or text; describe features in our own words. Store findings in `docs/research/shotgrid-gaps.md` (links to sources, no copied images).

## Status (2026-11-24)

B1–B9 built and merged with step 8: preferences per profile (server is the source of truth), named profiles with a launch picker for 2+ profiles, viewport settings and five procedural lighting presets (tuned by Rendering with Materials' ranges), virtualised file browser, image thumbnails and background 3D posters (hidden Electron window), native folder picker, live updates over SSE, rescan with progress, job queue with priorities and pause-while-busy, FBX scans on a worker thread. B10: `docs/research/shotgrid-gaps.md` (35 gaps, 9 ranked proposals). Owner chose the top four, built and merged 2026-11-24 per `docs/contracts/review-filters-views-publishes.md`: review status per version with history, stacked filters (all/any, not; 50k files in about 0.57 s), saved views per profile, published-output records with changed-since-publish, plus create asset / add version from selected files. Proposals 5–8 built and merged 2026-11-24 per `docs/contracts/group-reveal-export-highlights.md`: group by field, open with default app / show in folder (paths stay in Electron main behind a per-launch token; code and executables never opened), Markdown review summary export, conditional highlights per profile. Proposal 9 (Gantt, time logs, roles, webhooks, live sessions, client sites) intentionally not built: out of v1 by design. Guards added: the indexer never watches GameGrid's own data; every mutating route requires same-origin. Test workers capped at 4 (Windows native-addon startup crash).

## Gates

Each item lands with tests in the area's usual style plus, for UI items, a Playwright check in the packaged app (Bug Fixing). Licenses checked for anything new. Thumbnails and posters: never written inside user folders.
