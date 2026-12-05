# Comments, issue history, and milestone writes (1.2)

> **Status: built on `main` at commit `4c6cdd3` (2026-12-05) for two-way issue comments, read-only issue history, and explicit milestone writes.** All points below are decided and implemented (`src/tasks/sync/comments.ts`, `src/tasks/sync/milestoneWrites.ts`, `src/github/writeOps.ts`); see [../architecture/task-sync.md](../architecture/task-sync.md) and [../architecture/desktop.md](../architecture/desktop.md). It builds on [github-hybrid-tasks.md](github-hybrid-tasks.md): edits are local until **Send**, confirmed in main's window, synced by state.

**The decision:** comments on a linked task and its issue sync both ways, sent with the same Send and confirmation. GitHub's issue history is shown in the task's change log, read only. GameGrid's own log is never posted.

## Comments: what is kept

A comment is a task note, as today, with an optional tracker side: the remote id, the text last agreed (a checksum), when it was made and edited there, and its author there. It hangs off the link, not the note, and goes with an unlink; the note stays.

| Question | Proposal |
|---|---|
| Author, coming in | The GitHub login, shown as text, with the matched profile's name if Settings matches one. Never recorded as a profile's own note unless matched |
| Author, going out | GitHub shows the signed-in account. A note written by **another** profile goes out only if that profile is matched to that account; otherwise it stays local, marked. GameGrid never adds "on behalf of" text |
| Replies | GameGrid threads, GitHub doesn't: a reply goes out as a plain comment in order, and comes back unthreaded |
| Which notes go (agreed) | None by itself. Each note on a linked task is **not sent** until the person marks it for GitHub or writes it in "Comment on GitHub"; a local note stays local (it may hold studio talk) |

## Edits and deletes

| Change | Result |
|---|---|
| Edited here only | Unsent; a Send edits the comment, if the signed-in account wrote it |
| Edited on GitHub only | Comes in |
| Edited on both | A conflict; the person chooses, as for a field |
| Deleted here (agreed) | Asks: only here (GitHub's stays, and isn't brought back), or on GitHub too with the next Send. Never deleted on GitHub by itself |
| Deleted on GitHub | Shown as "deleted on GitHub"; the local text is kept until the person removes it. Only a read of that comment says so (404, 410), never its absence from a list |
| Someone else's comment (agreed) | Read only here, never edited or deleted from GameGrid |

## Text

- **Out:** the note allowlist's Markdown (`docToMarkdown`), as for descriptions: no HTML, images or hidden content. At most GitHub's comment limit (65,536 characters); a longer note is held, marked.
- **In:** untrusted. Parsed in the Markdown worker with its time limit, to the same allowlist; what can't be mapped is shown as plain text and is read-only here.
- **Mentions and autolinks:** text typed here is the person's own, but a note or pasted text may hold someone else's `@name`, `#123` or a URL, and sending it notifies people and makes cross-references. The window lists every @mention (agreed) and reference in what is about to be sent. Text quoted from a comment has its mentions escaped. GameGrid never writes a mention itself.

## Main's window

Each comment is shown in full (scrolling), with its kind (new, edit, delete) and the issue; then the fields, as today. Comments count against the same limits as the rest of one Send; more than 10 waits for the next one. Main reads again just before sending, and refuses an edit whose text on GitHub is no longer the one it was made from. Comment and milestone writes and deletes are named ops on main's writer (`comment.{create,update,delete}`, `milestone.{create,update,delete}`) with their own tests; issues and labels have no delete op.

A create of a comment whose answer is lost is **unsure**: main re-reads the latest comments, matches by author and text, and the person decides. It is never sent twice by itself.

## Drafts and offline

An unsent comment is task state, like an unsent field: kept locally, counted on the button, editable and removable until sent. No queue of operations, nothing on reconnect.

## Issue history

The issue's events (labels, assignments, closes, renames and so on) are shown in the task's change log, marked with the tracker and its actor's login. Read only, never mixed into GameGrid's own rows, never restorable, never posted. Read in the background with a page cap and a per-issue limit (*proposed:* the newest 200), kept on the mirror and dropped with an unlink. A change GameGrid itself sent shows once.

## Milestones: the write side (1.2, built)

Reading milestones shipped in 1.1 ([github-hybrid-tasks.md](github-hybrid-tasks.md), 1a). In 1.2 (`src/tasks/sync/milestoneWrites.ts`), a milestone's unsent fields, and a new milestone, go to GitHub **only when the person explicitly sends them**, in main's confirmation window, one milestone per confirmation.

- **Create (decided & built):** never by itself, and never implicitly when a task using it is sent. Sending such a task shows `LocalOnlyMilestoneNotice` (**Send milestone to GitHub first**) and keeps the milestone held (`only-here`) until the milestone itself is sent.
- **Edit (decided & built):** title, description, due date (`YYYY-MM-DD` normalized against GitHub's ISO `due_on`), open or closed; main reads the single milestone (`GET /repositories/{repoId}/milestones/{n}`) just before sending and refuses a change whose value on GitHub no longer matches `expected`.
- **Delete (decided & built):** asks first with three choices: **Delete here only** (`local-only`), **Remove from &lt;tracker&gt; (keep here)** (`remote-only`, keeping the local milestone and tasks intact), or **Delete here and on &lt;tracker&gt;** (`also-remote`, deleting locally only after all chosen remote deletes succeed). Never happens by itself.
- **Several repositories (decided & built):** an edit defaults to the source repository (or the single granted repository when creating); additional granted repositories are written only when ticked in `MilestoneSyncActions`.
- **Uncertain create (decided & built):** a create whose answer was lost sets `unsureCreate: true` (`afterLost` in main checks the milestone list by title; in the UI, **Already on &lt;tracker&gt;** matches by case-insensitive title via `resolveUnsureMilestone`, or **Retry** clears the marker for the next explicit Send). It is never created twice by itself.
- **Main's writer ops:** `milestone.create`, `milestone.update`, `milestone.delete` (`src/github/writeOps.ts`, `src/desktop/githubWrites.ts`); permission: Issues write.

## The tracker seam

Optional on the provider: `comments(since)`, `issueComments(number)`, `comment(id)`, `history(number)`. Optional on the writer: `createComment`, `updateComment`, `deleteComment`, and `createMilestone`, `updateMilestone`, `deleteMilestone`. A tracker without them shows no comment or milestone write UI. The shared layer names no tracker. Reads go through main's broker (`${REPO}/issues/\d+/events`, `${REPO}/issues/comments/\d+`, `${REPO}/milestones/\d+`).

## Decided (owner, 2026-12-02 to 2026-12-05)

1. Decided (owner, 2026-12-02): opt in per comment (`Comment on <tracker>`).
2. Decided (owner, 2026-12-02): comment and milestone deletes ask first (`local-only` vs remote removal, plus `remote-only` on milestones) and never happen by themselves.
3. Decided (owner, 2026-12-03): issue history shows at most the newest 200 events per issue (`MAX_ISSUE_HISTORY_EVENTS = 200`), read-only, cleared on unlink.
4. Decided (owner, 2026-12-03): comments on pull requests are left out (issues only).
5. Decided (owner, 2026-12-02 / 2026-12-05): milestones are never auto-created during task Send; edits default to the source repository with opt-in checkboxes for additional repositories, and uncertain creates resolve via title match or explicit retry.
