# One task, one issue: hybrid GitHub tasks (1.1)

> **Status: building on `v1.1/hybrid-tasks`** (the owner's answers: only on Send; labels created, milestones local; Issue Fields named Stage, Priority and Due date by default, never hard-coded). It replaces the 1.1 decision "online only, no offline outbox, nothing stored to send later" ([github-two-way-sync.md](github-two-way-sync.md), revision 7). Written by Task Tracking & Integrations. The task page and the floating Send button are UX/UI's; main's window and its checks are the GitHub Czar's.

The owner's direction (2026-12-02): no data entered twice; edits stored offline and synced online; fields with the same job merged; GitHub Issue Fields for GameGrid data that issues lack; one pinned **Send to GitHub** button on the task.

## 1. Fields: one set per task

A linked task has one set of fields. Each is saved locally the moment it is edited, online or offline. The task page has no separate GitHub section with its own copies.

| GameGrid field | On GitHub | How they merge | Sent as |
|---|---|---|---|
| Title | Issue title | One field | `title` |
| Description | Issue body | One field. Editable when GameGrid writes the same Markdown back (as today); otherwise read-only, with "Edit on GitHub" | `body` (GameGrid's Markdown) |
| Status: Todo, In progress, Blocked, Done | Open or closed, with a close reason | **Done** is closed. Todo, In progress and Blocked are open, and the step is kept in an Issue Field (§3). Closing asks done or won't do, as now | `state`, `state_reason`, the "Stage" field |
| Assignees (profiles) | Assignees (logins) | One field, through the profile ↔ login matches in Settings. A profile with no GitHub match stays local and is marked "only in GameGrid" | `assignees` |
| Labels | Labels | One field, by name. A label the repository doesn't have is created on GitHub only if the person chooses it in the confirmation | `labels` |
| Milestone | Milestone | One field, by title. Only a milestone the repository has can be sent; a local-only one is marked "only in GameGrid" | `milestone` (number) |
| Priority: None…Urgent | none built in | Issue Field "Priority" (single select) | Issue Field value |
| Due date | none built in | Issue Field "Due date" (date) | Issue Field value, `YYYY-MM-DD` |
| Ref (GGT-n) | Issue number | Kept apart: the task's ref still names commits; the issue number is shown beside it | not sent |
| Owner (text, from before assignees) | none | Read-only, local | not sent |
| Files, asset, version | none | Local only: they name files on this machine | **never sent** |
| Custom fields | none | Local only (their content is the project's own, unknown to us) | never sent |
| Comments | Issue comments | Not in 1.1 (comments aren't synced either way) | not sent |

What a Send can put on GitHub, in full: the title, the description, open or closed and its reason, the step (Todo, In progress, Blocked), the GitHub logins of matched assignees, label names, a milestone of the repository, the priority word and the due date. Never a local path, a file name, a profile name or a custom field.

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
- **Permissions:** setting values needs push access and the App's repository permission **Issues: write** (already granted). Listing a personal account's field definitions needs the App's user permission **Issue fields: read**: **a new permission, an owner step.**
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
- **Owner:** create the three Issue Fields (Restricted); add the App's user permission **Issue fields: read**; the real-GitHub test again.

## 5. Open questions for the owner

1. ~~Send only when pressed, or also on reconnect?~~ Answered: only on Send.
2. A label or milestone the repository lacks: create it on GitHub when sent (shown in the confirmation), or keep it local? Proposed: labels are created, and milestones are kept local.
3. ~~The three Issue Fields above: right names and values?~~ Answered: the owner is creating them; "Status" is reserved by GitHub, so the step is "Stage". Names are configurable.
