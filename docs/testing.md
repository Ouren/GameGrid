# Testing: who runs what

The short rule: **check what changed, once, in a batch.** The details of the gate are in [ci.md](ci.md).

| Who | When | What to run |
|---|---|---|
| A session (or contributor) on a branch | before handing over a commit | typecheck, lint on the changed files, and the unit tests for what changed. Through `node scripts/gate-lock.mjs run -- <command>` |
| The lead | once per batch of finished branches | merge them, then one gate: `npm run ci:local` |
| The lead | the commit that will be tagged | `npm run ci:local:full`, once |

## Not done

- **A session doesn't build the app and doesn't run e2e.** It writes or updates the specs, and the lead's batch gate runs them. A single e2e spec may be run to reproduce a failure the gate reported, not to prove a change.
- **No gate per branch.** Finished branches wait for the batch.
- **No second gate on the same commit,** and no rerun to make a failure go away: find out why it failed.
- **No full gate** for a merge, a migration, the Electron main process or a docs change. If `ci:local` selects everything, the map is wrong: fix the map (below), or run the suites that fit.

## Choosing the size of a batch gate

1. `npm run ci:local -- --dry-run` first. Read **why** each area was chosen.
2. If it says "full" or "every spec", look for the line that caused it: a migration, or a new file no area names. Add the file to an area in `tests/e2e/areas.json` in the same change, as narrowly as you can justify. A file with no area runs every spec.
3. Until the map is fixed, run only what the batch touches: `npm run ci:local -- --suite=<name>,<name>`. It records no pass, so the release commit's full gate still covers the rest.
4. Tests that need window focus fail while someone uses the computer. If they are the only failures, rerun those specs alone once, when the keyboard is free.

## Adding a new source file or spec

Give it an area in `tests/e2e/areas.json` in the same commit. Without one, every later change to it runs every test.
