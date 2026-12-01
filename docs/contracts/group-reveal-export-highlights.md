# Contract: group by field, open/reveal, review summary export, conditional highlights

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/frontend.md](../architecture/frontend.md), [docs/architecture/data-model.md](../architecture/data-model.md), [docs/architecture/desktop.md](../architecture/desktop.md). Where they differ, the code and the architecture page win.

Owner request 2026-11-24: "build the next ShotGrid proposals" = proposals 5–8 of `docs/research/shotgrid-gaps.md` (our own design). Proposal 9 (Gantt, time logs, roles, webhooks, live sessions, client sites) stays out: out of v1 by design (multi-user/cloud). The lead owns this file. Branch: `v1/shotgrid-5-8`. No new dependencies.

## Who writes what

| Session | Files |
|---|---|
| File IO | `src/model/export.ts`, `src/model/highlights.ts`, the OS-path route `src/app/(frontend)/files/[id]/os-path/route.ts`, tests `tests/int/export*.int.spec.ts`, `tests/int/highlights*.int.spec.ts`, `tests/int/os-path*.int.spec.ts` |
| UX/UI | `src/components/app/**`, `src/app/(frontend)/**` pages, `src/prefs/schema.ts` (grouping + highlight rules) |
| Lead | `electron/**` (IPC for open/reveal, the main-process token), this file |
| Bug Fixing | `tests/e2e/browse-extras.e2e.spec.ts` |

No commits, no branch switching, no npm install. Run the five checks.

## 5. Group by field

- Group by `none | type | class | status | review | published | source | folder` (the first path segment under the current folder). Collapsible group headers with counts, keyboard reachable, in both grid and list; the virtualised list renders header rows. The grouping is part of the URL state and of saved views (`groupBy`). Sort applies within groups; groups are ordered by label, with "none / not set" last.

## 6. Open with default app / show in folder

- The page never sees absolute paths. Flow: the page calls `window.gamegrid.openFile(fileId)` or `revealFile(fileId)` (preload, lead); the Electron main process asks the server `GET /files/:id/os-path` with header `x-gg-main-token: <per-launch random token>`; main then calls `shell.openPath(path)` or `shell.showItemInFolder(path)`.
- `GET /files/:id/os-path` (File IO): requires the header to equal `process.env.GG_MAIN_TOKEN` (constant-time compare); without it, 404, so the route's existence isn't revealed. Returns `{ path }` only for a present file inside its root (the `contained` real-path check). Code files may be revealed but **not opened** (`?purpose=open` gives 403), because opening a script can execute it. Never logs the path.
- Main also refuses `openFile` by extension for executables and scripts (`.exe .bat .cmd .com .ps1 .sh .app .js .vbs .msi .lnk .scr .jar`), independently of the server.
- GameGrid never launches engine tools. `openPath` uses the OS's own file association, which the user controls.

## 7. Review summary export

- `buildReviewSummary(payload, versionIds, { includeHistory, includeNotes })` returns a Markdown string. Per asset and per version: number, status (as a word), latest note, history (dated, newest first, with profile names), and published outputs (file name plus a "changed since publish" flag). The version ids come from the current versions view (its filter or saved view), at most 2,000.
- The Markdown is escaped: no raw HTML from user notes, and `|`, backticks and a leading `#` or `-` are escaped. No absolute paths, only root-relative ones.
- UI: "Export summary" on the versions list downloads `review-summary-<date>.md` through a Blob. The server writes no files.

## 8. Conditional highlights

- `highlights` in preferences: `{ id, name, when: FilterGroup, style: { icon: 'alert' | 'warn' | 'info' | 'check' | 'star', word: string (1–24 chars), color: 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'gray' } }[]`, at most 20 per profile, evaluated in order; the first match wins.
- `evaluateHighlights(files, rules)` in `src/model/highlights.ts` reuses `matchesFilter` (one evaluator) and stays within the 50k budget: filters plus highlights for 50k files under 1.5 s in total.
- Built-in suggestions are offered but not enabled by default: "Missing on disk", "Changed since publish", "Needs changes", "Oversize texture" (tag `oversize`).
- UI: icon + word + colour (never colour alone) on rows and cards, and a Highlights settings section to add, edit, reorder and delete rules.

## Gate

- Model tests: grouping order and counts; export content and escaping (a note containing `<script>`, `|`, backticks and a leading `#`), no absolute paths, the 2,000 cap; highlights first-match-wins, limits and the 50k budget; os-path: missing token 404, wrong token 404, outside-root refused, code file open 403 and reveal allowed, the path never in logs.
- Packaged-app e2e: group by type and collapse a group; reveal a file with the shell stubbed (the lead adds `GG_TEST_SHELL=record`, which records calls instead of opening anything) and check that the recorded path is the fixture's; opening a `.gd` file is refused; export a summary and check the Markdown; add a highlight rule and see its badge.
