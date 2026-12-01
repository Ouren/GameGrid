# GitHub issue writes (1.1): design

> **Status: DESIGN, revision 7, approved by the lead (two notes applied); for the GitHub Czar before code.** The owner chose the simpler design on 2026-12-01 ("Yes, simplify"; `docs/decisions.md`, `docs/status.md`, main 3c29ad6). Revision 6, with its offline outbox, exactly-once delivery, settlement by value and model checker, is in git history (v1/github-two-way up to 8d6d260) and is **not** built. Written by Task Tracking & Integrations, with the Czar (main) and UX/UI (screens).

**Related.** T2 (read and link): `docs/contracts/tasks-t2.md`, `docs/integrations/github-app-setup.md`. Screens: UX/UI's `ux-github-two-way-screens.md` (shared notes), to be trimmed to this revision.

---

## 1. What 1.1 does

A person edits a task linked to a GitHub issue, or creates an issue from a task, and GameGrid writes that change to GitHub **at once, after the person confirms it in main's own window**. Nothing is queued.

- **Online only, one write at a time.** Offline, signed out, or with sending stopped, the save of a synced field fails with a clear message, and the task keeps its old value. Nothing is queued, retried or sent later.
- **The task follows GitHub.** A linked task's synced fields change only to what GitHub accepted (the value main read back after the write), or through the read sync as today (T2). So there is no per-field sync state, no outbox and nothing to reconcile.
- **Fields:** title, description (body), state (open, closed as completed or not planned), labels, assignees. **Create:** a new issue from an unlinked task, which then links it.
- **People (T3c):** the assignee picker shows matched profiles first, then other people GitHub says can be assigned (`GET /repos/{o}/{r}/assignees`, cached per repo with its fetch time). Logins only, never email addresses.

### 1.1 Out of 1.1

Offline editing and queued sends; background sending; automatic retries; comments (T3b); Projects (T4, owner: "skip projects for now"); milestones; standing approvals ("don't ask again"); "keep this field different from GitHub"; bulk edits of linked tasks; deleting, closing in bulk, transferring or locking issues; creating labels or milestones. Personal-account Projects stay out for good (§6.4 of revision 6: the App can't reach them).

---

## 2. Turning it on

Per connection, in Settings → Tasks → GitHub: **Allow edits to GitHub**.

1. **Permissions.** The GitHub App must have Issues: read and write. GameGrid checks it with a read, and if not, says so and links the App's settings. (The owner changes the App; T2 needs only read.)
2. **Grant, in main's window.** Main shows, from its own reads by repo id: the account, and each repo's full name, owner type and visibility (**PUBLIC** and **INTERNAL** marked). The person grants all of the connection's repos in one window, or none. The server can ask for a grant, never create one.
3. **Full re-read of descriptions.** Bodies stored by T2 may be cut; each linked issue's body is read again in full (`rereadBodies`), and a description is editable only once it is complete and round-trips (`bodyIsComplete`, §3.3). Until then the description shows "Editable once GitHub has been read in full".

Turning it off, signing out, a different GitHub user, a repo id that changed, or **Stop all writing** revokes the grant. A repo whose visibility main reads as changed needs a new grant.

---

## 3. One edit, start to finish

### 3.1 The flow

1. **Edit.** The person edits a synced field of a linked task. The field remembers the GitHub value it showed when the edit began (`began`).
2. **Save.** The page asks the server for a review: the op, the new value and `began`. The server builds the request (§4) and the page opens **main's confirmation window** ("Continue to confirm…"), directly in the person's click.
3. **Main reads and shows.** Main reads the issue itself and shows the target (number, current title, state), the account, the visibility, and the change: main's current value beside the new one, with a diff for a body.
   - If main's current value differs from `began`, the window doesn't offer Send: it closes, and the page shows **the conflict prompt** (§3.2).
4. **Send.** The person clicks **Send** (Cancel is the default; Send works about 1 second after the window has focus). Main reads the field once more just before sending; if it changed, the write is refused as a conflict and nothing is sent.
5. **Write and read back.** Main writes, then reads the issue and returns what GitHub holds now (`applied`), with the value it replaced (`before`).
6. **Save locally.** The server sets the task's fields to `applied` and writes the change log in one transaction: the person's change, and a copy of GitHub's replaced value (`source: 'sent'`, restorable).

A refusal or an error at any step changes nothing: the task keeps its old value and the page says why (§3.4).

### 3.2 Conflicts

GitHub changed the field since the edit began. The prompt shows both values, **yours** and **GitHub's now**, with who changed it on GitHub where the issue's events say:

- **Send mine:** a new confirmation, with GitHub's current value as the new `began`. It replaces GitHub's value, which is kept in the change log.
- **Use GitHub's:** the task takes GitHub's value; the person's text is kept in the change log (restorable).
- **Cancel:** nothing changes; the edit stays in the form.

Labels and assignees compare **only the one label or person being changed** (case-folded), so a teammate's change to another label is not a conflict.

**The gap that remains.** GitHub has no conditional update. Main reads just before the write, so only a change made on GitHub **in the moment between that read and the write** can be replaced unseen. GitHub's own history keeps it (issue events; a body's edit history). The window says so plainly: "GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub's history keeps it."

### 3.3 Descriptions

GameGrid edits a description as its own document and sends Markdown written by its allowlist serializer. A body is editable only when it was read in full and **round-trips** (GitHub's Markdown → GameGrid's document → the same Markdown). Otherwise the description is read-only here, with "Edit on GitHub". A body GitHub cut (over 65,536 characters) is never editable here.

### 3.4 When it doesn't work

| What happened | What the person sees | The task |
|---|---|---|
| Offline, signed out, sending stopped, no grant | "Not saved: {reason}. Your change is still in the form." | unchanged |
| The person cancels main's window | nothing more | unchanged |
| GitHub changed the field (main's read) | the conflict prompt | unchanged |
| GitHub refused it (4xx: no permission, not found, label gone, invalid) | "GitHub didn't accept this: {reason}" | unchanged |
| GitHub accepted only part (no push access drops labels and assignees) | "GitHub didn't apply: {what}", with what it holds now | set to what GitHub holds |
| **The answer is lost** (timeout, connection reset, 5xx, app quit mid-write) | main re-reads; the page shows what GitHub holds now: "GameGrid can't tell whether this was saved on GitHub. This is what GitHub has now." For an update, the person's value stays in the form, with **Send mine** (a new confirmation, as in the conflict prompt). For a **create**: "This issue may already exist", with a link to the repo's issues | set to what GitHub holds (an update), with the person's value also kept in the change log, restorable; an unlinked task stays unlinked (a create) |

**Never resent by itself.** A lost answer is never retried; the person sees GitHub's current value and decides. A create that may exist is never sent again without the person choosing **Create anyway** after looking.

---

## 4. The write contract

`src/github/writeOps.ts`, shared by the server (which asks) and main (which checks and sends). It has no way to delete, archive, transfer or lock anything, edit comments, or create labels.

| Op | GitHub call |
|---|---|
| `issue.create` (title, body, labels, assignees) | `POST /repos/{o}/{r}/issues` |
| `issue.setTitle` | `PATCH /repos/{o}/{r}/issues/{n}`, `title` only |
| `issue.setBody` | `PATCH /repos/{o}/{r}/issues/{n}`, `body` only |
| `issue.setState` (state, state_reason) | `PATCH /repos/{o}/{r}/issues/{n}` |
| `issue.labels.add` / `.remove` | `POST …/issues/{n}/labels`, `DELETE …/labels/{name}` |
| `issue.assignees.add` / `.remove` | `POST …/issues/{n}/assignees`, `DELETE …/assignees` |

- **Request:** `{ accountId, op, args, expected }`. `args` are validated strictly (closed keys; title 256, body 65,536, label 50 and at most 100, assignees at most 10; no control, bidi or zero-width characters; one-line titles; label names never `.` or `..`). `expected` is the field as the person edited from (`began`), as GitHub's raw value: null for a create.
- **Outcome:** `sent { applied, before }` · `conflict { current }` · `not_sent { reason }` (offline, signed out, stopped, no grant, no permission, not found, label gone, invalid, cancelled) · `unknown { current? }` (the answer was lost; main's read after it, if it could make one).
- **What is compared:** title and state whole; the body as raw text; a label or assignee op only its own element's presence. GitHub's own values are checked by type and size only, never cleaned: a null body is `''`; an open issue's state reason is null (`reopened` included) and a closed one with none is `completed`.
- **Removed from revision 6:** the outbox key, `status(key)`, `ack(key)`, `approval-expired` (no approval is stored: an unanswered window cancels itself, §5), standing approvals, comment and Project ops, `setMilestone`.

---

## 5. Threat model

Main (Electron) holds the tokens and is the only place that writes; the server and the page can only ask.

- **What it stops.** A bug, an injected request or a hijacked page can't reach tokens, can't choose its own GitHub call (only the ops of §4, each with a fixed method and route), and **can't write without the person's click in main's own window**. There is no standing approval, so nothing writes in bulk.
- **What it doesn't stop: code running as the same OS user.** On Windows, `safeStorage` (DPAPI) protects tokens and grants from other users and copied files, not from other code running as the person. This design claims nothing more.
- **The new risk is publishing.** A write can carry local data out, even to a private repo, and a public repo is readable by anyone. Main's checks:
  - **Main's window** is a page bundled with the app (never served by the local server), sandboxed, strict CSP, all text set as text, no navigation; Send is accepted only from its own main frame, only within 2 seconds of real input in the app, never from a timer or the background; Cancel is the default; Send works about 1 second after focus. Main sends **exactly the bytes it displayed**. Nothing approved is stored: **the window cancels itself after 10 minutes without Send** (main's monotonic clock; the owner's 10-minute rule), which answers `not_sent` `cancelled`.
  - **The envelope.** The window is drawn from one canonical envelope (op, API base, account id, repo id, issue number or `new`, every argument), and main sends that envelope, so an approved title can't run as a body, or an add as a remove.
  - **Content checks**, on the parsed Markdown, in every repo. Refused: HTML, images, link reference definitions, links that aren't `http:`, `https:` or `mailto:`, bidi and zero-width characters, tag characters outside emoji. Warned about, with Send still allowed: text that looks like a local path; links to hosts other than github.com; every @mention (mentions notify people and can't be recalled) and every issue or commit reference, with where it points.
  - **Main's own reads,** never the caller's: the repo by numeric id (owner/name must still resolve to the granted id), its visibility, the issue (pull requests refused), the repo's labels before a label add (no add can create a label), the assignable list before an assign.
  - **The account is known:** writes need the GitHub user id main read with the current token, equal to the grant's. A sign-in that replaces the account revokes grants.
  - **Writes and their exchange:** one at a time per account; no retry after a timeout, reset or 5xx; a 401 refreshes once and runs every check again; redirects never followed; error bodies stay in main (a closed set of reasons); a 2xx is `sent` even if the read-back fails (`applied` then says unverified, and the page shows main's read or "can't tell"). **Stop all writing** is checked immediately before the fetch.
  - **Audit log in main:** an intent line before the write and a result line after (time, op, repo id, issue number, account id, args hash, outcome); no tokens, no body text.
  - **E2E:** with the mock base, every grant records its API base and a mock grant can't act on api.github.com; the hook that answers main's window in tests is compiled out of user builds.

---

## 6. What changes in the code (v1/github-two-way)

- **Kept:** `writeOps.ts` (trimmed to §4), the fake writer (trimmed), the provider's raw reads, `removal.ts` and the unlink, move and delete rules, the conflict view and screen state (trimmed), `rereadBodies` and `bodyIsComplete`, the Markdown serializer, the assignable-users read.
- **Deleted:** `outbox.ts`, `outboxPlan.ts`, `sender.ts`, `fieldSync.ts`'s state machine, the model checker and their specs; the `task-outbox` and `task-sync-targets` collections; the outbox parts of the screen types.
- **Migration** shrinks to `remote_items.body_truncated` (and its backfill), re-dated after main's newest when it lands.
- **Server:** one route per action: review (builds the request and returns what main's window will show), and the save after main's answer (applies `applied`, writes the change log). Both run their database work in one transaction, never across a network wait.

---

## 7. Tests

- **Contract:** strict args, the envelope, raw `expected`, element-only compare for labels and assignees, the closed outcome set.
- **Flow, against the fake writer and mock GitHub (no network):** each op sent and read back; a conflict at the window and at the last read; a refusal; partial apply without push access; a lost answer for an update (re-read shown, nothing resent) and for a create ("may already exist", no second create without Create anyway); offline and signed out (nothing queued, task unchanged); a body that doesn't round-trip is read-only.
- **Main (the Czar):** the window's input, delay and frame rules; content checks; the envelope swap tests; one write at a time; Stop all writing before the fetch; a 2xx with a broken body stays sent.
- **E2E (mock only):** edit, confirm, see GitHub's value; the conflict prompt; offline save refused.
- **One review at the end** (security and correctness), not per round.

**Real GitHub,** only after that review and with the owner confirming in person, on Ouren/GameGrid (public): test titles only, a handful of writes covering create, a title and body edit, a label add and remove, an assign and unassign of the owner's own account only, and a close; each test issue closed afterwards with a note that it was a test, and everything created written down for clean-up.

---

## 8. Steps

1. This design: the lead and the Czar agree.
2. Trim the branch (§6) and the contract, with the Czar.
3. Server routes and the save, against the fake writer.
4. Screens with UX/UI: the confirm button, the conflict prompt, the failure lines of §3.4, setup in Settings, the people picker.
5. Main's side (the Czar), then the one review, then the real-GitHub test.

Estimate: about a week for steps 2–4, with the Czar's main side in parallel.
