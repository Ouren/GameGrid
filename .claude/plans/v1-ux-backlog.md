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

## Next wave: integrations top 5 (owner approved 2026-11-24, start after the v1/completion merge)

Source: `docs/research/shotgrid-gaps.md` Part 2b (70 rows, checked against code). The lead writes one contract under `docs/contracts/` and hands each item to its owner.

| Rank | Build (Part 2b row) | Size | Owner |
|---|---|---|---|
| 1 | In-app logs view plus a persistent debug-logging switch (48, 51) | S | Bug Fixing |
| 2 | In-app video player with frame stepping; webm/mov classified as video (43) | M | 2D Files |
| 3 | Side-by-side version compare, optional synced views (60) | M | UX/UI |
| 4 | Link exports to likely authoring files, flag exports older than source, read-only (38) | M | File IO |
| 5 | Change history view over recorded file events (67) | S | UX/UI |

Guard rails from Part 2b apply: read-only on user folders, no user scripts, no cloud, code files never opened or parsed.

## Next wave: Quake slice 1 (owner approved design, start after the v1/completion merge)

Design: `docs/engines/quake.md` (Quake Czar). The lead writes `docs/contracts/quake-slice-1.md`, covering the changes listed in quake.md §8:
- Engine-specific File Types / Godot: read FuncGodot `local_map_file`, `map_settings` and settings folders; `EngineFormat` 'quake'.
- Rendering: new PreviewSource kinds; `getPreviewSource` takes FileAccess; brush geometry in a worker. Start with a spike: a Web Worker in the packaged app.
- File IO: `listSiblings`, a reclassification backfill, and dependency re-analysis.
- UX/UI: camera and producer-view preferences.
- Lead (Electron): Ctrl+W while flying. `.map` is already on the Open allowlist (2026-11-24).
- Bug Fixing: byte-built fixtures and fuzz; real-map tests wrapped in `readOnlyGuard`.

Rules: no GPL source; BSP-Viewer is not a code source (Q11 answered no: its licence is MIT, but the code is unverified and buggy, with a very short history; description only. bspview, with ISC declared but no licence file, and QWT, with no licence, are description only too); whoever derives Standard UVs must not open FuncGodot's UV code or the research subagents' raw output. Open: Standard alignment needs the owner's TrenchBroom convert test; the sealed-level thumbnail fallback needs a sealed example map.

## Next wave: agent integration phase 1 (owner decisions 2026-11-24, start after the v1/completion merge)

Plan: `.claude/plans/agent-integration-plan.md`; docs: `docs/agents/` (Agent Integration session). Phase 0 is done: `src/proxy.ts` adds a Host allowlist and refuses /api writes without a matching Origin.

Phase 1 is a read-only, token-gated `/agent/v1` API (also documented with OpenAPI for custom agents), a stdio MCP server on top of it, Markdown/JSON exports and a skill pack. Phase 2 adds scoped, audited writes, limited to tags and review status; agents never touch user tag overrides. Agents never write notes or tasks and never publish.

Owner decisions:
- stdio MCP first;
- a separate Agent profile;
- a per-launch token written by Electron main;
- thumbnails only, no full image bytes;
- every write audited, plus read counts;
- no remote agents.

Tokyo Retro's focus: pixel-art PNGs and Godot.

## Next wave: naming schemas and audits (owner approved 2026-11-25; after the integrations top 5, before the Quake slice and agent phase 1)

Plan: `.claude/plans/naming-and-audits-plan.md`.
- **N1:** per-project naming schemas, using our own pattern syntax (compiled, no user regex). They're edited in GameGrid, plus a read-only `.gamegrid/naming.json` from the repo. Presets are user defined (save, import, export). Checked on every scan, with derived tags.
- **N2:** an audit framework and page (runs, compare with the last run, waivers, Markdown/CSV export), with the naming, portability, duplicate and large-file audits.
- **N3:** missing references, possibly unused, texture hygiene (including pixel-art tile and strip checks), mesh budgets, and unpublished/stale.

Everything is read-only. Suggestions are text only; nothing is renamed.

Revised order: integrations top 5, then naming and audits, then the Quake slice, then agent phase 1 (which exposes audits to agents).

## Next wave: task tracking T1, local tasks (owner decisions 2026-11-25; ready to contract after v1/followups merges)

Plan: `.claude/plans/task-tracking-plan.md` (Task Tracking session); doc: `docs/integrations/github-tasks.md` (planned).

- **T1, local tasks:** description, assignee, due date, priority, labels, milestones, board and list views, "my tasks", comments, task filters and saved views, review-to-task (offered and ticked, never silent), history, and `GGT-<n>` task refs (`GG-<n>` stays a version). Needs no GitHub decision.
- **Later phases:**
  - T2: the provider framework, plus GitHub read and link, using the GitHub App with expiry on and device-flow refresh.
  - T3: two-way, with a preview and a first-time confirm.
  - T4: Projects v2, org and personal boards. Personal boards use a second, owner-registered OAuth App: device flow, `read:project`/`project`, never `repo`.
  - T5: agent read-only access.
  - T6: a second provider.
- **Owner decisions still open:**
  - before T2: repos, App install and permissions, and token expiry;
  - for the lead: the main-process token broker (G2);
  - before T4: registering the OAuth App, and whether `repo` is ever allowed (default no).
