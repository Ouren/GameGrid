# Decisions

Lasting decisions, newest first. One line each, with the date and where it's argued. Add a line when a choice is hard to undo or someone might reverse it by accident. Routine changes belong in git, and user-facing ones in [CHANGELOG.md](../CHANGELOG.md). To change a decision, add a new dated line that replaces it. Don't rewrite the old one.

| Date | Decision | Why | Where |
|---|---|---|---|
| 2026-11-30 | An unused GitHub write approval expires after 10 minutes, measured on a monotonic clock in main. An expired approval is refused before any network call and asks the person to confirm again; it never touches the key's claim, status or `before`. | Narrows the window in which a leftover approval could be used. | Two-way design §7 (on `v1/github-writes`) |
| 2026-11-30 | Licence exceptions for `clean-git-ref` (Apache-2.0) and `diff3` (MIT): isomorphic-git dependencies with no licence file anywhere upstream; the notices carry the standard texts. | Owner approved; needed by the git reader child process. | `scripts/license-exceptions.json` |
| 2026-11-30 | GitHub Projects are out of 1.1; issues come first. | Owner priority. | [status.md](status.md) |
| 2026-11-30 | Payload GraphQL is turned off. | Broken in 1.0.0, unused, and a smaller attack surface. | [status.md](status.md) (delete-zone) |
| 2026-11-30 | End-to-end tests are grouped into product suites (files, viewer, shell, tasks, settings, smoke), and each code area maps only to the suites that can notice it. | A GitHub sync change shouldn't run window-resizing tests. | `tests/e2e/areas.json`, [ci.md](ci.md) |
| 2026-11-30 | Git repositories are read in a separate child process with time and memory limits. | A hostile repository could hang or crash the server. | Branch `v1.1/git-worker` |
| 2026-11-30 | 1.0 ships with GitHub read-only; two-way issue sync is 1.1. | Two-way sync needed a longer design and review than 1.0 allowed. | [integrations/github-two-way-sync.md](integrations/github-two-way-sync.md) (on the 1.1 branch) |
| 2026-11-27 | Two-way sync never resolves a conflict by itself; a conflict means the same field changed on both sides since the last sync, and the person chooses. | No silent overwrites. | Two-way design §2.3 |
| 2026-11-27 | Every GitHub write is confirmed in the main process's own window. The exception is an opt-in standing approval for small structured changes (adding a label or an assignee, or setting a milestone), which is capped and never covers titles, descriptions, closing or removals. | A compromised page must not be able to write in bulk. | Two-way design §7 |
| 2026-11-27 | Quitting drains pending database writes (up to about 5 s) before the server stops. | Saves were lost on quit. | `electron/shutdown.ts` |
| 2026-11-26 | All SQLite writes go through a single writer, by default on a worker thread. The packaged app refuses to start if the single writer is switched off. | Silent data loss from busy connections and failed commits. | [upstream/](upstream/) |
| 2026-11-26 | A failed database commit is reported as a failure; a failed migration stops start-up. | Payload had reported failed commits as success. | [upstream/](upstream/) |
| 2026-11-26 | Release tags (`vN.0.0`) run the full end-to-end suite and attach copyleft source archives to the draft release. | Licence compliance for LGPL and MPL parts of the image library. | [third-party-notices.md](third-party-notices.md), [ci.md](ci.md) |
| 2026-11-25 | GitHub sign-in uses each user's own GitHub App with the device flow; tokens stay in Electron main. | No shared secrets, and the least access possible. | [integrations/github-sign-in.md](integrations/github-sign-in.md) |
| 2026-11-24 | Naming rules report problems as warnings by default; GameGrid never renames anything. | Reporting, not changing, the user's project. | [contracts/naming-and-audits.md](contracts/naming-and-audits.md) |
| 2026-11-23 | A Windows desktop app for one person per computer: local-first, no GameGrid account, no cloud. | Studios keep unreleased work on their own machines. | [context.md](context.md) |
