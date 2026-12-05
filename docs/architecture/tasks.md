# Local tasks (T1)

Local producer tasks: the rules behind `tasks`, `milestones`, `task-labels`, threaded task `notes` and the `task-events` change log, the task filter and its SQL query (including single-join tracker sync badges), the board move, bidirectional file↔task linking, online-first defaults, review-to-task, and the safe Markdown pipeline that turns remote issue and comment text into ProseMirror documents. Everything here works with no network and no tracker. Checked against the code at commit 4c6cdd3 (2026-12-05).

GitHub issue sync (T2) builds on this and is described in [task-sync.md](task-sync.md).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/collections/Model.ts` (`Tasks`) | The `tasks` collection: fields, indexes, `maxRows` limits, hooks `taskHooks` plus `customFieldsHook('tasks')` and `assignTaskRef` | `src/payload.config.ts` |
| `src/collections/TaskCollections.ts` | `milestones`, `task-labels`, `task-events`; `assignTaskRef()` (the lasting `ref` counter); `keyHook()` for `nameKey`/`titleKey`; registers `taskSyncCollections` | `src/payload.config.ts` (`taskCollections`) |
| `src/tasks/hooks.ts` | `taskHooks` (`tasksBeforeValidate`, `tasksAfterChange`, `tasksBeforeDelete`, `tasksAfterDelete`), `labelHooks`, `milestoneHooks` | the collection configs above |
| `src/tasks/validate.ts` | `validateTask()`, `validateLabel()`, `validateMilestone()`, the read-mode locks `assertNotLocked()`, `descriptionTextOf()`, `docFromPlainText()`, `idOf()`/`idsOf()` | hooks; sync engine |
| `src/tasks/events.ts` | `diffTask()`, `writeTaskEvents()`, `profileOf()`, `keptDescription()`, `taskEvents()` | hooks; `src/tasks/sync/engine.ts` |
| `src/tasks/actions.ts` | `taskSettings()`/`setTaskSettings()`, `createReviewTask()`, `openTasksForVersion()`, `parseMove()`/`moveTask()` | `src/model/review.ts`, `src/components/app/taskSettingsActions.ts`, `src/tasks/http.ts` |
| `src/tasks/taskFilter.ts` | The filter schema (`parseTaskFilter()`), the reference evaluator `matchesTask()` and `taskWhen()` (My tasks' When group) | `http.ts`, `query.ts`, browser filter bar |
| `src/tasks/query.ts` | `compileTaskFilter()` to SQL, `queryTasks()` (keyset paging, counts, groups, quick counts, `QueryRow.sync` from one SQL join, `evaluateSyncFiltered()` for `sync` clauses; one project or all), `myTasks()`, `milestoneProgress()`, `loadTaskFacts()` (tests only) | `http.ts` |
| `src/tasks/providers/tracker.ts`, `registry.ts` | Tracker-neutral `TrackerDescriptor`, `TrackerCapabilities`, `RemoteRef`, `BUILT_IN_DESCRIPTORS` (`github`, `gitlab`, `forgejo`, `gitea`), `describeTracker()`, and the `globalThis.__ggTrackerRegistry` (`registerTracker()`, `trackerFor()`, `descriptorFor()`, `parseAnyRef()`) | `query.ts`, `httpSync.ts`, `src/tasks/sync/*`, UI components |
| `src/components/app/TaskPicker.tsx`, `taskApi.ts` | Bidirectional file↔task linking (`linkFilesToTask()`): pick or search a task from `/files` (`SelectionBar`) or `/files/[id]` (`FileTaskLink`), or pick files from `/tasks/[id]`, keeping loading, empty and error states distinct | `/files`, `/files/[id]`, `/tasks/[id]` |
| `src/tasks/http.ts` | `handleQueryTasks()`, `handleMoveTask()`, `handleMyTasks()`, `handleMilestoneProgress()` | `src/app/(frontend)/runtime/tasks/{query,mine,[id]/move}/route.ts`, `src/app/(frontend)/runtime/milestones/[id]/progress/route.ts` |
| `src/tasks/people.ts` | The Assignees column: `peopleForRows()` (a task's profiles, its linked item's assignees by login or the profile Settings matched, and the current profile as the signed-in tracker account while signed in), `refreshPeople()` (after an idle sync pass, at most every 6 hours, never while signed out: the provider's `me()`, `people()` and `avatar()`, up to 40 avatars a pass, re-encoded by `reencodeAvatar()` to a 44 px WebP in the app-data cache under `avatars/<provider>/<login>.webp`, with `people/<provider>.json` holding who "me" is and where each avatar came from), `handleAvatar()` | `http.ts` `handleQueryTasks()` (each row's `people`), `sync/scheduler.ts`, `src/app/(frontend)/runtime/avatars/[provider]/[login]/route.ts`; shown by `src/components/app/AssigneePeople.tsx` |
| `src/tasks/constants.ts`, `src/tasks/dates.ts` | Values and limits; `YYYY-MM-DD` day helpers `isYmd()`, `localYmd()`, `addDays()` (pure, browser-safe) | everything above |
| `src/tasks/refs.ts` | Pure parsing of `GGT-<ref>`, `#n`, `owner/repo#n` and issue URLs: `taskRefsIn()`, `parseIssueRef()`, `mentionsIn()`, `isRepoName()` | sync engine, `sync/links.ts`, GitHub provider, `httpSync.ts` |
| `src/tasks/remoteText.ts` | Remote text to safe values: `cleanOneLine()`, `capUtf8()`, `sliceWhole()`, `taskTitleFromRemote()`, the plain fallback `bodyToDoc()` | provider, engine, Markdown pipeline |
| `src/tasks/markdown.ts`, `markdownGuard.ts`, `markdownParse.ts` | The mdast-to-note mapping `mdastToDoc()`/`markdownToDocWith()`, the linear pre-check `markdownIsTame()`, the GFM parser wrapper `parseMarkdown()` | the worker; tests |
| `src/tasks/markdownBody.ts` | `bodyToDocSafe()` (parse in a worker with a time limit), `mirrorBodyDoc()`, `closeMarkdownWorker()` | sync engine `prepareBodies()`, `targetFields()`; `httpSync.ts` |
| `src/jobs/workers/markdown.worker.ts` | Worker-thread entry: warms up, then answers parse messages | bundled to `markdown.worker.cjs` by `scripts/prepare-standalone.mjs`, started by `markdownBody.ts` |

## How data flows

**Creating or editing a task (Payload REST or local API).**
1. `hooks.ts` `tasksBeforeValidate()` runs `validate.ts` `validateTask()`. It trims and checks the title (only when new or changed), status, priority, `dueDate`, the description (through `src/model/noteBody.ts` `validateNoteBody()`), derives `descriptionText`, de-duplicates relations, checks the limits, checks assignees exist, and checks labels and milestone belong to the task's project (also when the project changes). It refuses; it never truncates.
2. On update it calls `assertNotLocked()`: on a legacy read-mode link (`task-links` without a hybrid `base`), changes to title, description and assignees are refused with `LOCKED_MESSAGE`, a status change is refused while the issue is closed, and a move into or out of `done` is refused while it is open. Hybrid links (`base` present, 1.1+) allow offline local edits to every field and reconcile per field on sync or Send; writes with `req.context.ggSync` always pass (see [task-sync.md](task-sync.md)).
3. `customFieldsHook('tasks')` runs next, then `TaskCollections.ts` `assignTaskRef()` (beforeChange) gives a new task its `ref` from the `counters` row `task-ref` with one `INSERT ... ON CONFLICT ... RETURNING`, inside the create's transaction. On update, any `ref` sent is replaced by the old one.
4. `tasksAfterChange()` writes `task-events` rows via `events.ts` `writeTaskEvents()`: one `create` row, or one row per changed field from `diffTask()`. `description` and `customFields` are logged as edited with no content, except when the sync sets `ggKeepOld` (linking replaces local text): then `keptDescription()` keeps the old document, capped. Rows record the task's `ref`, a title snapshot, the profile from `profileOf()` (server context first, else the profile cookie) and `source` (`github` when `ggSource` is set, else `local`).

**Deleting a task.** `tasksBeforeDelete()` sets `req.context.ggTaskDelete`, tombstones the task's notes and their replies (`deleted: true`; `src/model/notes.ts` lets only this context do it), restores the context, then deletes the task's `task-links` row if the collection exists (which cascades `task-link-comments`). `tasksAfterDelete()` writes the `delete` row.

**Listing tasks.** `GET /runtime/tasks/query` (`http.ts` `handleQueryTasks()`) checks `project` (an id, or `all` for every project: My tasks), parses `filter` with `parseTaskFilter()`, checks `sort`, `group`, `limit` (1 to `MAX_QUERY_LIMIT`) and the cursor, then calls `query.ts` `queryTasks()`:
1. `compileTaskFilter()` turns the clause group into one SQL predicate over `tasks t`. Text "contains" uses an escaped `LIKE`; for 3+ characters the `tasks_fts` trigram table pre-filters first and the `LIKE` decides.
2. One page: `SELECT id, sortkey ... ORDER BY k, id LIMIT limit+1` with a keyset cursor (`encodeCursor()`/`decodeCursor()`, base64url JSON).
3. The total: exact `count(*)`, or, under a text filter, a count of at most `TASK_COUNT_CAP` + 1 rows, with `capped: true`.
4. Optional group counts (`groupCountsWhere()`, `COUNT ... GROUP BY`), then `hydrate()` loads list columns, assignees, labels, file counts, and—in a single SQL join across `task_links`, `remote_items`, `task_connections`, `milestones`, `assets`, `versions` and `projects`—computes `row.sync` (`TaskRowSync`: `{ kind, ref, state, url, queuedResend? }` via `summarizeLinkSync()` and `conn_pending_sends`, or `will-create` from `task-connections.pendingCreates`). When the filter includes `sync` clauses (`local`, `synced`, `not-sent`, `conflict`, `remote-missing`, `will-create`), `evaluateSyncFiltered()` evaluates them in exact sort order over SQL-narrowed chunks. Each statement is followed by `pause()` (`src/lib/pagedRows.ts`).
5. The reply is `{ rows, nextCursor, total, capped, titleOnly, groups?, quick? }`. Each row carries `project`, `projectName` and `sync`. `group=when` gives `TASK_WHEN_KEYS` in order (overdue: open and due before today; today; next-7-days: tomorrow to today + `NEXT_DAYS`; later; none; earlier: closed and due before today), one per task; `group=project` gives project ids. `quick=1` adds the chips' counts (overdue, today, next 7 days, in progress, in review, blocked) over the same scope and filter, each equal to the total that adding its clause would give. The due filter also takes `today` and `next-7-days`.

**Online-first task creation.** `projects` stores optional `defaultConnection` and `defaultRepo` (`src/collections/Projects.ts`, cleared on disconnect). When a project has a two-way tracker connection with a default repository (or a single granted repository), `NewTask` ticks **Create on &lt;tracker&gt;** by default and calls `POST /runtime/tasks/:id/tracker/send`; if offline or signed out, the local task stays saved and `pendingCreates` marks it `will-create` (`Will create on <tracker>`).

**Board move.** `POST /runtime/tasks/:id/move` checks the origin (`assertSameOrigin()`), `parseMove()` checks the body, and `moveTask()` compares `expectedUpdatedAt` (409 with the current doc on mismatch), replaces `from` with `value` for assignees, and saves through `payload.update()`, so validation, locks and the change log all run. A `ValidationError` becomes 400.

**My tasks and milestone progress.** `myTasks()` scans the profile's tasks once and buckets them into `open`, `dueSoon` (today to today + `DUE_SOON_DAYS`), `overdue` and `blocked`, each with a count and the first `MY_TASKS_PER_BUCKET`. `milestoneProgress()` returns done of total and the overdue tasks. "Today" is `dates.ts` `localYmd(new Date())`, the machine's local day.

**Review to task.** `src/model/review.ts` calls `createReviewTask()` inside the review's transaction when it writes a new needs-changes row with `createTask`, and `openTasksForVersion()` on approval (ids only; nothing is closed). The title is "Changes: <asset> v<n>"; the note becomes one paragraph per line (`docFromPlainText()`); the assignee is the last publisher from `publishes.profile`, if any. The per-project default is `projects.settings.tasks.reviewToTask` (default on), saved with `src/storage` `updateProjectSetting()`.

**Versions on GitHub.** In a project connected to GitHub, the version page's **Linked tasks** (`src/components/app/VersionLinkedTasks.tsx`, from `GET /runtime/versions/:id/tasks`, `src/tasks/sync/versionTasks.ts`) lists each task with its status, its issue and its Send state from the Send plan, read only, and says what GitHub holds: the Version and Art Review Issue Fields ([../integrations/github-hybrid-tasks.md](../integrations/github-hybrid-tasks.md)). The page never sends. When every linked task is Done and the version isn't approved, it asks "Approve this version?"; the person clicks. A review's new task offers **Create on GitHub…**, which opens the task, whose own Create shows what goes and asks to confirm.

**Remote issue body to description.** `markdownBody.ts` `bodyToDocSafe()`:
1. Cut to `MARKDOWN_MAX` on a whole character. Empty gives null.
2. `markdownGuard.ts` `markdownIsTame()`: a linear count against `GUARD_LIMITS`. Text past any limit gets the plain fallback `remoteText.ts` `bodyToDoc()`.
3. No `GG_WORKER_DIR`, or a body whose sha256 is in the timed-out set: plain fallback.
4. Otherwise one shared `MarkdownWorker` parses it (`parseMarkdown()` then `mdastToDoc()`), one job at a time, `user` lane before `background`. Past `PARSE_TIMEOUT_MS` the worker is terminated, the body is remembered, a fresh worker starts, and the plain fallback is used.
5. The result is checked again with `validateNoteBody()`. The function never throws.

## Invariants and limits

- **Storage boundary.** No file in `src/tasks`, `src/collections/Task*.ts` or the worker imports `fs`; settings writes go through `src/storage` `updateProjectSetting()`. `check:fs-boundary` (`scripts/check-fs-boundary.mjs`) enforces it. The Markdown worker is pure CPU: no file or network access.
- **Same origin on writes.** `/move` uses `assertSameOrigin()`. Payload REST writes keep their own origin guard (not checked here **(unverified)**).
- **Rich text** is only ever the note allowlist (`src/model/noteBody.ts`). Remote Markdown: raw HTML becomes literal text, images never load (they become a "🖼 alt (image on GitHub)" label, linked only when `isSafeHref()` allows), links are http, https and mailto only, tables become code blocks, task lists get ☐/☑, headings 4-6 become level 3.
- **Change log is append-only.** `task-events` REST access is false for create, update and delete; `beforeChange` (update) and `beforeDelete` hooks refuse rewrites through the local API too. `task` is a plain number (the `ref`), so the log outlives the task.
- **Refs are never reused.** `assignTaskRef()` only counts up; the `ref` field is read-only in REST.
- **Dates** are `YYYY-MM-DD` text, never timestamps (`isYmd()`; `isDay()` in `TaskCollections.ts` for field validation).
- **Unique names.** Label names and milestone titles are unique per project in any case: `nameKeyOf()` (trim, NFC, lower case) into `nameKey`/`titleKey`, with a unique `(project, key)` index.
- **Limits** (`constants.ts` `TASK_LIMITS`): `titleMax` 256, `assignees` 20, `labels` 30, `files` 200, `labelNameMax` 50, `milestoneTitleMax` 120, `descriptionTextMax` 20,000, `reviewNoteMax` 4,000. Also `MAX_QUERY_LIMIT` 200, `TASK_COUNT_CAP` 1,000, `TEXT_DESCRIPTION_MIN_CHARS` 3, `DUE_SOON_DAYS` 6, `MY_TASKS_PER_BUCKET` 20. Filter clauses and value length come from `src/model/filterSchema.ts` (`MAX_FILTER_CLAUSES`, `MAX_FILTER_VALUE`).
- **Filter safety.** Values with a lone surrogate or a NUL are refused. FTS input is one quoted string (`ftsQuery()`), so no FTS syntax reaches the parser. Text comparison folds A-Z only, as SQLite's `lower()` does, so SQL and `matchesTask()` agree.
- **Markdown caps.** `MARKDOWN_MAX` 64 KB; `PARSE_TIMEOUT_MS` 250; `BOOT_TIMEOUT_MS` 10,000; worker `maxOldGenerationSizeMb` 256; `TIMED_OUT_MAX` 2,000 remembered bodies; mapping `MAX_BLOCK_DEPTH` 12, `MAX_BLOCKS` 2,000, `MAX_INLINE_DEPTH` 24; plain fallback `MAX_PARAGRAPHS` 2,000. `GUARD_LIMITS`: `maxWeight` 20 KB, `maxLines` 1,500, `maxLineNesting` 6, `maxMarkerIndent` 24, `maxContainerLines` 600, `maxDeepLines` 120, delimiters 500 per paragraph / 2,500 in all, brackets 250 / 1,200, `maxAngles` 1,500, `maxBackticks` 1,500, `maxPipes` 2,400. `plainText()` is iterative, so deep trees never overflow the stack.
- **Kept old descriptions** are capped at `KEPT_DESCRIPTION_MAX` (64 KB of JSON).
- **Remote text** is cleaned of control and bidi characters and lone surrogates before it is stored or shown.

## How it is tested

- `tests/int/tasks-rules.int.spec.ts`: validation, limits, labels and milestones, the change log, deleting a task with someone else's comment.
- `tests/int/tasks-filter.int.spec.ts`: schema; SQL against `matchesTask()` on 320 random filters; group counts (When against `taskWhen()`); My tasks across projects, quick counts and deleted profiles; paging every sort both ways; linked asset; 1, 2 and 3+ character text; capped counts; FTS kept in step; early years; forged cursors.
- `tests/int/task-fuzz-filter.int.spec.ts` and `tests/int/task-fuzz-description.int.spec.ts`: seeded fuzz of hostile filters and hostile descriptions.
- `tests/int/tasks-flow.int.spec.ts`: review-to-task (on, off, approval, rollback in the same transaction), my tasks and milestone buckets, the `/runtime` routes (validation, cursor, move with same origin and 409), task settings.
- `tests/int/schema-tasks.int.spec.ts`, `schema-tasks-search.int.spec.ts`, `schema-tasks-migration.int.spec.ts`: fields, unique names, append-only log, `tasks_fts` triggers, migrations up and down with data.
- `tests/int/project-settings.int.spec.ts`: two settings saves at once both survive.
- `tests/int/tasks-markdown.int.spec.ts` (mapping and 600-case tree fuzz), `tests/int/tasks-markdown-parse.int.spec.ts` (real parser, 600 hostile strings, deep nesting and 64 KB floods under 300 ms, worker timeout and restart), `tests/int/tasks-markdown-worker.int.spec.ts` (start-up timeout, late exits, lanes, timed-out bodies), `tests/int/quake-worker-bundle.int.spec.ts` (worker bundles stay pure).
- UI side: `tests/int/ui-tasks.int.spec.ts`, `tests/int/ui-task-panel.int.spec.ts`; packaged-app e2e `tests/e2e/tasks-t1.e2e.spec.ts`.

## Known gaps

- `nameKeyOf()` exists twice (`src/tasks/validate.ts` and `src/collections/TaskCollections.ts`), as do two day validators (`dates.ts` `isYmd()` and `TaskCollections.ts` `isDay()`). They agree today; nothing ties them together.
- `markdownGuard.ts` says a body that passes "parses in under 200 ms"; the tests assert under 300 ms.
- In development (no `GG_WORKER_DIR`) every remote body is shown as plain paragraphs, never formatted.
- The contract's performance bar (20k tasks, first page in 300 ms or less) is not asserted by any test found under `tests/int` **(unverified)**.
- The `tasks_fts` table and its triggers are in the migrations, not in `src/tasks`; their exact SQL was not read here **(unverified)**.

**Differences from [tasks-t1.md](../contracts/tasks-t1.md):**
- §3 says the query returns `{ rows, nextCursor, groups? }`; the code also returns `total`, `capped` and `titleOnly`.
- §2 says `dueSoon` is "≤7 days"; the code uses today to today + 6, which is what the final clarifications say.
- Lead decision C says `taskHooks` is replaced by named exports; the final clarifications keep both, and the code exports both.
- `tasksBeforeDelete()` also deletes the task's `task-links` row, and `task-events` has a `source` field. Both come from T2, not T1.

## Related docs

- [task-sync.md](task-sync.md): GitHub issue sync, locks from the sync side, refs in commits
- [git-and-github.md](git-and-github.md): where `GGT-` refs in commits come from
- [../contracts/tasks-t1.md](../contracts/tasks-t1.md), [../contracts/tasks-t2.md](../contracts/tasks-t2.md)
- [../contracts/review-filters-views-publishes.md](../contracts/review-filters-views-publishes.md)
- [../integrations/github-tasks.md](../integrations/github-tasks.md)
- [../agents/security.md](../agents/security.md)
