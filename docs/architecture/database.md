# Database layer

How GameGrid talks to its SQLite file: one writer connection for every write transaction, recovery when a statement or COMMIT fails, and the settings that must hold on every connection. Checked against the code on 2026-12-07.

The collections and the single idempotent `v1.3` baseline SQLite migration (`src/migrations/index.ts`, `20261206_200000_v1_3_baseline` — safe on fresh databases and upgrading existing `v1.0.0`–`v1.2.0` databases in place via `CREATE ... IF NOT EXISTS` and `UPGRADE_COLUMNS`) are in [data-model.md](data-model.md).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/payload.config.ts` `onInit` | Installs the wrappers below in a fixed order, then runs migrations | Payload at start-up |
| `src/lib/getAppPayload.ts` | Process-wide `globalThis.__ggPayload` cache using dynamic `payloadBoot.ts` import so RSC routes reuse the booted Payload instance | Route handlers and RSC pages |
| `src/lib/fastMigrate.ts`, `src/migrations/manifest.ts` | `ensureMigrated()`: skips importing `./migrations` on warm DBs when `payload_migrations` already has all `EXPECTED_MIGRATIONS` (no `batch = -1`) | `src/payload.config.ts` `onInit` |
| `src/lib/singleWriter.ts` | `singleWriter()`: all write transactions on one connection, one at a time, plus the write gate on the main client. `reportFailedCommits()`. Also `writesSettled()`, `stopWrites()`, `writerReady()`, `writerClosed()`, `writerStats()`, `withTransactionSignal()`, `mayWrite()` | `payload.config.ts`; `src/desktop/shutdown.ts` (`stopWrites`, `writerClosed`); `src/runtime/index.ts`, `src/audits/projectMove.ts` (`writesSettled`); `src/indexer/reconcile.ts` (`withTransactionSignal`); health route (`writerStats`) |
| `src/lib/writerPrewarm.ts`, `src/lib/standaloneBoot.ts` | `prewarmWriter()` / `prewarmFromEnv()` bundled into `standalone/workers/standalone-boot.cjs` to spawn the writer thread before Next/Payload boot on warm DBs | `scripts/prepare-standalone.mjs` (`server.js`) |
| `src/lib/writerBackend.ts` | The writer connection behind one interface: `threadBackend()` (default, a worker thread) or `localBackend()` (`GG_WRITER_THREAD=off`). `writerWorkerPath()` | `singleWriter.ts` |
| `src/lib/writerWorker.mjs` | The worker thread that owns the writer connection | `threadBackend()` |
| `src/lib/writerMode.ts` | `singleWriterEnabled()` reads `GG_SINGLE_WRITER`; `startWriter()` turns a failed start into exit code `WRITER_FAILED_EXIT` = 70 in production | `payload.config.ts`; `electron/startup.ts` reads the exit code |
| `src/lib/recoveringClient.ts` | `recoverFailedStatements()`: replaces a connection a failed call may have poisoned | `payload.config.ts` (main client), `localBackend()` |
| `src/lib/mayPoison.mjs` | `mayPoison()`: the one rule for "must this connection be replaced?" | `recoveringClient.ts`, `writerBackend.ts`, `writerWorker.mjs` |
| `src/lib/sqliteBusyTimeout.ts` | `keepBusyTimeout()`: re-applies `PRAGMA busy_timeout` on each new libSQL connection | `payload.config.ts` |
| `src/lib/dbPragmas.ts` | `readDbPragmas()`: live `journal_mode` and `busy_timeout` | `src/app/(frontend)/health/route.ts`, tests |
| `src/lib/pagedRows.ts` | `pagedRows()`: reads big tables a page at a time by id, pausing between pages | `src/audits`, `src/naming`, `src/tasks`, `src/preview/quakePaletteHttp.ts` |
| `src/lib/codeFiles.ts` | `CODE_FILE_EXTENSIONS`, `isCodeFile()` (see the last section) | `src/storage`, `src/analysis`, `src/preview` |

## The single-writer design

The problem (header of `singleWriter.ts`): `@libsql/client` 0.14 opens a new native connection for each transaction, and the `libsql` 0.4.7 native module leaks about 160 KB per connection. A big index is thousands of transactions, so the process ran out of native memory and crashed (0xC0000005).

The fix:

- The client's own `transaction()` is never used. `singleWriter()` replaces it. A second connection, the writer, is kept open for the life of the process and runs `BEGIN IMMEDIATE` (or `BEGIN DEFERRED` for read mode), `COMMIT` and `ROLLBACK` as plain statements.
- A FIFO lock (`acquire()`) lets one transaction use the writer at a time. SQLite allows one writer anyway.
- By default the writer lives in a worker thread (`writerWorker.mjs`), so a slow COMMIT does not freeze the server. `GG_WRITER_THREAD=off`, or an in-memory URL, uses `localBackend()` on the server thread instead (`singleWriter()`).
- Because other JavaScript runs while the worker holds SQLite's write lock, a write on the main client would block the server thread on that lock. So the main client's `execute`, `batch`, `executeMultiple` and `migrate` are gated and take the same queue. Only `execute` is exempt for a plain read: a statement `mayWrite()` does not count as a write (`SELECT`, `PRAGMA`, `EXPLAIN`, `VALUES`, or a `WITH` without a write) runs at once and never waits (WAL). `batch`, `executeMultiple` and `migrate` always take a writer turn, even when they only read.
- `GG_SINGLE_WRITER=off` turns all of this off, for development and tests only. In production `writerMode.ts` `singleWriterEnabled()` throws `WriterModeError` and start-up stops.

## How data flows

1. `payload.config.ts` `onInit` reads the current `PRAGMA synchronous`, then calls, in order: `recoverFailedStatements(client, ...)`, `keepBusyTimeout(client, SQLITE_BUSY_TIMEOUT_MS)`, `startWriter(() => singleWriter(...); writerReady(client))`, `reportFailedCommits(payload.db)`, `listenForShutdown` (desktop only), then `ensureMigrated(payload)` (skipping migration imports when `payload_migrations` already holds `EXPECTED_MIGRATIONS`, and running `payload.db.migrate()` on fresh or pre-1.3 databases).
2. With the thread backend, the worker opens the file with `libsql` directly (`writerWorker.mjs` `open()`), sets `busy_timeout`, and replies `ready` with its pragmas. `threadBackend()` accepts it only if `journal_mode` is `wal`, `synchronous` is 2 and `foreign_keys` is 1; otherwise the writer is dead and start-up fails.
3. A transaction: `client.transaction()` waits its turn, then `writer.begin()`. Each `execute` is posted to the worker in call order. The worker handles each message synchronously up to the driver call, so statements cannot be reordered or slip out of their transaction.
4. `commit()` sends `COMMIT` through `executeMultiple` (exec), never a prepared statement. The lock is released once COMMIT or ROLLBACK has settled.
5. Payload's `commitTransaction` only resolves after drizzle's transaction settles; `reportFailedCommits()` makes it reject when that COMMIT failed (below).
6. On quit, `stopWrites()` refuses new writes (`DatabaseClosingError`) and resolves when queued ones finish; `client.close()` closes the writer behind everything already posted.

## Commit-failure recovery

Three separate failures are handled:

- **Payload swallowed a failed COMMIT** ([../upstream/payload-commit-failure.md](../upstream/payload-commit-failure.md)). Payload's `beginTransaction` catches drizzle's rejection, so a failed COMMIT looked like success, and a migration logged "Migrated". `reportFailedCommits()` notes the rejection on `drizzle.transaction()` (only after the work finished, so only a COMMIT failure counts) and throws it from `commitTransaction` of the same transaction id. It also holds each "Migrated:" log line until that migration has committed. It throws at start-up if the adapter lacks a method it wraps. Pinned by `tests/int/commit-failure-pin.int.spec.ts`.
- **libsql poisons a connection after a refused statement** ([../upstream/libsql-busy-implicit-txn.md](../upstream/libsql-busy-implicit-txn.md)). A prepared statement that failed with `SQLITE_BUSY` is never reset; later writes report success inside a dead transaction and are lost. `recoveringClient.ts` `recoverFailedStatements()` (on the main client, and inside `localBackend()`) runs calls one after another and, after any failure `mayPoison()` names, rolls back, closes and reopens the connection (re-applying its pragmas) before the next call. `mayPoison.mjs` `mayPoison()` is false only for codes starting `SQLITE_CONSTRAINT` and for `CLIENT_CLOSED`.
- **A failure inside a writer transaction.** The worker replaces its connection the same way and marks the transaction lost. Later statements and the COMMIT of that transaction fail with `TRANSACTION_LOST`; nothing runs as a stray autocommit. A constraint that ends the transaction on its own (`inside && !db.inTransaction`) is caught too. If the connection is still in a transaction after COMMIT or ROLLBACK, or a replacement failed, the reply is `stuck` and `threadBackend()` kills the worker: every later write fails with `WriterDeadError` ("Restart GameGrid"). A COMMIT still pending when the worker dies is rejected with a message saying it is unknown whether it was saved (`threadBackend()` `die()`). The local backend has no such state: `localBackend()` `dead()` always returns undefined.

## Invariants and limits

- `SQLITE_BUSY_TIMEOUT_MS` = 5000 (`src/payload.config.ts`). Passed to the adapter as `busyTimeout`, re-applied on each new connection (`sqliteBusyTimeout.ts` `keepBusyTimeout()`), on every replacement (`pragmas` of `recoverFailedStatements()`), and in the worker (`writerWorker.mjs` `open()`).
- WAL: `wal: true` in the adapter options (`src/payload.config.ts`); the thread writer refuses to start unless `journal_mode` = `wal`, `synchronous` = 2 and `foreign_keys` = 1 (`writerBackend.ts` `threadBackend()`; `writerWorker.mjs` `safe()`, also checked after every reopen in `replace()`).
- Waiting for a turn (`singleWriter.ts` `singleWriter()`): `waitMs` default 30,000 ms, how long one holder may keep others waiting, else `DatabaseBusyError`. With the thread this limit does not run out while COMMIT or ROLLBACK is in flight, and `maxWaitMs` default 5 * 60,000 ms caps the total wait.
- `writerMode.ts` `startWriter()`: waits at most 2000 ms for its error text to leave, then exits with `WRITER_FAILED_EXIT` = 70 (production only; elsewhere the error is rethrown).
- `pagedRows.ts`: `READ_PAGE` = 1000 rows per page, a `setImmediate` pause (`pause()`) between pages, and `signal.throwIfAborted()` before each page.
- `writerBackend.ts` `writerWorkerPath()`: `GG_WORKER_DIR` if set (a named folder without the file is an error, no fallback), else `workers/` then `src/lib/` under the working folder.
- `DATABASE_URL` defaults to `file:./gamegrid.db` (`src/payload.config.ts`).
- Memory figures (about 160 KB leaked per native connection; 3,000 cycles = +490 MB) come from the header comment of `singleWriter.ts`; they were not re-measured for this doc **(unverified)**.
- Test hooks: `fault` injection in the worker runs only with `testHooks`, set when `VITEST` is set (`threadBackend()`); a forced unsafe-pragma start needs both `GG_SMOKE_OUT` and `GG_TEST_WRITER_FAILURE=1` (`threadBackend()` message handler).

## Code files are hashed only

`src/lib/codeFiles.ts` is the one place code extensions may appear (scripts, QuakeC, C and C++, and non-Godot shader source such as `.glsl`, `.hlsl`, `.usf`, `.shader`; Godot 4 `.gdshader`/`.gdshaderinc` visual shader assets are carved out and read only by GameGrid's own bounded TypeScript reader, [../decisions.md](../decisions.md) 2026-12-04); `scripts/check-no-code-parsing.mjs` (`npm run check:no-code-parsing`) fails the gate if code extensions appear elsewhere or if any code/shader parser package is imported. `src/storage/classify.ts` gives matching files class `code`. `src/storage/local.ts` refuses `openRead` and `readBytes` on them (`CodeFileRefusedError`) but allows `hash()` and `osPath()`. `src/analysis/runner.ts` never hands them to an analyzer, and `src/storage/gitFs.ts` refuses to read them. File access in general stays in `src/storage` (`check:fs-boundary`).

## How it is tested

- Single writer: `tests/int/single-writer.int.spec.ts`, `writer-thread.int.spec.ts` (same results and errors on both backends), `writer-thread-app.int.spec.ts` (Payload writes, stopping during a commit, WAL), `writer-mode.int.spec.ts`, `startup-failure.int.spec.ts`, `quit-drain.int.spec.ts`.
- Commit failure: `commit-failure.int.spec.ts`, `commit-failure-pin.int.spec.ts`, `commit-failure-callers.int.spec.ts`.
- Poisoned connections: `busy-connection.int.spec.ts`.
- Pragmas: `api.int.spec.ts` (asserts `journalMode` is `wal` and `busyTimeout` equals `SQLITE_BUSY_TIMEOUT_MS`).
- Code files: `classify.int.spec.ts`, `storage-local.int.spec.ts`.
- Baseline & upgrades: `tests/int/v1_3-baseline-migration.int.spec.ts` (fresh DB baseline, transactional `down()`/`up()` idempotency, and lossless `v1.0.0` / `v1.2.0` -> `v1.3` `ensureMigrated()` upgrades).
- `pagedRows()` has no test file of its own (no file under `tests/int` imports it); it runs only through its callers **(coverage through callers unverified)**.

## Known gaps

- All three workarounds depend on current library internals: `@libsql/client` 0.14 and `libsql` 0.4.7 (named in the comments of `singleWriter.ts`, `recoveringClient.ts`, `sqliteBusyTimeout.ts`) and `payload` 3.94.1 (`package.json`). `commit-failure-pin.int.spec.ts` is meant to fail on an upgrade that changes them; the libsql bug is open upstream ([../upstream/libsql-busy-implicit-txn.md](../upstream/libsql-busy-implicit-txn.md)).
- After `WriterDeadError` nothing more is saved until the app restarts.
- With `GG_SINGLE_WRITER=off`, writes are not queued and a failed statement does not end its transaction (comment in `writerMode.ts`).

## Related docs

- [../upstream/payload-commit-failure.md](../upstream/payload-commit-failure.md), [../upstream/libsql-busy-implicit-txn.md](../upstream/libsql-busy-implicit-txn.md)
- [../areas/file-io.md](../areas/file-io.md) §6 (database settings), [../areas/building-mastering.md](../areas/building-mastering.md)
- [data-model.md](data-model.md), [../agents/security.md](../agents/security.md)
