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
- **In progress: task tracking T1** (local producer tasks, on branch `v1/tasks-t1`, not merged).
  - Every functional check passes on the frozen code: 1,547 unit tests and 164 packaged-app tests.
  - It **failed the speed bar** with 20k tasks that have long descriptions: lists took 0.5–0.8 s, against 0.3 s. The fix (round 2) is under way. Then come a re-measure, one more full gate, the merge and the push.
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
