# Background jobs (`src/jobs/`)

`src/jobs/` decides when background work runs and keeps CPU-heavy or risky work off the server's event loop. It has an in-memory priority queue with per-kind limits, a small `worker_threads` pool with cancel and hard time limits, offload helpers for the FBX scan and Quake map geometry, and the worker entry scripts. Git reads run in a separate child process; its entry script and guard live here too. Checked against the code at commit 4c6cdd3 (2026-12-05).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/jobs/index.ts` | `getJobQueue()`: one shared `JobQueue` per server process, kept on `globalThis` so every Next.js bundle sees the same one. `resetJobQueue()`. Re-exports the pool and offload helpers. | Everything below |
| `src/jobs/queue.ts` | `JobQueue`: `enqueue`, `focus`, `setVisible`, `cancel`, `cancelAll`, `pause` / `resume`, `noteUserActivity`, `status`, `subscribe`, `idle`, `dispose`. No fs, no Payload, no Electron. | `src/jobs/analysis.ts`; `src/runtime/sourceLifecycle.ts` (`git-poll`, `audit`); `src/runtime/index.ts` (status feed); `src/audits/run.ts`, `src/audits/projectMove.ts` (`audit`); `src/app/(frontend)/runtime/focus/route.ts` (`focus`, `setVisible`); `src/app/(frontend)/runtime/activity/route.ts` (`pause('modal')`, `noteUserActivity`); `src/runtime/posters.ts` (reads `status().paused`) |
| `src/jobs/analysis.ts` | `enqueueAnalysis()` and `enqueueAnalysisPending()`: put `src/analysis/runner.ts` `runAnalysis()` behind the queue; `analysisKindFor()` picks the lane by file size. | `src/runtime/sourceLifecycle.ts` after each scan |
| `src/jobs/workerPool.ts` | `WorkerPool`: worker threads, one task per worker at a time, `run(payload, { transfer, signal, timeoutMs })`, `close()`. `WorkerTimeoutError`. | `src/jobs/offload.ts` |
| `src/jobs/offload.ts` | `offloadFbxScan()`, `offloadQuakeMap()`, `closeWorkers()`. One pool of one worker each, found through `GG_WORKER_DIR`. | `src/analysis/fbx.ts`, `src/analysis/quakeMap.ts` |
| `src/jobs/workers/fbxScan.worker.ts` | Worker thread: `scanFbx()` on a transferred buffer. | `WorkerPool` in `offload.ts` |
| `src/jobs/workers/quakeMap.worker.ts` | Worker thread: `analyzeQuakeMap()`; moves the thumbnail's RGBA buffer back. | `WorkerPool` in `offload.ts` |
| `src/jobs/workers/markdown.worker.ts` | Worker thread: GitHub Markdown to a safe note document. Warms up before it says it is ready. | `src/tasks/markdownBody.ts` (its own `MarkdownWorker`, not `WorkerPool`) |
| `src/jobs/workers/githubContent.worker.ts` | Worker thread (Electron main process): bounded content check for outgoing GitHub issue and comment writes. | `src/desktop/githubContentCheck.ts` (built to `dist-electron/github-content.worker.cjs`) |
| `src/jobs/workers/git.worker.ts` | **Child process** entry: reads refs or history with isomorphic-git through `gitFs`, then answers once. | `src/git/offload.ts` `inReader()` (via `fork`) |
| `src/jobs/workers/gitGuard.ts` | `installGitGuard()`: caps the size of any object the git reader unpacks or rebuilds (`MAX_INFLATED_BYTES`). | `git.worker.ts` at start |
| `src/storage/processWatchdog.ts` | `PROCESS_WATCHDOG`: source of a watchdog thread (run with `eval`) that kills its own process past a memory cap or lifetime. In `src/storage` because it writes to stderr through `node:fs`. | `git.worker.ts` |

`scripts/prepare-standalone.mjs` bundles every `src/jobs/workers/*.worker.ts` to `standalone/workers/*.cjs`. `electron/main.ts` sets `GG_WORKER_DIR` to that folder for the server, which runs in an Electron `utilityProcess`. Worker threads therefore run inside the server process; the git reader is a further child process.

## How data flows

**Queue** (`queue.ts`):

1. A caller calls `enqueue(kind, { key, priority }, fn)`. Priority 0 is the item the user has open, 1 the visible list, 2 everything else (the default). A pending job with the same kind and key is reused and, if the new call is more urgent, bumped. A cancelled job still stopping is not reused.
2. The effective priority also follows `focus(key)` (to 0) and `setVisible(keys)` (to at most 1), which the UI posts to `/runtime/focus`.
3. `pump()` starts the most urgent, oldest ready job across kinds. It respects each kind's `limit`, the shared `cpuLimit` for kinds with `cpu: true`, and never runs the same key twice at once within a kind.
4. Pause reasons stack. `modal` and `manual` stop every start; `busy` lets only priority 0 start. `noteUserActivity()` sets `busy` until input has been quiet for `busyQuietMs`. Running jobs are never frozen.
5. `fn` gets `{ signal }`. Its result resolves the handle's `promise`. The outcome is `completed`, `failed` or `cancelled`, the last if the signal was aborted.
6. `subscribe()` gives a throttled status feed (counts by kind, pause reasons). `src/runtime/index.ts` forwards it to the UI.

**Analysis** (`analysis.ts`): after a scan, `enqueueAnalysisPending()` pages through present, non-code `files` (500 per page) and queues one job per record, keyed by the record id. `analysisKindFor()` sends files over `BIG_FILE_BYTES` to `analysis-big`, files up to `SMALL_FILE_BYTES` to `analysis-small`, and the rest to `analysis`.

**Worker pool** (`workerPool.ts`):

1. `run()` waits for a free slot (`acquire()`), spawning a worker on demand up to `size` (default 1). A cancelled waiter gives up its turn.
2. The payload is posted with its transfer list. The worker answers `{ id, ok, result }` or `{ id, ok: false, error: { name, message } }`.
3. **Cancel:** aborting the signal of a running task terminates its worker (`dropSlot()`) and rejects with `JobCancelledError`. A parse cannot be interrupted any other way.
4. **Deadline:** `timeoutMs` counts from the post, not the wait. Past it the worker is terminated and the task fails with `WorkerTimeoutError`. The timer goes through one `setImmediate` so an answer that has already arrived wins after a stalled main thread.
5. **Respawn:** a terminated, crashed or exited worker leaves its slot. The next `run()` spawns a fresh one. There is no warm-up in `WorkerPool`.

**Offload** (`offload.ts`): with `GG_WORKER_DIR` unset (dev, most tests) both helpers run in-thread. `offloadFbxScan()` transfers the buffer (copying it first if it is a view) to `fbxScan.worker.cjs`. `offloadQuakeMap()` sends the bytes plus budgets to `quakeMap.worker.cjs`. A first stop for time or memory rejects so the file is tried again later; only a second stop of the same kind (`stoppedBefore`) gives the final `tooComplex` result.

**Markdown worker** (`src/tasks/markdownBody.ts` with `markdown.worker.ts`): one worker, two lanes (`user` before `background`). The worker parses a sample body `WARM_UP_ROUNDS` times before it posts `{ ready: true }`, so the first real parse does not run on cold code. The clock starts only when a parse is handed to a ready worker. A parse past its limit terminates the worker, the body falls back to plain text, its checksum is remembered, and a fresh worker is started and warmed at once. A worker that does not become ready in time is stopped and replaced on the next parse.

**Git reader** (`src/git/offload.ts`, `git.worker.ts`):

1. `src/git/sync.ts` calls `readRefsOffThread()` and `readRepoOffThread()`. When `GG_WORKER_DIR` is set and the handle came from a folder source (`usesGitWorker()`), each read forks a **new** `git.worker.cjs` process. Otherwise the same reads run in-thread with soft limits only.
2. The child gets `--max-old-space-size` = `heapMb`, a minimal environment (`readerEnv()`: `ELECTRON_RUN_AS_NODE` and a few OS temp and system variables, none of the server's secrets), no stdin or stdout, and piped stderr.
3. At start the child calls `installGitGuard()`, then starts the `PROCESS_WATCHDOG` thread with `maxRssBytes` and `lifetimeMs` (the hard limit plus 30 s). When the watchdog is online the child posts `{ ready: true }`.
4. The server sends one `GitTask` (`src/git/task.ts`). The child reads through `src/storage/gitFs.ts` (read-only, root-confined) and replies once. A history read returns what it has when its soft time (`softTimeMs`) runs out.
5. The server kills the child after any answer, error, close or timeout. A timeout after ready is `GitWorkerStopped('time')`. A close is `'memory'` when stderr holds `MEMORY_MARKER` or says out of memory, else `'crashed'`. A child that never became ready is a plain "git worker failed", which says nothing about the repository. Stderr is kept (last 16 KiB) only to tell these apart and is never logged.
6. `refsFingerprint()` hashes ref names, ids, pack file names and `READER_VERSION`, by name only, on the server thread. `src/git/sync.ts` uses it so a failed read is not repeated until the repository changes.

## Invariants and limits

- **No file access in workers.** Worker threads get bytes, never paths (`workerPool.ts` header): callers read through `FileAccess` (see [storage.md](storage.md)). The worker scripts import no fs. The git reader is the one exception: it reads the repository itself, but only through `gitFs`, which refuses writes (`EROFS`), paths outside the root, code files and, since this commit, anything that is not a regular file or folder (a named pipe or device would block for ever).
- **Storage boundary.** `processWatchdog.ts` sits in `src/storage/` because its eval'd source contains `require('node:fs')`, and `scripts/check-fs-boundary.mjs` matches that line wherever it appears. `src/git/offload.ts` imports `node:child_process`, which the boundary does not restrict.
- **Status and logs carry kinds, keys and counts only**, never paths or OS error text (`queue.ts` header, `start()`). Worker error messages are cut to 2000 characters (FBX, Quake) or 500 (Markdown). Quake errors other than `EngineParseError` / `QuakeTimeLimitError` become "Quake worker failed"; FBX worker crashes become "FBX worker failed".
- **No silent fallback.** If `GG_WORKER_DIR` is set but a worker or the git reader cannot start, the job fails. It does not run in-thread.
- Queue defaults (`queue.ts`): `cpuLimit` = `max(1, min(4, cpus - 2))`; `feedIntervalMs` 250; `busyQuietMs` 400. `DEFAULT_KINDS`: `analysis` 2, `analysis-small` 4, `analysis-big` 1, `poster` 1, `audit` 1 (all count toward the CPU limit); `git-poll` 1 (does not).
- Analysis lanes: `SMALL_FILE_BYTES` = 8 MiB (`analysis.ts`); `BIG_FILE_BYTES` = 64 MiB (`src/analysis/runner.ts`).
- FBX (`offload.ts`): pool size 1, heap 2048 MiB, `FBX_SCAN_TIMEOUT_MS` = 120 000.
- Quake (`offload.ts`): pool size 1, `QUAKE_WORKER_HEAP_MB` = 1024, `QUAKE_DEADLINE_MS` = 45 000 (clock inside the run), `QUAKE_WORKER_TIMEOUT_MS` = 90 000 (hard kill). See [../engines/quake.md](../engines/quake.md) §6.
- Markdown (`src/tasks/markdownBody.ts`): `PARSE_TIMEOUT_MS` = 250, `BOOT_TIMEOUT_MS` = 10 000, heap 256 MiB, `TIMED_OUT_MAX` = 2000 remembered bodies; `WARM_UP_ROUNDS` = 4 (`markdown.worker.ts`).
- Git reader (`src/git/offload.ts` `GIT_WORKER_LIMITS`): `refsTimeoutMs` 30 000; `graceMs` 30 000 added to the job time (`GIT_JOB_TIMEOUT_MS` = 60 000 in `src/git/types.ts`) for a history read; `heapMb` 1024; `maxRssBytes` 3 GiB, checked by the watchdog every 100 ms. `MAX_INFLATED_BYTES` = 64 MiB per unpacked or rebuilt object (`gitGuard.ts`). A history read always gets the same hard limit, however late in the job it starts.
- `WorkerPool.run()` refuses a `timeoutMs` that is not above 0 and at most 2^31 - 1 ms (`RangeError`).

## How it is tested

- `tests/int/jobs-queue.int.spec.ts`: priorities, concurrency, cancel and pause, status feed, and a basic `WorkerPool`.
- `tests/int/jobs-cancel.int.spec.ts`: one task per worker, cancel, time limit, `offloadFbxScan` with a worker that never answers, re-queueing a key whose cancelled job is still running, video analysis cancel.
- `tests/int/jobs-analysis.int.spec.ts`: analysis lanes, `offloadFbxScan`, the shared queue.
- `tests/int/quake-worker.int.spec.ts`, `tests/int/quake-worker-bundle.int.spec.ts`: Quake limits, the real bundle, hard kill, out of memory, a broken worker folder; the worker bundles.
- `tests/int/analysis-fbx-unit.int.spec.ts`: includes the FBX analyzer on a worker thread (`GG_WORKER_DIR`).
- `tests/int/tasks-markdown-worker.int.spec.ts`: the main thread is never held, the two lanes and the timed-out memory, an old worker never fails a new one, a worker that never starts is replaced. Helper: `tests/helpers/markdownWorker.ts`.
- `tests/int/git-worker.int.spec.ts`: a good repository, a self-referencing delta, objects that unpack too large, the guard, an index claiming four billion objects, hostile pointer files and refs, what a read may send back, a repo that only gets the end of a job, a missing worker.
- `scripts/bench-jobs.mjs`: the measurement behind moving the FBX scan off-thread (not a test).
- e2e: `tests/e2e/areas.json` maps `src/jobs/{analysis,index,queue,workerPool}.ts` to the `files`, `viewer` and `smoke` suites, `src/jobs/workers/**` and `offload.ts` to `preview`, `samples`, `v1-complete` and `quake-analyzers`, and `markdown.worker.ts` to the `tasks` suite.

## Known gaps

- **The queue is in memory.** Jobs are lost on restart; the runtime queues them again after the next scan. The durable SQLite `jobs` table, retries with backoff and scanner backpressure from `docs/areas/optimizer.md` §2.4 are not built.
- **The `poster` kind has no caller** in `src/` (by grep); posters are rendered elsewhere. `src/runtime/posters.ts` only reads whether the queue is paused.
- **Shutdown cleanup:** `src/payload.config.ts` `listenForShutdown` calls `stopRuntime()`, `closeWorkers()` and `closeMarkdownWorker()` on quit; `resetJobQueue()` and `closeGitWorker()` have no production caller (each git reader exits after its own read, and its watchdog kills it past its lifetime).
- **`manual` pause** exists in the queue, but nothing in `src/` sets it (by grep); the activity route sets only `modal` and `busy`.
- **In-thread runs have no hard kill.** Without `GG_WORKER_DIR` the FBX scan has no time limit and the Quake run only its own clock; git reads have soft limits only.
- **Hashing is not here.** File hashing runs in the indexer on the server thread (see [indexer.md](indexer.md)), not as a job.
- Differences from `docs/areas/optimizer.md` (pre-code design): job kinds are lanes by work type and file size, not `hash > metadata > thumbnail > gltf-tags > preview-glb`; there is no piscina; workers run as threads inside the server's `utilityProcess` (as planned), plus a separate child process per git read.

## Related docs

- [../areas/optimizer.md](../areas/optimizer.md): the background-queue design (pre-code; differences above)
- [../engines/quake.md](../engines/quake.md) §6: the Quake limits
- [../engines/fbx.md](../engines/fbx.md): the FBX scanner
- [../contracts/tasks-t2.md](../contracts/tasks-t2.md): the Markdown worker
- [../contracts/step-8-git.md](../contracts/step-8-git.md): local git
- [storage.md](storage.md), [indexer.md](indexer.md)
