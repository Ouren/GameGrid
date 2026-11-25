# CI

## Testing only what changed

Both the local gate and CI compare against a **baseline**, the last commit that passed, and test what the changes since
then can affect. `scripts/test-select.mjs` decides, using the path rules in `tests/e2e/areas.json`.

| Part | When it runs |
|---|---|
| typecheck, static and asset-license checks, the area-map check, **secret scan** (`check:secrets`) | always |
| lint | changed files only; all of it on a run-everything change |
| unit tests | `vitest related` on the changed files, plus tests that read files without importing them |
| package, packaged smoke, dependency license check | an app path in an area changed, or an e2e spec did |
| e2e | the specs of the changed areas, and edited specs |

**Everything runs** for: the paths under `runAll` in the map (package files, TypeScript, Next, Playwright and Vitest
config, `electron/`, the Payload config, migrations, storage, the proxy, test helpers, `.github/` and the map itself), a path
outside `src/` that nothing in the map knows, a missing baseline, and a full run.

Shared code under `src/` that no narrower area names selects **every e2e spec**; unit tests still follow imports.

A docs-only change runs just the always-on checks, the secret scan among them. Unit selection follows real imports, so a change to code that the
database setup imports (for example `src/tasks/`) selects many database tests, not only those named after it.

**The limit:** the map comes from reading the code and specs, not from coverage data, so a change can break something
that no selected test covers. **Run `npm run ci:local:full` before any release build.**

### Locally

- `npm run ci:local`: changed-only. It prints what it skips and why. Add `-- --dry-run` to only list the selection, and
  `--since=<commit>` to preview from another starting point (dry run only).
- `npm run ci:local:full`: everything.
- The baseline is kept in the git folder (never committed). It is written only after a pass where the tree was clean (no
  uncommitted or untracked files) at the start and at the end, and HEAD did not move.
  Each worktree has its own. With none recorded, everything runs.

## On GitHub

- **Every push, pull request and manual run:** a `choose tests` job picks the work; its summary lists what runs and what
  is skipped. The baseline is the newest commit in the history that a **successful push run** of the same branch tested.
  If the branch has none, it is the newest one from a successful push run on `main`; with neither, everything runs.
  Failed, cancelled and timed-out runs, pull request runs, manual runs and the push's previous commit never count.
  A push that only touches docs (like `docs/**` or `*.md`) runs the cheap checks and the secret scan, and nothing else.
- **Workflow and action edits** (`.github/**`) run everything, so every blocking job runs.
- **e2e on CI:** only the `@smoke` set blocks. When some specs are selected, they run whole in a separate
  **non-blocking** job. A failure there does not fail the run, so the baseline still moves on: read that job's result.
  **Once the 3D fixes land,** make selected e2e blocking: remove `continue-on-error` from `windows-e2e-selected`. That
  also closes this baseline gap. Both this and the next point are accepted for now.
- **When everything, or every spec, is selected,** CI runs only the `@smoke` e2e tests. The whole e2e suite is
  **`full_e2e`** on a manual run (three shards, not blocking).
- **Locally,** all selected e2e tests block `npm run ci:local`.
- **Manual run inputs:** `full` runs everything; `full_e2e` does too, and adds the whole e2e suite.
- **Nightly:** paused until the 3D preview fixes land.
- **macOS and Linux:** tabled by the owner on 2026-11-25. They run only in a manual run with `other_os` turned on.

## The "local gate (windows)" status

`npm run ci:local:report` runs the changed-only gate (add `-- --full` for everything) and, if it passes, adds a green
**local gate (windows)** status to the commit. The description starts with `full` or `changed-only since <commit>` and
says which parts ran. A changed-only status vouches only for the changes since that commit.

**It is self-reported by a developer's machine, not run or verified by GitHub.** Anyone with write access to the
repository could post the same status. Read it as "a developer says this commit passed on their PC", not as proof.

The script posts nothing if:

- tracked files have uncommitted changes;
- the commit is not on `origin` yet (push first);
- a source file is newer than the packaged build;
- a changed-only run has no known baseline;
- there are untracked files anywhere outside `.claude/`;
- any step failed, or the test counts cannot be read.

It never posts a failure, so a missing status only means that nobody reported a pass. The status holds the check name
and test counts, and nothing about the machine or the person. It needs Windows and a signed-in `gh` CLI. It does not run
`npm ci`, so it uses the packages already installed.
