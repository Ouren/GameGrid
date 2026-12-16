# Desktop shell (Electron main, preload, GitHub broker and writer)

The Electron main process starts the server, opens the one GameGrid window (preceded by a lightweight startup splash), and keeps everything a page must never hold: OS paths, the shell, and GitHub tokens. It is also the only place that changes GitHub: an issue, comment or milestone write is sent only after the person confirms it in main's own window. Checked against the code at v1.4.2 (2026-12-15).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `electron/main.ts` | Starts the server `utilityProcess` with `buildServerEnv()`, waits on lifecycle IPC + fast `/health` fallback, opens the pre-created hidden window (deferring splash display 150 ms), guards external links via `openExternalGuarded()`, runs the background poster window, registers IPC handlers gated by `isAppMainFrame()`, holds the quit. Also smoke mode (`GG_SMOKE_OUT`) | Electron, via `dist-electron/main.cjs` (built by `scripts/build-electron.mjs`) |
| `electron/externalUrl.ts`, `electron/serverEnv.ts` | `classifyExternalUrl()` (`github.com`/`*.github.com` auto-allow vs dialog-confirmed `https://` hosts) and `buildServerEnv()` strict parent-env allowlist | `main.ts` |
| `electron/preload.ts` | Exposes the fixed `window.gamegrid` API (`pickFolder`, `openFile`, `revealFile`, `listTools`/`saveTools`/`detectTools`/`pickExecutable`/`openFileWithTool`, `openLogFolder`, `rememberAppearance`, `githubSetClientId`, `armGithubSend`) to the page with `contextBridge` | The main window (`webPreferences.preload`) |
| `electron/origin.ts` | `isAppOrigin()`: is a URL a page of our own server (parsed origin, `http:` only, no userinfo) | `main.ts`: navigation guards and every IPC handler |
| `electron/openable.ts` | `isOpenable()`: allowlist of extensions that "Open with default app" accepts | `main.ts` `shellAction()` |
| `electron/startup.ts` | `healthOrExit()` (fail as soon as the server stops) and `startupFailure()` (the error box text) | `main.ts` startup and smoke |
| `electron/shutdown.ts` | `stopServer()`: send the shutdown message, kill after a cap | `main.ts` `will-quit` |
| `electron/windowKeys.ts` | `windowKeyAction()`: zoom and full-screen keys for the packaged app, which has no menu | `main.ts` `addWindowKeys()` |
| `electron/plainLog.ts` | `plainText()`: strips terminal colour codes before lines reach `logs/server.log` | `main.ts` `startServer()` |
| `src/desktop/githubBroker.ts` | `createGithubBroker()`: device-flow sign-in, refresh, sign-out, and GET-only API requests (writes are `githubWrites.ts`, through `writerPortOf()`). Tokens never leave it | `main.ts` `githubBroker()` |
| `src/desktop/githubAccountStore.ts` | `createAccountStore()`: one encrypted file of accounts and tokens in userData | `githubBroker.ts` |
| `src/desktop/githubClientId.ts` | `createClientIdSetting()`: the GitHub App client id in `userData/github-config.json`, or `GG_GITHUB_CLIENT_ID` | `githubBroker.ts` |
| `src/desktop/githubMockBase.ts` | `decideMockBase()`: the one way to point the broker at a local mock (e2e only) | `main.ts` `githubBroker()` |
| `src/desktop/githubAvatar.ts` | `fetchAvatar()`: the fixed `github.avatar` op. One avatar from GitHub's avatar host only (`src/github/avatarUrl.ts`), no token, cookie or redirect, 10 s, 256 KB, PNG/JPEG/GIF/WebP; nothing while signed out; any failure is null | `ipcBroker.ts` `OPS` |
| `src/desktop/ipcBroker.ts` | Both halves of the server-to-main IPC: `OPS` allow-list, `handleBrokerMessage()` (main), `createIpcBroker()` (server) | `main.ts`; `src/payload.config.ts` (server side) |
| `src/desktop/lifecycle.ts` | `SHUTDOWN_MESSAGE` and the drain/stop time limits shared by both processes | `electron/shutdown.ts`, `src/desktop/shutdown.ts` |
| `src/desktop/shutdown.ts` | `listenForShutdown()`: the server's half of quitting (stop writes, close the DB, exit) | `src/payload.config.ts` `onInit` |
| `src/desktop/githubWrites.ts` | `createGithubWriter()`: the only code that changes GitHub. One write or grant at a time, each confirmed in main's window; its own reads before the window and again before the send; one fetch, never resent | `electron/githubWriting.ts`; `ipcBroker.ts` calls `write()`, `requestGrant()`, `revoke()`, `state()` |
| `src/desktop/githubWriteStore.ts` | `createWriteStore()`: one encrypted file of repository grants and the issues main has written to. Fails closed | `githubWrites.ts` |
| `src/desktop/githubWriteAudit.ts` | `createWriteAudit()`: the JSON-lines log of writes, an intent before each send and a result after it | `githubWrites.ts` |
| `src/desktop/githubWriteExchange.ts` | `exchange()`, `fillRoute()`: the HTTP for writes and main's own reads; says whether a request never left, may have, or got a status; no redirects | `githubWrites.ts` |
| `src/desktop/githubWriteLimits.ts` | The window lifetime, the start deadline and the server's call timeout, shared by both processes | `githubWrites.ts`, `ipcBroker.ts` |
| `src/desktop/githubContent.ts` | `checkContent()`: what main refuses or warns about in the text of a write. Pure | `src/jobs/workers/githubContent.worker.ts` |
| `src/desktop/githubContentCheck.ts` | `createWorkerContentCheck()`: runs the check in a worker with a time and memory limit; anything but a good answer in time refuses | `electron/githubWriting.ts` |
| `src/jobs/workers/githubContent.worker.ts` | The worker's entry. Built to `dist-electron/github-content.worker.cjs` and unpacked from the app archive (`asarUnpack`) | `githubContentCheck.ts` |
| `src/github/writeOps.ts` | The contract: the closed set of operations, requests and outcomes, and the canonical envelope | Server and main |
| `src/github/invisibleText.ts` | The one list of characters that hide or reorder text (refused when sent, written out when shown); ordinary emoji sequences are allowed | `writeOps.ts`, `githubContent.ts`, `confirmModel.ts` |
| `src/desktop/confirmModel.ts` | `writeModel()`, `grantModel()`: exactly what the two windows show, as plain data; `windowHeight()` clamps their size | `electron/writeWindows.ts` |
| `src/desktop/confirmGate.ts` | `createConfirmGate()`: when a click or key on Send or Allow counts | `electron/writeWindows.ts` |
| `src/prefs/appearance.ts` | Shared zero-import appearance vocabulary + `parseConfirmAppearance()` (`'light'`/`'dark'`, `'classic'`/`'tournament'`, `'gold'`/`'ice'`) and Splash background/init helpers | `electron/writeWindows.ts`, `splashAppearance.ts`, `src/prefs/*` |
| `src/desktop/splashAppearance.ts` | `parseSplashAppearance()`, `splashWindowBg()`, `splashInitScript()`: thin Splash adapter over `src/prefs/appearance.ts` for `userData/splash-appearance.json` | `electron/main.ts` |
| `src/desktop/inputRecency.ts` | `createInputRecency()`: whether the person just clicked or pressed a key in the app window | `main.ts` |
| `electron/githubWriting.ts` | `createGithubWriting()`: puts the writer together (store, audit log with flush to disk, content worker, windows) | `main.ts` `githubBroker()` |
| `electron/writeWindows.ts` | `createWriteWindows()`: the confirmation and grant `BrowserWindow`s and their input and IPC | `githubWriting.ts` |
| `electron/confirm-preload.ts` | The windows' `window.confirmApi`: `model`, `appearance`, `size`, `answer`, `settledNow`, `onSettled` | The confirmation windows |
| `electron/confirm/` (`confirm.html`, `confirm.js`, `confirm.css`, built `skin-tokens.css`) | The windows' page, bundled with the app (copied to `dist-electron/confirm`), never served by the local server; sets text and links shared `skin-tokens.css` | `writeWindows.ts` |
| `electron/splash/` (`splash.html`, `splash.css`, built `skin-tokens.css`) | The frameless 480x300 startup splash page, copied to `dist-electron/splash` with wordmarks and shared `skin-tokens.css` (`scripts/build-electron.mjs`) | `main.ts` `createSplashWindow()` |

## How data flows

**Start-up** (`main.ts`, `app.whenReady()`):
1. `app.requestSingleInstanceLock()`. A second instance quits, so two processes never share one SQLite file.
2. `setPackagedMenu()` runs before `ready`: packaged builds get no menu (macOS keeps only the app and edit menus).
3. `freePort()` starts at module load (`HOST = '127.0.0.1'`). Inside `whenReady()`, `startServer()` calls `singleWriterEnabled()` first, spawns `server.js` via `child_process.spawn(process.execPath, ...)` with `buildServerEnv()` (strict allowlist + `GG_WARMUP_HOME`), and pre-creates the hidden main window (`show: false`) while the server boots.
4. `splashWindow.show()` is delayed 150 ms and skipped when the main window is already ready (eliminating a splash flash on warm launches). Except in smoke mode (`GG_SMOKE_OUT`) or `GG_TEST_HEADLESS=1`, `createSplashWindow()` reads `userData/splash-appearance.json` via `loadSplashAppearance()`, creates a frameless, non-resizable 480x300 sandboxed `BrowserWindow` (`splash/splash.html`, `splashWindowBg()` backdrop + `splashInitScript()` attributes, navigation and popups denied, `showInactive()` on a test display).
5. The server's stdout and stderr go through `plainText()` into `userData/logs/server.log`. `standalone/server.js` sends `{ channel: 'gamegrid-lifecycle', op: 'listening' }` via `parentPort` (IPC channel), triggering `healthOrExit(waitForHealth(base), serverExited)` with a fast `/health` fallback poll; `createWindow()` reveals when ready and closes any open splash, while `startPosterLoop()` defers its initial tick by 8,000 ms.
6. `next.config.ts` enforces `APP_CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer` on app pages, and scopes `Critical-CH` to `/admin/:path*`; `scripts/prepare-standalone.mjs` bundles `standalone-boot.cjs` (pre-warming the SQLite writer thread) and replaces the router bootstrap with a direct `NextNodeServer`. `scripts/bench-startup.mjs` verifies >= 60% startup speedup on packaged builds.

**The window** (`createWindow()`): 1280x800, `minWidth` 1024, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, DevTools only when unpackaged. `will-navigate` keeps the window on `isAppOrigin()` URLs; other URLs go through `openExternalGuarded()`, and every `window.open` is denied after routing through `openExternalGuarded()`. Closing the window quits the app.

**Preload IPC surface** (`electron/preload.ts`), all `ipcRenderer.invoke`:
- `pickFolder()` -> `gamegrid:pick-folder`: native folder dialog; returns the folder the user chose.
- `openFile(id)` / `revealFile(id)` -> `gamegrid:open-file` / `gamegrid:reveal-file`.
- `openLogFolder()` -> `gamegrid:open-log-folder`: opens only `userData/logs`, takes no arguments.
- `githubSetClientId(id)` -> `gamegrid:github-set-client-id`: main shows a native warning dialog with the id; only the user's click saves it. Also requires the sender to be the main frame.

Every handler checks `isAppMainFrame()` (the active GameGrid `appWindow`, its `mainFrame`, and `isAppOrigin(event.senderFrame.url)`). Test env hooks (`GG_TEST_SHELL`, `GG_TEST_DISPLAY`) are gated by `testHooksAllowed()` (`!app.isPackaged || Boolean(process.env.GG_USER_DATA)`). `will-navigate` and `setWindowOpenHandler` route non-app URLs through `openExternalGuarded()`: `github.com`/`*.github.com` open directly, other `https://` hosts prompt a native dialog naming the domain, and non-`https://` schemes are denied.

**Open and reveal** (`main.ts` `shellAction()`):
1. The page passes a file id only. Main fetches `/files/:id/os-path?purpose=open|reveal` with header `x-gg-main-token` = `MAIN_TOKEN` (32 random bytes per launch).
2. The server route (`src/runtime/osPath.ts` `handleOsPath()`) compares the token in constant time; anything else is a plain 404. It returns 403 for opening a code file.
3. Main requires an absolute path, then for `open` checks `isOpenable()`, then calls `shell.openPath()`; for `reveal` it calls `shell.showItemInFolder()`. With `GG_TEST_SHELL=record`, calls are written to `userData/shell-calls.json` instead.

**GitHub broker** (tokens stay in main):
1. The server builds a broker with `createIpcBroker()` (only when `hasDesktopParent()`, `src/payload.config.ts`) and sends `{ channel: 'gamegrid', id, op, arg }` over the utilityProcess port.
2. Main's `server.on('message')` accepts only `isBrokerMessage()` messages, whose `op` must be a key of `OPS`: `github.isConfigured`, `github.accounts`, `github.signIn.start|poll|cancel`, `github.signOut`, `github.request`, `github.avatar` (one avatar image, no token: `githubAvatar.ts`), and for writes `github.write`, `github.grant.request`, `github.grant.revoke`, `github.grant.state` and `github.abandon`. No op reads or refreshes a token, changes the client id or confirms a write.
3. `handleBrokerMessage()` never throws; a failure is only a `GitHubError` kind, never response text.
4. `request()` refuses any method but `GET` and any `body`. `apiUrl()` requires a path on `https://api.github.com` that matches `ROUTES`: `/user`, `/user/installations`, `/user/installations/:id/repositories`, repo or `/repositories/:id` endpoints (`commits`, `issues`, `pulls`, `labels`, `milestones`, `milestones/:n`, `assignees`), `/issues/comments`, `/issues/comments/:id` and `/issues/:n` (`/comments`, `/events`, `/issue-field-values`), linked pull request reads (`/pulls/:n`, `/pulls/:n/reviews`, `/commits/:sha/check-runs`), and Issue Field definitions (`/user/issue-fields`, `/orgs/:org/issue-fields`). No file contents, git objects or archives.
5. `exchange()` sets `redirect: 'manual'` and a timeout; `readCapped()` caps the body. `parseJson()` drops `temp_clone_token`. `toResponse()` returns only `RESPONSE_HEADERS` (`src/github/broker.ts`), and flags rate limits.
6. Refresh: early when the token expires within `REFRESH_EARLY_MS`, or once after a 401. One refresh per account at a time (`refresh()`), and the new pair is saved before it is used.
7. Sign-in is GitHub's device flow (`startSignIn()`, `pollSignIn()`); no client secret. Poll interval is enforced in main. v1 has one account, `DEFAULT_ACCOUNT_ID = 'github-app:default'` (`known()`).

**GitHub writes** (design: [two-way sync](../integrations/github-two-way-sync.md)). The server can ask; only the person, in main's window, can approve.

1. `main.ts` `githubBroker()` makes the writer together with the broker, so it hears every sign-out and re-sign-in. It gets the broker's session through `writerPortOf()`; tokens stay in main.
2. Four IPC ops reach it: `github.write`, `github.grant.request`, `github.grant.revoke` and `github.grant.state`. None confirms anything. The first two wait for the person; the server waits `WRITE_CALL_TIMEOUT_MS` for them and, if it gives up, sends `github.abandon` with the call's id, after which main sends nothing for that call.
3. **Grant** (`requestGrant()`): main reads the account, the installation (Issues: write) and each repository by id, shows them in the grant window, and after Allow reads everything again. It saves only if nothing shown has changed and nothing was revoked meanwhile.
4. **Write** (`write()`), on arrival: the request must parse against the contract; the store must be readable; no other write or grant may be under way; the Cancel throttle must be off; `inputRecently()` must be true. Then the content check runs.
5. Main's own reads: the repository by id (grant, same visibility, name still resolving to that id), the issue (never a pull request; or for `milestone.update` / `milestone.delete`, the single milestone `/repositories/:id/milestones/:n` with ISO `due_on` <-> `YYYY-MM-DD` normalization and conflict checks), for comment edits/deletes (`comment.update`, `comment.delete`) the single comment `/issues/comments/:id` (checking author ownership, snapshot match and 404/410), and the assignable list or labels where needed. If GitHub no longer holds what the person edited from, the answer is `conflict` and no window opens.
6. The window (`writeWindows.ts`) shows `writeModel()`: repository, visibility, account, operation (`Add an issue`, `Edit an issue`, `Add a comment`, `Edit a comment` with line diff and current text, `Delete a comment`, `Create a milestone`, `Update a milestone`, `Delete a milestone`) and target number in GameGrid's words; the whole new text; GitHub's own text with hidden characters written out; `@mention` and issue/commit reference warnings; and a note on an issue new to GameGrid.
7. After Send, every read and check runs again. From the last of them to the fetch nothing is awaited. Main logs the intent, sends once, reads the issue, comment or milestone back (for a `comment.create` or `milestone.create` whose response was lost, `afterLost` checks recent issue comments by author+body or milestones by title without ever auto-resending) and logs the result. Outcomes: `sent`, `conflict`, `not_sent` (a closed list of reasons) or `unknown` (the answer was lost). After a 401 the token is refreshed once and the whole step runs again; nothing else is ever resent.
8. **Stopping:** the server calls `github.grant.revoke` when edits are turned off or a repository or connection goes (there is no separate "Stop all writing"). Any sign-out, re-sign-in or client id change removes every grant of the account. A server exit calls `abandonPending()`; quit calls `drain()`, which drops anything not yet sending and waits for a send in flight.

**The confirmation windows:** sandboxed, context-isolated, their own session partition, no menu, no navigation or `window.open`, IPC scoped to the window and answered only for its own main frame. Strict CSP (`default-src 'none'`). Before showing, the page reports the height its content needs and main clamps it. Light/dark mode (`data-mantine-color-scheme`), UI style (`data-gg-theme`), and palette (`data-gg-palette`) are read from the app page on the side via a single `confirm:appearance` IPC validated with `parseConfirmAppearance()`, and nothing waits for it; without it the system Classic theme stays.

**Account store** (`githubAccountStore.ts`): accounts live in `userData/github-accounts.bin`, the whole JSON encrypted with Electron `safeStorage`. Without OS encryption, `read()` throws `store_unavailable` and nothing is saved. `write()` writes a `.tmp` (mode 0600), reads it back, then renames (up to `RENAME_TRIES = 5` on `EPERM`/`EACCES`/`EBUSY`). The older single-token `github-token.bin` is migrated on first use and removed only after the new file is read back. An unreadable store is set aside (`.unreadable`) only on sign-in or sign-out (`recover()`). `erase()` deletes every token file; files it could not delete are emptied and retried in `flush()`.

**Quit and drain**:
1. The window's `close` is held by `saveBeforeClose()` until `window.ggFlushPrefs()` resolves, at most `SAVE_ON_CLOSE_MS = 5000`.
2. `will-quit` is prevented once. `stopServer()` posts `SHUTDOWN_MESSAGE` and kills the server after `SERVER_STOP_MS` (= `SERVER_DRAIN_MS` + 1500 = 6500 ms). In parallel, `github.flush()` retries owed token writes or deletions, capped at the same time, and the writer's `drain()` drops any write not yet sending and waits for one in flight.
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
- Caps: `FETCH_TIMEOUT_MS = 30_000`, `MAX_RESPONSE_BYTES = 32 MiB`, `REFRESH_EARLY_MS = 5 min`, API path length 2048, etag 1-256 printable ASCII (`githubBroker.ts`); IPC `NETWORK_TIMEOUT_MS = 150_000`, `LOCAL_TIMEOUT_MS = 10_000`, and `WRITE_CALL_TIMEOUT_MS` (15 min) for the two calls that wait for the person (`ipcBroker.ts`); `MAX_HELD = 64 KiB` (`plainLog.ts`); `ZOOM_STEP = 0.5` (`windowKeys.ts`); health wait 90 s; Markdown worker check 20 s (smoke only).

- **Issue Field values** are written unless main was started with `GG_ISSUE_FIELD_WRITES=0` (`src/desktop/fieldWrites.ts`, on by default since 1.1.0). Main reads it once from its own environment, sets the server's copy itself (whatever the shell held), and its writer refuses any request carrying field values while it is off.
- **Writes happen only after a confirmation in main's window.** No approval is stored: nothing can be sent later, in the background or twice.
- **The grant is per account and repository** and is the only limit on which issues may be written. It records the GitHub user, the App, the repository id, name and visibility; a mismatch removes or refuses it. The server can request and revoke, never grant.
- **Real input:** a write or grant request must arrive within `INPUT_RECENT_MS` = 2 s of a click, tap or key press in the app window (`input-event`; moving and scrolling don't count).
- **Send and Allow:** Cancel is focused and is what Escape and closing do. A confirm counts only from the window's own frame, after a left click made once the window had focus for `SEND_DELAY_MS` = 1 s, or Enter or Space pressed (`keyDown` or `rawKeyDown`) and released after 1 s without another key. Main decides this from `input-event`; the greyed button is only the sign. These windows don't use `before-input-event`: it didn't fire for key presses that reached the page.
- **Window lifetime:** `WINDOW_MS` = 10 min on a monotonic clock, then `expired`. No send starts after `WINDOW_MS` + `START_GRACE_MS` (90 s) from the request's arrival, or after the caller gave up. `WRITE_CALL_TIMEOUT_MS` = 15 min.
- **One at a time**, with no queue (`busy`). After `MAX_CANCELS_IN_A_ROW` = 3 cancels in a row, in either window, none opens for 1 min.
- **Content:** refused are default-ignorable, format and other hidden characters, HTML, images, link and footnote reference definitions, and links other than http, https and mailto; warned are local-looking paths, links off github.com, every mention and every issue or commit reference. The check runs in a worker: `CONTENT_CHECK_MS` = 5 s, 256 MB.
- **Stored** in `userData/github-writes.bin` (encrypted with `safeStorage`): grants, and up to 5,000 issues written to. Unreadable means no writes. If a revocation can't be saved, nothing is written until every grant has been removed on disk (marker file `github-writes.bin.stop`).
- **Audit log** `userData/github-write-audit.jsonl`: time, operation, repository id, issue number, account user id, a hash of the arguments and the status. No title or body text, no token. 2 MiB, rotated once. If the intent line can't be written, nothing is sent.
- A rate-limit wait is at least 1 min and at most 1 h. Redirects are never followed, and GitHub's error text never leaves main.
- **What this doesn't stop:** code running as the same operating-system user. GitHub has no conditional update, so a change made between main's last read and its send can be replaced.

## How it is tested

- `tests/int/github-broker.int.spec.ts`: device flow, races, sign-out, refresh, the request rules, the mock base, store migration, client id change, and the IPC halves.
- `tests/int/quit-drain.int.spec.ts`: `listenForShutdown()` and `stopServer()`.
- `tests/int/origin-check.int.spec.ts`, `open-allowlist.int.spec.ts`, `startup-failure.int.spec.ts`, `window-keys.int.spec.ts`, `log-colour.int.spec.ts`, `writer-mode.int.spec.ts`, `brand-icon.int.spec.ts`.
- e2e (packaged app): `tests/e2e/github-signin.e2e.spec.ts` (against the mock base), `tasks-github.e2e.spec.ts` (including linked PR status, reviews, check-runs and repo labels), `shell-keys.e2e.spec.ts` (no menu, no DevTools, zoom keys, close quits). `tests/helpers/e2eApp.ts` `waitForAppWindow()` waits past the splash window and ignores `/posters/` windows; `tests/helpers/e2eCi.ts` `gpuArgs()` passes `--disable-gpu-shader-disk-cache` so reusing `userData` across restarts on a secondary Windows display cannot crash the GPU process.
- `scripts/smoke-packaged.mjs` drives smoke mode: round trip, writer, Markdown worker, refusing `GG_SINGLE_WRITER=off`, and a quit during many writes (`GG_SMOKE_QUIT_WRITES`).

- `tests/int/github-writes.int.spec.ts`, `github-writes-comments.int.spec.ts` and `github-writes-milestones.int.spec.ts` (the writer, grants, issue, comment and milestone outcomes, late Send and the IPC halves, against a mock GitHub in `tests/helpers/githubWriteMock.ts`), `github-write-ops.int.spec.ts` (the contract), `github-write-content.int.spec.ts` (the content check and its worker), `github-hidden-chars.int.spec.ts` (every default-ignorable and format code point, and emoji), `github-confirm-model.int.spec.ts`, `github-confirm-window.int.spec.ts` (the gate and the page), `github-confirm-theme.int.spec.ts`, `github-input-recency.int.spec.ts`.
- e2e (packaged app, mock only): `tests/e2e/github-write.e2e.spec.ts` (grant by mouse, Send by mouse and by Tab then Enter, comment writes, typed-through Send refused, no window without recent input) and `github-hybrid.e2e.spec.ts` (one Send of several changes and opted-in comments in one flow, explicit milestone writes, a label GitHub makes, a held conflict, offline, and a create whose answer is lost). They run one at a time: Send counts only while the window has the system's focus.
- **By hand**, in the real-GitHub test: a physical mouse and keyboard, and Narrator. The e2e input is simulated by Playwright. A late Send after the caller's 15 min timeout is covered only by the IPC spec with a short timeout.

## Known gaps

- GitHub Projects (T4) are not built (two-way issue comments, read-only issue history, and milestone writes shipped in 1.2). A projects write would need its own named `POST /graphql` route.
- v1 has one GitHub account; `known()` refuses any other id.
- `shellAction()` and the navigation guards have no unit test of their own: open and reveal are covered by e2e with `GG_TEST_SHELL=record` (`tests/e2e/browse-extras.e2e.spec.ts`, `v1-complete.e2e.spec.ts`), and `will-navigate` / `openExternal` by the same two specs. Whether `startPosterLoop()` has a direct test is **(unverified)**; `tests/e2e/shell-keys.e2e.spec.ts` checks only that closing the window quits with the poster window open.

## Related docs

- [Windows installer](../installer.md)
- [Security model for agent access](../agents/security.md)
- [GitHub sign-in](../integrations/github-sign-in.md), [GitHub App setup](../integrations/github-app-setup.md)
- [GitHub two-way sync design](../integrations/github-two-way-sync.md), [the owner's real-GitHub test](../integrations/github-writes-real-test.md)
- [CI](../ci.md)
