# Task sync (GitHub issues, read mode)

How a GameGrid project reads GitHub issues and pull requests into a local mirror, links tasks to issues, and keeps linked tasks in step. The sync only reads: every GitHub call is a GET made by the desktop app's main process. Writing to GitHub (two-way sync) is not built (planned). Checked against the code at commit 07211b7 (2026-11-30).

Local tasks, the change log and the safe Markdown pipeline are in [tasks.md](tasks.md). The broker and the shared rate budget are in [git-and-github.md](git-and-github.md).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/tasks/sync/start.ts` | `startTaskSync()`: builds the provider over the broker with the shared budget, the scheduler, installs the runtime, starts it | `src/payload.config.ts` `onInit`, only with `GG_AUTOSTART=1` and a desktop parent, right after `startGithubPolling()` |
| `src/tasks/sync/runtime.ts` | `setTaskSyncRuntime()` / `getTaskSyncRuntime()` on `globalThis` | `start.ts`; `httpSync.ts`; tests install fakes |
| `src/tasks/sync/scheduler.ts` | `createTaskSyncScheduler()`: the timer, one queue for every pass, back-off, pause, reconcile, `syncNow()` | `start.ts`; `httpSync.ts` `handleSyncNow()` |
| `src/tasks/sync/engine.ts` | `syncConnection()`, `reconcile()`, `linkTask()`, `unlinkTask()`, `importItems()`, `disconnect()`, `setRepos()`, `targetFields()`, `diffSynced()`, `prepareBodies()`, `upsertItems()` | scheduler; `httpSync.ts` |
| `src/tasks/sync/links.ts` | `commitsForTask()`, `pullsForTask()`: what points at a task, computed from stored rows in SQL | `httpSync.ts` `handleTaskGithub()` |
| `src/tasks/providers/types.ts` | `TaskProvider`, `RemoteItemData`, `RepoCursor`, `ProviderError`, and a copy of the broker shapes (`GithubBrokerLike`) | provider, engine |
| `src/tasks/providers/github.ts` | `createGithubProvider()`: `changes()`, `get()`, `listRepos()`, `resolveRepo()`; zod checks; `failFor()` status mapping | `start.ts`; tests |
| `src/tasks/httpSync.ts` | The T2 route handlers under `/runtime` | `src/app/(frontend)/runtime/task-connections/**` and `src/app/(frontend)/runtime/tasks/[id]/{link,unlink,github}/route.ts` |
| `src/collections/TaskSync.ts` | `task-connections`, `remote-items`, `task-links` (all REST read-only); `taskSyncCascades` schema hook | `TaskCollections.ts` `taskCollections`; `payload.config.ts` `beforeSchemaInit` |

Routes (all in `httpSync.ts`): `GET/POST /runtime/task-connections`, `PATCH/DELETE /runtime/task-connections/:id`, `GET /runtime/task-connections/repos?account=`, `POST .../:id/sync`, `GET .../:id/items`, `POST .../:id/import`, `POST /runtime/tasks/:id/link`, `POST /runtime/tasks/:id/unlink`, `GET /runtime/tasks/:id/github`.

## How data flows

**Start.** Outside the desktop app `getGithubBroker()` is undefined, `startTaskSync()` returns false, and every route that needs GitHub answers 503 ("GitHub is not set up in this copy of GameGrid."). In the app, `scheduler.start()` first turns any `polling` state left by an earlier run back to `idle`, then ticks every `TICK_MS`.

**A tick.** `tick()` runs one pass through the single queue (`serial()`); a second tick while one is queued is skipped. If the shared budget says wait, the pass stops. For each connection `runOne()` skips `paused`, `needs-signin` and `polling` ones, ones still in `waitingUntil`, and ones polled less than `max(60, pollSec)` seconds × `budget.stretch()` ago, then calls `engine.ts` `syncConnection()`.

**One sync pass (`syncConnection()`).**
1. The account: it must be in `accounts()` and `signed-in`, else the connection becomes `needs-signin`. If the GitHub `userId` differs from `accountUserId`, the connection becomes `paused` with `account-changed`.
2. State `polling`. For each connected repo, `provider.changes()` reads `GET /repos/{repo}/issues?state=all&sort=updated&direction=asc&per_page=100[&since=]`, with `If-None-Match` on page 1. A 304 is `notModified`. Pages follow `Link rel="next"` only on `https://api.github.com/`, up to `MAX_PAGES_PER_PASS`; past that, `more: true` and `since` is the newest item seen. Each issue is checked alone with zod: unreadable ones are reported by number, and a page where none parse is `corrupt`. A 3xx or 404 on the feed makes the engine call `findRename()`, which accepts a new name only when the repo id matches the stored `repoId`.
3. `prepareBodies()` turns changed bodies into note documents with `bodyToDocSafe()` (worker, time limit) before any transaction, yielding with `setImmediate` between items.
4. `storePage()` writes the page's mirror rows (`upsertItems()`) in one transaction, after re-reading the connection: a removed repo or a deleted connection stops it. If an item fails validation, each item is retried in its own transaction and the bad ones are recorded in the repo cursor's `itemErrors` and on their links as `fetch` errors.
5. `applyToLinked()` applies each linked item in its own transaction: `targetFields()` then `diffSynced()`, and `payload.update()` with `ggSync`/`ggSource: 'github'`, so validation and the change log run. A task that refuses is marked on its link as `syncState: 'error'`, `errorKind: 'apply'`.
6. `saveRepoCursor()` merges the new cursor last, so a failure before it re-reads the page next time.
7. After all repos, `retryErroredLinks()` re-applies `apply` errors from the mirror, oldest first, once their back-off (`retryDueAt()`) has passed.
8. State `idle`, or `error` when every repo failed or any failure was `internal`. Per-repo errors go to `lastError` as "n of m repos failed".

**Synced fields (`targetFields()`).** Title from the issue (`taskTitleFromRemote()`, never empty); description from the stored `bodyDoc` (`mirrorBodyDoc()`); status `done` when closed, `todo` when open and the task was `done`, else unchanged; assignees are mapped logins (via `loginMap`, only profiles that still exist) plus local assignees whose profile is not in the login map, capped at 20. Labels, milestone and comments are not synced.

**After the pass (scheduler).** A rate limit (thrown or `state: 'waiting'`) sets `waitingUntil` to GitHub's retry time but at least `MIN_RATE_WAIT_MS`, and is not a failure. Other failures back off `tickMs × 2^(failures-1)`; at `MAX_FAILURES` the connection is set `paused`. After a clean pass a reconcile runs if one is due: daily (`RECONCILE_EVERY_MS`), or after "Sync now" at most once per `SYNC_NOW_RECONCILE_MS` and only while the budget is free. Reconcile errors are kept apart (`lastReconcileError`) and never pause.

**Reconcile (`reconcile()`).** Linked items not seen for `RECONCILE_STALE_DAYS` (or all, after Sync now), longest unseen first, at most `RECONCILE_MAX_PER_PASS`, get one `provider.get()` each. A 404, 410 or a 3xx marks the mirror row `missing` and the link `remote-missing`; the task stays. Account errors and rate limits end the reconcile; any other error marks that link `fetch` and goes on.

**Sync now.** `handleSyncNow()` calls `scheduler.syncNow()`, which resets the connection's failures, sets it `idle`, and runs `runOne(conn, true)` through the same queue.

**Link.** `handleLink()` → `linkTask()`: task and connection must share a project; the task must not be linked; `parseIssueRef()` accepts `#n` (only with one repo), `owner/repo#n` or a github.com issue or pull URL of a connected repo. A row missing from the mirror is fetched with `provider.get()` and parsed with `user` priority. `dryRun: true` returns `{ linked: false, changes, item }` and writes nothing. The real link, in one transaction, writes the mirror row and the link, applies the changes with `ggKeepOld` (the old description is kept in `task-events`), and writes a `link` event with `source: 'github'`.

**Unlink, repo removal, disconnect.** `unlinkTask()` deletes the link and logs `unlink`; the task keeps its values. `setRepos()` (PATCH with `repos`) and `disconnect()` (DELETE) call `dropLinksAndMirror()`: links of the removed repos are deleted with an `unlink` event each, and their mirror rows are deleted. No task, history or note is deleted, and nothing remote is touched.

**Import.** `importItems()` reads the mirror only (no network): issues (not pulls), not missing, not linked, matching repo, state, milestone and labels (`foldLabel()`, A-Z only). Dry run returns the count, `skippedLinked`, `capped` and the first `IMPORT_PREVIEW` titles. The real run creates each task and its link in its own transaction; failures are counted and the first 20 returned.

**A task's GitHub view.** `handleTaskGithub()` returns the link, the mirror item (body as `mirrorBodyDoc()`, text through `cleanOneLine()`), `pullsForTask()`, `commitsForTask()` and "will close" notes. `commitsForTask()` finds commits naming `GGT-<ref>` (stored `explicitRefs` or the message) and commits in connected repos that mention the linked issue; `pullsForTask()` finds polled PRs that mention it. Both match in SQL with GLOB patterns that need a number and name boundary, then confirm with `refs.ts` `mentionsIn()`. Closing keywords only show "will close"; GameGrid never changes a status itself.

## Invariants and limits

- **No token on the server.** The provider only calls `broker.request({ method: 'GET', ... })`. The broker shapes in `providers/types.ts` carry no token. Connections store `accountId` and `accountUserId`, never a token.
- **Read only.** `mode` has the one value `read`; `TaskProvider` has no write method.
- **Same origin.** Every POST, PATCH and DELETE handler calls `assertSameOrigin()`. The repo picker (a GET that spends the GitHub budget) uses `assertOwnPage()`: `Sec-Fetch-Site: same-origin`, else a same-origin check.
- **Locks.** A linked task refuses local edits to title, description and assignees, and status moves that disagree with open/closed (`validate.ts` `assertNotLocked()`; see [tasks.md](tasks.md)). Only writes with `req.context.ggSync` pass.
- **Nothing is silently deleted.** Remote deletion only marks `remote-missing`. Cascading foreign keys (`TASK_SYNC_CASCADES`) only ever remove connection, mirror and link rows; `taskSyncCascades` stops start-up if a key it expects is missing.
- **Remote text is untrusted.** Titles, labels, logins, milestones and state reasons go through `cleanOneLine()` with caps (`TITLE_MAX` 256, labels 50, logins 39, milestone 120, state reason 40; at most 100 labels and 50 assignees per item). Bodies are capped with `capUtf8()` at `BODY_MAX` (64 KB) and shown only as a validated note document. URLs that are not github.com issue or pull URLs of at most 300 characters are replaced with the canonical one. Repo names must match `REPO_PART` before they reach a broker path. Error texts are a validation message or an error kind, never a stack (`errorText()`).
- **Caps** (`engine.ts`): `IMPORT_MAX` 500, `IMPORT_PREVIEW` 20, `RECONCILE_STALE_DAYS` 7, `RECONCILE_MAX_PER_PASS` 50, `ITEM_ERRORS_KEPT` 20, `RETRY_ERRORED_MAX` 50, `RETRY_BACKOFF_MS` 5 min doubling to `RETRY_BACKOFF_MAX_MS` 6 h, at most 20 repos per connection. Scheduler: `TICK_MS` 30 s, `MAX_FAILURES` 3, `RECONCILE_EVERY_MS` 24 h, `SYNC_NOW_RECONCILE_MS` 10 min, `MIN_RATE_WAIT_MS` 60 s. Provider: `MAX_PAGES_PER_PASS` 10. Routes: `ITEMS_MAX_LIMIT` 100, `pollSec` 60 to 86,400, `loginMap` at most 100, link `ref` cut to 300 characters, import labels at most 10. `links.ts` `LINKED_LIST_MAX` 200.
- **Budget.** The provider asks `budget.waitMs()` before every request and feeds `observe()` (and `noteLimited()`) with every response; the scheduler stretches intervals with `budget.stretch()`. The same budget object serves the commit poller.
- **Storage boundary.** Nothing here imports `fs`; all data goes through Payload's local API or `rowReader()` SQL.

## How it is tested

- `tests/int/tasks-sync.int.spec.ts`: provider over the fake broker, the §4.1 table, locks, link preview, missing, disconnect, import, refs, scheduler.
- `tests/int/tasks-sync-review.int.spec.ts`, `tasks-sync-verify.int.spec.ts`, `tasks-sync-minor.int.spec.ts`: one test per review finding (per-link transactions, stuck `polling`, internal errors, retry order and back-off, apply vs fetch errors, repo-scoped mentions).
- `tests/int/tasks-sync-long-body.int.spec.ts`: a long body never stops a repo; one bad item fails alone.
- `tests/int/tasks-sync-routes.int.spec.ts`: every route, same origin, and 503 before a broker exists.
- `tests/int/commit-failure-callers.int.spec.ts`: a page or link that cannot commit is kept apart and lands next pass.
- `tests/int/schema-tasks-t2-migration.int.spec.ts`: indexes, REST read-only, cascades, one task per item, migrations.
- `tests/int/github-budget.int.spec.ts`: the shared budget. `tests/int/ui-tasks-github.int.spec.ts`: screen texts.
- Fakes: `tests/helpers/fakeGithubBroker.ts`. Packaged e2e against a loopback mock: `tests/e2e/tasks-github.e2e.spec.ts`.

## Known gaps

- `providers/types.ts` keeps its own copy of the broker shapes, though its comment says they would be re-exported from `src/github/broker.ts` once that landed. The two copies agree today; nothing ties them together.
- `task-connections.cursor` is documented as `{ etag, since, commentsEtag? }`; nothing reads or writes `commentsEtag`.
- Deleting a linked task deletes its link (`hooks.ts` `tasksBeforeDelete()`) but writes no `unlink` event; the task's `delete` event is the only record.
- `handleImport()` passes a null provider when no runtime is set; this is safe only because `importItems()` never calls the provider.
- Scheduler state (`waitingUntil`, failures, reconcile times) is in memory only and starts fresh on each launch.

**Differences from [tasks-t2.md](../contracts/tasks-t2.md) and [github-tasks.md](../integrations/github-tasks.md):**
- §3 lists `capabilities()`, `describe(conn)`, `changes(conn, cursor)` and `get(conn, ref)`. The code has `changes(accountId, repo, cursor)`, `get(accountId, repo, number)`, `listRepos()` and `resolveRepo()`, and no `capabilities()` or `describe()`.
- §3 adds a `gone` error kind; in the code `gone` is only a `get()` result reason (410), not a `ProviderErrorKind`.
- §4.1 says remote wins for mapped assignees; the code also keeps local assignees whose profile is not in the login map.
- §1 lists two `remote-items` indexes; the code also has a unique `(connection, remoteId)`.
- The Gate says e2e runs against the unpackaged app; the as-built note and `tests/e2e/tasks-github.e2e.spec.ts` use the packaged app.
- `github-tasks.md` says changes are checked "about every 5 minutes": that is the default `pollSec` of 300, checked on a 30 s tick.

## Related docs

- [tasks.md](tasks.md), [git-and-github.md](git-and-github.md), [desktop.md](desktop.md) (the main-process broker)
- [../contracts/tasks-t2.md](../contracts/tasks-t2.md), [../contracts/tasks-t1.md](../contracts/tasks-t1.md)
- [../integrations/github-tasks.md](../integrations/github-tasks.md), [../integrations/github-app-setup.md](../integrations/github-app-setup.md), [../integrations/github-sign-in.md](../integrations/github-sign-in.md)
- [../areas/connections-online.md](../areas/connections-online.md), [../agents/security.md](../agents/security.md)
