# One task, one issue: hybrid GitHub tasks (1.1)

> **Status: built, on `main` (2026-12-02).** The owner's answers: only on Send; labels created, milestones local; Issue Fields found by configurable name (defaults Stage, Priority, Start date, Due date, Effort, Asset). Issue Field values are sent only once the owner's real test confirms GitHub's API ([github-writes-real-test.md](github-writes-real-test.md)). It replaces the 1.1 decision "online only, no offline outbox, nothing stored to send later" ([github-two-way-sync.md](github-two-way-sync.md), revision 7). Written by Task Tracking & Integrations. The task page and the floating Send button are UX/UI's; main's window and its checks are the GitHub Czar's.

> **Decided since:** GitHub's built-in status replaces the Stage field in 1.1 ([github-status.md](github-status.md)), and Issue Field writes turned on by default in 1.1.0/1.1.3 after passing the real-GitHub test. Two-way issue comments, read-only issue history, and explicit milestone writes are built on `main` in 1.2 ([comments-sync.md](comments-sync.md)).

The owner's direction (2026-12-02): no data entered twice; edits stored offline and synced online; fields with the same job merged; GitHub Issue Fields for GameGrid data that issues lack; one pinned **Send to GitHub** button on the task.

## 1. Fields: one set per task

A linked task has one set of fields. Each is saved locally the moment it is edited, online or offline. The task page has no separate GitHub section with its own copies.

| GameGrid field | On GitHub | How they merge | Sent as |
|---|---|---|---|
| Title | Issue title | One field | `title` |
| Description | Issue body | One field. Editable when GameGrid writes the same Markdown back; otherwise read-only, with "Edit on GitHub" | `body` (GameGrid's Markdown) |
| Status: Backlog, To do, In progress, In review, Blocked, Done, Cancelled | Open or closed, its reason, and GitHub's built-in **status** | **Done** = closed as completed; **Cancelled** = closed as not planned; the others = open, with that status ([github-status.md](github-status.md)) | `state`, `state_reason`, `status` |
| Assignees (profiles) | Assignees (logins) | One field, through the profile ↔ login matches in Settings. A profile with no match stays local and is marked | `assignees` |
| Labels | Labels | One field, by name. A label the repository lacks is created by GitHub at Send, shown in the confirmation | `labels` |
| Milestone | Milestone | One field, by title. Only a milestone the repository has is sent; any other stays local and is marked | `milestone` (number) |
| Priority: None…Urgent | Issue Field **Priority** | One field: the option of the same name; None clears it | Issue Field value |
| Start date (new) | Issue Field **Start date** | One field | Issue Field value, `YYYY-MM-DD` |
| Due date | Issue Field **Due date** | One field | Issue Field value, `YYYY-MM-DD` |
| Effort (new) | Issue Field **Effort** | One field: the field's options, from its definition | Issue Field value |
| Asset (linked asset) | Issue Field **Asset** (text) | The asset's **name** only, never a path or file name. A name from GitHub links the project's asset of that name, if there is one | Issue Field value |
| Ref (GGT-n) | Issue number | Kept apart: the ref still names commits | not sent |
| Owner (text, from before assignees) | none | Read-only, local | not sent |
| Version (linked version) | Issue Field **Version** (text) | "<asset> v<n>", the version's own asset. A name from GitHub links the project's version of that asset and number, if there is one | Issue Field value |
| Art Review (the version's review status) | Issue Field **Art Review** (single select: Pending, Needs changes, Approved, matched without case) | **One way.** It is the task's version's review, so a review change is an unsent change of every linked task, sent with that task's own Send. GitHub's value comes back as the issue's and is shown when it differs; it never changes the review. Both changed: Keep mine or Use GitHub's on the task; Use GitHub's records GitHub's value as sent and leaves the review as it is | Issue Field value |
| Files, project | none | Stay in GameGrid | **never sent** |
| Custom fields | none | Stay in GameGrid | never sent |
| Comments (notes) | Issue comments | Not in 1.1; **built in 1.2** with per-note **Comment on GitHub** opt-in ([comments-sync.md](comments-sync.md)) | `comment.create`, `comment.update`, `comment.delete` (up to 10 per Send) |

Issue Fields are found by name. The defaults are Priority, Start date, Due date, Effort, Asset, Version and Art Review (Stage was superseded by GitHub's built-in issue status; [github-status.md](github-status.md)), configurable per connection (`task-connections.issueFields.names`). Types and options come from the owner's definitions, read at most hourly. Priority and Art Review must be single selects, the dates dates, and Asset and Version text; Effort may be a single select, text or a number. A field of another type is treated as absent and says so ('wrong-type'), so it never blocks a Send. A field the owner doesn't have, definitions GameGrid couldn't read, values not read yet, or a value with no matching option stays in GameGrid and is marked ('no-field', 'fields-not-read', 'not-read', 'no-option'); it never fails a Send. A text value main would refuse (over 256 characters, more than one line, or hidden characters: a long asset name) is held as 'cut', never cut short.

What a Send can put on GitHub, in full: the title, the description, open or closed and its reason, the stage, the GitHub logins of matched assignees, label names, a milestone of the repository, and the priority, start date, due date, effort and asset name, the version's name ("<asset> v<n>") and the version's review state (Pending, Needs changes or Approved). Never a local path, a file name, a profile name or a GameGrid custom field.

## 1a. Milestones: read in 1.1, written in 1.2

> **Decided (owner, 2026-12-02; both halves built):** a connection's GitHub milestones come into its project in 1.1 (`src/tasks/sync/milestones.ts`), and explicit milestone writes shipped in 1.2 (`src/tasks/sync/milestoneWrites.ts`, [comments-sync.md](comments-sync.md)): one made or edited in GameGrid goes to GitHub only when explicitly sent from Milestones (or **Send milestone to GitHub first** on a task), never implicitly during a task Send.

Title, description, due date and open or closed come in, and the issue counts GitHub lists with them. A project's milestones come only from its own connection, through the tracker seam (`provider.milestones`).

**Identity.** A milestone keeps its remote entries: one per repository, `{ repo id, number, title, values last agreed, counts }`. A connection can have several repositories that each have an "Alpha", and a project holds one milestone of a name, so one milestone can have several entries. The first repository in the connection's list that has it is its **source**; the others are only used to set the milestone on their issues.

**Matching.** By a stored entry. The first time, by title (without case) with a milestone that has no entry for that repository. Otherwise a new one is made. Never a second one beside a milestone of that title. A rename on GitHub to a title another milestone of the project has is a conflict, not a merge.

**Values.** Per field (title, description, due date, state), as for tasks: what GitHub and GameGrid last agreed on, and who changed since. Only GitHub changed: it comes in. Only GameGrid changed: "Stays in GameGrid" (nothing is sent in 1.1). Both changed: a conflict, and the person chooses GitHub's or their own. First match with a difference: an empty side takes the other's; two different values are a conflict to choose once.

**Closed and deleted.** Closed on GitHub shows as closed, and tasks keep it. Deleted: the entry is marked gone, the milestone and its tasks stay, and it says so. Absence counts only when every page of that repository's list was read. A repository removed from the connection, or a disconnect, drops its entries and nothing else.

**On a task.** A task set to a synced milestone sends that repository's number from its entry, so a local rename doesn't matter. The task compares by the entry's GitHub title, and a rename on GitHub renames it in the mirror at once, so no task shows as changed. A milestone with no entry for the issue's repository is looked up by title at Send, as now ('only-here' if there is none).

**When.** With a pass at most every 15 minutes per repository, and with Sync now. A failed read changes nothing.

## 2. Sync by state

Three values per field, per linked task:

- **mine**: the task, as saved locally;
- **synced**: GitHub's value the last time the two agreed (new, stored on the link);
- **GitHub's**: what the last read found (the mirror, as today).

Reads go on in the background, as today. For each field:

| mine = synced | GitHub's = synced | Then |
|---|---|---|
| yes | yes | Nothing to do |
| yes | no | GitHub changed it: the task takes GitHub's value, and `synced` follows |
| no | yes | **Not sent yet**: the field is listed under Send |
| no | no | Both changed: the field shows both values and the person chooses (as the conflict prompt does now). Mine == GitHub's counts as agreement |

Nothing is a queue of operations: what is not sent is just the difference between `mine` and `synced`, so a value edited three times offline is one change.

**Send.** The floating button shows the number of fields not sent yet, and is enabled only online. Pressing it:

1. GameGrid reads the issue again. A field whose GitHub value is no longer `synced` is a conflict: the prompt shows both, and that field waits.
2. The rest go to main as **one request**: every change, in one confirmation in main's window, with the Cancel default, the 10-minute limit and the input rules unchanged.
3. Main sends them in order: one `PATCH` (title, body, state, milestone), then labels, assignees and Issue Field values. It reads the issue back after.
4. The task follows what GitHub holds, and `synced` becomes it. If an answer is lost, the read shows what landed; what didn't is still listed under Send. Nothing is resent by itself.

**Only on Send** (the owner, 2026-12-02). Unsent edits never go to GitHub by themselves, on reconnect or otherwise: only when the person presses Send and confirms in main's window.

**Create.** An unlinked task in a connected project has the same Send button ("Create on GitHub"). It sends every field that can go, in one `POST` with `issue_field_values`, and keeps the pending marker of today: an unanswered create warns "may already exist" before it can be sent again.

**Locks go.** A linked task's fields are no longer locked; edits are local until sent.

## 3. Issue Fields: findings (primary sources)

- **What:** owner-level, structured issue metadata. Types: text, number, date, single select, multi select. At most 25 fields per owner; 100 options per single select.
- **Status:** generally available for organizations since 2026-07-02, and for repositories owned by **personal accounts** since 2026-11-11. So the owner's personal-account repository can use them, through the API.
- **Defined per owner** (a user's Issue fields page, or an organization's settings), not per repository. Pull requests can't have them.
- **API (REST and GraphQL):** read an issue's values with `GET /repos/{owner}/{repo}/issues/{n}/issue-field-values`. Set them with `POST` (add) or `PUT` (replace all) on the same path, and remove one with `DELETE .../issue-field-values/{field_id}`. A create takes `issue_field_values: [{ field_id, value }]`. A personal account's field definitions are listed with `GET /user/issue-fields`, user token only. GraphQL has `issueFieldValues` on Issue and `createIssueFieldValue` / `deleteIssueFieldValue`.
- **Permissions:** setting values needs push access, the App's repository permission **Issues: Read and write**, and the App's account permission **Issue fields: Read and write** (confirmed on real GitHub). Listing a personal account's field definitions also uses **Issue fields**.
- **Visibility:** each field is **Restricted** (the default: the owner and collaborators) or **Public**. On a public repository, a Restricted field's values are not shown to everyone. Recommended: Restricted.
- **Not used:** GitHub's own issue statuses (Backlog, Todo, In progress…) are in public preview, and their REST and GraphQL shape isn't documented yet. GameGrid uses an Issue Field for the step now, and can move to native statuses once they're GA (one mapping change).

**Proposed fields** (the owner creates them, on the account that owns the repository):

| Name | Type | Values |
|---|---|---|
| Stage (GitHub reserves "Status") | Single select | Todo, In progress, Blocked |
| Priority | Single select | Low, Medium, High, Urgent (None = no value) |
| Due date | Date | `YYYY-MM-DD` |

GameGrid finds them by name. A field that doesn't exist is simply not sent, and its GameGrid value stays local.

Sources: [personal accounts GA](https://github.blog/changelog/2026-11-11-issue-types-and-fields-are-available-for-personal-accounts/), [organizations GA](https://github.blog/changelog/2026-07-02-issue-fields-are-now-generally-available/), [issue statuses preview](https://github.blog/changelog/2026-11-23-issue-statuses-and-repository-boards-are-in-public-preview/), [issue field values REST](https://docs.github.com/en/rest/issues/issue-field-values), [create an issue](https://docs.github.com/en/rest/issues/issues#create-an-issue), [App permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps), [managing issue fields](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/managing-issue-fields).

## 4. What changes, by whom

- **Task Tracking (me):** `synced` on `task-links` (a migration), the three-way diff, background reads that respect unsent changes, the pending and send routes, milestones and Issue Fields in the provider, the locks removed, `TaskWriter.send(target, changes, raw)` in place of one field per call. The tracker-neutral seam stays: the shared layer names no tracker ([adding-a-tracker.md](adding-a-tracker.md)).
- **GitHub Czar (main):** one write op for several changes of one issue, shown in one window; milestone and Issue Field value routes; listing the owner's fields; the content check over all the text.
- **UX/UI:** the merged task page and the floating Send button, with the count and the per-field conflict prompt.
- **Owner:** create the Issue Fields (Restricted); add the App's account permission **Issue fields: Read and write**; run the real-GitHub test.

## 5. Open questions for the owner

1. ~~Send only when pressed, or also on reconnect?~~ Answered: only on Send.
2. ~~A label or milestone the repository lacks: create it on GitHub, or keep it local?~~ Answered: labels are created, milestones stay local.
3. ~~The three Issue Fields above: right names and values?~~ Answered: the owner is creating them; "Status" is reserved by GitHub, so the step is "Stage". Names are configurable.
