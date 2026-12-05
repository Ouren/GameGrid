# Indexer (`src/indexer/`)

The indexer keeps the `files` collection in step with one folder source: it walks the root, hashes what is new or changed, detects renames and moves so record ids survive, and writes the diff to SQLite with a history row per change. `exportLinks.ts` then derives export-to-authoring links from the index alone. Checked against the code at commit 4c6cdd3 (2026-12-05).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/indexer/index.ts` | `createIndexer(opts)`: one indexer per source. `start()`, `stop()`, `reconcile()`, `on(event)`. Owns mounting, the watcher, debounce, overflow, the root health check and follow-up scans. Events: `reconciled`, `rootLost`, `rootRestored`, `overflow`, `progress`, `changes`. | `src/runtime/index.ts` `startSource()` (always `watchMode: 'native'`); `rescanSource()` in `src/runtime/state.ts` for on-demand scans |
| `src/indexer/reconcile.ts` | `reconcileRoot()`: one full scan and diff of a mounted root against the index, then batched writes. Also `loadRecords()` and `markOffline()`. | `index.ts` |
| `src/indexer/exportLinks.ts` | `findExportLinks()` (pure), `linkExports()` (writes `file-metadata` rows with analyzer `export-links` and the derived tag `stale-export`), `madeFrom()`, `exportsMadeFrom()` for file pages. | `src/runtime/sourceLifecycle.ts` `link()` after each `reconciled`; `src/app/(frontend)/files/[id]/page.tsx`, `compare/page.tsx`, `src/components/app/loadLinkedFiles.ts` |
| `src/collections/Files.ts`, `src/collections/FileEvents.ts` | The `files` index and the append-only `file-events` history. REST and admin can read `files`, never write. | Written only by `reconcile.ts` through the local API |

## How data flows

1. **Start.** `src/runtime/index.ts` `startSource()` builds a `FolderSource` with `toStorageSource()` and calls `createIndexer({ payload, adapter: localAdapter, source, watchMode: 'native' })`, then hands it to `createSourceLifecycle()` (`src/runtime/sourceLifecycle.ts`), whose `start()` registers the listeners and calls `start()` without awaiting it. `start()` runs a first `reconcile`, starts the watcher if the root is mounted, and sets the health timer.
2. **Mount.** `index.ts` `ensureMounted()` calls `adapter.mount()` and stores `rootIdentity()` as the baseline. A failed mount calls `goLost()`.
3. **Disk.** `reconcile.ts` `reconcileRoot()` loads the ignore matcher (`loadIgnoreMatcher()`), then walks `root.list()` (`listDisk()`) with `exclude` set to it. Folders are not stored. Each file goes into a map keyed by `identityKey(rel, caseSensitive)`. Folders or entries that could not be read are collected via `onError` (`unreadable`, `report.errors++`), reset cleanly if a second walk runs; if the root itself is unreadable (`''`) it throws `RootUnavailableError`.
4. **Second look.** If a record the index knows (not `missing`, and not `underUnreadable(r.relPath)`) is absent from the listing, `listDisk(false)` walks the root once more. A rename during the first walk can miss a file under both names. Unique unreadable paths are then sorted into `report.unreadableTotal` and `report.unreadableFolders` (capped at `UNREADABLE_REPORT_LIMIT` = 50).
5. **Index.** `loadRecords()` pages through `files` for this source (1000 per page).
6. **Classify the diff.** For each disk entry: no record means an *add*. A different fingerprint (`size`, `mtimeMs`, `fileId`), a missing checksum, or `status: 'error'` means *hash it*. Otherwise only bookkeeping: a newer classifier result, an exact `fileId` over a rounded one, revival from `missing`/`offline` (counted `restored` only from `missing`), or a case-only rename (same `identityKey`, new `relPath`, counted `moved`). Records with no disk entry, and not under an unreadable folder, are *vanished*.
7. **Moves, step one.** Vanished records and adds are matched one-to-one on `fileId|size|mtimeMs` (`matchUnique()`), then again against ids stored rounded by older indexes (`roundedId()`). Only a unique candidate on both sides matches.
8. **Hash.** New files, changed files and identity-matched moves whose `mtimeMs` differs are hashed through `root.hash()` with `HASH_CONCURRENCY` parallel reads (`pool()`). `hashStable()` re-stats after hashing and retries up to 3 times if size or mtime moved; after that the error code is `UNSTABLE`. A failed hash stores `checksum: null`, `status: 'error'` and an `errorCode`. Links are not hashed.
9. **Moves, step two.** Remaining vanished files and hashed adds are matched on a checksum unique on both sides. Duplicates are never guessed.
10. **Mass-delete guard.** If more than `MASS_DELETE_RATIO` of the live records would become `missing`, nothing is written and the report says `guarded: true`.
11. **Write.** Ops become `payload.update` / `payload.create` on `files` in batches of `BATCH_SIZE`, each batch in one transaction (`inTransaction()`, started under `withTransactionSignal()` so a stopped scan does not wait for its turn). Each op with an event also creates a `file-events` row (`added`, `changed`, `moved`, `removed`, `restored`, with `fromPath`/`toPath`, previous and new size and checksum). `setImmediate` runs between batches so requests get in. Vanished records get `status: 'missing'`; nothing is deleted.
12. **Report.** `reconcileRoot()` returns a `ReconcileReport` (counts, `errors`, `unreadableTotal`, `unreadableFolders`, `guarded`, `durationMs`) and passes per-file `IndexerChange`s to `onChanges`. `index.ts` emits `changes` and `reconciled`. `/runtime/status` exposes `lastReconcile.{unreadableTotal, unreadableFolders}` so `RuntimeStatus.tsx` on `/sources` displays `▲ N folder(s) couldn't be read: … (and K more)`. The runtime turns changes into live events (one summary per kind above `MAX_PER_FILE_EVENTS` = 200, defined in `src/runtime/sourceLifecycle.ts` and re-exported by `src/runtime/index.ts`), then runs analysis, `linkExports()`, the naming check and a git scan.

**Watching and recovery** (`index.ts`):

- Each watcher event bumps a counter and restarts a debounce (`debounceMs`). When it fires, a full reconcile runs; events never write to the index themselves. Past `overflowThreshold` queued events it emits `overflow` and reconciles at once. A watcher error also schedules a scan.
- **Follow-up (settle) scans** come `settleMs` = `writeFinishMs + debounceMs + SETTLE_MARGIN_MS` later: when the watcher becomes ready, after every scan the watcher caused, and after any scan that changed the index. A follow-up that finds nothing stays silent and asks for no other. There is no periodic rescan.
- **Health check** every `healthIntervalMs`: `rootIdentity()` null means lost; a different identity means replaced (lost, then rescan). While lost, each tick retries the mount.
- **Lost root** (`goLost()`): closes the watcher, unmounts, `markOffline()` sets `present`/`error` records to `offline`, emits `rootLost`. A scan that throws mid-walk is also treated as lost. On a successful mount after a loss, `rootRestored` is emitted and the watcher restarts after the scan.
- All scans run one at a time through `serial()`. `stop()` aborts the current scan, waits for the queue, closes the watcher and unmounts.

**Export links** (`exportLinks.ts` `linkExports()`): loads the source's records (not `missing`), matches exports (`EXPORT_EXTS`) to authoring files (`AUTHORING_EXTS`) by `linkStem()` (lower case, extension and `_v2`/`_final`/`_export`/`_low`/`_high` suffixes removed). A same-folder match wins; otherwise a parent folder named `source`, `src` or `work`, or such a sibling folder. It writes only rows that differ, deletes rows no longer wanted, and sets or clears the `stale-export` derived tag through `applyDerivedTags()`. It never touches the disk.

## Invariants and limits

- **The index is the disk, not the watcher.** Watcher events only trigger a full `reconcileRoot()`.
- **Only the indexer writes `files`** rows' file fields. `Files.ts` denies create, update and delete over REST; `namingStatus` / `namingSeverity` are written by `src/naming/pass.ts` (comment in `Files.ts`).
- **Read-only disk access.** The indexer uses only `list`, `stat` and `hash` on a `MountedRoot`. It has no fs import (storage boundary, `check:fs-boundary`; see [storage.md](storage.md)). `exportLinks.ts` reads only the index.
- **Code files** are indexed and hashed as opaque bytes (`class: 'code'` from `classify()`), never opened for parsing.
- **Ignored files** get no record: excluded folders are never entered.
- **No deletes.** Vanished files become `missing`; an unreachable root becomes `offline`. Unique index `(sourceId, identityKey)`; other indexes `checksum`, `(sourceId, fileId)`, `(sourceId, status)` (`Files.ts`). `file-events` is indexed by `(fileRecordId, at)` and `(sourceId, at)`.
- **Logs** carry source ids and quoted root-relative paths only, at most `DEBUG_DECISION_LINES` per scan. `goLost()` does not log the reason because it can hold an absolute path.
- Constants (`reconcile.ts`): `BATCH_SIZE` = 500, `HASH_CONCURRENCY` = 4, `MASS_DELETE_RATIO` = 0.5, `UNREADABLE_REPORT_LIMIT` = 50, `DEBUG_DECISION_LINES` = 100; `loadRecords()` page size 1000; `hashStable()` 3 attempts.
- Defaults (`index.ts` `IndexerOptions`): `debounceMs` 300, `healthIntervalMs` 5000, `writeFinishMs` 2000, `watchMode` `'native'`, `overflowThreshold` 5000; `SETTLE_MARGIN_MS` = 500.
- Export links (`exportLinks.ts`): `STALE_AFTER_MS` = 60 000 (authoring newer than the export by this much makes it stale), `MAX_LINKS` = 20 per export, write chunks of 400, `EXPORT_LINKS_VERSION` = 1.

## How it is tested

- `tests/int/indexer.int.spec.ts`: initial scan; add, change, delete; rename and move keep the record id; duplicate content; classifier and ignore rules; mass-delete guard. Uses `tests/helpers/indexMatchesDisk.ts` to compare the index with an independent listing.
- `tests/int/indexer-followup.int.spec.ts`: the follow-up scan; a rename while the folder is being listed.
- `tests/int/indexer-gap.int.spec.ts`: a file that appears before the watcher is ready; files written behind a watcher-caused scan; exact file ids; upgrading a database with rounded ids.
- `tests/int/indexer-watch.int.spec.ts`: overflow and watcher behaviour.
- `tests/int/source-save-during-scan.int.spec.ts`, `tests/int/rescan.int.spec.ts`, `tests/int/runtime.int.spec.ts`, `tests/int/unreadable-folders.int.spec.ts`: the indexer as driven by the runtime, including unreadable-folder preservation and `RuntimeStatus` reporting.
- `tests/int/export-links.int.spec.ts`: `linkStem`, `findExportLinks`, `linkExports` on an index.
- e2e: `tests/e2e/areas.json` maps `src/indexer/**` to the `files` and `smoke` suites plus the `git-root` spec; `top5` asserts history and stale exports.

## Known gaps

- **Unreadable folders leave no per-file record, but surface on Sources.** A folder `list()` cannot open is reported in `ReconcileReport.{unreadableTotal, unreadableFolders}` and shown on `/sources` (`N folders couldn't be read`); new files inside it cannot be indexed until permissions are restored, while records already indexed under it stay intact (never marked `missing` or `error`). Only a file that lists but fails to hash gets `status: 'error'`.
- **Missing records are kept for good.** No purge or grace-period code exists in `src/` (by grep). file-io.md open question 4 is unresolved in code.
- **The mass-delete guard only refuses.** It writes nothing and sets `guarded: true`. The "ask the user" prompt in file-io.md §4 was not found in this folder **(unverified whether the UI shows it)**.
- **Hashing runs on the server thread's event loop** (streamed `node:crypto` reads, 4 at a time), not in the `worker_threads` pool file-io.md §5 planned.
- **Watch modes.** The runtime always passes `'native'`. Auto selection of polling for network shares and the periodic reconcile in file-io.md §4 are not built; `'poll'` and `'off'` exist as options only.
- **Every scan is a full walk**, even after one watcher event. That costs time on very large roots **(no benchmark checked)**.
- Differences from `docs/areas/file-io.md` §2.3 and §7: there is one indexer object per source, not `reconcile(sourceId)`. Events are `changes` / `reconciled` rather than `fileIndexed` / `fileRemoved` / `fileMoved`. The identity match also requires the same `mtimeMs`, because the OS can reuse an id for a new file. Folder moves are not paired as `unlinkDir` + `addDir`; each child is matched on its own. The report adds `restored` and `guarded`.

## Related docs

- [../areas/file-io.md](../areas/file-io.md) §3-§7: traversal, watching, checksums, records, moves (pre-code design)
- [../contracts/step-7-preview.md](../contracts/step-7-preview.md) §1: runtime jobs that start indexers
- [../contracts/integrations-top5.md](../contracts/integrations-top5.md) §4: export-to-authoring links
- [../areas/optimizer.md](../areas/optimizer.md): throughput goals for scanning
- [storage.md](storage.md), [jobs.md](jobs.md)
