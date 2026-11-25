# CI

## On GitHub

- **Every push, pull request and manual run:** Windows checks, unit tests, and a packaged build with a short end-to-end
  smoke set (the tests tagged `@smoke`). These block.
- **Nightly (07:17 UTC, default branch; paused on 2026-11-25 until the 3D preview fixes land) and manual runs:** the full end-to-end suite in three shards. It does not block. A manual run can
  leave it out by turning `full_e2e` off.
- **macOS and Linux:** tabled by the owner on 2026-11-25. They run only in a manual run with `other_os` turned on.

## The "local gate (windows)" status

`npm run ci:local:report` runs the full local gate (`npm run ci:local`, including every end-to-end test) and, if all of
it passes, adds a green **local gate (windows)** status to the commit.

**It is self-reported by a developer's machine, not run or verified by GitHub.** Anyone with write access to the
repository could post the same status. Read it as "a developer says this commit passed on their PC", not as proof.

The script posts nothing if:

- tracked files have uncommitted changes, or the source folders hold untracked files;
- the commit is not on `origin` yet (push first);
- a source file is newer than the packaged build;
- any step failed, or the test counts cannot be read.

It never posts a failure, so a missing status only means that nobody reported a pass. The status holds the check name
and test counts, and nothing about the machine or the person. It needs Windows and a signed-in `gh` CLI. It does not run
`npm ci`, so it uses the packages already installed.
