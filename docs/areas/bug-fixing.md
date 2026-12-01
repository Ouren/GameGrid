# Area: Bug Fixing (quality system)

> **Status (2026-11-30): original plan, written before the code.** How testing works today is in [docs/ci.md](../ci.md) and the "How it is tested" section of each page in [docs/architecture/](../architecture/README.md).

Owner area: Bug Fixing. Status: draft, 2026-11-23. Sources: `docs/context.md` (copy of `gamegrid-context-package.md`) and `.claude/plans/v1-loop-runbook.md`.

No code exists yet. This doc defines how GameGrid finds, records, fixes and keeps fixed its bugs, and how the loop's gates enforce that.

## 1. Scope

In scope:
- The test stack: unit, integration, and Electron end-to-end tests.
- Fixture repositories of sample assets, and the rules for adding to them.
- Fuzz tests and malformed-file corpora for engine and 3D parsers.
- Local-only logging and crash capture. No telemetry.
- Bug triage, labels, and severity.
- The definition of done for a fix.
- How each runbook gate checks the above.

Out of scope: feature design (other areas), performance tuning beyond "doesn't hang", release packaging, and security review of the GitHub adapter beyond the "no real tokens" check.

## 2. Test stack

All licenses must be confirmed with the license check (section 8) when each tool is installed. Versions are not pinned here.

| Layer | Tool | License | Use |
|---|---|---|---|
| Unit and integration runner | Vitest | MIT | All TS tests. Node environment for core, jsdom for components. |
| DOM environment | jsdom | MIT | Component tests. |
| Component tests | @testing-library/react, @testing-library/user-event | MIT | Mantine/React components, without snapshot-heavy tests. |
| Property and fuzz tests | fast-check | MIT | Generated inputs for parsers, path mapping, Zod field defs, and tag merge. |
| HTTP mocking | msw (Mock Service Worker) | MIT | Mocked GitHub API for step 8. No live network in tests. |
| In-memory fs (optional) | memfs | Unlicense | Storage-adapter unit tests only. Real temp dirs are preferred for scan tests. |
| Electron E2E | Playwright (`_electron` API) | Apache-2.0 | Launch the packaged-dev app, drive the UI, take screenshots (step 7). The Electron API is marked experimental, so pin the version. |
| Coverage | @vitest/coverage-v8 | MIT | Coverage report. Used as a signal, not as a gate number (see section 7). |
| Lint | ESLint + typescript-eslint | MIT | Includes the `no-restricted-imports` rule for `fs` outside the adapter (step 2). |
| Typecheck | TypeScript (`tsc --noEmit`) | Apache-2.0 | Every gate. |
| License check | license-checker (or license-checker-rseidelsohn) | BSD-3-Clause | Every gate. Fails on GPL, AGPL, LGPL in the core, SSPL, unknown, or UNLICENSED. |

Rejected: Jest (fine license-wise, but a second runner adds nothing next to Vitest and Next), Spectron (deprecated), and Cypress (weak Electron support). WebdriverIO is the fallback if Playwright's Electron support breaks on a future Electron major.

Layers:
- **Unit:** pure functions and modules. Path mapping, tag derivation, override merge, Zod field-def validation, each parser on its fixtures. No disk, no network, no SQLite. Target: whole suite under 30 s.
- **Integration:** real SQLite in a temp file (WAL and busyTimeout set, as in production), real temp folders, the real storage adapter. Covers Payload write/read round trips, scan then index against a fixture tree, watcher events (add, change, delete, rename), and re-analysis against stored overrides.
- **E2E:** Playwright launches Electron against a temp data dir and a copy of a fixture project. Few tests, each a user journey: open project, see the asset grid, open a sprite preview, open a GLB preview, add a note, add a tag override, re-scan, and check the override is still there.

Every test runs offline. Tests that need the network are a bug.

## 3. Fixture repositories

Fixtures live in the repo at `test/fixtures/`, small enough to commit:

```
test/fixtures/
  projects/          # whole sample project trees for scan/index and E2E
    godot-mini/      # .tscn, .tres, glTF mesh, PNG sprite, plus a .gd file that must be ignored
    gamemaker-mini/  # .yyp, sprite .yy with PNG frames, a room .yy, plus a .gml that must be ignored
    unreal-mini/     # tiny .uasset files, a .umap (metadata only)
    mixed-3d/        # GLB, glTF+bin, FBX, OBJ+MTL, STL, PLY, plus Tier 3 track-only files (.ma, .blend stand-ins)
  gltf/              # one GLB per tag: animated, skinned, morphs, static, multi-primitive, non-triangle modes
  repos/             # git fixture repos, built by a script at test time (not committed as nested .git)
  malformed/         # seed corpus for fuzzing, grouped by format (section 4)
  expected/          # golden JSON: expected tags and metadata per fixture
```

Rules:
- **Provenance and license for every file.** Each fixture folder has a `FIXTURES.md` listing source, author, and license. Accept only files we made ourselves, CC0, or files under MIT/Apache-compatible terms. Khronos glTF-Sample-Assets models are licensed per model, so check each one before copying it in.
- **No Autodesk FBX SDK output from unknown sources, and no files exported from proprietary engines unless the owner made them** (see open question Q3).
- **Size budget:** under 20 MB total committed, no single file over 2 MB. Larger corpora go in an optional, git-ignored download that tests skip when it's missing.
- **Code-file sentinels:** every engine project fixture includes a script or shader file. Tests assert the indexer tracks it as a file at most, and never calls a parser or previewer on it.
- **Golden files** in `expected/` change only in a commit that explains why the expected tags changed.
- **Git fixture repos** are built by a script (`test/fixtures/repos/build.ts`) with fixed author, dates, and messages, so commit hashes are deterministic.

## 4. Fuzz tests for malformed files

Constraint from the package: engine-file parsing is untrusted input and must fail safely.

"Fail safely" means, for any input bytes:
1. No crash of the main, utility, or renderer process, and no unhandled promise rejection.
2. Returns a typed result: `{ ok: true, data }` or `{ ok: false, error: { code, message } }`. Never throws past the parser boundary.
3. Finishes within a time limit (default 2 s per file) and a memory limit. Parsers run in a worker or utility process that can be killed.
4. No partial writes. A failed parse records the file as `parse_failed` with the error code, keeps its file metadata (path, size, checksum), and leaves existing tags and overrides untouched.
5. No path escapes. A file that references other paths (glTF `uri`, OBJ `mtllib`, Godot `res://`, GameMaker frame paths) can't cause reads outside the project root. Resolution goes through the storage adapter.

Formats covered: .tscn, .tres, .yy, .yyp, .uasset (header only), GLB, glTF JSON, FBX (binary and ASCII), OBJ, MTL, STL (binary and ASCII), PLY, and image headers fed to exifr and sharp.

Approach:
- **Property tests (fast-check), run in CI on every gate:** structured mutators per format. Truncate at a random offset, flip bytes, set length fields to huge or negative values, use deep nesting, wrong encodings and BOMs, huge counts (accessor `count: 2^31`), cyclic references (glTF node cycles, Godot sub-resource loops), duplicate IDs, and NaN/Infinity in bounds. Fixed seed in CI. 200 runs per format per gate.
- **Seed corpus** in `test/fixtures/malformed/<format>/`: hand-made bad files plus every input that ever caused a bug. Each one is a permanent regression case.
- **Long fuzz (optional, local, not a gate):** the same properties with a random seed and 10k+ runs, run by hand before a release. A failing seed is shrunk by fast-check and committed to the seed corpus.
- **Native-code parsers (ufbx via WASM, sharp/libvips):** fuzz through the JS binding inside a killable worker. A crash of the worker must be reported as `{ ok: false, code: 'PARSER_CRASHED' }`.
- `.umap` gets no parser fuzzing, because it has no parser. Instead, a test asserts that no content parser is ever called for `.umap`.

## 5. Logging and crash capture (local only)

Rule: **nothing leaves the machine.** No telemetry, analytics, remote error reporting, or crash upload, opt-in or not, in v1.

- **Logger:** one logger module used by the main process, the Next/Payload server, and workers. Recommended: pino (MIT) on the server side and electron-log (MIT) for main and renderer. Choose one in step 1 (Q2).
- **Location:** the per-OS app data dir from `app.getPath('logs')`, resolved through the storage adapter. Rotating files: 5 files of 10 MB.
- **Format:** JSON lines with time, level, process, module, and message. Errors include stack and a correlation id per scan or analysis job.
- **Redaction:** never log file contents, GitHub tokens, OAuth codes, or note text. User paths are allowed (they are needed for debugging and stay local). A unit test feeds a fake token through the logger and asserts it is redacted.
- **Crash capture:** Electron `crashReporter.start({ uploadToServer: false })` writes minidumps to the local crash dir. Main-process `uncaughtException`/`unhandledRejection` handlers and renderer error boundaries write a crash record (JSON) next to the logs. On next launch the app shows "GameGrid closed unexpectedly", with buttons to open the folder or copy a report.
- **Bug report bundle:** a menu item, "Help > Create bug report", builds a zip locally with the last logs, crash records, app/OS/Electron versions, and the project's settings minus secrets. It opens the folder. The user decides whether to attach it to an issue. The app never uploads it.
- **Gate check:** a test greps the built bundle and the dependency tree for known telemetry SDKs (Sentry, Bugsnag, Segment, PostHog, Datadog RUM, and others) and for Electron's `uploadToServer: true`. Any hit fails the gate. An E2E test runs a session with network requests logged and asserts no request goes to a non-local host, except mocked GitHub calls.

## 6. Triage and labels

Tracker: GitHub Issues on the GameGrid repo (Q1). Templates: bug report (steps, expected, actual, version, OS, bug-report bundle attached by the user) and parser failure (format, engine version, file only if the reporter owns it and agrees to share it).

Labels:
- **Type:** `bug`, `regression`, `crash`, `data-loss`, `security`, `license`.
- **Severity:**
  - `sev:1` Data loss or corruption (index or overrides lost, user files written), crash on start, a security hole, or a license violation. Stops the loop. Fixed before any other work.
  - `sev:2` A core flow is broken with no workaround (scan, preview, tags, notes, git).
  - `sev:3` Broken, but there's a workaround, or the bug is limited to one format or OS.
  - `sev:4` Cosmetic or minor.
- **Area:** `area:shell`, `area:storage`, `area:scan`, `area:data-model`, `area:tags`, `area:parsers`, `area:preview`, `area:git`, `area:notes`, `area:ui`.
- **OS:** `os:win`, `os:mac`, `os:linux`.
- **State:** `needs-repro`, `repro-fixture-added`, `blocked`, `wontfix`, `duplicate`.

Triage steps:
1. Reproduce. If it can't be reproduced, label `needs-repro` and ask for the bundle.
2. Set type, severity, area, and OS.
3. Reduce the repro to a fixture or a test input. Label `repro-fixture-added`.
4. Link to the runbook step whose area it is.

Any bug that touches user overrides, user files on disk, or the license check is `sev:1`, whatever its visible impact.

## 7. Definition of done for a fix

A fix is done only when all of these hold:
1. **A regression test exists and fails without the fix.** Show it fail against the unfixed code (in the PR description or the checkpoint note), then pass with the fix. No regression test means the fix is not done. The only exception is a fix that can't be tested automatically (for example an OS dialog). That needs a written reason and the owner's OK.
2. The test sits in the lowest layer that catches the bug: unit if possible, integration if it needs SQLite or disk, E2E only for UI flows.
3. Parser bugs: the triggering input (minimized) is added to `test/fixtures/malformed/<format>/`, with a note in its `FIXTURES.md`.
4. The full gate for the affected step passes (section 8), plus every earlier step's tests.
5. No new dependency, or the new dependency passed the license check.
6. No change to override semantics, unless the bug is in them, in which case there's an explicit test that re-analysis keeps overrides.
7. The issue is closed with a link to the commit and the name of the test.

Coverage is a report, not a gate. Bug-dense modules (parsers, tag merge, path mapping) should reach 90% branch coverage, and this is reviewed by hand.

## 8. Gates and how they enforce quality

Every gate runs, in order: `npm run build`, `tsc --noEmit`, `eslint`, `vitest run` (unit + integration + property tests with a fixed seed), the license check, the no-telemetry check, and the step's own checks below. Any failure fails the gate. The runbook rule stands: the same gate failing 3 iterations in a row stops the loop.

| Step | What this area adds to its gate |
|---|---|
| 1 Scaffold | Test harness exists: Vitest, Playwright Electron smoke test (app starts, window loads, no console errors). Logger and local crash capture wired with `uploadToServer: false`. License check script and no-telemetry check exist and pass. Redaction test passes. |
| 2 Storage adapter | Path mapping property tests (win/mac/linux, UNC, drive letters, case, `..` traversal attempts rejected). Lint rule bans `fs`/`node:fs` imports outside the adapter. |
| 3 Scanning + indexing | Integration tests on `test/fixtures/projects/*` copies in temp dirs: add, change, delete, rename; index matches disk. Code-file sentinels are tracked but never parsed. |
| 4 Data model + tags | Property test: for any sequence of analyses and overrides, re-analysis never changes an override. Bad field defs rejected by Zod (generated invalid defs). |
| 5 Metadata + glTF tags | `test/fixtures/gltf/*` produce exactly the tags in `expected/`. Fuzz GLB/glTF, plus image headers for exifr and sharp. |
| 6 Engine parsers | Fixture tests per format. Fuzz tests pass on every format (section 4). `.umap` content parser never called. No code-file parser exists or is called. |
| 7 Preview | Playwright screenshots of the GameMaker sprite and Godot mesh fixtures. Compare to baselines with a pixel tolerance. A malformed file shows an error tile, not a blank or crashed renderer. |
| 8 Local git + GitHub | Tests against script-built fixture repos. GitHub adapter tested only against msw mocks. Secret scan of the repo (no real tokens). Tokens never appear in logs (redaction test extended). |

Bug fixes after a step is merged must also re-run all earlier steps' tests. The suite is cumulative.

## 9. Mapping to runbook steps

- Steps 1 and 2 set up the whole system: harness, logging, crash capture, license and telemetry checks, and the `fs` lint rule.
- Steps 3, 4 and 5 add fixtures and golden files, the override property test, and glTF fuzzing.
- Step 6 is where most fuzzing lives.
- Step 7 adds visual regression.
- Step 8 adds mocked network and secret checks.
- "Every iteration" item 3 (test-first) is where the definition of done applies to bugs found during the loop.

## 10. Open questions for the owner

1. **Q1 Tracker:** GitHub Issues on the public repo, or a private tracker until 1.0? This affects whether bug-report bundles may hold paths at all.
2. **Q2 Logger:** pino + electron-log, or electron-log alone (fewer dependencies)?
3. **Q3 Proprietary-engine fixtures:** may we commit tiny .uasset/.umap and GameMaker files that you export yourself? The EULA questions in context section 6 apply. Until you answer, those fixtures stay git-ignored and their tests skip.
4. **Q4 CI:** do gates run only locally in the loop, or also on GitHub Actions (Windows, macOS, Linux)? Path mapping and watcher bugs are OS-specific, and the E2E and screenshot tests need all three OSes.
5. **Q5 Screenshot baselines:** baselines per OS, or one Linux baseline with a looser tolerance?
6. **Q6 Crash dialog:** is "open folder / copy report" enough, or do you want a pre-filled GitHub issue link (opens the browser, uploads nothing)?
7. **Q7 Fuzz budget:** is 200 runs per format per gate acceptable for gate time, with long fuzz only before releases?
