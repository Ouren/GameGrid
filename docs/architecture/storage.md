# Storage layer (`src/storage/`)

The storage layer is the only code in `src/` that may touch the filesystem. It mounts a user's folder source read-only, lists, stats, hashes and streams files under rules that keep reads inside the root and keep code files closed, and it also holds the few narrow readers and writers for GameGrid's own data. Checked against the code at commit 4c6cdd3 (2026-12-05).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/storage/index.ts` | Public surface. Re-exports types, errors and factories. `toAbs` is deliberately not exported. | Most callers (`src/indexer`, `src/runtime`, `src/preview`, `src/naming`, `src/audits`, `src/git`) |
| `src/storage/types.ts` | The contract: `RelPath`, `FolderSource`, `FileStat`, `MountedRoot`, `StorageAdapter`, watch types. No OS paths, fds or `fs.Stats` cross it. | Everything above the layer |
| `src/storage/local.ts` | `localAdapter`: the only adapter. `mount()` returns a `LocalRoot` with `list`, `stat`, `openRead`, `readBytes`, `hash`, `osPath`, `watch` (chokidar), `rootIdentity`, `unmount`. | `src/runtime/index.ts`, `src/runtime/shared.ts`, `src/preview/*`, `src/naming/active.ts` |
| `src/storage/paths.ts` | Pure per-OS path mapping: `rootFor()`, `toRel()`, `toAbs()`, `assertRelPath()`, `identityKey()`, `windowsNameIssues()`. Uses `path.win32` / `path.posix` explicitly. | `local.ts`, `gitFs.ts`, `fileAccess.ts`, the indexer, `src/app/(frontend)/sources/page.tsx` |
| `src/storage/fileAccess.ts` | `createFileAccess()`: reads by `files` record id, never by path. `get`, `openRead`, `readBytes`, `resolveSibling(s)`, `osPath`, `close`. `resolveRef()` sanitises untrusted references. | Analyzers (`src/analysis/*`), previews (`src/preview/*`), `src/runtime/shared.ts` (one shared instance) |
| `src/storage/cacheStore.ts` | `createCacheStore()`: derived bytes (thumbnails) in the app cache folder. `put` / `get` / `has` / `delete` by validated key. | `src/runtime/index.ts`, `src/runtime/shared.ts`, `src/analysis/types.ts` |
| `src/storage/ignore.ts` | `DEFAULT_IGNORE`, `buildIgnoreMatcher()`, `loadIgnoreMatcher()` (gitignore syntax via the `ignore` package). | `src/indexer/reconcile.ts`, `src/naming/evaluate.ts` |
| `src/storage/classify.ts`, `classify-table.ts` | `classify(rel)` by file name alone: `code`, `engine-binary` or `asset` plus an `assetType`. Tables `ASSET_TYPES` and `ENGINE_BINARY_TYPES`. Code extensions live in `src/lib/codeFiles.ts`. | `src/indexer/reconcile.ts` |
| `src/storage/appData.ts` | Finds GameGrid's own folders (`GG_USER_DATA_DIR`, `GG_CACHE_DIR`, `GG_LOG_DIR`, the `DATABASE_URL` file) so they are never a source, never listed, never watched. | `local.ts` at mount |
| `src/storage/appLog.ts` | `readAppLogTail(name)`: the end of one fixed log file (`server.log`) in `<GG_USER_DATA_DIR>/logs`. | `src/runtime/logs.ts` |
| `src/storage/appNotices.ts` | `readAppNotices(dir)`: reads the fixed file `THIRD_PARTY_NOTICES.txt`. | `src/runtime/notices.ts` |
| `src/storage/appFiles.ts` | `firstExisting(paths)`: the first app-shipped path that exists. | `src/lib/writerBackend.ts` |
| `src/storage/gitFs.ts` | `gitFs(source)`: a read-only, root-confined `fs` for isomorphic-git; `linkWorktree()` for linked worktrees. | `src/git/handle.ts`; `src/jobs/workers/git.worker.ts` (the git reader process) |
| `src/storage/processWatchdog.ts` | `PROCESS_WATCHDOG`: source of a watchdog thread that kills its own process past a memory cap (writing a marker to stderr) or a lifetime. Here because that source calls `node:fs`. | `src/jobs/workers/git.worker.ts` (see [jobs.md](jobs.md)) |
| `src/storage/projectConfig.ts` | `readRepoNaming(root)`: reads `.gamegrid/naming.json` at a source root. | `src/naming/active.ts`, `src/audits/naming.ts` |
| `src/storage/projectSettings.ts` | `updateProjectSetting()`: one key of `projects.settings`, read and written in one transaction. No filesystem use. | `src/naming/http.ts`, `src/tasks/actions.ts`, `src/components/app/auditActions.ts`, `src/preview/quakePaletteChoice.ts` |
| `scripts/check-fs-boundary.mjs` | The boundary gate (see below). | `npm run check:fs-boundary`, `scripts/gate.mjs`, `.github/workflows/build.yml` |

Some callers import submodules directly instead of `index.ts` (for example `@/storage/fileAccess` in `src/analysis/*`, `../storage/projectConfig` in `src/naming/active.ts`, `@/storage/appLog` in `src/runtime/logs.ts`). The header of `index.ts` says outside code imports from there only, so this is a soft rule.

## How data flows

1. A `folder-sources` doc becomes a `FolderSource` in `src/model/folderSources.ts` `toStorageSource()` (id, name, per-OS `mappings`, `caseSensitive`, `ignore`, `useGitignore`).
2. `local.ts` `localAdapter.mount()` resolves the root for this OS with `paths.ts` `rootFor()`, checks it is a folder (`RootUnavailableError` otherwise), probes case sensitivity with `probeCaseSensitive()` (stats the root under a case-flipped name, no writes), takes the real path, and refuses a root that holds app data (`appData.ts` `rootHoldsAppData()`, message `APP_DATA_MESSAGE`). It builds an `ownedMatcher()` so app-owned folders and the database file (with `-wal`, `-shm`, `-journal`) inside a root are skipped.
3. `LocalRoot.list()` is a hand-written, depth-first, streamed `fs.opendir` walker. It `lstat`s each entry with bigint stats (`toFileStat()`; `fileId` is `dev:ino` as exact strings), prunes excluded folders before entering them, reports links but never descends into them, reports unreadable folders through `onError` and skips entries that vanished mid-walk.
4. Reads (`openRead`, `readBytes`, `hash`, `osPath`) all pass `LocalRoot.readable()`: refuse code files (except for `hash` and `osPath`), refuse a path that is itself a link, resolve the real path and refuse anything outside the real root (`OutsideRootError`), and accept only regular files (`NotAFileError`).
5. `hash()` streams the file through `node:crypto` SHA-256 and returns `sha256:<hex>`.
6. `watch()` wraps chokidar with `followSymlinks: false`, `ignoreInitial: true`, `awaitWriteFinish` (default `writeFinishMs` 2000) and polling when `mode: 'poll'` (default interval 5000 ms). It passes on only `add`, `change`, `unlink`, `addDir`, `unlinkDir` as root-relative hints. The indexer treats them as hints only (see [indexer.md](indexer.md)).
7. Other areas read through `fileAccess.ts`. `createFileAccess()` loads the `files` record, checks it is present, a file and not code, mounts the record's source lazily (one cached mount per source, a failed mount is retried), and calls the root's read method with the stored `relPath`. `resolveSibling()` / `resolveSiblings()` run the untrusted ref through `resolveRef()`, then look the result up by `identityKey` in the index; only an indexed, present, non-code file comes back. `resolveSiblings()` queries in chunks of `SIBLING_CHUNK` (400).
8. Derived bytes go to `cacheStore.ts`. Keys are validated by `segmentsOf()`, resolved under the cache folder, and written to a temp file beside the target and then renamed.

## Invariants and limits

- **The boundary.** No file under `src/` outside `src/storage/` may import `node:fs`, `fs`, `fs/promises`, `graceful-fs` or `fs-extra`. `scripts/check-fs-boundary.mjs` walks `src/`, matches `from`, `import(`, `require(` and bare `import` lines against those module names, and fails with each offending line. `electron/` is not scanned (the script says it only touches the app's own userData folder). It runs as `npm run check:fs-boundary`, in `scripts/gate.mjs` and in CI (`.github/workflows/build.yml`).
- **User folders are read-only.** `MountedRoot` and `StorageAdapter` have no write methods (`types.ts`). `gitFs.ts` fails every mutating call with `EROFS`. The only writers in the layer are `cacheStore.ts` (app cache folder only) and `projectSettings.ts` (the database, not files).
- **Code files are never read.** `src/lib/codeFiles.ts` `isCodeFile()` is the single list (scripts, C/C++, QuakeC and non-Godot shader source; Godot 4 `.gdshader`/`.gdshaderinc` visual shader assets are carved out as assets per [../decisions.md](../decisions.md) 2026-12-04). `openRead` / `readBytes` throw `CodeFileRefusedError`; `fileAccess.ts` throws `CodeFileExcludedError` for `class: 'code'` records; `gitFs.ts` refuses to read them even inside a working tree. `hash()` may stream them as opaque bytes, and `osPath()` returns them so the shell can reveal them (`fileAccess.ts` flags `isCode` for the caller).
- **Paths.** `assertRelPath()` refuses NUL, backslashes, a leading `/`, drive letters, empty, `.` and `..` segments. The stored `relPath` keeps the real on-disk spelling; only `identityKey()` applies NFC and (on case-insensitive roots) lower case. Absolute paths from `osPath()` and `gitFs` are documented as never to be stored, logged or sent to a page.
- **Untrusted references** (`fileAccess.ts` `resolveRef()`): max 1024 chars; no URL scheme, `?` or `#`, control characters, backslash, absolute path, empty segment, trailing `.`/`..`, or climbing above the root. Checked before and after one round of percent-decoding.
- **Size caps.** `DEFAULT_MAX_READ_BYTES` = 64 MiB (`local.ts`, checked before and after the read). `MAX_RULES_BYTES` = 256 KiB per ignore file (`ignore.ts`). `MAX_REPO_CONFIG_BYTES` = 256 KiB for `.gamegrid/naming.json` (`projectConfig.ts`). `APP_LOG_MAX_BYTES` = 1 MiB tail (`appLog.ts`). Cache key `MAX_KEY_LENGTH` = 240 (`cacheStore.ts`). `gitFs` `readSmall()` reads at most 4096 bytes for a `.git` pointer file.
- **Links.** Never followed by `list()` or chokidar; reading a link is refused. `appLog.ts` and `projectConfig.ts` refuse links too; `appLog.ts` also checks the opened file is the same `dev`/`ino` it checked first.
- **Fixed names.** `appLog.ts`, `appNotices.ts` and `projectConfig.ts` take a fixed name, never a caller's path, so they cannot become general file readers. `projectConfig.ts` error messages are fixed text.
- **Code in strings counts.** `processWatchdog.ts` lives here because its eval'd source contains `require('node:fs')`, and the boundary script matches that line even inside a string.
- **gitFs.** Every path must resolve inside the root (lexically and by real path). `readFile` also refuses anything that is not a regular file or folder, because a named pipe or device would block the read for ever. In the packaged app `gitFs` is used inside a separate git reader process with time and memory limits (see [jobs.md](jobs.md)). `linkWorktree()` grants extra read-only roots only when the `.git` pointer names a real `<repo>/.git/worktrees/<name>` folder.
- **Ignore order** (`loadIgnoreMatcher()`): `DEFAULT_IGNORE`, then `.gamegridignore`, then `.gitignore` if `useGitignore`, then the source's own patterns. Bad patterns are skipped. Case follows the root.

## How it is tested

- `tests/int/storage-paths.int.spec.ts`: `rootFor`, `toRel`, `toAbs`, `assertRelPath`, `identityKey`, `windowsNameIssues`.
- `tests/int/storage-local.int.spec.ts`: mount, list, stat, reading refusals, hash.
- `tests/int/fileaccess.int.spec.ts`: `resolveRef` (pure), `CacheStore`, `FileAccess`.
- `tests/int/storage-gitfs.int.spec.ts`: `gitFs`, including linked worktrees. `tests/int/git-worker.int.spec.ts` runs `gitFs` inside the git reader process against hostile repositories.
- `tests/int/ignore.int.spec.ts`, `tests/int/classify.int.spec.ts`: defaults, rule order, bad input; the classifier table.
- `tests/int/app-data-guard.int.spec.ts`: sources that contain, are, or sit inside app data.
- `tests/int/os-path.int.spec.ts`: the OS path never leaks. `tests/int/logs.int.spec.ts` covers `appLog.ts`; `tests/int/third-party-notices.int.spec.ts` covers the notices route; `tests/int/project-settings.int.spec.ts` covers `updateProjectSetting`.
- `tests/stress/readbytes-stress.ts`: a manual stress harness for large reads plus database work (run with `tsx`, not in CI).
- e2e: `tests/e2e/areas.json` lists `src/storage/**` under `ciRunAll`, and maps single files to suites (for example `gitFs.ts` to `git`, `git-root`; `appLog.ts` to `top5`).
- No test exercises `scripts/check-fs-boundary.mjs` itself; it is a gate script.

## Known gaps

- The boundary script checks only fs module names. It does not check `chokidar`, `fdir` or `@parcel/watcher`, which `docs/areas/file-io.md` rule 1 lists, and it matches one line at a time, so an import whose module string sits on the line after `from` is not caught (read from the script, not tested). There is no ESLint `no-restricted-imports` rule (`eslint.config.mjs` has none), although file-io.md §8 planned one.
- Unreadable folders: their contents get no new record and files already indexed under them are left intact (not marked missing), while `reconcileRoot()` reports `unreadableTotal` and `unreadableFolders` to `/sources` (see [indexer.md](indexer.md)).
- `list()` stats entries one at a time. The bounded concurrency in file-io.md §3 (about 32 local, 4 network) is not built.
- Differences from `docs/areas/file-io.md` (a pre-code design):
  - `RelPath` is not NFC-normalised; only `identityKey` is.
  - `FolderSource` has no `watchMode`, `pollIntervalMs` or `followLinks`; it has `useGitignore`. Following links is not built (planned as opt-in).
  - Traversal is a hand-written `opendir` walker, not fdir.
  - Watch events carry no `stat`. `rootLost`, `rootRestored` and `overflow` are indexer events, not adapter events.
  - `MountedRoot` adds `caseSensitive`, `osPath`, `rootIdentity` and watch options.
  - `classify(rel)` takes no ignore callback and has no `ignored` class; ignored files never reach it.
  - The code list lives in `src/lib/codeFiles.ts`, not `classify-table.ts`. It adds `.qc`, `.qh`, `.hh` and `.hxx`.
  - `DEFAULT_IGNORE` leaves out Unity `Library/`, `Temp/` and `Obj/` on purpose (comment in `ignore.ts`), and adds a `.git` file entry. Godot `*.import` sidecars index as `assetType: 'other'` and stay in the index; the app hides them (and Unity `.meta`, `Library/`) at query time, see [engine-files.md](engine-files.md).
  - There is no `Offline` or `TooLarge`-style error family. Not-present records give `FileNotFoundError`, oversize gives `FileTooLargeError`.
  - There is no `gamegrid-file://` protocol; bytes are served by HTTP routes (see `docs/contracts/step-7-preview.md` §2).
- Differences from `docs/contracts/step-5-analysis.md` §1-2: `FileAccess.get()` throws `CodeFileExcludedError` / `FileNotFoundError` for a code or not-present record, and returns null only when no record exists. The contract shows `get` simply returning the doc. `resolveSiblings()` and `osPath()` are additions. `CacheStore` matches the contract, plus a key length cap and atomic writes.

## Related docs

- [../areas/file-io.md](../areas/file-io.md): the design (written before the code; differences above)
- [../contracts/step-5-analysis.md](../contracts/step-5-analysis.md) §1-2: FileAccess and CacheStore
- [../contracts/step-7-preview.md](../contracts/step-7-preview.md) §2: file byte routes
- [../contracts/step-8-git.md](../contracts/step-8-git.md): local git, which uses `gitFs`
- [../contracts/naming-and-audits.md](../contracts/naming-and-audits.md) §4: `.gamegrid/naming.json`
- [../contracts/integrations-top5.md](../contracts/integrations-top5.md) §1: the log reader
- [../areas/shader-files.md](../areas/shader-files.md): shader extensions as code files
- [../agents/security.md](../agents/security.md)
- [indexer.md](indexer.md), [jobs.md](jobs.md)
