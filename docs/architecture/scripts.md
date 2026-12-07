# Scripts (`scripts/`)

The Node scripts that build, check, package and gate GameGrid. They are plain `.mjs` files run by npm scripts in `package.json` and by `.github/workflows/build.yml`. Checked against the code on 2026-12-07.

How the gate selects tests is in [CI](../ci.md); what the installer does is in [Windows installer](../installer.md). This page maps the files and does not repeat those.

## Main files and entry points

"Who runs it" names the npm script (`package.json` `scripts`) and the CI job (`.github/workflows/build.yml` unless said otherwise).

### Gate and test selection

| Script | What it does | Who runs it |
|---|---|---|
| `gate.mjs` | The local gate. Its steps (`gateNodes()`): `check:secrets`, `next typegen` then typecheck, lint, the static checks, `npm run build` then `package-dir.mjs` (when the selection needs a package), the unit tests, `check:licenses`, `smoke:packaged`, then e2e (a parallel group, then the one-at-a-time run). They run as a dependency graph (`GG_GATE_SERIAL=1`: the old order); each step's log goes to the git folder and is printed as a block when the step ends. The build skips Next's type check after the gate's own passed on the same files (`GG_GATE_TYPECHECKED`). Reuses the last package if its inputs hash (`SOURCES` list) is unchanged. Records the passing commit in the git folder. `step lint` / `step unit` runs one step for CI | `ci:local`, `ci:local:full`; CI `windows-checks` (`gate.mjs step lint`) and `windows-unit` (`gate.mjs step unit`) |
| `gate-graph.mjs` | The gate's scheduler: `runGraph()` starts each step when what it `needs` has passed (and what it must come `after` has finished), marks the steps behind a failure `not run (needs X)`, `verdict()` is a pass only if every step passed. No process is started here | `gate.mjs`; `tests/int/gate-graph.int.spec.ts` |
| `gate-lock.mjs` | One heavy job at a time per machine: a lock file in the temp folder that names its holder. Waiting jobs queue first come, first served: each keeps a ticket in `queueFolder()` (`<lock>.queue`) beside the lock, and only the oldest live ticket may take a free lock (`acquireLock()`, `readQueue()`). A ticket unmarked for `TICKET_EXPIRES_MS = 120_000`, or whose process is gone, is dropped; a lock whose process is gone is taken over. `run [--no-lock] -- <command>`. Skipped on CI (`skipsLock()`: `CI` or `GG_E2E_CI=1`) | `gate.mjs` (`withGateLock`); `smoke:installer` |
| `test-select.mjs` | Decides what to run for a set of changed files, from the rules in `tests/e2e/areas.json`. No dependencies, so it runs before `npm ci` | `gate.mjs`; CI `plan` job |
| `post-local-status.mjs` | Runs the local gate and, only if it passes, posts a success commit status "local gate (windows)" through the `gh` CLI. Never posts a failure. Sends counts and the check name only | `ci:local:report` |

### Source checks

| Script | What it does | Who runs it |
|---|---|---|
| `check-fs-boundary.mjs` | Fails if any file under `src/` outside `src/storage/` imports `fs`, `node:fs`, `fs/promises`, `graceful-fs` or `fs-extra`. `electron/` is not scanned | `check:fs-boundary`, `gate.mjs`; CI `windows-checks` |
| `check-no-code-parsing.mjs` | Scans `src/` and `electron/`. Code-file extensions (`.gd`, `.cs`, `.gml`, `.cpp`, `.glsl`, `.hlsl`, `.usf`, …; Godot 4 `.gdshader`/`.gdshaderinc` are carved out as visual shader assets per `docs/decisions.md` 2026-12-04) may appear as string literals only in `src/lib/codeFiles.ts`; no import of a code or shader parser library (tree-sitter, glslang, `@babel/parser`, acorn, ...); no such dependency in `package.json` | `check:no-code-parsing`, `gate.mjs`; CI `windows-checks` |
| `check-licenses.mjs` | After a build: `THIRD_PARTY_NOTICES.txt` must exist, be current and list every shipped package. Every shipped package's declared license must be on the allowlist and match its own license file, unless listed in `license-exceptions.json` | `check:licenses`, `gate.mjs`; CI `windows-build` |
| `check-asset-licenses.mjs` | Every folder under `src/` or `assets/` with asset files (svg, png, ico, webp, jpg, gif, ttf, otf, woff) needs a `CREDITS.md` naming each file and a `LICENSE*`, unless `CREDITS.md` says "Original work: GameGrid contributors (MIT)" | `check:asset-licenses`, `gate.mjs`; CI `windows-checks` |

### Build and packaging

| Script | What it does | Who runs it |
|---|---|---|
| `build-electron.mjs` | esbuild bundles `electron/main.ts`, `electron/preload.ts`, `src/jobs/workers/githubContent.worker.ts` and `electron/confirm-preload.ts` to `dist-electron/*.cjs` (Electron external), copies `electron/confirm` and `electron/splash` (plus the light and dark brand wordmarks) into `dist-electron/`, and writes the metafile for the notices | `build:electron` (part of `build`) |
| `prepare-standalone.mjs` | Copies `.next/static` and `public/` into `.next/standalone`; bundles each `src/jobs/workers/*.worker.ts` to `standalone/workers/*.cjs`; copies the DB writer files; removes Next's `@vercel/og` (MPL) and any `.env*` or `.db*` file | `build` |
| `package-dir.mjs` | `electron-builder --dir` into a fresh `release/<timestamp>`, written to `release/latest.txt`. Keeps the two newest builds | `package:dir`; CI `windows-build`, `untested-platforms` |
| `after-pack.mjs` | electron-builder `afterPack` hook (`package.json` `build.afterPack`). Refuses a missing or stale notices file, copies the standalone server into `resources/server` replacing every symlink with a real copy, and fails if a link is left | electron-builder, during `package:dir` and `package:installer` |
| `installer.mjs` | `build [--smoke-test]` makes the NSIS installer and portable Windows zip (`pruneInstallerOutput()` removes blockmaps, metadata and `win-unpacked` so `release/installer/` holds only `GameGrid-Setup-<version>.exe` and `GameGrid-<version>-win.zip`); `smoke` installs the test-only variant, checks it, uninstalls. See [installer](../installer.md) | `package:installer`, `installer:smoke-steps`, `smoke:installer`; CI `windows-installer` |
| `smoke-packaged.mjs` | Starts the packaged app in smoke mode (`GG_SMOKE_OUT`) with a temp userData. Checks the Next page, a Payload round trip through the single writer, WAL and busy timeout; that `GG_SINGLE_WRITER=off` refuses to start; that a failing writer stops at once; and that quitting during many writes closes cleanly | `smoke:packaged`, `gate.mjs`; CI `windows-build` |
| `release-notes.mjs` | `<tag> [--out file]`: fails unless `package.json` has the tag's version and `CHANGELOG.md` has a section for it; prints or writes that section | CI `windows-checks` (release only) and `windows-installer` |
| `release-tag.mjs` | `vX.Y.Z`: checks tag syntax, `HEAD` on `main`, a clean working tree, `release-notes.mjs`, and that the tag exists neither locally nor on `origin`; pushes `main` alone, creates the tag, and pushes only `refs/tags/vX.Y.Z` (printing the GitHub Actions URL) | `release:tag` (by hand) |

### Licenses and notices

| File | What it does | Who runs it |
|---|---|---|
| `third-party-notices.mjs` | Writes `.next/standalone/THIRD_PARTY_NOTICES.txt` (served at `/runtime/third-party-notices`): every non-dev installed package plus what the Next tracer or esbuild pulled in, and pinned upstream URLs, commits and SHA-256 checksums from `.github/lgpl-sources.json`. Exports `bundlesDir()`, `checkedSources()` and the checks `after-pack.mjs` uses | Last step of `build` |
| `license-texts/` | Standard license texts (Apache-2.0, CC0-1.0, GPL-3.0, LGPL-3.0, MIT, MPL-1.1, WTFPL) used when a package ships no license file | `third-party-notices.mjs` (`TEXTS`) |
| `license-exceptions.json` | The owner-decided exceptions for `check-licenses.mjs` (package pattern, license, reason, decision), e.g. sharp's bundled libvips | `check-licenses.mjs`, `third-party-notices.mjs` |

### Brand and bench

| Script | What it does | Who runs it |
|---|---|---|
| `build-icons.mjs` | Builds `assets/brand/icon.png` (256 px) and `icon.ico` (PNG images inside) from the brand mark. Results are committed | `icons` (by hand) |
| `brand-variants.mjs` | Builds the dark-theme wordmark: turns only the lettering white. Stops on an unexpected export | `brand:variants` (by hand) |
| `bench-jobs.mjs` | Benchmark, not a gate: request latency while the biggest sample FBX is analysed idle, in-thread, in a worker, or in a child process | None; `node scripts/bench-jobs.mjs [file.fbx] [--json]` |
| `bench-startup.mjs` | Startup benchmark against the packaged build (`release/latest.txt`), asserting >= 60% latency and file-open reduction vs v1.2.0 baseline | `bench:startup` |

## How data flows

1. `npm run build`: `next build`, then `prepare-standalone.mjs`, then `build-electron.mjs`, then `third-party-notices.mjs`. Both esbuild steps leave metafiles in `bundlesDir()` so the notices see bundled packages.
2. `npm run package:dir`: `build`, then `package-dir.mjs` runs electron-builder, whose `afterPack` hook is `after-pack.mjs`.
3. `npm run package:installer`: `build`, then `installer.mjs build`.
4. `gate.mjs` asks `test-select.mjs` for the selection, holds the `gate-lock.mjs` lock, runs the steps in the order above, and records a pass.
5. On GitHub, the `plan` job runs `test-select.mjs`; the other jobs run the npm scripts or `gate.mjs step`.

## Invariants and limits

- The storage boundary is enforced only by `check-fs-boundary.mjs`, for `src/`. `electron/` is outside it by design.
- "Code files are never parsed" is enforced by `check-no-code-parsing.mjs` over `src/` and `electron/`.
- No package or installer is made without a current notices file (`after-pack.mjs`, `check-licenses.mjs`).
- The packaged server has no symlinks (`after-pack.mjs`) and no `.env` or database file (`prepare-standalone.mjs`).
- `test-select.mjs`: past `MAX_RELATED = 150` changed files it runs all unit tests, because the Windows command line gets too long for `vitest related`.
- `package-dir.mjs` keeps only the two newest timestamped builds.

## How it is tested

- `tests/int/test-select.int.spec.ts`: `test-select.mjs`, and parts of `gate.mjs`, `post-local-status.mjs`, `package-dir.mjs` and `after-pack.mjs`.
- `tests/int/gate-lock.int.spec.ts`: `gate-lock.mjs`, including the ticket queue.
- `tests/int/third-party-notices.int.spec.ts` (and `tests/e2e/third-party-notices.e2e.spec.ts`): notices, `check-licenses.mjs`, `.github/lgpl-sources.json`, `license-exceptions.json`, `after-pack.mjs`.
- `tests/int/installer.int.spec.ts`: `installer.mjs`. `tests/int/release.int.spec.ts`: `release-notes.mjs`. `tests/int/release-tag.int.spec.ts`: `release-tag.mjs`. `tests/int/splash-assets.int.spec.ts`: `electron/splash/` assets copied by `build-electron.mjs`.
- Packaged-app e2e helpers (`tests/helpers/e2eApp.ts`, `tests/helpers/e2eCi.ts`): `waitForAppWindow()` waits past the startup splash window and ignores `/posters/` windows; `gpuArgs()` passes `--disable-gpu-shader-disk-cache` alongside SwiftShader flags so reusing `userData` across restarts on a secondary Windows display does not crash the GPU process.
- `tests/int/brand-icon.int.spec.ts`: `build-icons.mjs`, `brand-variants.mjs`.
- Worker bundling from `prepare-standalone.mjs`: `tests/int/quake-worker-bundle.int.spec.ts`, `quake-worker.int.spec.ts`, `analysis-quake-thumbnail.int.spec.ts`, helper `tests/helpers/markdownWorker.ts`.
- `check-fs-boundary.mjs`, `check-no-code-parsing.mjs`, `check-asset-licenses.mjs`, `build-electron.mjs` and `smoke-packaged.mjs` have no test file of their own; they are run as gate steps. `tests/e2e/areas.json` maps every script for selection.

## Known gaps

- `smoke:installer` (the installer smoke test) is not run by any CI job; only the installer build is.
- `bench-jobs.mjs` uses a forked Node process as a stand-in for Electron's `utilityProcess` (its own header says Electron is not installed there).

## Related docs

- [CI](../ci.md): test selection, suites, the gate lock, GitHub jobs, releases, the local status.
- [Windows installer](../installer.md)
- [Third-party notices](../third-party-notices.md)
- [Desktop shell](desktop.md)
