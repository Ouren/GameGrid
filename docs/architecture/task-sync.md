# Task sync (GitHub issues)

How a GameGrid project reads GitHub issues and pull requests into a local mirror, links tasks to issues, and keeps linked tasks in step, and (1.1) how a person edits a linked issue or creates one from a task. The sync itself only reads: every read is a GET made by the desktop app's main process. A write goes from the server to main's writer, which shows it in its own window and sends it only after the person's Send there ([Writing to GitHub](#writing-to-github-11)). Checked against the code at commit 541b252 (2026-12-01).

The design is [github-two-way-sync.md](../integrations/github-two-way-sync.md) (revision 7); what another tracker would provide is [adding-a-tracker.md](../integrations/adding-a-tracker.md).

Local tasks, the change log and the safe Markdown pipeline are in [tasks.md](tasks.md). The broker and the shared rate budget are in [git-and-github.md](git-and-github.md).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/tasks/sync/start.ts` | `startTaskSync()`: builds the provider over the broker with the shared budget, the scheduler, installs the runtime, starts it | `src/payload.config.ts` `onInit`, only with `GG_AUTOSTART=1` and a desktop parent, right after `startGithubPolling()` |
| `src/tasks/sync/runtime.ts` | `setTaskSyncRuntime()` / `getTaskSyncRuntime()` on `globalThis` | `start.ts`; `httpSync.ts`; tests install fakes |
| `src/tasks/sync/scheduler.ts` | `createTaskSyncScheduler()`: the timer, one queue for every pass, back-off, pause, reconcile, `syncNow()` | `start.ts`; `httpSync.ts` `handleSyncNow()` |
| `src/tasks/sync/engine.ts` | `syncConnection()`, `reconcile()`, `linkTask()`, `unlinkTask()`, `importItems()`, `disconnect()`, `setRepos()`, `targetFields()`, `diffSynced()`, `prepareBodies()`, `upsertItems()` | scheduler; `httpSync.ts` |
| `src/tasks/sync/links.ts` | `commitsForTask()`, `pullsForTask()`: what points at a task, computed from stored rows in SQL | `httpSync.ts` `handleTaskGithub()` |
| `src/tasks/providers/types.ts` | `TaskProvider`, `RemoteItemData`, `RepoCursor`, `ProviderError`, a copy of the broker shapes (`GithubBrokerLike`); for writes the tracker-neutral `TaskWriter`, `WriteTarget`, `TrackerEdit`, `TrackerOutcome`, `TRACKER_NOT_SENT`, `MIRROR_BODY_MAX` | provider, engine, `writes.ts`, `githubWriter.ts` |
| `src/tasks/providers/github.ts` | `createGithubProvider()`: `changes()`, `get()` (with `raw`, the fields as GitHub returned them), `listRepos()`, `resolveRepo()`, and for writes `repoInfo()`, `assignees()`, `appCanWriteIssues()`; zod checks; `failFor()` status mapping | `start.ts`; tests |
| `src/tasks/providers/githubWriter.ts` | `createGithubTaskWriter()`: the GitHub `TaskWriter` over main's writer. Everything GitHub-only about a write: the named ops, `expected` from GitHub's raw values, `state_reason`, the Markdown a description is sent as, `issueUrl()` | `start.ts` |
| `src/tasks/sync/writes.ts` | The I/O around a write: `sendTask()`, `resolveConflict()`, `syncView()`, `createSyncView()`, `createIssue()`, `setEdits()`, `grantAdded()`, `revokeFor()`. Names no tracker | `httpSync.ts` |
| `src/tasks/sync/sendPlan.ts` | The Send plan, pure: `sendVerdict()` (whether the task can be written), `planLinked()` (per field: shown state, note, sent or held and why), `changesFor()` (the writes), `planCreate()` (what Create sends), `bodyEditable()`. Every hold rule is here | `writes.ts`; `tests/int/send-plan.int.spec.ts` |
| `src/tasks/sync/hybrid.ts` | One task, one issue: `reconcile()`, `assess()`, `resolveField()`, the field keys and the values the page shows; Issue Fields by configurable name (`fieldDefsOf()`, `customToSend()`) | engine, `writes.ts`, `httpSync.ts` |
| `src/tasks/sync/screenTypes.ts` | Types only, shared by the routes and the components: `TaskGithubView`, `SaveAnswer`, `SideValue`, `NotSentReason`, `AssignableAnswer` | `httpSync.ts`; `src/components/tasks/github/**` |
| `src/github/writeOps.ts` | The write contract between the server and main: `WRITE_ARGS` (zod per op), `WriteRequest`, `parseWriteRequest()`, `envelope()`, `WriteOutcome`, `NOT_SENT_REASONS`, `GitHubWriterLike` | `githubWriter.ts`; main's writer ([desktop.md](desktop.md)); `src/desktop/ipcBroker.ts` |
| `src/tasks/httpSync.ts` | The T2 route handlers under `/runtime`, and the write routes | `src/app/(frontend)/runtime/task-connections/**` and `src/app/(frontend)/runtime/tasks/[id]/{link,unlink,github}/**` |
| `src/collections/TaskSync.ts` | `task-connections` (with `mode` `read` or `two-way`, and `pendingCreates`), `remote-items` (with `bodyTruncated`), `task-links` (all REST read-only); `taskSyncCascades` schema hook | `TaskCollections.ts` `taskCollections`; `payload.config.ts` `beforeSchemaInit` |

Routes (all in `httpSync.ts`): `GET/POST /runtime/task-connections`, `PATCH/DELETE /runtime/task-connections/:id`, `GET /runtime/task-connections/repos?account=`, `POST .../:id/sync`, `GET .../:id/items`, `POST .../:id/import`, `POST /runtime/tasks/:id/link`, `POST /runtime/tasks/:id/unlink`, `GET /runtime/tasks/:id/github`.

Write routes (1.1, one task, one issue): `POST /runtime/tasks/:id/github/send` (`{}` for a linked task; `{ repo, anyway? }` creates the issue of an unlinked one), `POST .../github/resolve` (`{ field, choice: 'mine' | 'theirs' }`, no network); `GET /runtime/task-connections/:id/assignable?repo=` (who can be assigned, cached for a day), `GET .../:id/check` (the App's Issues permission, each repo's visibility and push access); and on `PATCH /runtime/task-connections/:id`, `edits: true|false` and `allowRepo: <repo id>`. The send route allows 900 s (`maxDuration`): it waits for the person in main's window. A task's fields are edited with the task's own saves (`PATCH /api/tasks/:id`), online or offline.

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

## Writing to GitHub (1.1)

Online only, one write at a time, each confirmed by the person in main's window. Nothing is queued or resent. The server never holds a token and never calls GitHub to write: `writes.ts` calls a `TaskWriter`, whose GitHub implementation (`githubWriter.ts`) calls main's writer over the IPC (`github.write`, `github.grant.request|revoke|state`, see [desktop.md](desktop.md)). Main reads again, shows the window, and sends.

**Turning edits on (`setEdits()`).** `PATCH ... { edits: true }` asks main for a grant for every repo of the connection (main's grant window; the route waits for the person). Only a grant sets `mode: 'two-way'`. The connection is read again after the window, so a repo added or renamed meanwhile is kept, and only the repos asked for lose their `noGrant` mark. Then `rereadBodies()` reads linked descriptions again in full. `edits: false` sets `mode: 'read'` and revokes repo by repo (`revokeFor()`), skipping a repo another connection of the same account still has edits on for.

**What main grants now (`writability()`).** Main's grants end on sign-out, so `mode` alone never says edits are allowed: the connection's and the task's GitHub views ask main (`TaskWriter.grants()`, main's `state`) each time, show a repo it holds no grant for as `noGrant` (the stored mark is left as it is), and block Send before the click ('no-grant'; 'grant-unknown' when main can't be asked). Nothing is granted but by main's window.

**A repo added while edits are on.** `handleUpdateConnection()` stores it with `noGrant: true` and opens main's grant window for it alone (`grantAdded()`). Until it is granted it is read like the others but never written: Send and the task view answer `no-grant`. Settings shows it with **Allow edits for this repo** (`PATCH { allowRepo }`).

**One task, one issue (`src/tasks/sync/hybrid.ts`; design: [github-hybrid-tasks.md](../integrations/github-hybrid-tasks.md)).** A linked task has one set of fields (title, description, status, assignees, labels, milestone, and in GitHub Issue Fields priority, start and due dates, effort and the asset's name), edited locally at any time. Each link's `base` keeps every field as both sides held it at the last agreement, in each side's terms. A sync (`reconcile()`, from `applyToLinked()`) takes GitHub's value where only GitHub changed; a field changed only here is unsent; one changed on both sides is a conflict unless the values now agree. A new link records the agreement at once (`settleNewLink()`). Links from before keep the read-mode rule until their first sync (`legacy`).

**Send (`sendTask()`).** Only when the person presses it. What a Send carries and holds is the Send plan (`sendPlan.ts`): the page's preview (`syncView()`, `createSyncView()`), the real Send and Create all run it, so the Send count and held line are what Send does. A milestone not known to be the repository's is decided on Send's own read of the repository's list; the preview knows the list from the milestone read's stored entries, else from the last Send's read in this process. GameGrid reads the issue (stored, with GitHub's changes taken where the task has none), holds conflicts, a milestone the repository lacks (`only-here`), a status GitHub has no step for (`no-status`), a custom field the owner doesn't have or has no option for (`no-field`, `no-option`), and custom field values while the writer can't send them (`not-yet`, `TaskWriter.customFields`). The rest go as ONE `writer.send()` (`issue.update`): one confirmation in main's window. Done closes as completed, Cancelled as not planned; the send route takes no close reason. After any answer the issue is read again (`settle` for a sent field: the task follows GitHub), so what didn't land is still unsent; nothing is resent by itself. Each sent field's replaced value goes to the change log (`remote:<field>`, source `sent`); a lost answer logs `remote:<field>:unsure`.

**Milestones (`milestones.ts`, `milestoneEntries.ts`; rules: [github-hybrid-tasks.md](../integrations/github-hybrid-tasks.md) 1a).** Read only. `syncMilestones()` lists each repository's (`TaskProvider.milestoneList()`) after a pass, at most every 15 minutes, and on Sync now; matches by the entries stored on `milestones.remote`; and brings in the source repository's values per field. `projectMilestonesView()` is the pages' data; `POST /runtime/milestones/:id/remote` the person's choice. Send uses the entry's number.

**Issue Fields.** The connection keeps the owner's field definitions (`issueFields.defs`, read by `readFieldDefs()` at most hourly at the end of a sync pass, for connections with linked tasks or edits on, before a create, and at once by Sync now and Settings' Check again; a failed read keeps its kind, HTTP status and, on a 403, the permission names GitHub asked for in `issueFields.error`, shown in Settings, and fields stay marked `fields-not-read` while none were ever read) and the names each task field maps to (`issueFields.names`, defaults Priority, Start date, Due date, Effort, Asset). A linked issue's values are read into its mirror row (`fieldValues`) before it is reconciled. The reads go through main's broker (`GET /user/issue-fields`, `GET .../issues/{n}/issue-field-values`) and are parsed leniently: an unknown type is skipped, and a list wrapped in an object is read but logged once. A field the owner doesn't have, values not read, or a value with no option stays local and is marked. Values are sent only while `TaskWriter.customFields` is on: for GitHub, Electron main's decision from its own environment, `GG_ISSUE_FIELD_WRITES=1` (`src/desktop/fieldWrites.ts`), passed to the server and enforced again by main's writer. Off by default until the owner's real test.

**A conflict (`resolveConflict()`).** `theirs` takes GitHub's value onto the task now (also the page's Undo for an unsent field); `mine` keeps the task's, which becomes unsent (logged `remote:<field>:mine-kept`).

**Create (`createIssue()`, through Send of an unlinked task).** A marker `{ task, repo, at }` goes into `pendingCreates` before `writer.create()`. `not_sent` clears it. `unknown` leaves it, and the next Send of that task warns "This issue may already exist" until **Create anyway** (`anyway`). `saved` with a number puts the number on the marker, logs `remote-created`, and `finishCreate()` reads the issue and links it (`linkCreated()`), then clears the marker. If that read fails the marker stays: the page shows "Issue #N was created on GitHub" with **Link it**, and the next sync (`completePendingCreates()`) or the next Send links it, sending nothing. If GitHub says the issue is missing or moved before it is linked, the marker goes and the task may be created again.

**Descriptions.** A description is editable only when it was read in full and GameGrid's document of it writes the same Markdown back (`bodyEditable()`: else `not-read-yet`, `cut` or `does-not-round-trip`). Rows stored before 1.1 are flagged by the migration. A sync of a two-way connection reads flagged linked descriptions again (`rereadIfNeeded()`), the same set at most once a day; one over `MIRROR_BODY_MAX` (`bodyOverLimit()`) is `cut` and never read again for editing.

**Removing a repo or disconnecting** revokes main's grant for it (`revokeFor()`), as turning edits off does.

**A task's GitHub view.** `handleTaskGithub()` returns the link, the mirror item (body as `mirrorBodyDoc()`, text through `cleanOneLine()`), `pullsForTask()`, `commitsForTask()` and "will close" notes, and `sync` (`syncView()`, `TaskSyncView`): every field's local and remote value with its state (`same`, `changed`, `conflict`, `local-only` with a note), the pending and conflict lists, and whether Send can go; for an unlinked task what Create would send, the repositories and any create left unanswered. `commitsForTask()` finds commits naming `GGT-<ref>` (stored `explicitRefs` or the message) and commits in connected repos that mention the linked issue; `pullsForTask()` finds polled PRs that mention it. Both match in SQL with GLOB patterns that need a number and name boundary, then confirm with `refs.ts` `mentionsIn()`. Closing keywords only show "will close"; GameGrid never changes a status itself.

## Invariants and limits

- **No token on the server.** The provider only calls `broker.request({ method: 'GET', ... })`. The broker shapes in `providers/types.ts` carry no token. Connections store `accountId` and `accountUserId`, never a token.
- **Writes only through main.** `mode` is `read` until main grants writes (`two-way`). `TaskProvider` has no write method; `TaskWriter` is the only way out, and it reaches GitHub only through main's writer, which re-reads, shows its window and needs the person's Send. A connection in `read` mode, or a repo marked `noGrant`, is refused on the server whatever main holds.
- **Tracker-neutral shared layer.** `writes.ts` and `screenTypes.ts` import no GitHub module (a test checks it). Change-log names are `remote:<field>[:element][:unsure|:mine-kept]` and `remote-created`; the change log screen also reads the `github:` names of early 1.1 builds.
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
- Writes: `tests/int/tasks-github-writes.int.spec.ts` (every field, conflicts at both reads, lost answers, creates and their markers, edits on and off, added repos, re-reads, the route for `allowRepo`, and that the shared layer names no tracker); `tests/int/github-write-ops.int.spec.ts` (the contract); `tests/int/tasks-two-way-schema.int.spec.ts` (the migration, both ways, and the body cap); `tests/int/ui-github-write.int.spec.ts` and `ui-tasks.int.spec.ts` (the screens and the change-log words).
- Fakes: `tests/helpers/fakeGithubBroker.ts`, `tests/helpers/fakeGithubWriter.ts` (main's writer: Send, Cancel, expiry, forced outcomes). Packaged e2e against a loopback mock: `tests/e2e/tasks-github.e2e.spec.ts`, and for writes `github-write.e2e.spec.ts` (main's window and its input rules) and `github-hybrid.e2e.spec.ts` (pending edits, one Send of several changes in one window, a held conflict, offline, create and a lost create). The write specs run one e2e at a time: main takes Send only while its window has the system's focus.

## Known gaps

- `providers/types.ts` keeps its own copy of the broker shapes, though its comment says they would be re-exported from `src/github/broker.ts` once that landed. The two copies agree today; nothing ties them together.
- `task-connections.cursor` is documented as `{ etag, since, commentsEtag? }`; nothing reads or writes `commentsEtag`.
- Deleting a linked task deletes its link (`hooks.ts` `tasksBeforeDelete()`) but writes no `unlink` event; the task's `delete` event is the only record.
- `handleImport()` passes a null provider when no runtime is set; this is safe only because `importItems()` never calls the provider.
- Scheduler state (`waitingUntil`, failures, reconcile times) is in memory only and starts fresh on each launch. So is `rereadIfNeeded()`'s once-a-day memo.
- A create answered `saved` whose link is still pending says `saved` with the issue number; the page shows the pending link from `createPending`, not from that answer.
- A linked task's `link` change-log row shows its value as raw JSON (from T2; the write rows read in words).
- A label whose name ends in `:unsure` or `:mine-kept` reads oddly in the change log (its last part is taken as the kind of entry).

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
- [../integrations/github-two-way-sync.md](../integrations/github-two-way-sync.md) (the write design), [../integrations/adding-a-tracker.md](../integrations/adding-a-tracker.md), [../integrations/github-writes-real-test.md](../integrations/github-writes-real-test.md) (the owner's real-GitHub test)
- [../areas/connections-online.md](../areas/connections-online.md), [../agents/security.md](../agents/security.md)
