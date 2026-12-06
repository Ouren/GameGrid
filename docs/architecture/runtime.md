# Runtime (`src/runtime/`)

The in-process runtime: one indexer per folder source, the state the UI reads about them, the event bus that pushes changes to open pages over server-sent events (SSE), and the handlers that serve file bytes, decoded images, thumbnails and posters. Checked against the code at commit b8a6e26 (2026-12-06).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/runtime/sourceLifecycle.ts` | `createSourceLifecycle(options)`: all per-source state and the order of the steps (scan, changes, retire, invalidate, analyse, link, relink and arrived, naming, git), the status and phase changes, and cancelling its own outstanding jobs. Seams are injected: the indexer (`start`, `stop`, `on`), the job queue (default `getJobQueue()`, looked up at each use), the step ports (`enqueueAnalysisPending`, `enqueueRetire`, `invalidateAnalyses`, `noteInvalidation`, `linkExports`, `relinkUnresolved`, `resolveWaitingOn`, `namingPass`, `announceNaming`, `syncSourceDoc`, `runAfterScan`), `publish`, `log`, `nextRevision` and `analysis()`. Exports `MAX_PER_FILE_EVENTS` (re-exported by `index.ts`). Uses the schedulers of `relink.ts` | `src/runtime/index.ts` `startSource()`; tests drive it with a scripted indexer (`tests/int/source-lifecycle.int.spec.ts`) |
| `src/runtime/index.ts` | `startRuntime()`, `stopRuntime()`, `stopFolderSource()` (stops one source's watcher and active scan outside transactions for `removeFolderSource()`), `startSource()` (builds one indexer per `folder-sources` doc and its lifecycle, stores the entry), `folderSourceHooks`, `sourceChangesSettled()`, `withDebugTiming()`. Re-exports the light modules | `src/payload.config.ts` `onInit` (only when `GG_AUTOSTART=1`, which `electron/main.ts` sets); `src/model/folderSourceDelete.ts`; the hooks are attached to `folder-sources` |
| `src/runtime/state.ts` | The `Runtime` object on `globalThis.__ggRuntime`; `getRuntimeStatus()` (ids, states, counts only); `rescanSource()` | `/runtime/status`, `/runtime/sources/:id/rescan`, `src/app/(frontend)/page.tsx`, `src/preview/quakePaletteHttp.ts` |
| `src/runtime/events.ts` | The event bus on `globalThis.__ggEvents`: `publishRuntimeEvent()`, `subscribeRuntimeEvents()`, `runtimeSubscriberCount()` | `index.ts` (publishes `queueStatus` and passes `publishRuntimeEvent` to the lifecycle as its `publish` port), `src/naming/pass.ts` `announceNaming()`; `sse.ts` subscribes |
| `src/runtime/sse.ts` | `eventStreamResponse()`: the SSE stream with batching, heartbeats and back-pressure | `/runtime/events` route |
| `src/runtime/shared.ts` | Process-wide `sharedFileAccess()` (one `FileAccess`, one set of mounts), `resetSharedFileAccess()`, `sharedCache()` (from `GG_CACHE_DIR`) | `index.ts`, `fileResponse.ts`, `osPath.ts`, `poster.ts`, `posters.ts` |
| `src/runtime/fileResponse.ts`, `gmThumbnail.ts` | `handleRaw()`, `handleSibling()`, `handleDecodedImage()` (guarded by `withDecodeSlot()`, capping concurrent legacy/Sharp PNG decodes at `MAX_CONCURRENT_IMAGE_DECODES = 4`), `handleThumbnail()` (delegating GameMaker `.yy` sprites, fonts, tilesets and objects to their resolved image's cached 256 px WebP via `resolveGameMakerThumbnailTarget()`, and rendering/caching server-side composited 256 px WebP room overview thumbnails under `thumbnails/gm-room-v1-<sha256>-256.webp` via `renderGameMakerRoomThumbnail()`), `serveFileDoc()`, `parseRange()`, `contentTypeFor()`, `errorResponse()`, `parseId()`, `thumbnailKeyFor()` | `/files/:id/raw`, `/files/:id/sibling`, `/files/:id/image`, `/files/:id/thumbnail` |
| `src/runtime/osPath.ts` | `handleOsPath()`, `tokensMatch()` (constant-time) | `/files/:id/os-path`, called by `electron/main.ts` with `x-gg-main-token` |
| `src/runtime/poster.ts` | `handlePoster()`: stores an uploaded 512 px WebP poster and a 256 px thumbnail copy | `POST /files/:id/poster` (the hidden poster window) |
| `src/runtime/posters.ts` | `handlePostersPending()`, `handlePosterFailed()`, retry book-keeping, `POSTER_MAX_BYTES` | `/runtime/posters/pending`, `/runtime/posters/failed`, polled by `electron/main.ts` |
| `src/runtime/focusState.ts` | What the user has open and on screen (`setFocusedFile()`, `setVisibleFiles()`, `getFocus()`) | `/runtime/focus` writes it; `posters.ts` reads it |
| `src/runtime/logs.ts` | `readLogTail()`, `redactLine()`, `redactContext()`, the debug switch (`setDebugLogging()`, `debugLog()`, `debugState()`) | `/runtime/logs`, the root layout, Settings, `src/indexer`, `src/jobs/queue.ts`, `src/audits/run.ts` |
| `src/runtime/history.ts` | `handleFileHistory()`, `handleRecentHistory()`: cursor pages over `file-events`; `?engine=hide` leaves out events of engine-written files ([engine-files.md](engine-files.md)) | `/files/:id/history`, `/runtime/history`, `src/components/app/HistoryList.tsx` |
| `src/runtime/notices.ts` | `handleThirdPartyNotices()` | `/runtime/third-party-notices` |
| `src/runtime/http.ts` | `assertSameOrigin()`: 403 unless `Origin` is present and its host equals `Host` | every write route (see [http-routes.md](http-routes.md)) |
| `src/runtime/jsonRoute.ts` | `json()`, `readBody()` (capped), `HttpError`, `queryError()` (safe error replies) | `src/naming/http.ts`, `src/audits/http.ts`, `src/tasks/http.ts`, `src/tasks/httpSync.ts`, `src/preview/quakePaletteHttp.ts` |

Why `globalThis`: Next.js may load a module once per bundle (Payload init and each route handler). The runtime, the event bus, the shared `FileAccess`, the focus state, the poster book-keeping and the debug switch are all kept on `globalThis` so every copy sees the same one (comments in `state.ts`, `events.ts`, `shared.ts`, `logs.ts`).

## How data flows

**Start-up and sources**
1. `index.ts` `startRuntime()` sets the runtime first (so a second call is a no-op), subscribes to the job queue (`getJobQueue().subscribe`) and republishes it as `queueStatus` events (counts only).
2. It builds `rt.analysis` (cache store and `defaultAnalyzers` wrapped in `withDebugTiming()`). Without a cache folder it logs and goes on: files are indexed but not analyzed.
3. For each `folder-sources` doc, `startSource()` creates an indexer (`createIndexer`, `watchMode: 'native'`), hands it to `createSourceLifecycle()` and calls `start()`, which calls `indexer.start()` without awaiting it, so a slow first scan does not hold up the server.
4. A saved or deleted source runs `folderSourceHooks`. They call `scheduleSourceChange()`, which waits for `writesSettled()` (outside the saving transaction; doing it inside deadlocked), resets the shared mounts, re-reads the row, and restarts or stops that source. Changes apply in order. A changed `project` also calls `scheduleProjectMove()`.

**After each scan** (`indexer.on('reconciled')` in `sourceLifecycle.ts`)
1. If anything was added, changed, removed, moved or restored, `status.revision` gets a new global number and `runAfterScan()` starts the after-scan audits.
2. The status becomes `watching` (unless offline), phase `idle`, and a `sourceStatus` event goes out.
3. `analyze()` enqueues analysis jobs (`enqueueAnalysisPending`), separating project-marker moves from companion-file `changed` triggers (`sourceLifecycle.ts`) before invalidation. A full pass runs only on the first scan, after the root returns, or after a scan with new content or names; otherwise only files that failed are retried.
4. `link()` runs `linkExports()`, `checkNaming()` queues a naming pass as an `audit` job, and `syncGit()` queues a `git-poll` job at priority 2. Each runs one at a time and asks for another run if a scan lands meanwhile.

**Events to the UI**
1. `indexer.on('changes')` publishes `fileAdded`, `fileChanged`, `fileRemoved` or `fileMoved` with `sourceId`, `fileId`, `relPath` (and `fromPath`). More than `MAX_PER_FILE_EVENTS` (200) changes in one scan become one `{ overflow: true, count }` event per kind.
2. `analysisDone` is published when an analysis ran or removed a result. `linkExports` and `announceNaming()` publish `fileChanged` with `overflow: true`.
3. `sse.ts` `eventStreamResponse()` opens a stream: `retry: 3000`, a `: connected` comment, then one `sourceStatus` per source. Events are queued and flushed every 250 ms (`flushMs`). `sourceStatus` and `queueStatus` keep only the latest per source. More than `MAX_PER_KIND_PER_FLUSH` (200) of one kind for one source in a flush become one overflow event.
4. A `: ping` comment goes out every 15 s (`heartbeatMs`; the route accepts `GG_SSE_HEARTBEAT_MS` of at least 50 ms). The stream closes on abort, on cancel, or when the client stops reading (`desiredSize <= 0`, `highWaterMark: 64`).
5. In the browser, `src/components/app/useRuntimeEvents.tsx` keeps one shared `EventSource` per page and emits `reconnected` after a reconnect so handlers refetch. It listens to the file events, `analysisDone` and `sourceStatus`, not to `queueStatus`.

**File bytes** (`fileResponse.ts`)
1. `handleRaw()` checks the id (`parseId()`: 1 to 15 digits), gets the doc through `sharedFileAccess().get()`, then `serveFileDoc()`.
2. `serveFileDoc()` refuses `class === 'code'` (403), answers `If-None-Match` with 304 (ETag is the checksum), parses one `Range` (`bytes=a-b`, `bytes=a-`, `bytes=-n`; 416 when unsatisfiable; other forms send the whole file), and streams `access.openRead()` through `exactly()`, which cuts extra bytes and fails the stream if the file is shorter than promised.
3. `handleSibling()` resolves `?ref=` with `access.resolveSibling()`, then the same rules.
4. `handleThumbnail()` only reads the cache key `thumbnails/<sha256>-256.webp`. It never generates anything.

**Posters** (3D thumbnails made in a hidden desktop window)
1. `electron/main.ts` polls `GET /runtime/posters/pending?limit=1`. `handlePostersPending()` answers `{ items: [], paused: true }` while the job queue is paused, else puts the focused file and visible files first (up to 500), then the newest files, reading at most `MAX_PAGES` (10) pages of `PAGE` (100).
2. The window loads `/posters/:id`; the page uploads a WebP to `POST /files/:id/poster`. `handlePoster()` checks origin, type and size, decodes it with `sharp` (`limitInputPixels: 4096 * 4096`), and writes the poster key and the 256 px key to the cache.
3. A failed render is reported to `POST /runtime/posters/failed`. The file is held back for 1 min, then 10 min (`POSTER_RETRY_DELAYS_MS`), and after `POSTER_MAX_TRIES` (3) not again until its checksum changes (failures are keyed by checksum). Raising `POSTER_RENDERER_VERSION` (1) retries all.

**OS paths**: `handleOsPath()` returns `{ path }` only when `x-gg-main-token` matches `GG_MAIN_TOKEN`; anything else is 404. `purpose` defaults to `open`; code files can be revealed but not opened (403).

## Invariants and limits

- **No absolute paths leave the server**, except `{ path }` from `/files/:id/os-path` to Electron main. Events carry ids and root-relative paths (`events.ts`). Errors map to fixed bodies (`errorResponse()`, `queryError()`); logs name the error class or code only.
- **Storage boundary**: no file here imports `fs`. All reads go through `src/storage` (`createFileAccess`, `createCacheStore`, `readAppLogTail`, `readAppNotices`), enforced by `npm run check:fs-boundary` (`scripts/check-fs-boundary.mjs`).
- **User folders are read-only.** The runtime writes only to the cache (`GG_CACHE_DIR`) and the database. Posters and thumbnails go to the cache, never into a user folder (`poster.ts` header).
- **Code files are never served.** `serveFileDoc()` and `FileAccess.get()` refuse them (403); posters skip them (`BASE` where-clause in `posters.ts`); os-path refuses `open` for them.
- **Unsafe types are opaque**: anything not in `TYPES` (SVG, HTML, scripts) is `application/octet-stream`. Every byte response sets `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cross-Origin-Resource-Policy: same-origin`.
- Caps, as found:
  - SSE: `MAX_SUBSCRIBERS` = 16 (503 with `Retry-After: 5` beyond), `MAX_PER_KIND_PER_FLUSH` = 200, flush 250 ms, heartbeat 15000 ms.
  - Scan events: `MAX_PER_FILE_EVENTS` = 200 (defined in `sourceLifecycle.ts`, re-exported by `index.ts`).
  - Posters: `MAX_POSTER_BYTES` = 2 MiB upload; `POSTER_MAX_BYTES` = 512 MiB for glb/gltf, 128 MiB for fbx/obj/stl/ply; `MAX_LIMIT` = 20 per pending call; done-cache `DONE_TTL_MS` = 60 s; both maps clear at 50,000 entries; failure body at most 2000 chars.
  - JSON bodies: `MAX_BODY_BYTES` = 512 KiB (`jsonRoute.ts`, 413 above).
  - Logs: `LOG_LIMITS` = 300 lines default, 2000 max, `APP_LOG_MAX_BYTES` = 1 MiB read from the end, lines cut at 4000 chars after redaction. Only the part `server` exists.
  - History: `HISTORY_DEFAULT_LIMIT` = 50, `HISTORY_MAX_LIMIT` = 200.
  - Focus: `MAX_VISIBLE` = 2000 ids (in the `/runtime/focus` route).
- **Redaction** (`redactLine()`): strips terminal colour codes, then `GG_MAIN_TOKEN` and `PAYLOAD_SECRET` values (8+ chars), `Bearer` tokens, GitHub token shapes, `*token=` values and `x-gg-main-token` values, then shows the home folder as `~`. A tail that starts mid-file drops its first half line.
- **Nothing crashes the server**: every runtime failure is caught and shown as a source state (`starting`, `watching`, `offline`, `error`). One broken event subscriber cannot affect the others (`publishRuntimeEvent()`).

## How it is tested

- Runtime and sources: `tests/int/runtime.int.spec.ts` (start, idempotence, status route, hooks, offline and back, stop), `tests/int/source-save-during-scan.int.spec.ts`, `tests/int/rescan.int.spec.ts`; `tests/int/source-lifecycle.int.spec.ts` (the lifecycle's step order and races, with a scripted indexer and fake ports).
- SSE: `tests/int/runtime-events.int.spec.ts` (first status, batching, overflow, heartbeats, 16-stream cap, a client that never reads).
- File bytes: `tests/int/file-routes.int.spec.ts` (types, ranges, code 403, vanished files), `tests/int/thumbnail-route.int.spec.ts` (also `POST /files/:id/poster`), `tests/int/preview-source.int.spec.ts`, `tests/int/server-page-file-access.int.spec.ts`, helper `tests/helpers/rawRoute.ts`, stress `tests/stress/readbytes-stress.ts`.
- Posters: `tests/int/posters-pending.int.spec.ts` (order, focus first, pause, same-origin, caps).
- OS path: `tests/int/os-path.int.spec.ts`. Logs and redaction: `tests/int/logs.int.spec.ts`, `tests/int/log-colour.int.spec.ts`, `tests/int/debug-log-points.int.spec.ts`. History: `tests/int/history.int.spec.ts`. Notices: `tests/int/third-party-notices.int.spec.ts`.
- End to end: `tests/e2e/preview.e2e.spec.ts`, `tests/e2e/render-idle.e2e.spec.ts`, `tests/e2e/top5.e2e.spec.ts`, `tests/e2e/v1-complete.e2e.spec.ts`, mapped in `tests/e2e/areas.json`.
- No fuzz test targets `src/runtime/` directly.

## Known gaps

- Poster failures, the poster "done" cache and the focus state live in memory for one run of the app only (comments in `posters.ts`).
- The `revisions` counter in `index.ts` is a module variable, not on `globalThis`, unlike the rest of the state. If two bundles each ran `startSource()` they would count separately **(unverified whether that can happen; `startRuntime()` runs once from `onInit`)**.
- `handlePostersPending()` refuses a cross-origin `Origin` but lets a request with no `Origin` through (Electron main sends none). It is a read, so this matches its comment, but it is weaker than `assertSameOrigin()`.
- `docs/contracts/step-7-preview.md` §1 says the runtime runs `analyzePending` after every `reconciled` event. The code queues jobs through `src/jobs` and runs a full pass only when needed. §2 lists only `bytes=a-b` and image types; the code also takes `bytes=a-` and `bytes=-n` and serves mp4, m4v, webm and mov with their own types.
- `getRuntimeStatus()` in the contract lists four fields; the built `SourceStatus` also has `revision`, `phase`, `filesSeen`, `filesTotal`, `analysisDone`, `analysisTotal`, `lastReconcile.{unreadableFolders, unreadableTotal}` and `git`.

## Related docs

- [http-routes.md](http-routes.md) (which route calls which handler, and which are guarded)
- [storage.md](storage.md), [desktop.md](desktop.md), [data-model.md](data-model.md)
- [../contracts/step-7-preview.md](../contracts/step-7-preview.md), [../contracts/integrations-top5.md](../contracts/integrations-top5.md) (logs §1, history §5)
- [../areas/file-io.md](../areas/file-io.md)
- [../agents/api.md](../agents/api.md) (SSE section 1.5), [../agents/security.md](../agents/security.md)
