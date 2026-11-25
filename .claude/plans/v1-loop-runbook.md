# GameGrid v1 loop runbook

- **Pattern:** sequential (one build step per iteration, in order; each step depends on the ones before it)
- **Mode:** safe (strict gates, checkpoint after every step)
- **Branch strategy:** `main` is the base. Each step goes on its own branch `v1/step-N-<name>`, merged into `main` only when its gate passes. Nothing is pushed or committed without the owner's go-ahead.
- **Source of truth:** `gamegrid-context-package.md` (2026-11-23). Copy it into `docs/context.md` in iteration 1.

## Stop condition (explicit)

The loop stops when **all eight steps below are done** and each one's gate passes on `main`. It also stops early, and waits for the owner, on any of these:
- A dependency whose license is GPL, proprietary, unclear, or not checked.
- A decision the package marks as open (section 6) that blocks the current step.
- The same gate failing in 3 iterations in a row.
- Any need to bundle the FBX SDK, copy Toolkit code, or parse code files. These are never allowed.

## Steps and gates

| # | Step | Gate (all must pass) |
|---|---|---|
| 1 | Scaffold: Electron + Payload + Next.js + SQLite | `npm run build` passes; a **packaged unpacked build** (electron-builder `--dir`) launches, serves Next, and does a Payload write/read round trip; WAL and busyTimeout are set; license gate reads real LICENSE files and passes |
| 2 | Storage adapter + local-folder impl with per-OS path mapping | Unit tests for path mapping on win/mac/linux; no `fs` imports outside the adapter (lint rule or grep check) |
| 3 | Scanning + indexing (traversal, watcher, file records) | Tests on a fixture tree: add, change, delete, rename; the index matches the disk |
| 4 | Data model, JSONB field defs + Zod, derived/override tags | Tests: re-analysis keeps overrides; bad field defs are rejected |
| 5 | Metadata + thumbnails + glTF tag derivation | Fixture GLBs produce the expected tags (animated, skinned, morphs, tri count, bounds) |
| 6 | Engine parsers (Godot, GameMaker, Unreal metadata) | Fixture tests on **hand-built synthetic fixtures** (real engine exports wait on A9); malformed-file fuzz tests fail safely; .umap is metadata only; no code files are parsed |
| 7 | Preview (GLB with Three.js, sprites with PixiJS) | Synthetic GameMaker sprite and Godot mesh fixtures render in the app (screenshot check) |
| 8 | Local git (isomorphic-git) + GitHub adapter (polling) | Tests against a fixture repo; GitHub adapter tested with mocked API; no real tokens in the repo |

## Every iteration

1. Read this runbook and `git log` to find the next unfinished step.
2. Check the license of every new dependency (`npx license-checker --summary` or equivalent) before adding it.
3. Build test-first where practical.
4. Run the gate: build, typecheck, lint, tests.
5. Checkpoint: mark the step's status below, and note any decisions made.
6. If a stop condition is hit, write it under Blockers and stop.

## Decisions (owner, 2026-11-23)

- Briefs' recommendations accepted for A1, A2, A4, A5, A6, A7, A8, A12; A11 = Three.js FBXLoader in v1.
- A3: step 1 uses libSQL through Payload only. A separate `index.db` (better-sqlite3) only if Optimizer measurements at step 3 or 5 show a real problem.
- A10: local commits allowed. No remote and no push yet; CI starts with one OS when a remote exists.
- A9: open. Synthetic fixtures until the owner's EULA check.

- Licensing (owner, 2026-11-24): the core stays **MIT-only**. No GPL code, including TrenchBroom, id Software tools/engine source and ericw-tools; Quake/TrenchBroom support is clean-room from public format docs (`docs/engines/quake.md`). Third-party artwork under CC BY/CC0 is allowed with in-app credit (`check:asset-licenses`).

## Loop guards

- License gate reads each package's actual LICENSE in `node_modules`; missing or unclear fails.
- "No code files parsed" is enforced by a grep/lint check, not only a rule.
- Area sessions stay idle; wake one only for its own step.
- On any usage or spend-limit error: stop and tell the owner. Cap: 3 iterations per step.

## Pre-loop safety checks

- Tests pass before the first iteration: **N/A.** The repo was empty on 2026-11-23, so iteration 1 creates the test harness and its gate covers this.
- `ECC_HOOK_PROFILE`: not set, so the default profile is active and hooks are not disabled.
- `git init -b main` was done on 2026-11-23. No commits yet.

## Status

| # | Status | Notes |
|---|---|---|
| 1 | **done** | Merged to `main`. Full gate PASS: typecheck, lint, 8 tests, no-code-parsing, licenses (51 shipped packages), package --dir, packaged smoke. Fixes: libSQL dropping busy_timeout after transactions (`src/lib/sqliteBusyTimeout.ts`); schema from committed migrations (push off). License: promise-limit replaced by MIT drop-in `vendor/promise-limit` (npm overrides); stackback no longer ships (test files excluded from tracing). Dev Node 24.20 < Payload's ^24.22.3 (warning only; Electron ships 24.22.3). |
| 2 | **done** | Merged to `main`. `src/storage/`: adapter types, per-OS path mapping (pure, tested for win32/darwin/linux on any OS: UNC, `\?\`, NFC, drive roots, escapes), read-only local adapter (list/stat/openRead/readBytes/hash; links reported, never followed; real-path containment; code files hash-only). New gate `check:fs-boundary`. 49 tests. Local-adapter tests ran on Windows only; macOS/Linux unverified until CI. Watching and ignore rules are step 3. |
| 3 | **done** | Merged to `main`. Built by the File IO session (classifier, ignore rules, chokidar watch + root health, `files`/`file-events` collections + migration, indexer with move detection, missing/reattach, mass-delete guard, overflow, root lost). Gate tests written independently by the Bug Fixing session (23 reconcile + 7 watcher, index==disk via plain fs). Fixed a step-2 bug the tests found: RelPaths now keep the real on-disk name; NFC moves into identityKey. 107 tests; watcher tests stable on 3 runs. Windows only. REST is read-only for both collections. |
| 4 | **done** | Merged to `main`. Built by File IO: collections folder-sources, assets, versions (auto-number per asset), tasks, threaded notes, field-definitions, tags, tag-assignments (derived, REST read-only), tag-overrides (own table); `src/model` customFields (Zod) and tags (applyDerivedTags / setTagOverride / effectiveTags). Gate tests by Bug Fixing (33). Lead decision: required custom fields are enforced on create and on updates that send customFields, so adding a required field never locks existing records. 166 tests. |
| 5 | **done** | Merged to `main`. Contract `docs/contracts/step-5-analysis.md`. File IO: FileAccess (safe sibling refs) + CacheStore. 2D Files: analysis runner, `file-metadata` collection, image analyzer (sharp + exifr, no GPS, 256px WebP thumbnails). 3D Files: glTF analyzer via bytes only (animations, skins/joints, morph targets, triangles incl. strips/fans, local bounds). Bug Fixing: 25 end-to-end gate tests on generated fixtures. Lead: wired gltfAnalyzer into defaults; GG_CACHE_DIR set by Electron. 285 tests. Not yet triggered by the running app: indexer + analyzePending need a runtime job (UI/step 7 work). |
| 6 | **done** | Merged to `main`. Contract `docs/contracts/step-6-engine.md`. Our own TS readers (A1): Godot .tscn/.tres and GameMaker .yy/.yyp (Engine-specific File Types), Unreal .uasset package summary (Materials); embedded code skipped, never stored; untrusted refs resolve only through FileAccess. Gate + 900 fuzz cases by Bug Fixing. Reviewed by the Godot, GameMaker and Unreal specialist sessions: fixed typed-array parsing, prototype-key counts, unbounded stored strings, content in error text, Unreal export-class detection and export entry sizes. Lead decisions: Unreal supported range legacy -8 / UE5 1000–1012 only until real files (A9); 1M-char line limit is Godot-only. 433 tests. Real-file checks wait on A9. |
| 7 | **done** | Merged to `main`. Contract `docs/contracts/step-7-preview.md`. File IO: runtime jobs (indexer + analysis start in the desktop app via GG_AUTOSTART, folder-source hooks), `/files/:id/raw` and `/sibling` (code 403, no SVG as image, Range), `/runtime/status`. Rendering: preview sources, Three.js mesh viewer, PixiJS sprite player. UX/UI: Mantine shell (overview, sources, files, detail with tag overrides). Bug Fixing: Playwright gate in the packaged app (sprite frames animate, Godot cube renders, PNG, code excluded + 403). Lead fixes: packaged server had absolute links into the repo since step 1 (now link-free copy, enforced); sharp DLLs missing; build traced the whole repo (turbopackIgnore hints, excludes); release/ pruned to 2 builds. 489 unit + 5 e2e tests. Windows only. |
| 7b | **done** | FBX (A11), contract `docs/contracts/fbx-support.md`: own binary-FBX scanner (3D Files) for tags/counts, FBXLoader preview in the window up to 128 MiB (Rendering), byte-built fixtures + fuzz (Bug Fixing), reviewed by the FBX Czar (fixed double Z-up rotation, empty-take `animated` false positive, Shape vertices counted as mesh, bad unit scale, 6.x accepted silently); files over 64 MiB analysed one at a time (2D Files). Owner samples: counts and bounds match FBXLoader; 359 MiB file analyses in about 1.2 s. 576 tests. |
| 8 | **done** | Merged to `main` with the UX backlog wave. Contract `docs/contracts/step-8-git.md`. Connections/Online: read-only local git (isomorphic-git via `gitFs` in src/storage; branches, tags, log, changed paths, commit→file/version links, GG-123 refs, worktrees; no emails stored), GitHub adapter + poller (device flow, ETag, rate-limit back-off, pause after failures, 'not configured' without a client id). Tokens only in Electron main via safeStorage over IPC (lead). Gate 47/47 + git e2e 4/4 by Bug Fixing. |
| 9 | **done** | Merged to `main` (2026-11-25). v1 completion wave: OBJ/STL/PLY, threaded notes, tasks, custom fields, UI review fixes, resizable/collapsible/drawer layout, a saved-views menu, real-repo tests under readOnlyGuard, an Open allowlist (with .map; QuakeC added to the code list), a poster listener fix, a follow-up reconcile plus settle-scan and rename-race fixes (watch tests 3 clean rounds), a request guard `src/proxy.ts` (loopback Host only, same-origin /api writes; live 403s in the packaged app). Gate on package 20261125012806: typecheck, lint (0 errors), 1206 unit tests (9 skipped), all 4 checks, smoke, e2e 122 passed / 5 skipped / 0 failed. The lead re-ran the static gates and unit tests: green. Windows only. |

## Parallel track

- UX backlog (owner list 2026-11-24): `.claude/plans/v1-ux-backlog.md`, built alongside step 8.

## Loop restart (2026-11-24, owner: "/loop-start until v1 is complete")

Pattern: sequential, safe mode. ECC_HOOK_PROFILE is unset (default profile, not disabled). Stop condition for this pass: step 9 merged to `main` with the full gate passing there. **Reached 2026-11-25.** (The pre-iteration test check was not green; iteration 1 fixed the watch tests.) Next wave after the merge: the integrations top 5 in `.claude/plans/v1-ux-backlog.md` (owner approved); it is outside this stop condition.

## Blockers

- A9 (engine fixtures, EULA) open; does not block steps 1–5.
