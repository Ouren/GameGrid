# Contract: task tracking T1, local producer tasks

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/tasks.md](../architecture/tasks.md). Where they differ, the code and the architecture page win.

The lead owns this file; propose changes to the lead, don't edit it. Branch: `v1/tasks-t1`, cut from `main` after `v1/test-hygiene` merges. **Don't start editing source until the lead says "go".**

Plan: `.claude/plans/task-tracking-plan.md` §2 (fields, views, review-to-task and links) and §9 (T1 row). Owner decisions (2026-11-24/25):
- local-only tasks stay;
- "needs changes" offers a task, ticked by default and never created silently;
- agents get read-only access later (T5);
- GitHub is out of scope for T1. No network calls, no tokens, no provider code.

Standing rules:
- **Same as every wave:** same-origin on mutating routes, `src/proxy.ts` stays, storage only through `src/storage`, no code-file parsing.
- **Payload-generated `/api` writes** keep their origin guard.
- **Rich text** reuses `src/model/noteBody.ts`: the same allowlist, with no raw HTML.
- **No new dependencies.**
- **Before reporting:** no commits, no branch switching, no `npm install`. Run `typecheck`, `lint`, `test`, `check:fs-boundary` and `check:no-code-parsing`.

## Who writes what

| Session | Files (only these) |
|---|---|
| File IO | `src/collections/Model.ts` (the tasks fields), new `src/collections/Tasks*.ts` if splitting (`milestones`, `task-labels`, `task-events`), migrations including the `owner` → `assignees` migration, `src/lib/pagedRows.ts` reuse, their `tests/int/*` |
| Task Tracking | `src/tasks/**` (new: model rules, validation, `taskFilterSchema` and its evaluator, my-tasks query, task-events writer, review-to-task hook), the one hook call in `src/model/review.ts`, `tests/int/tasks-*.int.spec.ts` |
| UX/UI | `src/components/app/**` and the frontend pages: tasks list, board, task detail, milestones, my tasks, home card, the review form checkbox, task panels on asset/version/file pages, Copy ref; `src/prefs/schema.ts` (saved views `scope`) |
| Bug Fixing | `tests/e2e/tasks-t1.e2e.spec.ts`, task fuzz for the filter schema and rich text, and the full gate |
| Lead | Registering collections in `src/payload.config.ts`, migration review, this file |

## 1. Data (File IO)

- **`tasks`** gains:
  - `description`: a rich-text doc validated by `noteBody`;
  - `assignees`: hasMany → `profiles`;
  - `priority`: `none|low|medium|high|urgent`, default `none`;
  - `dueDate`: a date;
  - `labels`: hasMany → `task-labels`;
  - `milestone` → `milestones`;
  - `files`: hasMany → `files`.
  - The title becomes 1–256 characters. Status stays `todo|in-progress|blocked|done`. The existing `owner` text is kept (read-only, "Owner (text)").
- **`milestones`:** `{ project (required), title 1–120, dueOn?, state open|closed }`, with titles unique per project.
- **`task-labels`:** `{ project (required), name 1–50 (unique per project, case-insensitive), color (#rrggbb) }`.
- **`task-events`:** an append-only change log, `{ task, at, profile?, field, from, to }`, one row per changed field. Written by Task Tracking's hook. There's no update or delete access at all.
- **Migration:** add the columns and tables. For each task whose `owner` text exactly matches (case-insensitively) one profile's name, add that profile to `assignees`, but keep `owner`. Unmatched owners are left as text. Include `down`.
- **Indexes:** `(project, status)`, `(project, due_date)`, `milestone`, and the assignee join.
- **Limits:** a task can have at most 20 assignees, 30 labels and 200 linked files.

## 2. Rules and queries (Task Tracking, `src/tasks/`)

- `validateTask` checks:
  - the milestone, labels and assignees belong to the task's project;
  - `dueDate` is a real date;
  - the description passes `noteBody`.
- **`taskFilterSchema`** is a sibling of `filterSchema`, with the same clause and group shape, operators and limits.
  - Fields: `status`, `assignee` (a profile id, or `me`), `priority`, `label`, `milestone`, `due` (`overdue|today|this-week|next-7-days|none` when exact, otherwise a date), `linked` (`asset:<id>|version:<id>|file:<id>`) and `text` (title and description text).
  - The evaluator reads facts in batches; nothing is fetched per task.
- **`myTasks(profile)`** returns `open`, `dueSoon` (≤7 days), `overdue` and `blocked`, as counts plus the first 20 tasks of each.
- **Task-events:** a hook on task updates records changed fields only. Rich-text changes are recorded as a single "description edited" entry, without the content.
- **Review-to-task:**
  - When `setReviewStatus` sets `needs-changes` and the request includes `createTask: true`, create one task in the same transaction: title "Changes: <asset> v<n>", description from the review note, linked to the version and its asset, and assigned to the version's last publisher profile if known.
  - When the request doesn't include it, create nothing.
  - The per-project default (on) lives in `projects.settings.tasks.reviewToTask`.
  - On `approved`, return `openLinkedTasks` (ids) so the UI can offer "Mark done?". Never close tasks automatically.
- **Comments** are notes whose `target` includes `tasks`. File IO adds `tasks` to the notes target relation.

## 3. Routes (Task Tracking; same-origin on writes)

- `GET /tasks/query?project=&filter=<json>&group=&sort=&cursor=&limit=` (paged, limit up to 200): returns `{ rows, nextCursor, groups? }`.
- `POST /tasks/:id/move`: takes `{ field: 'status'|'assignee'|'milestone'|'priority', value }`. Board drags use it, and it writes task-events.
- `GET /tasks/mine` and `GET /milestones/:id/progress`.
- Otherwise, create and update go through Payload's REST with the hooks above.

## 4. UI (UX/UI)

- **Tasks list:**
  - server-paged, with no 500-row cap;
  - sortable columns: title, status, assignees, priority, due, milestone, labels, updated;
  - grouping by status, assignee, milestone, label or priority;
  - the task filter bar, and saved views with `scope: 'tasks'`. Existing views default to `files`.
- **Board:** columns by status, assignee or milestone; dragging calls `/move`. It must be keyboard-accessible: move with a menu or keys, not only drag.
- **Task detail:** the description editor (the notes editor), all fields, links to the asset, version and files with thumbnails, comments, the change log (task-events) and **Copy ref** (`GGT-<id>`). Copy ref only copies; commit linking of `GGT-` arrives in T2.
- **Milestones:** a list and a detail page with progress, the due date and overdue tasks.
- **My tasks:** an app-frame entry and a home-page card with open, due soon, overdue and blocked.
- **Review form:** under "Needs changes", a "Create a task for these changes" checkbox, ticked per the project default and visibly labelled. On approve, a "Mark N linked tasks done?" prompt.
- **Asset, version and file pages:** a Tasks panel listing linked tasks, with quick create.
- **Settings > Tasks:** the review-to-task default, and label and milestone management.

## Gate

- **Unit tests:**
  - validation, including cross-project refs refused;
  - the `owner` migration, covering matched, unmatched and duplicate profile names;
  - each taskFilter field, in batched and bulk modes;
  - myTasks bucket boundaries, with time-zone-safe dates;
  - task-events (no rows on no-op updates);
  - review-to-task (on, off, approve prompt, and the same transaction: a failed review creates no task);
  - the limits.
- **Bug Fixing fuzz:** at least 300 cases for taskFilter, and description docs with hostile content (script tags, javascript: links, huge depth). Each is refused or sanitised, never rendered raw.
- **E2E against the packaged app:**
  - create a label, a milestone and a task with every field;
  - list grouping and a saved tasks view;
  - a board drag, and the keyboard move;
  - My tasks and the home card;
  - review "needs changes" with the box ticked creates exactly one linked task, and unticked creates none;
  - approve shows the prompt;
  - comments on a task;
  - the change log shows the edits;
  - the version page Tasks panel;
  - the existing review, notes and tasks e2e still pass.
- **Performance (Optimizer review, GG_PERF=1):** a 20k-task query with a filter and grouping returns the first page in under 300 ms, with no event-loop stall over 100 ms.
- **The full gate:** `npm run ci:local`, then green GitHub Actions on Windows after the merge.

## Lead decisions on File IO's review (2026-11-25). These override the sections above.

1. **Assignees:** profiles are global, so check only that each assignee exists.
2. **What deleting removes:**
   - `task-events.task` is a plain number, not a relationship (no FK), so the log survives a task's deletion. `profile` is an optional relationship.
   - **Deleting a project** that still has tasks, milestones or labels is refused, with a clear message. Nothing cascades.
3. **The change log can't be rewritten:**
   - `task-events` REST access is false for create, update and delete. The writer uses the local API.
   - A `beforeChange` hook (on update) and a `beforeDelete` hook refuse rewrites. No database triggers.
4. **Dates:** `dueDate` and `dueOn` are text in `YYYY-MM-DD`, validated, never timestamps.
5. **Text search:** a hidden derived `tasks.descriptionText` column is kept up to date on save, and the `text` filter uses it with the title.
6. **Hooks:**
   - Task Tracking writes `src/tasks/hooks.ts`, exporting `taskHooks { beforeValidate, afterChange }`, and lands a stub first. File IO spreads it into the tasks collection.
   - Only Task Tracking validates descriptions.
   - Review-to-task turns the plain review note (4,000 characters at most) into a doc, one paragraph per line.
7. **`owner`:** read-only from now on. REST create and update are false, and the admin view is read-only. UX/UI stops writing it (entityActions, TaskList) in this wave.
8. **Last publisher:** comes from `publishes.profile`. If it's null, there's no assignee.
9. **The owner migration:** names are compared trimmed, NFC-normalised and lower-cased, in JS. If 2 or more profiles match, it assigns none. It can be re-run safely, writes no task-events rows, and its `down()` leaves `owner` untouched.
10. **Unique names:** label names **and** milestone titles are unique per project regardless of case, using a hidden `nameKey` / `titleKey` column with a unique index.
11. **Title length:** the 256-character limit is checked only when the title changes. Nothing is truncated.
12. **Migrations:** `down()` is hand-written (DROP INDEX and DROP COLUMN), never the generator's table rebuild. Test down and up with data in place, including notes and replies.
13. **Comments when a task is deleted:** its notes, and their replies, are tombstoned (`deleted: true`), not left without a target. The notes' "needs a target" message and the UI types include tasks (UX/UI).
14. **Indexes:**
    - a hand-written composite index on `tasks_rels` for (profiles_id, path, parent_id);
    - `(project, updated_at)` on tasks.
    - Limits use `maxRows` (20 / 30 / 200).
15. **Changing a task's project:** the task is revalidated. If its milestone or labels belong to the old project, the change is refused, unless the same request replaces or clears them.

## Lead decisions on Task Tracking's review (2026-11-25). These override the sections above.

- **A. Review-to-task:** Task Tracking owns the edits to `src/model/review.ts`: `opts.createTask`, creating the task inside the existing transaction, and `taskId` / `openLinkedTasks` on the result. It also owns `versions/[id]/review/route.ts`, and UX/UI owns `reviewActions.tsx`.
  - A task is created only when a **new** needs-changes row is written.
  - The box is ticked by default only on the change *into* needs-changes.
  - The agent path never passes `createTask`.
- **B. Routes:** these move under `/runtime`: `/runtime/tasks/query`, `/runtime/tasks/:id/move`, `/runtime/tasks/mine` and `/runtime/milestones/:id/progress`. The `/tasks` and `/milestones` pages belong to UX/UI.
- **C. Hooks:** `src/tasks/hooks.ts` exports `tasksBeforeValidate`, `tasksAfterChange`, `tasksAfterDelete`, and the label and milestone validators. This replaces the `taskHooks` object. File IO wires them in.
- **D. Change log:** `task-events` keeps `taskId` (a number) plus a `taskTitle` snapshot, and records create, update and delete.
- **E. Text search:** `descriptionText`, as decided above.
- **F. Filtering:** the task filter may compile to a SQL/Payload `where` instead of reading facts in batches, provided its results match the reference evaluator. Tests compare the two on a random corpus.
- **G. Dates:** **this proposal is overridden.** `dueDate` and `dueOn` stay `YYYY-MM-DD` text, as File IO decided (#4). "This week" means today through today plus 6, in the user's local calendar.
- **H. Moving a task:** `/move` takes `{ field, from?, value, expectedUpdatedAt? }`. A mismatch returns 409.
- **I. Limits:** enforced in Task Tracking's validator, with `maxRows` as a backstop. Project settings are read, merged and then written.
- **J. The notes "needs a target" message** (`src/model/notes.ts`) is File IO's, along with adding `tasks` to the notes target.
- **K. Duplicate profile names:** no match, as File IO decided (#9).

## Final clarifications (2026-11-25)

- **Hooks:**
  - `src/tasks/hooks.ts` exports the named functions **and** `taskHooks = { beforeValidate: [...], afterChange: [...], afterDelete: [...] }`, plus `labelHooks` and `milestoneHooks`, all as Payload hook arrays.
  - File IO writes `hooks: { ...taskHooks }`.
- **Change-log fields:** `task` (a plain number, no relationship) plus `taskTitle`.
- **Date windows:** `dueSoon` and the "this-week" filter use the same window, today through today plus 6, in the local calendar. `overdue` means a due date before today, on a task that isn't done.
- **Deleting a task (fixes decision 13):**
  - `src/tasks/hooks.ts` also exports `tasksBeforeDelete`, included in `taskHooks.beforeDelete`. It tombstones the task's notes and replies within the same request and transaction, because the notes' links are gone by the time `afterDelete` runs.
  - `tasksAfterDelete` writes the task-events `delete` row.
  - The tombstoning passes `req.context.ggTaskDelete = true`. File IO's `notesBeforeValidate` lets *only* that server-set context through, and *only* for `deleted: true`. It's never readable from a request body or header.
  - The cascade is tested on a task that has someone else's comment.
- **Deleting a project:** File IO owns the hook in `src/collections/Projects.ts` that refuses it while tasks, milestones or labels remain.
- **Task ids are never reused (fixes the id-reuse bug Task Tracking found):**
  - The problem: SQLite reuses the highest deleted rowid, so a new task could inherit a deleted task's change log. **No table is rebuilt** to fix it, because a rebuild cascades through foreign keys inside the migration transaction. The adapter-wide `autoIncrement` is also off the table.
  - Instead, tasks get a new `ref` column (integer, unique, required, read-only), assigned on create from a monotonic counter: a `counters` table with one row per name (`task-ref`), incremented in the same transaction through the single writer. A ref is never reused, even after a delete.
  - `task-events.task` stores the **ref**, plus `taskTitle`.
  - Task refs are `GGT-<ref>`, and Copy ref copies that.
  - The migration is additive: ADD COLUMN, set `ref = id` for existing tasks, start the counter at max(id), and create a unique index. Its `down()` drops the column, the index and the counter row.
  - File IO owns the migration and the counter. Task Tracking switches the log and the routes to `ref`. A test deletes the newest task, creates another, and checks the new one has a new ref and an empty log.
- **Speed fixes (Optimizer's measurements on 20k tasks; lead decision 2026-11-25):**
  - **Bars:** the same as naming and audits. An interactive query returns its first page in **300 ms or less**, with **no single blocking call over 250 ms**. Background work keeps its 100 ms limit.
  - **Indexes (File IO, in the T1 migration):** the composite indexes Optimizer proved on its temp database, plus whatever "my tasks" and milestone grouping need. Optimizer sends the exact list.
  - **List queries (Task Tracking):** select only the columns the list shows. Never load `description` (the JSON) or `descriptionText` for list rows or groups. Groups and the total use COUNT queries over the same filtered set, never loaded rows.
  - **Text search (revised after Task Tracking's proposal):** an FTS5 **trigram** table, `tasks_fts(title, description_text, tokenize='trigram')` (the lead checked that trigram works in our libSQL). It is only a **pre-filter** for search text of 3 or more characters: FTS narrows the candidates, and the existing exact escaped `LIKE` then runs on them, so results always equal the reference evaluator. Text under 3 characters uses the scan, which must also stay under 250 ms. File IO keeps it in sync with **SQL triggers** on tasks insert, update and delete. Triggers are right here, because every write path is covered; the earlier no-triggers rule was only about the append-only log. File IO also writes a `down()` and backfills the table.
  - **Re-measure** with long and short descriptions.
- **Speed fixes, round 2 (after Optimizer's re-measure, 2026-11-25; the owner is offline, so these are the lead's defaults):**
  - **Lists:** Task Tracking goes back to the contract's design: SQL `LIMIT` per page, with groups and totals from `COUNT … GROUP BY`. The one-scan design that returned every match is removed. Results must still equal the reference evaluator.
  - **Capped counts:** when a total, or a group's count, would need an expensive scan (text filters), it counts at most **1,000** (`LIMIT 1001` subquery) and the UI shows "1,000+". The page itself stays exact.
  - **Text of 1–2 characters** searches **titles only**, and the UI says so ("type 3+ letters to search descriptions"). Text of 3+ characters uses the FTS trigram pre-filter plus `LIKE` over titles and descriptions, limited to the page.
  - **Indexes (File IO):**
    - drop `milestone_status_due`;
    - keep the label and files indexes and the old `(milestone_id)`;
    - keep at least one of the project/milestone cover indexes, choosing which by re-test after the SQL grouping returns.
  - **The FTS backfill** (about 7.5 s on 20k long tasks) is acceptable as a one-time migration step at upgrade. File IO logs its duration.
  - **Bars unchanged:** a first page in 300 ms or less, and no blocking call over 250 ms, with long and short descriptions. Then the gate runs again.
