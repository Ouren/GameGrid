# Morning report (lead, overnight 2026-11-25)

The lead keeps this file up to date during the night. The newest state is at the top.

## Status

- **On `main` and GitHub, merged:**
  - v1;
  - integrations top 5;
  - naming schemas and audits;
  - follow-ups (background stalls);
  - test hygiene (test runs no longer leave temp folders).
- **Latest GitHub build:**
  - macOS and Linux pass.
  - Windows fails one test: 10k files indexed. It's a real indexer gap, and the fix is queued below.
- **Merged and pushed: task tracking T1** (local producer tasks; `main` 0dd54fc, about 02:40).
  - The full gate passed on the frozen code: 1,551 unit tests and 164 packaged-app tests, with no files newer than the build.
  - Speed with 20k tasks, long and short descriptions: every first page in 300 ms or less, and no freeze over 250 ms. It took two rounds of fixes: one-page SQL queries, an FTS trigram search index, and index trimming.
  - New for you: descriptions, assignees, priority, due dates, labels, milestones, linked files, a board (keyboard too), My tasks and its home card, saved task views, comments, history, and "needs changes" offering a task.
  - **GitHub Actions on this merge:**
    - macOS and Linux **pass**.
    - Windows fails 2 naming "doubles, never squares" timing tests: ratios of 3.26 and 3.37 on the shared runner, against a 3.2 limit.
    - The fix: those tests switch to counting matcher steps (deterministic), with wall-clock checked only in perf runs. It's on `v1/indexer-gap`.
  - One known flaky test under load: indexer "renamed duplicates" (passes alone 3/3). It's with File IO.
- **Next: the indexer gap,** where the first files of a burst were never indexed. File IO found the cause: after an empty scan, nothing rescans. The fix:
  - (a) a scan once the watcher is ready;
  - (b) one follow-up scan after every scan a file change triggers.
  - Both have deterministic tests. It's on its own branch after T1.

## Defaults I took for you (all reversible)

- **Text search on tasks:** 1–2 characters search titles only, and 3+ characters also search descriptions. The UI says which.
- **Large result counts** on text searches show "1,000+" rather than an exact number.
- **Task ids:** a separate never-reused `ref` number (`GGT-<ref>`), so a new task can never inherit a deleted task's history.
- **Deleting a project** is refused while it still has tasks, milestones or labels.
- **Comments on a deleted task** are marked deleted, not left orphaned.
- **The FTS search index** builds once on upgrade (about 7.5 s on 20k long tasks).
- **Indexer gap:** fixes (a) and (b), with a periodic rescan deferred.
- **Durability:** database writes stay fully durable. We fixed the stalls with smaller batches instead, because notes, reviews and tasks share the database.

## Needs you

- **GitHub App install** for task tracking T2 (plus repos and permissions). I'll ask before T2.
- **Before T4:** registering the second GitHub sign-in for personal Projects boards.
- **Naming:** whether a failing name counts as a warning or an error by default. I've planned for warning.
