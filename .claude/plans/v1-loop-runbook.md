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
| 1 | gate green except licenses | Branch `v1/step-1-scaffold`. typecheck, lint, tests (3), no-code-parsing, package --dir and packaged smoke all PASS. License gate fails only on 2 PENDING owner decisions (promise-limit, stackback: license declared in package.json only). Fixed: libSQL drops busy_timeout after each transaction (`src/lib/sqliteBusyTimeout.ts` + regression test); packaged DB had no tables (schema now from committed migrations, push off). Dev Node 24.20 < Payload's ^24.22.3 (warning only; Electron ships 24.22.3). |
| 2 | pending | |
| 3 | pending | |
| 4 | pending | |
| 5 | pending | |
| 6 | pending | |
| 7 | pending | |
| 8 | pending | |

## Blockers

- A9 (engine fixtures, EULA) open; does not block steps 1–5.
- Step 1 license gate: owner to accept or reject promise-limit (ISC) and stackback (MIT), whose licenses are declared only in package.json (`scripts/license-exceptions.json`).
