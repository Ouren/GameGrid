# Status

Current health, blockers, and what was removed on purpose. Last updated 2026-12-05. Lasting decisions and their reasons are in [decisions.md](decisions.md); user-facing changes are in [CHANGELOG.md](../CHANGELOG.md).

## Releases

| Release | State |
|---|---|
| **1.0.0** | Published 2026-11-30 (tag `v1.0.0`). Windows only, GitHub read-only. |
| **1.0.1** | **Dropped, not released.** `1.1` carries the fixes, and the workflow now accepts patch tags (`vN.M.P`), so later patches (1.1.1, ...) can ship. Fixes on `main`: a GitHub issue body over 40,000 characters no longer stops a repo's task sync; a dragged panel no longer snaps back on a busy machine; the Overview no longer misses a change between two identical scans; GraphQL is turned off. |
| **1.1** | GitHub issue writes are built and on `main`: online only, each confirmed in the app's own window (create, title, description, open or closed, labels, assignees), with the conflict prompt. Reviewed, and tested against a mock GitHub (unit tests and the packaged app). The owner's real-GitHub test passed on 2026-12-02 with a build of `3978543` ([github-writes-real-test.md](integrations/github-writes-real-test.md)): all eight writes and the hand checks (keyboard, mouse, Narrator, light and dark at 150%). It created one issue, #1, now closed as not planned. The test repository was private at the time, so how a **public** repository is marked was not seen on real GitHub (it is covered by the mock tests). The visual refresh is in 1.1 too. **Audio moved from 1.1.1 into 1.1** (owner, 2026-12-02): header reading, waveform, player and compare ([areas/audio.md](areas/audio.md)), merged with the lead's gate. Git reads in a separate child process are done. **One task, one issue is on `main`** (2026-12-02, [github-hybrid-tasks.md](integrations/github-hybrid-tasks.md)): one field set per linked task, edited offline, synced by state, one Send to GitHub button, Issue Fields found by name, and a Cancelled status. Issue Field values are sent: the owner reported the real-GitHub test of them done on 2026-12-03 and asked for them on in 1.1.0, so `ISSUE_FIELD_WRITES_DEFAULT` is now on (`GG_ISSUE_FIELD_WRITES=0` turns it off). The file-type icons and service logos in headers are in (owner, 2026-12-03). **Tagged `v1.1.0` on 2026-12-03** after the full gate passed on `47963f5`, with the owner's OK. Its release CI failed on test-only timing bugs (fixed in `b5ee8bb` and `183a8da`), so no 1.1.0 was published; tagged `v1.1.1`, whose release build failed on the ux profile test. That test found a real bug: turning "ask at launch" back on could open the picker over Settings on a slow machine (fixed in `91ef681`). `v1.1.2` passed every e2e test, but its unit job ran out of time: 8 test workers on GitHub's 4-core runner (capped at the core count in `059f036`). **`v1.1.3`** is the published 1.1 (owner, 2026-12-04). |
| **1.1.4** | Published 2026-12-04 (tag `v1.1.4`). Assignee names and avatars, task search, and Backlog send fix. |
| **1.2 (in progress)** | Windows loading splash; tracker-neutral seam (`TaskProvider`/`TrackerDescriptor`); online-first task creation with project default repository, unified `SyncBadge` and `TrackerCard`, bidirectional file↔task linking; linked PR state/review/checks with budget back-off, ETag-cached repository label picker, and persisted offline resend queue (`pendingSends` re-asking through main's confirmation window on reconnect); Godot 3D `.tscn` scene composition (`SceneViewer`), `.tres` materials, `.gdshader` previews and `SpriteFrames` playback; GameMaker rooms/tilesets/fonts/paths/curves, upgraded `SpritePlayer` and view-level loose-image sprite-set grouping; Unreal 5.5–5.7 embedded WebP thumbnails, preview/compare wiring, dependency links, `.umap` actors, `.uproject`/`.uplugin` facts, OFPA hiding and `UnrealFactsCard`; BMP/TGA/PCX/DDS/TIFF and COLLADA `.dae` support; unreadable-folder reporting, folder project unassign, and inline-confirmed safe folder removal on Sources; embedded `/versions/[id]` preview with 1-click `v(n-1)` compare and `+ New version` on `/assets/[id]`; N3 audits (Missing references, Possibly unused, Stale exports); and `npm run release:tag`. |

## Blockers and gates

- **1.1.3 and 1.1.4 are published (2026-12-04); 1.1.0, 1.1.1 and 1.1.2 were tagged but never published.** The tag's CI runs the full suite before it builds the installer. The batch gate's speed-up (a step graph, 4 e2e workers with more specs in parallel, 8 unit workers, no second type check in the gate's build) is merged on main; measured local gate time is **669 s**. Built-in GitHub issue status, milestone reads, and Issue Field writes shipped in 1.1.3 (real-GitHub test passed 2026-12-03).
- **1.2, design only / pending:** writing milestones, and comments both ways and the issue history ([integrations/comments-sync.md](integrations/comments-sync.md)): the owner agreed the main points on 2026-12-03; Track 1 implementation and Plan 3 Task 2 wait for that slice.
- A release tag runs the full test suite on GitHub before it builds the installer. Day-to-day merges run only the tests a change can affect. Use `npm run release:tag -- vX.Y.Z` to push `main` and then the single tag ref.

## Delete-zone: removed on purpose (don't bring back without a new decision)

| What | Why | Instead | Revisit when |
|---|---|---|---|
| Payload **GraphQL** (`/api/graphql`, playground) | Never worked in 1.0.0 (its schema failed to build), and nothing uses it. Off means one less open API. | Payload REST and the app's own routes | A real need appears, with the same origin and loopback guards as REST |
| The **`@vercel/og`** package | Unused, and its MPL-2.0 code would need source attached. Removed in `prepare-standalone`, and a check fails on any `next/og` import. | Nothing | A feature needs generated images |
| The **default application menu** in the packaged app | Ctrl+W closed the app while flying the camera; reload and DevTools shouldn't be reachable. | Copy, paste, undo, zoom and F11 still work | Never for reload and DevTools |
| **GitHub Projects** in 1.1 | Owner decision: focus on issues first. | Issues only | After 1.1 |
| **Projects owned by a personal account** | GitHub Apps can't reach them; only organisation-owned Projects are possible. | Move the board to an organisation | GitHub changes its App permissions |
| An **offline outbox of GitHub write operations** (queued operations, crash-safe exactly-once sending, standing approvals, held and barred lists) | Owner decision for 1.1: too much work and risk for the benefit. Offline editing came back on 2026-12-02 as task state, not a queue: unsent changes are the difference from the last agreement, sent only on Send. | One task, one issue ([github-hybrid-tasks.md](integrations/github-hybrid-tasks.md)) | Never as a queue of operations |
| **Automatic conflict resolution** ("GitHub wins" or "GameGrid wins") | It would overwrite someone's change silently. | The app asks the person | Never |
| **`npx` in the packaging script** | It lost arguments and downloaded its own copy of electron-builder. | `node` runs the installed electron-builder directly | Never |
| A **single Payload transaction per GitHub sync page** | One oversized issue failed the whole page, every pass. | Items save one by one when a page is refused | Never |

## Known limits

- Windows only. It's tested on Windows 11; Windows 10 isn't tested.
- The installer isn't code-signed, so SmartScreen warns on first run.
- Maps saved in TrenchBroom's older Standard format show approximate texture alignment.
- For a git repo with more than 2,000 branches or 2,000 tags, GameGrid reads the first 2,000 of each.
- Electron's bundled FFmpeg (with H.264 and AAC, for video playback) has no source archive attached to releases yet. That's an open licensing decision.
