# Morning report (lead): newest first

## Night of 2026-11-27 (you said "continue", then went to bed)

**Stopped (spend limit):** Task Tracking hit the account's monthly spend limit ("weekly limit resets Nov 30, 6am America/Chicago"). Where it stopped: v1/github-two-way at b0adf3b (not pushed). The two-way design is NOT yet approved; my last verification asked for these checker fixes:
- narrow the race window to after main's own read, and hold a change made before it;
- a GitHub-side recovery-copy invariant;
- the mutation tests committed;
- T24 run through run();
- set coverage assertions.
File IO signed off the schema (e0faaf9 + 13000f5). Nothing is running.

**Your decisions this morning (3):**
1. **Does 1.0 wait for two-way GitHub sync?** Task Tracking's estimate is 8–10 weeks for everything (writes, comments, assignees, Projects, offline polish), or about 3 weeks for issue writes alone. Its recommendation, which I share: ship 1.0 with GitHub read-only, and bring two-way issues and assignees in 1.1.
2. **GitHub Projects owned by a personal account can't be synced.** GitHub doesn't let Apps reach them; confirmed against GitHub's docs. A board you want synced must belong to a GitHub organisation.
3. **When two-way sync starts, change your GitHub App's permissions:** Issues read and write, plus organisation Projects read and write. Each installation has to approve the change.

**For you to try:** a fresh installer built from `main` 91b4624 is at `release/installer/GameGrid-Setup-0.1.0.exe`. Every bug you found in your test install is fixed in it:
- Check now reports its real result;
- a folder whose root is a git repo shows on Sources;
- the Overview counts refresh after a scan;
- the log is plain text.

To finish the GitHub smoke test, add a folder that's a git repo, link it to its GitHub repo on Sources, then link one issue to a task.

**Pushed tonight, each after a green full gate:**
- **fdceb3e:** writes on a background thread. The 50k first naming pass takes 4.9 s, with a worst freeze of 31–38 ms (it was 8–18 s). A broken writer now stops start-up with the real reason.
- **3ee3d91:** a clean quit. Waiting preference changes are saved, the server finishes its writes and closes the database, and a packaged quit during writes exits cleanly.
- **e892058:** git repos found at a folder's root, with history reading cached, faster and capped in memory.
- **39805f8:** Check now reports its result.
- **7816898 + c8dc8da:** faster checks. A merge now runs only the tests that matter, and a full gate takes 13.8 min instead of 15.5. Two test shortcuts were rejected after fault injection showed they missed real regressions.
- **91b4624:** the Overview refresh and log fixes.

**Two-way GitHub sync (design, not shipped):**
- The design is on revision 5, after four independent reviews found real data-loss cases. Each was fixed by moving to an explicit per-field sync state.
- A model checker explores about 380,000 event sequences against the sync rules; a review of the checker asked for it to be strengthened, which is in progress.
- Code that doesn't write to GitHub has started on `v1/github-two-way`. Nothing writes to GitHub yet.

**Not done or not verified:**
- The hands-on fly-camera checks are moved to after 1.0, as you asked.
- TrenchBroom Standard-map alignment still needs your test maps, or ships with "approximate alignment".
- Release prep (version 1.0.0, CHANGELOG, README, docs pass, final security review) hasn't started; it waits on your answer to decision 1.

## Night of 2026-11-25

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
- **Merged and pushed: the indexer gap fix** (`main` 75a4df8, about 03:10). The gate was green: 1,560 unit tests and 164 packaged-app tests, with the 10k burst, renamed-duplicates and upgrade tests each passing 3 of 3 alone. It also fixed two real bugs found on the way:
  - NTFS file ids above 2^53 were being rounded, so identical copies could look like the same file, and moving them showed as removed plus added.
  - On upgrade, files moved before the first new scan lost their history.
  - Linearity tests now count steps instead of timing, which fixes the Windows CI flakes. **GitHub Actions on this merge:**
  - Windows unit tests now **pass**; the earlier failures are gone.
  - That let the Windows packaged-app e2e run on CI for the first time. It failed 5 tests on timeouts (99 passed, and 60 did not run), probably because the 2-core runner has no GPU.
  - macOS fails one 50 ms timing check.
  - Linux passes.
  - Bug Fixing is making CI e2e reliable on `v1/ci-e2e`, without loosening any checks.
- **(Done) The indexer gap,** where the first files of a burst were never indexed. File IO found the cause: after an empty scan, nothing rescans. The fix:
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
