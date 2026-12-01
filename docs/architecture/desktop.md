# Desktop shell (Electron main, preload, GitHub broker)

The Electron main process starts the server, opens the one GameGrid window, and keeps everything a page must never hold: OS paths, the shell, and GitHub tokens. Checked against the code at commit 07211b7 (2026-11-30).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `electron/main.ts` | Starts the server `utilityProcess`, waits for health, opens the window, runs the background poster window, registers the IPC handlers, holds the quit. Also smoke mode (`GG_SMOKE_OUT`) | Electron, via `dist-electron/main.cjs` (built by `scripts/build-electron.mjs`) |
| `electron/preload.ts` | Exposes the fixed `window.gamegrid` API to the page with `contextBridge` | The main window (`webPreferences.preload`) |
| `electron/origin.ts` | `isAppOrigin()`: is a URL a page of our own server (parsed origin, `http:` only, no userinfo) | `main.ts`: navigation guards and every IPC handler |
| `electron/openable.ts` | `isOpenable()`: allowlist of extensions that "Open with default app" accepts | `main.ts` `shellAction()` |
| `electron/startup.ts` | `healthOrExit()` (fail as soon as the server stops) and `startupFailure()` (the error box text) | `main.ts` startup and smoke |
| `electron/shutdown.ts` | `stopServer()`: send the shutdown message, kill after a cap | `main.ts` `will-quit` |
| `electron/windowKeys.ts` | `windowKeyAction()`: zoom and full-screen keys for the packaged app, which has no menu | `main.ts` `addWindowKeys()` |
| `electron/plainLog.ts` | `plainText()`: strips terminal colour codes before lines reach `logs/server.log` | `main.ts` `startServer()` |
| `src/desktop/githubBroker.ts` | `createGithubBroker()`: device-flow sign-in, refresh, sign-out, and GET-only API requests. Tokens never leave it | `main.ts` `githubBroker()` |
| `src/desktop/githubAccountStore.ts` | `createAccountStore()`: one encrypted file of accounts and tokens in userData | `githubBroker.ts` |
| `src/desktop/githubClientId.ts` | `createClientIdSetting()`: the GitHub App client id in `userData/github-config.json`, or `GG_GITHUB_CLIENT_ID` | `githubBroker.ts` |
| `src/desktop/githubMockBase.ts` | `decideMockBase()`: the one way to point the broker at a local mock (e2e only) | `main.ts` `githubBroker()` |
| `src/desktop/ipcBroker.ts` | Both halves of the server-to-main IPC: `OPS` allow-list, `handleBrokerMessage()` (main), `createIpcBroker()` (server) | `main.ts`; `src/payload.config.ts` (server side) |
| `src/desktop/lifecycle.ts` | `SHUTDOWN_MESSAGE` and the drain/stop time limits shared by both processes | `electron/shutdown.ts`, `src/desktop/shutdown.ts` |
| `src/desktop/shutdown.ts` | `listenForShutdown()`: the server's half of quitting (stop writes, close the DB, exit) | `src/payload.config.ts` `onInit` |

## How data flows

**Start-up** (`main.ts`, `app.whenReady()`):
1. `app.requestSingleInstanceLock()`. A second instance quits, so two processes never share one SQLite file.
2. `setPackagedMenu()` runs before `ready`: packaged builds get no menu (macOS keeps only the app and edit menus).
3. `startServer()` calls `singleWriterEnabled()` first, so `GG_SINGLE_WRITER=off` is refused in the main process where an error box can say why (`src/lib/writerMode.ts`).
4. `freePort()` listens on port 0 on `HOST = '127.0.0.1'` and takes the port the OS gives.
5. `utilityProcess.fork()` runs the Next standalone `server.js` (packaged: `resources/server`; dev: `.next/standalone`). The env sets `HOSTNAME=127.0.0.1`, `PORT`, `DATABASE_URL` (`userData/gamegrid.db`), `PAYLOAD_SECRET` (from `payloadSecret()`, a per-install random file `userData/payload-secret`, mode 0600), `GG_CACHE_DIR` (`userData/cache`), `GG_USER_DATA_DIR`, `GG_MAIN_TOKEN`, `GG_AUTOSTART=1`, `GG_WORKER_DIR` and `NEXT_TELEMETRY_DISABLED=1`.
6. The server's stdout and stderr go through `plainText()` into `userData/logs/server.log`.
7. `healthOrExit(waitForHealth(base), serverExited)` polls `/health` every 300 ms for up to 90 s, and fails at once if the server exits.
8. `createWindow()` then `startPosterLoop()`. On any failure, `startupFailure()` builds an error box that names the log file but never quotes it, and the app exits 1.

**The window** (`createWindow()`): 1280x800, `minWidth` 1024, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, DevTools only when unpackaged. `will-navigate` keeps the window on `isAppOrigin()` URLs; other `https://` links and every `window.open` go to `shell.openExternal()`, and the in-app open is denied. Closing the window quits the app.

**Preload IPC surface** (`electron/preload.ts`), all `ipcRenderer.invoke`:
- `pickFolder()` -> `gamegrid:pick-folder`: native folder dialog; returns the folder the user chose.
- `openFile(id)` / `revealFile(id)` -> `gamegrid:open-file` / `gamegrid:reveal-file`.
- `openLogFolder()` -> `gamegrid:open-log-folder`: opens only `userData/logs`, takes no arguments.
- `githubSetClientId(id)` -> `gamegrid:github-set-client-id`: main shows a native warning dialog with the id; only the user's click saves it. Also requires the sender to be the main frame.

Every handler checks that the sender is a GameGrid window and that `event.senderFrame.url` passes `isAppOrigin()` (the log-folder handler compares parsed origins directly).

**Open and reveal** (`main.ts` `shellAction()`):
1. The page passes a file id only. Main fetches `/files/:id/os-path?purpose=open|reveal` with header `x-gg-main-token` = `MAIN_TOKEN` (32 random bytes per launch).
2. The server route (`src/runtime/osPath.ts` `handleOsPath()`) compares the token in constant time; anything else is a plain 404. It returns 403 for opening a code file.
3. Main requires an absolute path, then for `open` checks `isOpenable()`, then calls `shell.openPath()`; for `reveal` it calls `shell.showItemInFolder()`. With `GG_TEST_SHELL=record`, calls are written to `userData/shell-calls.json` instead.

**GitHub broker** (tokens stay in main):
1. The server builds a broker with `createIpcBroker()` (only when `hasDesktopParent()`, `src/payload.config.ts`) and sends `{ channel: 'gamegrid', id, op, arg }` over the utilityProcess port.
2. Main's `server.on('message')` accepts only `isBrokerMessage()` messages, whose `op` must be a key of `OPS`: `github.isConfigured`, `github.accounts`, `github.signIn.start|poll|cancel`, `github.signOut`, `github.request`. No op reads, writes or refreshes a token or changes the client id.
3. `handleBrokerMessage()` never throws; a failure is only a `GitHubError` kind, never response text.
4. `request()` refuses any method but `GET` and any `body`. `apiUrl()` requires a path on `https://api.github.com` that matches `ROUTES` (user, installations, repos or `/repositories/<id>`, commits, issues, pulls, labels, milestones, assignees, issue comments). No file contents, git objects or archives.
5. `exchange()` sets `redirect: 'manual'` and a timeout; `readCapped()` caps the body. `parseJson()` drops `temp_clone_token`. `toResponse()` returns only `RESPONSE_HEADERS` (`src/github/broker.ts`), and flags rate limits.
6. Refresh: early when the token expires within `REFRESH_EARLY_MS`, or once after a 401. One refresh per account at a time (`refresh()`), and the new pair is saved before it is used.
7. Sign-in is GitHub's device flow (`startSignIn()`, `pollSignIn()`); no client secret. Poll interval is enforced in main. v1 has one account, `DEFAULT_ACCOUNT_ID = 'github-app:default'` (`known()`).

**Account store** (`githubAccountStore.ts`): accounts live in `userData/github-accounts.bin`, the whole JSON encrypted with Electron `safeStorage`. Without OS encryption, `read()` throws `store_unavailable` and nothing is saved. `write()` writes a `.tmp` (mode 0600), reads it back, then renames (up to `RENAME_TRIES = 5` on `EPERM`/`EACCES`/`EBUSY`). The older single-token `github-token.bin` is migrated on first use and removed only after the new file is read back. An unreadable store is set aside (`.unreadable`) only on sign-in or sign-out (`recover()`). `erase()` deletes every token file; files it could not delete are emptied and retried in `flush()`.

**Quit and drain**:
1. The window's `close` is held by `saveBeforeClose()` until `window.ggFlushPrefs()` resolves, at most `SAVE_ON_CLOSE_MS = 5000`.
2. `will-quit` is prevented once. `stopServer()` posts `SHUTDOWN_MESSAGE` and kills the server after `SERVER_STOP_MS` (= `SERVER_DRAIN_MS` + 1500 = 6500 ms). In parallel, `github.flush()` retries owed token writes or deletions, capped at the same time.
3. In the server, `listenForShutdown()` runs once: `stopWrites()`, `client.close()`, `writerClosed()` within `SERVER_DRAIN_MS = 5000`; exit 0, or 1 if it ran over.
4. Main notes how the server ended in `server.log` (synchronously) and calls `app.exit(0)`.

**Poster loop** (`startPosterLoop()`): a hidden sandboxed 512x512 window renders one 3D poster at a time from `/runtime/posters/pending`. Waits: `IDLE_MS = 30_000`, `BUSY_MS = 2_000`, `PER_POSTER_MS = 60_000` per render. Failures are posted to `/runtime/posters/failed`.

## Invariants and limits

- The server binds `127.0.0.1` on a random port; `isAppOrigin()` is the only test of "our page", and it is `''`-safe before the server starts (nothing passes).
- Pages never see an OS path except the folder the user picked. Open is an allowlist (`OPENABLE` in `electron/openable.ts`); trailing dots and spaces are trimmed, `:` (alternate data streams) and names without an extension are refused. Code files can be revealed, never opened.
- Tokens are never written to SQLite, logs or plain files, and never returned over IPC (`githubBroker.ts` header). `src/runtime/logs.ts` also redacts `GG_MAIN_TOKEN` and `PAYLOAD_SECRET`.
- The mock base (`decideMockBase()`) needs all of: `GG_E2E=1`, `GG_GITHUB_MOCK_BASE` exactly `http://127.0.0.1:<port>` or `http://[::1]:<port>`, and a `GG_USER_DATA` folder inside the OS temp folder.
- Client id format: `isClientId()`, `/^[A-Za-z0-9._-]{8,80}$/`. Changing it signs out accounts not on the new App, and only one change runs at a time (`'busy'`).
- Storage boundary: `src/desktop/*` gets `node:fs` passed in from `main.ts` (`StoreFs`), so it stays inside `check:fs-boundary`. `electron/` itself is not scanned by that check (`scripts/check-fs-boundary.mjs`); it touches only userData.
- Caps: `FETCH_TIMEOUT_MS = 30_000`, `MAX_RESPONSE_BYTES = 32 MiB`, `REFRESH_EARLY_MS = 5 min`, API path length 2048, etag 1-256 printable ASCII (`githubBroker.ts`); IPC `NETWORK_TIMEOUT_MS = 150_000`, `LOCAL_TIMEOUT_MS = 10_000` (`ipcBroker.ts`); `MAX_HELD = 64 KiB` (`plainLog.ts`); `ZOOM_STEP = 0.5` (`windowKeys.ts`); health wait 90 s; Markdown worker check 20 s (smoke only).

## How it is tested

- `tests/int/github-broker.int.spec.ts`: device flow, races, sign-out, refresh, the request rules, the mock base, store migration, client id change, and the IPC halves.
- `tests/int/quit-drain.int.spec.ts`: `listenForShutdown()` and `stopServer()`.
- `tests/int/origin-check.int.spec.ts`, `open-allowlist.int.spec.ts`, `startup-failure.int.spec.ts`, `window-keys.int.spec.ts`, `log-colour.int.spec.ts`, `writer-mode.int.spec.ts`, `brand-icon.int.spec.ts`.
- e2e (packaged app): `tests/e2e/github-signin.e2e.spec.ts` (against the mock base), `tasks-github.e2e.spec.ts`, `shell-keys.e2e.spec.ts` (no menu, no DevTools, zoom keys, close quits).
- `scripts/smoke-packaged.mjs` drives smoke mode: round trip, writer, Markdown worker, refusing `GG_SINGLE_WRITER=off`, and a quit during many writes (`GG_SMOKE_QUIT_WRITES`).

## Known gaps

- `githubBroker.ts` says Projects (T4) would need `POST /graphql` as its own named route; not built (planned). Two-way GitHub sync is not built (planned); the broker is read-only.
- v1 has one GitHub account; `known()` refuses any other id.
- `shellAction()` and the navigation guards have no unit test of their own: open and reveal are covered by e2e with `GG_TEST_SHELL=record` (`tests/e2e/browse-extras.e2e.spec.ts`, `v1-complete.e2e.spec.ts`), and `will-navigate` / `openExternal` by the same two specs. Whether `startPosterLoop()` has a direct test is **(unverified)**; `tests/e2e/shell-keys.e2e.spec.ts` checks only that closing the window quits with the poster window open.

## Related docs

- [Windows installer](../installer.md)
- [Security model for agent access](../agents/security.md). Its §2 row on GitHub tokens is out of date: it names `userData/github-token.bin`, `handleTokenMessage` and `src/desktop/ipcTokenStore.ts`. The code now uses `github-accounts.bin`, `src/desktop/githubBroker.ts` and `src/desktop/ipcBroker.ts`; `github-token.bin` is only the legacy file that is migrated.
- [GitHub sign-in](../integrations/github-sign-in.md), [GitHub App setup](../integrations/github-app-setup.md)
- [CI](../ci.md)
