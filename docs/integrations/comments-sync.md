# Comments and issue history (1.2)

> **Status: built on `main` at commit `312324d` (2026-12-05) for two-way issue comments and read-only issue history; milestone writes (§ "Milestones: the write side") remain design-only for Wave 5B.** All four open points in § "Decided, and proposed" were decided by the owner on 2026-12-02 and 2026-12-03. For as-built code details (`src/tasks/sync/comments.ts`, `task-link-comments`, `MAX_COMMENTS_PER_SEND = 10`, `MAX_ISSUE_HISTORY_EVENTS = 200`, `comment.{create,update,delete}`), see [../architecture/task-sync.md](../architecture/task-sync.md) and [../architecture/desktop.md](../architecture/desktop.md). It builds on [github-hybrid-tasks.md](github-hybrid-tasks.md): edits are local until **Send**, confirmed in main's window, synced by state.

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

Each comment is shown in full (scrolling), with its kind (new, edit, delete) and the issue; then the fields, as today. Comments count against the same limits as the rest of one Send; more than 10 waits for the next one. Main reads again just before sending, and refuses an edit whose text on GitHub is no longer the one it was made from. Comment writes and deletes are new named ops with their own tests; nothing else gains a delete.

A create of a comment whose answer is lost is **unsure**: main re-reads the latest comments, matches by author and text, and the person decides. It is never sent twice by itself.

## Drafts and offline

An unsent comment is task state, like an unsent field: kept locally, counted on the button, editable and removable until sent. No queue of operations, nothing on reconnect.

## Issue history

The issue's events (labels, assignments, closes, renames and so on) are shown in the task's change log, marked with the tracker and its actor's login. Read only, never mixed into GameGrid's own rows, never restorable, never posted. Read in the background with a page cap and a per-issue limit (*proposed:* the newest 200), kept on the mirror and dropped with an unlink. A change GameGrid itself sent shows once.

## Milestones: the write side (1.2, design only — Wave 5B)

Reading milestones is 1.1 ([github-hybrid-tasks.md](github-hybrid-tasks.md), 1a). In 1.2, a milestone's unsent fields, and a new one, go to GitHub **only when the person sends them**, in main's window, one milestone per confirmation line.

- **Create** (decided): never by itself, also not when a task using it is sent. Sending such a task says the milestone is only in GameGrid and offers to send it first.
- **Edit:** title, description, due date, open or closed; main reads again just before and refuses a change whose value there is no longer the one edited from.
- **Delete** (*proposed*): asks first, as for comments; never by itself. Tasks keep the local one.
- **Several repositories** (*proposed*): an edit goes to the source repository; the others only if chosen.
- A create whose answer is lost is unsure: main re-reads the list and matches by title; it is never created twice by itself.
- New named ops on main's writer, with their own tests; permission: Issues write.

## The tracker seam

Optional on the provider: `comments(since)`, `comment(id)`, `history`. Optional on the writer: create, edit and delete a comment. A tracker without them shows no comment sync. The shared layer names no tracker. Reads go through main's broker, so its route list gains one history route.

## Decided (owner, 2026-12-02 and 2026-12-03)

1. Decided (owner, 2026-12-02): opt in per comment (`Comment on <tracker>`).
2. Decided (owner, 2026-12-02): a delete asks first (`Delete here only` vs `Delete here and on <tracker> at next Send`). Deleting on GitHub too is allowed when chosen, and never happens by itself.
3. Decided (owner, 2026-12-03): issue history shows at most the newest 200 events per issue (`MAX_ISSUE_HISTORY_EVENTS = 200`), read-only, cleared on unlink.
4. Decided (owner, 2026-12-03): comments on pull requests are left out (issues only).
