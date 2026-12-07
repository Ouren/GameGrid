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

A changed-only run still runs **all unit tests** when a mapped source file was deleted, or when more than 150 files
would have to be traced.

**Everything runs** for: the paths under `runAll` in the map (package files, TypeScript, Next, Playwright and Vitest
config, the Payload config and the proxy), a path outside `src/` that nothing in the map knows (a new file
under `electron/` or `.github/` included), a missing baseline, and a full run.

**A migration does not run everything.** It selects the schema and migration unit tests, a package (the packaged
smoke starts the app on a database that runs every migration), `v1-complete`, and, through their own rows, the suites
of the collections changed in the same diff. On GitHub the target branch's map still counts, so a branch whose target
has not got this rule yet still runs everything for one.

**Narrower rules for some paths:**

- Workflows and actions: only the unit tests that read them. The LGPL source list: the notices tests and their spec.
- Each file under `electron/` has its own specs; `electron/main.ts` does not run the 3D rendering specs.
- A helper under `tests/helpers/`: the unit tests and e2e specs that use it. One that a runner config uses, or that
  nothing names, runs everything.
- The map itself: its unit tests. **The map at the baseline applies too**, and what either version selects runs, so a
  change cannot drop a test of its own files by editing the map.
- Unit tests that read files without importing them are listed under `unitAlways`; a test fails if one is missing.
- **GitHub's selection changes too**, because it uses the same rules. `ciRunAll` keeps its full run for `.github/`,
  `electron/`, `src/storage/`, the test helpers and the map, and either version of the map is enough for that. Apart
  from those, GitHub now also applies the map at its baseline, runs everything for a path either version does not know,
  and runs the added `unitAlways` tests.
- For a pull request, or a push to a branch other than `main`, GitHub also reads the target branch's map where this
  branch left it, and runs everything for whatever that map ran everything for. So no series of pushes to a branch can
  take a path off those lists. If that map cannot be read, everything runs. Pushes to `main` itself have no such second
  map. A release tag runs the full suite in any case.

Shared code under `src/` that no narrower area names selects **every e2e spec**; unit tests still follow imports.
That covers the database layer, the core of the storage adapter, runtime start-up, the REST route and any new file.

### Suites

The e2e specs are grouped by part of the product, in `tests/e2e/areas.json`. A spec can be in two.

| Suite | What it covers | Specs |
|---|---|---|
| `files` | browse, overview, real samples, engine files, Godot links, naming and audits | back-to-files, browse-extras, engine-files, godot-links, naming-audits, overview-counts, samples |
| `viewer` | viewer, audio, Godot material/scene/shader and 3D | audio, godot-material-shader, preview, quake-analyzers, quake-palette, quake-viewer, render-idle, render-idle-a, render-idle-b, viewport, viewport-reset |
| `shell` | layout and shell | layout, shell-keys, ux |
| `tasks` | tasks, review, repositories and GitHub | git, git-root, github-signin, github-write, github-hybrid, review, tasks-github, tasks-t1 |
| `settings` | settings and notices | quake-palette, third-party-notices |
| `smoke` | flows across the product, for wide changes | top5, v1-complete |

An area names suites, single specs or both, and says why. `smoke` goes with wide changes; where one of its specs is the
only one that asserts something (history, compare and video in top5; OBJ, STL and PLY in v1-complete), the area names
that spec. Where every spec would hit the same break (the form that adds a folder), the area names the parts that look
at it closely, not every spec.

Every file under `src/tasks/` and `src/components/tasks/` has a narrow area (read side, write side, descriptions, the
Send screens). `src/collections/Model.ts` holds nine collections in one file, so a path cannot say which one changed:
it selects the `files`, `tasks` and `smoke` suites and `layout`, not the viewer and shell specs, which only add a
folder. Splitting the file would narrow it further.

**A new file must have an area.** A file a change adds under `src/` that no area, no-e2e rule or run-everything list
names would select every spec for as long as it exists. The local gate, even for a dry run, and the CI plan stop and
name it. Give it a rule in the same commit, or `"specs": ["*"]` to say on purpose that it needs them all. Docs, tests,
scripts and files outside `src/` are not held to this.

Every file in `src/collections/` has an area. Schema changes also come with a migration (which selects the schema/migration unit tests, a package and `v1-complete`), while collection areas select the suites for hooks, access and validation.

The packaged smoke test is not a suite: it runs whenever a package is needed.

A docs-only change runs just the always-on checks, the secret scan among them. Unit selection follows real imports, so a change to code that the
database setup imports (for example `src/tasks/`) selects many database tests, not only those named after it.

**The limit:** the map comes from reading the code and specs, not from coverage data, so a change can break something
that no selected test covers. **Run `npm run ci:local:full` before any release build.**

### Locally

- `npm run ci:local`: changed-only. It prints what it skips and why. Add `-- --dry-run` to only list the selection, and
  `--since=<commit>` to preview from another starting point (dry run only).
- `npm run ci:local:full`: everything. **It refuses to start unless `GG_RELEASE=1` is set**: it is for the commit that
  will be tagged. In PowerShell: `$env:GG_RELEASE = "1"; npm run ci:local:full`. A dry run (`-- --full --dry-run`) is
  always allowed, and `post-local-status` works because its child inherits the variable. If a changed-only run
  selects everything, fix the map (see [testing.md](testing.md)) instead.
- `npm run ci:local -- --suite=tasks` (several with commas): the usual checks and unit tests, a package, and the e2e of
  those suites **in place of** the selected specs. Use it to try one part of the product. It may leave out what your
  changes need, so it records no pass and keeps no result for `post-local-status`. It does not go with `--full`.
- **One gate at a time per machine:** a run (not a dry run) first takes the lock, then chooses its tests. It holds `gg-gate.lock` in the temp folder, and others queue for it. A lock whose process is gone is taken over. `-- --no-lock` skips it; CI ignores it. Run any other heavy job (a packaging run, one Playwright spec) as `node scripts/gate-lock.mjs run -- <command>`. The command runs in the system shell, **cmd on Windows**, so a `bash -c ...` command fails there: give a program and its arguments (`node`, `npm`, `npx`), or one line in cmd's syntax.
- **Untracked files** count as changes, so one the map does not know runs everything. Files git ignores do not count; crash dumps (`*.stackdump`) and `graphify-out/` are ignored.
- **The baseline** is kept in the git folder (never committed). It is written only after a pass where the tree was
  clean (no uncommitted or untracked files; the message names what blocked it) at the start and at the end, and HEAD
  did not move. A gate compares with the pass in its history that has the fewest commits since: this checkout's own,
  or another worktree's if it ran with the same installed packages, Node version, `.env` and real-asset variables
  (with what those folders hold). With none, everything runs. Those variables count whether set outside or in `.env`.
  Links and junctions are followed. A folder is compared by each file's path, size and modification time, not its
  content, so a change that keeps all three is not seen. If any of it cannot be read, no pass is shared.
- **The package is reused** in a changed-only run only if the gate built it: everything that goes into it hashes the
  same, it is that very build (by its build id), and `.next` still is too. `npm run package:dir` forgets the gate's
  note, so a package built by hand is never reused. The license check and the packaged smoke test run either way. A
  full run always builds.
- Each run ends with the **time per step**, the sum of the steps, and the run's own time from start to end (the steps overlap, so the sum is more).
- **The steps run as a graph** (`scripts/gate-graph.mjs`, steps listed in `gateNodes()` in `scripts/gate.mjs`). A step starts when what it needs has passed: the build needs the typecheck (`next build` empties `.next/types`, which tsc reads), the unit tests need the build to be over (one test reads `.next/standalone`), the licence check and the packaged smoke test need the package, the e2e parallel group needs the unit tests and the smoke test, and the one-at-a-time e2e run starts only when every other step has finished, so it has the machine and the keyboard to itself. The checks, the unit tests and the package steps therefore overlap. Each step writes its own log in the git folder (`gg-gate-logs/`, never the working tree) and the gate prints it as one block when the step ends, with a `[time] start/passed/failed <step>` line. A step that fails marks only the steps that need it `not run (needs X)`; independent steps still run, and the last line names every failure and every step that did not run. **Only a run in which every step passed is a pass**: a step that did not run is never one. The test counts for the status on GitHub are read from the steps' own logs and written to `gg-gate-result.json`, because the blocks reach the console in any order. `GG_GATE_SERIAL=1` runs the old order, one step at a time, stopping at the first failure; use it to compare or to roll back. Ctrl+C reaches every running step, and a step still running after 15 s is ended with the processes it started.
- **The build's type check:** the gate's build sets `GG_GATE_TYPECHECKED=1` for that one command only when the files are the ones its own typecheck passed on (the inputs hash is compared before the build). `next.config.ts` then skips Next's second type check. Release and installer builds keep it.

## One gate at a time, and how long it takes

Run one gate at a time on a machine. Other heavy jobs (packaging, one spec) go through the same lock.

**Each session may have one job running and one waiting.** Many waiting runs have used up the machine's resources. A
second waiting job from the same worktree gets a warning (the script cannot tell sessions apart, and does not refuse
it). Start the job itself and let it queue: a script that waits for the lock to look free first holds no place.

**Heavy jobs outside the gate:** `gate-lock run` prints one warning line, and goes ahead, when the command is a
package build (`package:dir`, `package:installer`, electron-builder) or a Playwright run. Those belong to the lead's
batch gate ([testing.md](testing.md)). The gate's own steps, which run under its lock, print nothing.

**The queue is first come, first served.** Each waiting job has a ticket (process, worktree, branch, time) in
`gg-gate.lock.queue/`, beside the lock, and only the oldest live ticket may take a free lock. A waiting job prints
`position N of M in the queue` (among the jobs waiting) when its place changes and every 30 s. A ticket is dropped when
its process is gone, or when it has not been marked for 2 minutes (a waiting job marks it every 2 s, so a reused
process id cannot block the queue). A job that was only held up, say while the PC slept, puts its ticket back in its
old place. Stopping a waiting job gives up its place.

The order holds only between copies of the script that queue. A worktree on an older copy takes a free lock whenever it
sees one, so bring each worktree up to date.

A full local gate on commit `312324d` took **829.8 s (about 14 minutes)** on the development PC (up to 8 unit workers, 4 parallel e2e workers; 297 unit files / 6,075 tests, 209 parallel + 97 one-at-a-time e2e tests). Earlier on commit `91b4624` (at 2 parallel e2e workers), the step breakdown was **858 s**:

| Step | Seconds |
|---|---|
| secret scan, type generation, typecheck, lint, the three static checks | 53 |
| unit tests | 222 |
| package | 46 |
| license check and packaged smoke test | 24 |
| e2e: 153 tests, two at a time | 120 |
| e2e: 101 tests, one at a time | 394 |

Expect other times on other machines, and as tests are added. A changed-only run is shorter by what it skips.

## On GitHub

- **Pushes to `main` or a `v1/*` branch, pushed `v*.*.*` tags, pull requests into `main` or `v1/*`, and manual runs:** a `choose tests` job picks the work; its summary lists what runs and what
  is skipped. The baseline is the newest commit in the history that a **successful push run** of the same branch tested.
  If the branch has none, it is the newest one from a successful push run on `main`; with neither, everything runs.
  Failed, cancelled and timed-out runs, pull request runs, manual runs and the push's previous commit never count.
  A push that only touches docs (like `docs/**` or `*.md`) runs the cheap checks and the secret scan, and nothing else.
- **Workflow and action edits** (`.github/**`) run everything, so every blocking job runs.
- **e2e on CI:** only the `@smoke` set runs, and it blocks. It runs whenever the app is packaged. The other selected
  specs do not run on GitHub: the job summary lists them, and `npm run ci:local` runs them.
- **Full e2e runs only for a release** (the owner's rule), in three shards:
  - **A pushed release tag** (`vN.M.P`: `v1.0.0`, `v1.0.1`, `v2.0.0`; the major is 1 or more, no leading zeros) runs
    everything with no baseline, and the full e2e **blocks**: a release, patches included, must pass it. A tag such as
    `v1.0.0-rc.1` or `v1.2.0.0` matches the workflow's pattern and runs everything, but it is no release: no full e2e,
    no installer.
  - **A manual run with `full_e2e`** runs it without blocking.
- **Between releases, GitHub checks only the smoke set.** A passing run, and the baseline it sets, say nothing about
  the other e2e specs.
- **Locally,** all selected e2e tests block `npm run ci:local`.
- **Several at a time:** when at least two of the selected specs are listed under `twoWorkers` in the map, the local gate
  runs those in one Playwright run with `GG_E2E_WORKERS` workers (a whole number from 1 to 8; 4 unless set; anything else
  stops the gate before it starts), then all others one at a time. The one-at-a-time run happens even if the first
  fails. A new spec runs alone until it is listed. `GG_E2E_WORKERS=1` runs everything one at a time.
- **Manual run inputs:** `full` runs everything; `full_e2e` does too, and adds the whole e2e suite; `other_os` adds the
  untested macOS and Linux jobs.
- **macOS and Linux:** tabled by the owner on 2026-11-25. They run only in a manual run with `other_os` turned on.

## Releases

A pushed `vN.M.P` tag (`v1.0.0`, `v1.0.1`, `v1.1.0`) makes a **draft** GitHub Release containing **only** the Windows
installer (`GameGrid-Setup-<version>.exe`) and portable Windows zip (`GameGrid-<version>-win.zip`). Nothing publishes it: the owner reads the draft and publishes it by hand. A patch
release is tagged from a branch with only its fixes (for example `v1/1.0`, which the workflow also runs on), and that
branch must carry this workflow. Only `vN.M.P` counts: `v1.0.0-rc.1` is no release.

Before pushing the tag:

1. Set the version in `package.json` (and the lock file) to the tag's version.
2. Add a `## N.M.P` section to `CHANGELOG.md`. It becomes the release notes.
3. Run `npm run release:tag -- vN.M.P` from a clean `main` checkout. It verifies `release-notes.mjs`, pushes `main` alone, then creates and pushes `refs/tags/vN.M.P` so GitHub Actions triggers the release build.

The run checks both within minutes (`node scripts/release-notes.mjs vN.M.P` does the same locally). After every job
has passed, including the full e2e, `windows installer (release)` builds the installer and Windows zip (`scripts/installer.mjs` prunes
blockmaps, metadata and unpacked intermediates so only `GameGrid-Setup-<version>.exe` and `GameGrid-<version>-win.zip` remain) with a read-only token,
and `draft GitHub release` verifies no unexpected file is present before attaching both `GameGrid-Setup-<version>.exe` and `GameGrid-<version>-win.zip`. Only
that last job has `contents: write`; it checks out nothing and runs only `gh` with the run's `GITHUB_TOKEN`. The notes
end with a warning that the installer is unsigned ([installer.md](installer.md)). If the tag already has a release, the
job fails; delete the old draft first.

## The "local gate (windows)" status

`npm run ci:local:report` runs the changed-only gate (add `-- --full` for everything) and, if it passes, adds a green
**local gate (windows)** status to the commit. The description starts with `full` or `changed-only since <commit>` and
says which parts ran. A changed-only status vouches only for the changes since that commit.

**It is self-reported by a developer's machine, not run or verified by GitHub.** Anyone with write access to the
repository could post the same status. Read it as "a developer says this commit passed on their PC", not as proof.

The script posts nothing if:

- tracked files have uncommitted changes;
- the commit is not on `origin` yet (push first);
- the packaged build is stale: a source file is newer than it, and the gate's record does not show that this build was
  made from the same inputs;
- it is not running on Windows, or `HEAD` moved during the run;
- a changed-only run has no known baseline;
- there are untracked files anywhere outside `.claude/`;
- any step failed, or the test counts cannot be read.

It never posts a failure, so a missing status only means that nobody reported a pass. The status holds the check name
and test counts, and nothing about the machine or the person. It needs Windows and a signed-in `gh` CLI. It does not run
`npm ci`, so it uses the packages already installed.
