# GitHub two-way sync: design (T3 issue writes, T4 Projects)

> **Status: DESIGN, for the lead's review.** Nothing here writes to GitHub yet. No code that makes a GitHub write call starts until the lead approves this design. Written by Task Tracking & Integrations, 2026-11-27, with the GitHub Czar (broker and Electron main) and UX/UI (screens).
>
> The owner's ask (verbatim, through the lead): "the github integrations should be able to work with GitHub Issues and "Github Projects" to allow users to interact with eachother via GameGrid and Github tickts/issues to talk about, manage and assign other GitHub users to various tickets, etc. Full intergration with GameGrid's offline tasking when the user sets up syncing."

Related:
- What exists today (read and link, T2): `docs/contracts/tasks-t2.md`, `docs/integrations/github-app-setup.md`.
- The area plan, its decisions D1–D6 and this design's ADR (**D8**): `.claude/plans/task-tracking-plan.md`. For anything outbound, this doc replaces that plan's §3.3, §4 and §5.1–§5.2. (D7, the owner's App answer for T2, is in the T2 contract.)
- **Screens:** UX/UI's `ux-github-two-way-screens.md`, draft 2 (shared notes), cited as **UX §n**. The screens are part of this design; where they ask the engine for something ("Needs from the design doc"), this doc answers as **UX need n**.
- **Broker and main:** the Czar's `github-writes-broker-view.md` (shared notes), cited as **Czar**. Its rules on grants, audit and retries are adopted in §7.
- **GitHub's documented permissions and limits:** §6, from primary docs only, with every source listed.

**Lead's decisions already taken (2026-11-27):**
- Plan §4.2 stands: a conflict is never resolved automatically.
- A conflict is narrowly the same field changed on both sides since the last successful sync. Everything else merges by itself, field by field.
- A real conflict waits on the task with an "Ask me" prompt showing both values and who changed each.
- There are no "GitHub wins" or "GameGrid wins" settings.

---

## 1. Scope, and turning it on

### 1.1 What two-way sync is

One GameGrid project, connected to GitHub repos as in T2, can be switched from **read** to **two-way** on a chosen set of those repos. Then:
- Synced fields of a linked task that the person changes and approves in GameGrid are sent to its issue (§2).
- Comments on a linked task can be sent to the issue. The issue's comments show on the task with their author (§2.5).
- Assignees can be any GitHub user who can be assigned in the repo, matched to GameGrid profiles where possible (§4).
- A GitHub Project (v2) can be chosen. Its Status (and optionally a priority single-select and a date) maps to the task, and tasks can be added to it (§3).
- Everything works offline. Approved changes wait in an **outbox** that survives restarts and is sent when GitHub can be reached (§5).

### 1.2 Off by default, and an explicit owner step

- A connection's `mode` stays `read` (today's behaviour, unchanged) until the person runs **Set up two-way sync** (UX §5). No setting, import or link turns it on as a side effect.
- Setup writes nothing to GitHub. Its steps (UX §5):
  1. What it can change, and a permission check (§6.10).
  2. Repos, each marked public or private.
  3. An optional Project.
  4. Field matches.
  5. What differs today.
  6. Review.
- **Main holds the write grant, not the database** (§7.2). Setup ends in a **native dialog shown by Electron main**. It names the account and each repo, and says plainly when a repo is **public**. Only a click there creates main's grant. The server's `mode` is the display state only. A write for a repo without a grant is refused in main, whatever the database says.
- Turning it **on** sends nothing. Differences that exist already are listed by field (UX §5 step 5). A value on only one side is a proposed fill. Values that differ on both sides wait as "Needs your choice"; nothing is overwritten.
- Turning it **off** stops all sending at once and revokes main's grants. Waiting changes are kept, not sent, unless the person discards them.

### 1.3 What never happens

- GameGrid never deletes, archives, transfers or locks an issue. It never edits or deletes comments on GitHub, and never creates labels, milestones or Projects. Main has **no operation for any of these** (Czar), so a bug can't do them either.
- Removing an item from a Project is left out of T3 and T4 for the same reason (see §3.4).
- Nothing GameGrid adds by itself goes into a title, body or comment: no file paths, machine names, profile names or hidden markers. The person's own text is sent as written and approved. The review warns when it looks like it holds a local path (UX §1b).
- Local data stays local: asset, version and file links; custom fields; GameGrid-only labels and milestones; comments kept "GameGrid only".

### 1.4 Out of scope

- Webhooks, and any GameGrid server or relay.
- Editing or deleting comments already on GitHub (UX Q4).
- Pull request writes and reviews.
- More than one GitHub account at a time. An account change holds the outbox (UX §6).

---

## 2. Issues

### 2.1 Fields and direction

| Task field | Issue field | Two-way | How it's sent |
|---|---|---|---|
| title | title | yes | `issue.editText` |
| description | body (Markdown) | yes, when it round-trips (§2.4) | `issue.editText` |
| status | state + `state_reason` | yes, through the status match | `issue.setState` |
| labels | labels | yes, repo labels only | `issue.labels.add` / `issue.labels.remove` |
| milestone | milestone | yes, repo milestones only | `issue.setMilestone` |
| assignees | assignees | yes, via the people map (§4) | `issue.assignees.add` / `issue.assignees.remove` |
| comments | issue comments | add both ways | `issue.comment.create` (§2.5) |
| priority, due date | Project fields only | if matched (§3) | `project.item.setField` |
| asset/version/file links, custom fields, GameGrid-only labels and milestones | — | never | |

- **Sets go as adds and removes, never as a replacement list** (UX need 3, Czar). A whole-list replace would undo another person's change made between our read and our write.
- **GameGrid-only labels and milestones, and assignees with no login,** get their own home in the model (UX need 3): a `localOnly` part of the task's labels and assignees. They're never sent and never removed by sync.

### 2.2 Create an issue from a task

- **Create an issue from this task** (UX §1b): pick a two-way repo; check the prefilled title, body (raw Markdown), labels, milestone and assignees; Preview; then **Create issue on GitHub**. One `issue.create` is queued.
- When it's sent, the task is linked to the new issue (a `task-links` row as in T2). Its base is what GitHub returned, not what was sent.
- If what is sent differs from the task (edited in the form), the preview asks: update the task to match, or keep them different. A kept difference stays unsynced for that field until the person chooses (UX §1b).
- Comments written before the issue exists stay "GameGrid only" unless the person sends them. A comment queued for an issue not yet created waits for it.

### 2.3 Edits from GameGrid: approved, bound, and checked against what you saw

- **One editor:** synced fields are edited in the task's own form (UX §1c). Saving writes the task locally first, always.
- **Edit-began values (UX need 1).** When editing begins, the form records each synced field's value. The save sends those values with the change, and the server checks them in the same write against the stored task.
  - If a field changed underneath (a GitHub change brought by a sync while the person was typing), that field isn't saved or sent. The form shows "GitHub changed this while you were editing", with Keep my text and Use GitHub's.
  - This replaces today's `rebase()` in `TaskDetail.tsx`, which keeps any touched field over a newer server value. The description editor's whole-document PATCH gets the same check.
- **What gets queued:** the engine compares the saved values with the link's base and queues one outbox row per operation (§7.1), carrying only the fields that changed.
- **The send review (UX §1c):**
  - Always required for descriptions, closing or reopening, comments and new issues.
  - Required for the other kinds unless the person ticked "Don't ask again for this kind of change" on this connection. That tick is off by default and can be reset in Settings.
  - It lists every change exactly as sent: old → new, and sets as adds and removes.
  - **Save here only** keeps the change local, Held.
- **Approvals are bound (UX need 5).** Each approved row records:
  - a hash of its exact payload;
  - the repo id and the issue number;
  - the repo's visibility as GitHub last reported it;
  - the account's numeric user id.

  If any of these changes before sending, the row is **Held** ("Changed since you approved it. Review again."). A queued row is never retargeted to another issue or repo.
- **Every route to a write goes the same way (UX need 7):** board drags, quick status changes, bulk edits, deleting a linked task (Delete here only, or Also close on GitHub with a review), moving a task to another project, unlink and disconnect. Any change touching several linked tasks always asks.
- **Bulk hold:** more than 10 rows ready at once (after offline or a pause) wait for one review that lists them all (UX §6). There is no blind "Send all".

### 2.4 Descriptions: send only what round-trips (UX need 2)

- The safe document GameGrid shows for an issue body is lossy. Images, tables, task lists, HTML, very long and plain-fallback bodies don't survive. So the base for the body is the **raw GitHub Markdown, stored in full with its hash** (the mirror's `bodyMarkdown` already holds up to 64 KB; the base keeps a copy and a sha-256).
- A description can be edited and sent from GameGrid **only if the body round-trips**: Markdown → document → Markdown gives back the same text. Otherwise the description is read-only in GameGrid, with "This description has formatting GameGrid would lose. Edit it on GitHub." The check runs in the Markdown worker, with its time limit; on a timeout, the body counts as not round-tripping.
- Outbound Markdown comes from a serializer over the note allowlist, so nothing GameGrid sends carries HTML. The review shows that exact Markdown, and compares it with the raw base.

### 2.5 Comments: who said what

- **Inbound:** comments come from the repo-wide comments feed (one call per repo, `since`, ETag). Each is a mirror row with:
  - the comment id and the issue;
  - the author's login, and whether the author is a user or a bot;
  - created and updated times;
  - the raw Markdown and its safe document, made in the Markdown worker.

  They show in the task's one comment list (UX §1d), tagged **On GitHub**, with "@login (Profile)" when the login is matched.
- **Outbound:** the composer's primary button is **Keep in GameGrid only**; **Send to owner/repo…** opens the send review.
  - A sent comment is posted **as the signed-in GitHub user**: the user access token acts on their behalf, and GitHub shows it as theirs, made through the App (§6.2).
  - The review says "Sends as @login" and whether the repo is public. It also says GameGrid can't edit or delete the comment afterwards.
- A comment deleted on GitHub stays, marked "Deleted on GitHub". One edited on GitHub shows its new text, marked "edited on GitHub".
- Comments can't conflict: GameGrid only ever adds them.

---

## 3. Projects (v2)

### 3.1 Choosing a Project

- Setup step 3 lists the organisation-owned Projects the account can reach. The GitHub App can't reach user-owned Projects (§6.4), so setup says so and points to the options. The person picks one, or "No project".
- GameGrid reads the Project's fields with a constant query: id, name and type for each field; option ids and names for single-selects; iterations for iteration fields. Each pass first asks for the Project's `updatedAt` and pages only when it changed.
- If the fields change on GitHub (an option renamed or removed), Project writes for that connection are **Held**, with a banner to check the matches. Issue sync goes on.

### 3.2 What maps to what (UX Q6)

| Project field | GameGrid field | Direction |
|---|---|---|
| Status (single-select) | status | two-way: option → status (several may map to one), and status → the one option to send (or "Send nothing") |
| one other single-select | priority | two-way if matched |
| one date field | due date | two-way if matched |
| iteration | shown as text on the task | read only |
| others | — | ignored (custom fields stay local) |

An option with no match leaves the task's status as it is, and shows "GitHub: {option}".

### 3.3 Status: the issue's state and the Project's Status together

- The status match also says which GameGrid statuses close the issue (by default `done` closes it as completed, with "Won't do" as the other close reason) and which reopen it.
- Setting such a status queues `issue.setState` and, if mapped, `project.item.setField` for Status, in that order, under one send review.
- Inbound, a closed issue shows as a closing status. The Project's Status decides between the open statuses.
- T2's rule that a task can't become done while its issue is open goes away in two-way mode.

### 3.4 Items and order

- **Add to Project** (`project.item.add`) for a linked task's issue, with a review.
- **Removing an item** is not offered (no delete operations in main, §1.3). It's done on GitHub, and the next pass shows the task as off the Project.
- **Board order:** read from the Project with its constant query (§6.5). GameGrid's board can use "the Project's columns and order" for that connection.
- **Moving a card** within a column in GameGrid queues `project.item.move` only if "Send board order" is on for the connection. It's off by default, because order changes are noisy for the rest of the team.
- Draft items on the board show read-only.

---

## 4. People

- **The people map** exists since T2 (`loginMap`: GitHub login → GameGrid profile). Two-way mode uses it both ways.
- **Assignable users:** `GET /repos/{o}/{r}/assignees`, paged, with ETag, cached per repo, refreshed daily or with "Refresh list" (§6.3). The picker (UX §2) shows matched profiles first, then other people who can be assigned. Offline, it shows the cached list and its time.
- **Assigning** sends adds and removes (§2.1). Unmatched GitHub assignees show as @login and are kept unless removed explicitly. Profiles with no login stay as GameGrid-only assignees.
- **GitHub may silently skip an assignee** (§6.3). Main reports what GitHub actually applied (Czar). The engine compares that with what was sent and marks any skipped login on the field, with Retry and Remove.
- Logins only: GameGrid never fetches or stores emails.

---

## 5. Offline, the outbox and conflicts

### 5.1 The outbox

A new collection `task-outbox`. It's REST read-only and written only by `src/tasks`; File IO owns the migration.

| Field | Meaning |
|---|---|
| `connection`, `task`, `link` | what it belongs to (`link` empty for a create until it's sent) |
| `op` | one named operation (§7.1) |
| `args` | its arguments, validated with the same schema main uses |
| `approval` | the binding of §2.3: payload hash, repo id, issue number, visibility, account user id, approved at, approved by (profile) |
| `base` | for each field the row changes, the value it was computed from |
| `key` | a random id made with the row: the audit log's link between intent and result |
| `state` | `waiting`, `held`, `sending`, `sent`, `failed`, `unknown`, `discarded`, `untracked` |
| `holdReason` | not-approved, changed-since-approval, paused, account-changed, missing, project-fields-changed, bulk-review, waits-for-issue, needs-confirmation, confirmation-cancelled (§7.2) |
| `attempts`, `nextAttemptAt` | back-off for failures known not to have reached GitHub: 30 s doubling to 1 h |
| `error` | a fixed kind (no-permission, gone, rejected, rate-limited, network, moved), never GitHub's text |
| `createdAt`, `sentAt` | for the screens |
| `result` | what GitHub applied: the issue number, comment id, item id, labels and assignees actually set |
| `dependsOn` | another row (a comment waiting for its new issue) |

Rules:
- It's in SQLite, so it survives restarts. Rows are never deleted: `sent`, `discarded` and `untracked` stay for the activity view, pruned after 90 days.
- **One sender**, oldest first, **one write at a time**, in the same queue as sync passes. A pass and a write never overlap on one connection.
- **Coalescing:** a later change to the same field of the same task, while the first is still `waiting`, replaces it. Its approval must then be given again: the payload changed. A row that is `sending` or later is never changed.
- **Sync on reconnect:** the sender runs after each successful pass, so it resumes on the first pass that reaches GitHub (by the timer or Sync now). While GitHub can't be reached, rows stay `waiting` and the screens say "Working offline".

### 5.2 In flight, and never sending twice (UX need 4, Czar)

- **Before every request** the row is set to `sending` in its own committed write, and main writes an intent line to the audit log (§7.3).
- **After it:**
  - **Sent:** GitHub answered with success. The result is stored, and the link's base moves to what GitHub returned.
  - **Failed, nothing reached GitHub:** the connection was refused or DNS failed before sending, or GitHub answered a 4xx such as 403, 404 or 422. The row becomes `failed` with its kind. Only failures that may pass (network before sending) retry by themselves, with back-off.
  - **Unknown:** a timeout, reset, dropped connection or 5xx after the request left, or the app stopped while the row was `sending`. The row becomes `unknown` ("Check on GitHub"). **It is never sent again by itself**: not on reconnect, not by Retry all, not after a restart.
- **401:** main has already refreshed the token and retried once, as the read path does. A 401 means GitHub didn't carry out the request. This is the only automatic retry (Czar).
- **Resolving unknown updates:** the next pass reads the issue. If every field the row carries already has its sent value, the row becomes `sent`. Otherwise it stays `unknown` for the person.
- **Resolving unknown creates and comments** (UX §1b, §1d):
  - **Look for it on GitHub** lists likely matches: the signed-in user as author, the same title and body, since the send time. The person confirms one, and the task is linked to it. "Finding none doesn't prove it wasn't created."
  - **Send again** warns that it can make a duplicate.
  - **Stop tracking** sets the row to `untracked`.
- **No invisible marker** goes into sent bodies to make matching exact (§1.3). GitHub has no idempotency key for these calls (§6.8).

### 5.3 Rate limits and back-off

- Writes go one at a time per account, at least 1 s apart, under caps of 30 a minute and 300 an hour. That is well under GitHub's content-creation limits of 80 and 500 (§6.6). The counters survive a restart.
- Reads and writes share the budget signal (`src/github/budget.ts`).
- A 403 or 429 that GitHub marks as a rate limit stops sending for that account until `retry-after` or `x-ratelimit-reset`, and at least 60 s. The rows stay `waiting`, with "GitHub asked GameGrid to wait until {time}".

### 5.4 Merging and conflicts (lead's decision)

- Each link keeps a **base**: the values both sides last agreed on, set by the last successful sync of each field. Text fields are stored in full, and the body as its raw Markdown (§2.4).
- On every pass, and again right before sending, each synced field is compared three ways (base, GameGrid, GitHub):

| GameGrid changed | GitHub changed | Result |
|---|---|---|
| no | no | nothing |
| no | yes | GitHub's value is taken on the task (logged as from GitHub, with the full replaced value, §5.5) |
| yes | no | the approved row is sent |
| yes, same value | yes | nothing to do; the base moves |
| yes | yes, differently | **conflict**: neither side is touched |

- **Sets** (labels, assignees) are compared per element. An element added or removed on one side only merges by itself. Only the same element changed both ways (added on one side, removed on the other) is a conflict for that element.
- **A conflict is never resolved automatically and never overwritten on either side.** It waits on the task with the "Ask me" prompt (UX §4). The prompt shows before, yours and GitHub's, with who changed each and when. The choices are **Keep mine** (goes through the send review), **Take GitHub's** and **Decide later**.
  - If GitHub changes the field again before a "Keep mine" is sent, the person is asked again.
  - A pending row for a field in conflict is Held.
- **The window GitHub leaves open:** GitHub has no conditional write for issues or Project items (§6.7). GameGrid reads just before sending, so the screens say "GameGrid checks GitHub just before sending", never "can't overwrite". A change on GitHub in the moment between that read and the write can be replaced. The base is kept, so the next pass shows what happened.

### 5.5 Restore: a recovery store (UX need 6)

- Whenever a value on the task is replaced by GitHub's (an automatic merge, or Take GitHub's), the **full replaced value** is written in the same transaction. That's the full document for a description, the whole list for labels and assignees, the plain value otherwise.
- **GitHub's side is kept too (UX).** When GameGrid **sends** (Keep mine, or any approved edit), GitHub's previous value is overwritten and the base moves. So the sender stores, in the same recovery store, what its read just before sending saw:
  - the raw Markdown body;
  - the whole label and assignee lists;
  - the plain value of any other field.

  It's written in the same transaction that records the send, before the base moves. Then either side's replaced value can be found again, and copied back to GitHub through a normal reviewed change.
- It goes to the task's change log, which already keeps full old values (T2 keeps the replaced description). The log rows gain `source: 'github'` or `source: 'sent'`, and `restorable: true`.
- **Restore my value** puts it back on the task as a normal local change, so it's reviewed and sent like any other. Where no full copy exists, the screen offers no Restore.
- Main's audit log (§7.3) keeps **no body text**. The lead's pick between plan §4.6 (first 200 characters) and the Czar's lean (none): this design takes none, because the full values the person needs live in the task's change log, on their own machine.

### 5.6 Sync state on screen

- **Per field:** from the outbox rows for that field and the link's conflicts: Synced, Waiting to send, Sending, Not sent (reason), Check on GitHub, Needs your choice, Held (reason), Missing on GitHub (UX §3).
- **Per task:** the worst of its fields, in UX §1c's order. It shows on the task (with a "GitHub: 2 fields need your choice" line under the heading), on list rows and board cards, and as a task filter.
- **Per connection:** connection-wide problems show once as a banner with the fix: signed out, access removed, the App can't write, sending paused, a grant missing.
- **Retry** on a failed row. **Retry all not-sent** never includes Check on GitHub rows.

---

## 6. GitHub App permissions and limits (from GitHub's documentation)

Every claim here comes from docs.github.com, read on 2026-11-27. The full notes, with the permission box of each endpoint, are `t3-github-permissions-research.md` in the shared notes. "Inference" marks what the docs don't say outright.

**The baseline.** A GitHub App user access token "only has permissions that both the user and the app have", and it reaches only what both can reach ([user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)). So every write needs the App's permission **and** the signed-in person's own role in the repo.

### 6.1 Issues

- **Repository permission "Issues": Read and write** covers:
  - creating an issue;
  - editing its title and body;
  - closing and reopening it with `state_reason`;
  - setting a milestone;
  - adding and removing labels and assignees.

  Each endpoint's permission box lists Issues (write), or Pull requests (write) as an alternative ([issues](https://docs.github.com/en/rest/issues/issues), [labels](https://docs.github.com/en/rest/issues/labels), [milestones](https://docs.github.com/en/rest/issues/milestones), [assignees](https://docs.github.com/en/rest/issues/assignees), [App permissions reference](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)).
- **Labels and milestones need no separate permission.**
  - The same permission would also let a user token **create** labels and milestones. GameGrid has no operation for that (§7.1), so main refuses any label that isn't in the repo's last-read list.
  - The labels page doesn't say whether adding an unknown label to an issue creates it. Main's refusal makes that moot.
- **The person's role matters, and GitHub drops changes silently.**
  - "Only users with push access can set labels for new issues". Without push access, labels, milestone and assignees are "silently dropped", on create and on update, with no error.
  - Editing needs the issue's author, push access or the Triage role ([issues](https://docs.github.com/en/rest/issues/issues)).
  - So main returns what GitHub actually applied, and the engine compares it with what was sent (§4).
- **`state_reason`** takes `completed`, `not_planned`, `duplicate`, `reopened` or null, and is "Ignored unless state is changed" (same page). GameGrid uses only `completed` and `not_planned`.
- **Length caps in main (§7.1):** 256 characters for a title and 65,536 for a body or comment. These are GitHub's long-standing limits, but the pages above don't restate them. **To be confirmed in the real-GitHub smoke run (§8.5).**

### 6.2 Comments

- Listing comments needs Issues: read, which is granted today. Creating them needs **Issues: read and write** ([comments](https://docs.github.com/en/rest/issues/comments)).
- A comment made with a user token is made **as that user**, through the App.
- Editing or deleting someone else's comment depends on the person's repo role: "moderate" access to edit, write access to delete ([managing disruptive comments](https://docs.github.com/en/communities/moderating-comments-and-conversations/managing-disruptive-comments)). GameGrid offers neither, so this doesn't arise.

### 6.3 Assignees and people

- `GET /repos/{o}/{r}/assignees`, and the one-user check `…/assignees/{login}` (204 if the user can be assigned, 404 if not), need only **Issues: read** ([assignees](https://docs.github.com/en/rest/issues/assignees)).
- **No organisation "Members" permission is needed.** The reference lists these endpoints under Issues and Pull requests only ([App permissions reference](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)).
- **Who can be assigned** ([assigning issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users)), at most 10 per issue:
  - yourself;
  - "anyone who has commented on the issue";
  - anyone with write permission to the repo;
  - organisation members with read permission.

  GameGrid uses the `/assignees` list and check rather than rebuilding those rules.
- Without push access, assignee changes are "silently ignored" ([assignees](https://docs.github.com/en/rest/issues/assignees)). This is the skipped-assignee report of §4.

### 6.4 Projects v2: organisation-owned versus user-owned

- **Organisation-owned Projects: yes.**
  - There's an **organisation permission "Projects"**, with read, write and admin levels. Read covers listing projects, fields, items and views. Write covers adding items, setting fields and moving items.
  - The organisation project endpoints accept GitHub App user tokens with it ([App permissions reference](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps), [projects](https://docs.github.com/en/rest/projects/projects), [items](https://docs.github.com/en/rest/projects/items), [fields](https://docs.github.com/en/rest/projects/fields)).
  - The Actions guide adds that repository project permission "will not be sufficient" ([automating projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/automating-projects-using-actions)).
- **User-owned Projects: no. A GitHub App user token can't reach a Project owned by a user account.**
  - The App permissions reference has no user or account permission for Projects. Its user permissions cover things like email addresses, gists, profile and starring ([App permissions reference](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)).
  - Every REST endpoint for user-owned projects says it "does not work with GitHub App user access tokens". Installation tokens and fine-grained personal access tokens don't work either ([projects](https://docs.github.com/en/rest/projects/projects), [items](https://docs.github.com/en/rest/projects/items), [fields](https://docs.github.com/en/rest/projects/fields)).
  - Fine-grained personal access tokens list access to "Projects owned by a user account" as a known gap ([personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)).
  - *Inference:* the GraphQL reference doesn't list token types, so the same limit is expected there. The T4 spike confirms it with one live query.
- **This is a gap against decision D2** ("Some are on personal, some are on org. We need to support both."). The closest options, and what each costs:
  1. **Move the Project into an organisation** (it can be the owner's own free organisation). **Recommended:** the lowest risk, and nothing new to build. The App token keeps working: it expires and refreshes, and is scoped to the repos and organisation that installed the App.
  2. **A second sign-in through an OAuth App with only the `project` scope** (the area plan's D2 path, §5.4). `project` "Grants read/write access to user and organization projects" ([OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)). It uses the device flow, so no secret is pasted. Size: about **M** on top of T4. The costs:
     - the owner registers a second app;
     - the scope covers **all** of the person's projects, not just one;
     - an item's issue in a **private** repo may need the much broader `repo` scope to be readable, which the area plan says to refuse (its Q8). Items the token can't see come back `REDACTED` ([using the API](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects)).
  3. **A classic personal access token with `project`,** pasted in by the person. **Not recommended.** The docs call classic tokens "less secure". It's long-lived, and with `repo` added it reaches every repository the person can see ([personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)).
  4. **A fine-grained personal access token: not possible** for user-owned Projects (above).
- **Recommendation:**
  - T4 supports organisation-owned Projects.
  - In setup, user-owned Projects are shown as "Projects owned by a personal account can't be connected. To use one here, move it to an organisation." (UX's wording: T4b isn't built, so the line offers nothing that doesn't exist.)
  - Option 2 becomes its own step (**T4b**) only if the owner wants it after that.

### 6.5 Projects v2 operations, order and limits

- **Mutations** ([GraphQL projects reference](https://docs.github.com/en/graphql/reference/projects)):
  - `addProjectV2ItemById` adds an existing issue.
  - `updateProjectV2ItemFieldValue` sets a text, number, date, single-select or iteration value. "Only 1 value can be updated at a time".
  - `updateProjectV2ItemPosition` moves an item after `afterId`, or to the top when that is null.
  - `deleteProjectV2Item`, `archiveProjectV2Item` and `clearProjectV2ItemFieldValue` also exist; GameGrid has no operation for them.
- **What the mutations can't do** ([using the API](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects)): they can't set assignees, labels or milestone, and "You cannot add and update an item in the same call". So adding an item and setting its fields are two queued rows.
- **Reads** (same guide):
  - the project's id, by `organization(login) { projectV2(number) }`;
  - fields and options, through `node(id)`;
  - items, with their field values and content.
- **Order:** `items(orderBy:)` defaults to `{field: POSITION, direction: ASC}`, and `POSITION` is the only order field ([GraphQL projects reference](https://docs.github.com/en/graphql/reference/projects)). That's the board order GameGrid reads.
- **Limits:**
  - at most 50,000 items per project ([adding items](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-items-in-your-project/adding-items-to-your-project)) and 50 fields ([about projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects));
  - `first` and `last` must be 1–100, and a call times out after 10 seconds ([GraphQL limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api));
  - there's no project change feed, so each pass checks the project's `updatedAt` first and pages through items only when it changed.
- **Not documented:** whether `addProjectV2ItemById` on an issue already in the project returns the existing item. The T4 spike checks it. Until then, an add with an unknown outcome is treated like any unknown create (§5.2).

### 6.6 Rate limits for writes

Sources: [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api), [GraphQL limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).

- **Primary limits:** a user token has the person's own limit, **5,000 requests an hour**, shared with their other tokens and apps. It's 15,000 if the App belongs to an Enterprise Cloud organisation. GraphQL has 5,000 points an hour, or 10,000 for Enterprise Cloud.
- **Secondary limits:**
  - 100 concurrent requests, REST and GraphQL together;
  - 900 points a minute per REST endpoint, and 2,000 for GraphQL. A write costs 5 points.
  - **content creation: at most 80 requests a minute and 500 an hour,** across the web, REST and GraphQL.

  These limits are "subject to change without notice", and there's no way to read their status.
- **GitHub's guidance:**
  - "make requests serially instead of concurrently", and "wait at least one second between each request" when sending many writes;
  - on a 403 or 429: wait `retry-after` seconds if it's present; if `x-ratelimit-remaining` is 0, wait until `x-ratelimit-reset`; otherwise wait at least a minute and back off exponentially;
  - ignoring the limits "may result in the banning of your integration".
- **So main's caps are 1 write a second, 30 a minute and 300 an hour** (the Czar's numbers). That's well under GitHub's 80 and 500, which also count the person's own activity on github.com.

### 6.7 Conflict detection

- **REST has no conditional writes:** "Conditional requests for unsafe methods, such as POST, PUT, PATCH, and DELETE are not supported unless otherwise noted". The issue and comment pages note no exception ([best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)). ETags work for GET only.
- **GraphQL project mutations have no version argument either.** Their inputs are ids, the value and `clientMutationId` ([GraphQL projects reference](https://docs.github.com/en/graphql/reference/projects)).
- **What can be compared** (same pages):
  - an issue's `updated_at`, and a conditional GET with the stored ETag. A 304 is cheap and doesn't count against the limit.
  - for projects, `updatedAt` on the project, on each item and on each field value.

  This is the read-just-before-sending of §5.4. The window between that read and the write stays open, and the design says so.

### 6.8 Idempotency

- **No idempotency keys are documented** for creating issues or comments ([issues](https://docs.github.com/en/rest/issues/issues), [comments](https://docs.github.com/en/rest/issues/comments)).
- GraphQL's `clientMutationId` is described only as "A unique identifier for the client performing the mutation", not as de-duplicating ([GraphQL projects reference](https://docs.github.com/en/graphql/reference/projects)).
- The docs offer nothing in their place. Hence §5.2: an unknown create is never resent by itself, and "Look for it" reads GitHub to find out.

### 6.9 Redirects

- **What the docs say:**
  - "assume that any request may result in a redirection". Repeat a 301 at `location` and update stored URLs; repeat a 302 or 307 without updating ([best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)).
  - Renamed and transferred repos redirect until a new repo takes the old name ([renaming](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository), [transferring](https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository)).
  - No page says which status a write to a renamed repo gets.
- **GameGrid deliberately doesn't follow redirects on writes** (Czar; the read path already doesn't). A redirect means the repo is no longer what the person granted. What happens instead:
  1. Main returns `moved`.
  2. The read path looks the repo up by its pinned numeric id (`/repositories/{id}`, already allowed).
  3. The person confirms the new name, which grants it again.
  4. The write then goes to the confirmed name, never to a `location` header.

### 6.10 Changing the App's permissions, and the setup check

- **Approval:** adding a repository or organisation permission needs each installation's owner to approve it. Until then, "the GitHub App will still retain its current permissions". Removals take effect at once ([modifying an App](https://docs.github.com/en/apps/maintaining-github-apps/modifying-a-github-app-registration), [approving updated permissions](https://docs.github.com/en/apps/using-github-apps/approving-updated-permissions-for-a-github-app)).
- **Existing tokens:** the docs don't say whether a user token picks up new permissions right after approval. *Inference:* the next refreshed token does.
- **The setup check** (UX §5 step 1) reads the installation's permissions from `GET /user/installations`, which is already allowed, and proceeds if they show write. **To verify in T3a:** whether that list includes a `permissions` object for user tokens.
- **Either way,** a 403 or 404 on the first write of a kind shows once as "Your GitHub App can't write yet: the organisation owner may still need to approve the new permissions". It is never shown as a failure on each row.

### 6.11 What the owner must change

On the GitHub App's settings page (an organisation admin does this), then approved for each installation:

| Permission | Today | For T3 | For T4 |
|---|---|---|---|
| Repository → Metadata | Read | Read | Read |
| Repository → Contents | Read | Read | Read |
| Repository → Issues | Read | **Read and write** | Read and write |
| Repository → Pull requests | Read | Read (no change) | Read |
| Organisation → Projects | none | none | **Read and write** |
| Organisation → Members | none | **not needed** (§6.3) | not needed |

- Then each person signs out of GameGrid and in again (or waits for the next token refresh), and runs setup.
- User-owned Projects need one of the §6.4 options. Nothing on this App can grant access to them.
- `docs/integrations/github-app-setup.md` gets these rows when T3a ships. Today it rightly says the App only reads.

---

## 7. Security

With the GitHub Czar, who owns the broker and Electron main (Czar note, adopted).

### 7.0 What the boundary does and doesn't do

- The split between main and the server stops bugs, injected requests and a hijacked page from reaching tokens or choosing arbitrary GitHub calls.
- It does **not** stop code execution in the server: the server is a Node process running as the same OS user.
  - Such code can read and write files in userData.
  - It can't call `safeStorage`, which is main only. So it can't read tokens or forge an encrypted grant.
  - It could edit plain files such as `github-config.json`, or replay an old copy of the grant file (hence the revocation counter, §7.2).

  This design claims no more than that.
- **The new risk is publishing, not only vandalism.** Reads can't carry local data out through the broker; a write can. A faulty or hijacked server could put file paths or content into an issue or comment, perhaps in a public repo. Argument checks can't detect that. Consent and scope in main are what limit it (§7.2).

### 7.1 Writes stay in main, as narrow named operations

- **A new module in main, owned by the Czar:** `src/desktop/githubWrites.ts`, with its own `GitHubWriter` interface and IPC ops `github.write.<name>`. It shares one internal authorised exchange with the read broker (tokens, refresh, timeouts, size cap). `request()` and its route list **don't change**: it stays GET only.
- The server can call only these operations. Each one has a constant method and route template, or a constant GraphQL document with variables only (never string building):

| Operation | GitHub call |
|---|---|
| `issue.create` | `POST /repos/{o}/{r}/issues` |
| `issue.editText` (title, body) | `PATCH /repos/{o}/{r}/issues/{n}` |
| `issue.setState` (state, state_reason) | `PATCH /repos/{o}/{r}/issues/{n}` |
| `issue.setMilestone` | `PATCH /repos/{o}/{r}/issues/{n}` |
| `issue.labels.add` / `.remove` | `POST /repos/{o}/{r}/issues/{n}/labels`, `DELETE …/labels/{name}` |
| `issue.assignees.add` / `.remove` | `POST /repos/{o}/{r}/issues/{n}/assignees`, `DELETE …/assignees` |
| `issue.comment.create` | `POST /repos/{o}/{r}/issues/{n}/comments` |
| `project.item.add` | GraphQL `addProjectV2ItemById` |
| `project.item.setField` | GraphQL `updateProjectV2ItemFieldValue` |
| `project.item.move` | GraphQL `updateProjectV2ItemPosition` |

  Project reads (fields, items, order, `updatedAt`) are named read operations with constant documents. There's no free-form REST path or GraphQL from the server.
- There is **no** operation to delete, archive, transfer or lock anything, to edit or delete comments, or to create labels or milestones (§1.3). `DELETE …/labels/{name}` removes a label from one issue only, and so does `DELETE …/assignees`. Whether adding an unknown label creates it in the repo is checked in §6.1. If it does, main refuses any label not in the repo's last-read list.
- **Checks main does itself, never trusting the server (Czar):**
  - **Repos are pinned by numeric id.** Before a write, main confirms that owner/name still resolves to the granted id, which catches a rename, a transfer or a reused name.
  - **GraphQL ids are opaque,** so main verifies with its own constant query that the item belongs to the granted Project, that the field and option belong to that Project, and that the content is an issue in a granted repo.
  - **Unknown argument keys are refused.** So are control characters. Every string and array is capped: title 256; body and comment 65,536 (§6.1); labels 50 characters and 100 per issue; assignees 10.
- **Pacing:** serial, at least 1 s apart, with per-minute and per-hour caps whose counters survive a restart (§5.3).
- **Retries:** none after a timeout, reset or 5xx. Main returns `unknown_outcome`, and sync settles it by reading (§5.2). Only a 401 may refresh and retry once.
- **No redirects.** Writes use manual redirects. A 301 or 307 is a `moved` error, never followed (§6.9).
- **Error bodies stay in main.** A 422 maps to a closed set of codes. No GitHub text reaches the server, and tokens (including `temp_clone_token`) are stripped from replies.
- **Sign-out during a write:** a write that was sent has happened. It's logged and reported as sent. Main checks the account generation and the grant again right before sending.
- **Mock base fails closed:** with `GG_E2E=1`, if the mock isn't accepted, every write is refused (reads fall back as today). Grants are still required under the mock; e2e answers the dialog.
- **The client-id rules stay as they are,** and a client-id change also revokes every grant.
- **IPC:** the closed op table stays. The renderer gets no write or grant IPC, except one request that opens the grant dialog, behind the exact-origin and main-frame checks.

### 7.2 Write grants in main (Czar)

- A grant is `{ accountUserId, repoId, fullName, public, projectId?, grantedAt, generation }`. It's stored by main in userData, encrypted with `safeStorage`, so a plain file write can't forge one. A revocation counter (`generation`) stops an old copy of the file from being replayed.
- **None exist by default.** One is created **only** through a native dialog in main, like the client-id dialog. The dialog shows owner/name, the account, and a clear warning when the repo is **public**. The server can ask for a grant or revoke one; it can never create one.
- **Revoked** on sign-out, a client-id change, a different GitHub user id, a repo id that no longer matches, turning two-way off, or **Stop all writing** in Settings → GitHub. A repo that turns public after its grant holds all writes until it's granted again.
- **Native confirmation in main as well, for the lead to decide** (Czar). An in-page review isn't enforcement. Recommended: main also confirms natively for:
  - the **first write of each kind per repo**;
  - any **burst of more than 10 writes within a minute**;
  - **every** write to a **public** repo, which is the publishing risk of §7.0.

  The cost is more clicks; the screens keep their in-page review either way.
- **When it opens (UX):**
  - Only straight after something the person just did. It never opens from the background sender, a reconnect or a timer, so no dialog appears unprompted when GitHub comes back.
  - A row that needs it at sending time is **Held**, with "Needs your confirmation" (`holdReason: needs-confirmation`). The confirmation opens when the person presses **Review and send**.
  - Cancelling the dialog holds the row with `holdReason: confirmation-cancelled`.
  - One dialog per action or batch. Cancel is the default button. The in-page button that leads to it reads "Continue to confirm…".
- **What it shows:** the account, the repo, a **PUBLIC** warning when it applies, and each change by field. Text fields show their first lines and their full length. The full text is in the in-page review, which the person has just read.
  - A native message box can't show a 65,536-character body usably, so the dialog doesn't claim to.
  - If the lead wants the full text in main as well, main owns a small scrolling confirmation window instead of a message box. That's about **S** more for the Czar.

### 7.3 The audit log (Czar)

- JSON lines in main's userData, written only by main, capped in size and rotated.
- An `intent` line before sending and a `result` line after, so a crash leaves evidence. Each line holds the ISO time, the op, the repo id or Project id, the issue number, the account user id, the args hash, the outbox key, the status and the outcome.
- No tokens and **no body text** (§5.5).
- "Append-only" is a convention: code running as the same user can rewrite the file. A hash chain shows only casual tampering.
- The activity view reads the log through one read-only IPC op.

### 7.4 Tokens and untrusted text

- Tokens never leave main, as since T2.
- Text from GitHub stays untrusted. Bodies and comments are parsed only in the Markdown worker with its time limit (T2 §6). Titles, labels and logins are plain text.
- Outbound Markdown comes from the allowlist serializer (§2.4).

---

## 8. Test plan

### 8.1 The mock GitHub, extended

The e2e loopback mock and the int `FakeGithubBroker` both gain:
- **REST writes** for each operation in §7.1, plus `GET …/assignees` and `GET …/issues/comments?since=`. Switches for:
  - 403 no permission;
  - 422 rejected value;
  - secondary rate limit with `retry-after`;
  - **received but no answer** (a timeout after the request arrived);
  - 5xx;
  - 301 moved;
  - a silently skipped assignee;
  - a label that doesn't exist.
- **GraphQL** on `POST /graphql`: it answers **only** the constant documents main holds, and 400 for anything else, so a free-form query fails the test. It holds an in-memory Project with fields, options, iterations, items with positions, and `updatedAt`.
- **A request log,** so tests assert which writes were made, in which order, and that **no create or comment arrived twice**.
- No network, no tokens, no real names, as before.

### 8.2 Int tests (`src/tasks`, against the fake broker)

- The merge as a table: every synced field × {neither, GitHub only, GameGrid only, both same, both different}, plus sets per element. Both-different never writes either side.
- Edit-began values: a field changed underneath is neither saved nor queued (the `rebase()` fix).
- Body round-trip: bodies that don't round-trip are read-only; a worker timeout counts as not round-tripping.
- Outbox:
  - coalescing re-asks for approval;
  - a binding change holds the row;
  - dependencies;
  - `sending` at a restart becomes `unknown`;
  - an unknown row is never resent by itself, including by Retry all;
  - an unknown update settles to `sent` when GitHub shows its values;
  - back-off only for failures that never reached GitHub;
  - rate-limit waits;
  - the account-change hold and the bulk hold;
  - discard choices.
- Recovery: every replacement writes the full old value in the same transaction; Restore makes a normal reviewed change.
- People: the assignable cache; skipped assignees are reported from what main says GitHub applied.
- Projects: the status match both ways; writes held on field changes; order read.

### 8.3 Main (the Czar's module)

- Grants: none by default; only the dialog creates one; a replayed old grant file is refused; revocation on each trigger.
- Binding checks: a renamed repo, a reused name, a foreign item, field or option id are each refused.
- Unknown keys and control characters are refused, and caps hold.
- A timeout gives `unknown_outcome` with no retry; a 401 retries once.
- Redirects are never followed.
- The audit log has an intent and a result line, and no body text.
- With the mock refused under `GG_E2E=1`, writes are refused.

### 8.4 E2E (the packaged app, mock GitHub)

1. **Setup:**
   - The permission check fails on a read-only App, then passes after the mock's permissions change.
   - Main's grant dialog (answered by the e2e hook) names a public repo.
   - Nothing is written during setup.
2. **Create an issue from a task** with its preview: exactly one create arrives, and the task is linked.
3. **Offline queue → reconnect → synced:**
   - The mock goes down, and three approved changes wait ("Working offline").
   - A fourth change to the same field coalesces and asks again.
   - The mock comes back, and Sync now sends each once, in order. The task shows Synced.
4. **Conflict:**
   - The title is changed on both sides: the prompt shows both values, and nothing is written on either side.
   - Keep mine → send review → sent.
   - A label added on GitHub and another removed here merge by themselves. The same label added here and removed there asks, for that label only.
   - Take GitHub's on the description, then Restore my value.
5. **Changed while editing:** a sync brings a new GitHub title while the form is open; save sends nothing for the title and asks.
6. **Assignment:** the picker lists the mock's assignable users; one matched and one unmatched login are assigned; the mock skips one, and the field says so, with Retry.
7. **Comments both ways:** a GitHub comment shows with its author; one sent from GameGrid arrives once.
8. **Unknown outcome:** the mock receives a create and doesn't answer → Check on GitHub → Retry all doesn't touch it → Look for it finds it → link. The mock's log shows one create.
9. **Project:** add to the Project; a status change sets the mapped option; renaming an option on the mock holds Project writes, with the banner.
10. **Every request past sign-in** is a GET, a constant GraphQL read or one of the named writes, and none went anywhere but the mock.

### 8.5 Real GitHub smoke checklist (the owner, once, with their App)

On a throwaway **private** repo and an organisation Project made for the test:
1. Change the App's permissions as in §6.11. Approve the change for the installation. Sign out of GameGrid and in again.
2. Set up two-way sync on the test repo, and check that main's dialog says "private" and names the account.
3. Create an issue from a task. Edit its title, body, labels, milestone and assignees. Close it as done, then reopen it.
4. Post a comment from GameGrid, and one on github.com. Check both show on both sides with the right author.
5. Assign a collaborator, and check the picker lists only people who can be assigned.
6. Disconnect the network, make three changes, reconnect and press Sync now. Check each arrives once.
7. Change the title on github.com and in GameGrid before syncing. Check the prompt shows both, and that neither was overwritten.
8. Add the issue to the test Project. Change its Status in GameGrid and on github.com, and check it both ways.
9. Turn two-way off. Check nothing more is sent, and that the audit log lists every write.
10. Delete the test repo and the Project yourself; GameGrid can't.

---

## 9. Steps, sizes and what can land in 1.0

Sizes as in the area plan: S ≈ 1–2 days, M ≈ 3–5 days, L ≈ 1–2 weeks of session work, each followed by the lead's review and the gate. For calibration, T2 was planned as L and took about that, with three review rounds and two attack rounds. Writes deserve at least as much review.

| Step | What | Size | Depends on |
|---|---|---|---|
| **T3a** Issue writes | Main's `githubWrites.ts`: ops, grants, binding checks, pacing, audit (Czar, **M–L** of its own). The outbox, sender, in-flight rules and merge. The edit-began check (the `rebase()` fix). Body round-trip. The recovery store. Setup with the permission check and grant dialog. Create, edit text, state, milestone, labels add and remove. Per-field state and the outbox view. The mock's writes. | **L+** (about 2–3 weeks, the Czar's part in parallel) | this design approved; the owner changes the App's permissions (§6.11) |
| **T3b** Comments | The comments feed, mirror rows and worker documents; one list; Send to GitHub with its review; deleted and edited marks | **M** | T3a |
| **T3c** People | The assignable cache, the picker, add and remove, the skipped-assignee report | **S–M** | T3a |
| **T4** Projects (organisation-owned) | A spike first: GraphQL with the App token on a user-owned Project, and whether adding an item twice returns the same item (§6.4, §6.5). Then the constant GraphQL reads and main's id checks, the field matches, Status both ways, add and move, held writes on field changes, and the board in the Project's order | **L**, plus an **S** spike | T3a; the spike; the owner adds Projects write (§6.11) |
| **T4b** User-owned Projects (only if the owner wants them, §6.4 option 2) | A second sign-in through an OAuth App with `project` only, its own account kind in main, and "no access" items | **M** | T4; the owner registers the OAuth App |
| **T5** Offline polish | The bulk hold, the account-change hold, Look for it, Retry all, pruning, the activity view with filters | **M** | T3a–T3c |

Altogether about **7 to 9 weeks** of work, with reviews.

**1.0 versus 1.x (the owner decides; honest estimate).**
- **Recommended:** ship 1.0 with today's read-only GitHub (T2), which is complete and gated. Then T3a + T3c as **1.1** (about 3–4 weeks), T3b with 1.1 or as 1.2, and T4 as **1.2**, with T5 alongside.
- If 1.0 must include writes, T3a alone is the smallest safe slice: about 3 weeks, plus the owner's App change and the real-GitHub smoke run. Comments, people and Projects would follow.
- **What can start now, with no GitHub write call** (the lead's rule), on `v1/github-two-way` from main 0c66999:
  - the `task-outbox` collection and its migration;
  - the merge engine and the edit-began check against the fake broker;
  - the body round-trip check;
  - the recovery fields on the change log;
  - the mock server's write and GraphQL support.

---

## 10. Decisions

**Taken (lead, 2026-11-27):**
- Conflicts are narrow and never resolved automatically, with no "wins" rules.

**For the lead:**
1. Native confirmation in main on top of the in-page review: for the first write of each kind per repo, bursts over 10 a minute, and every write to a public repo (§7.2). Recommended: yes.
2. No body text in main's audit log; full replaced values live in the task's change log (§5.5). Recommended: yes.
3. The send review: always for descriptions, close or reopen, comments and new issues; other kinds skippable per connection by an opt-in tick that's off by default (UX Q2). Recommended: yes.
4. No label, milestone or Project creation, no comment edits or deletes, and no removal of Project items in T3 and T4 (UX Q3, Q4). Recommended: yes.
5. No bulk conflict choices beyond setup's starting choice (UX Q5). Recommended: yes.
6. Project fields: Status, priority and due date two-way; iteration read only; others ignored (UX Q6). Recommended: yes.
7. No hidden marker in sent text; "Look for it" matches by author, time and text (§5.2). Recommended: yes.
8. "Send board order" off by default (§3.4).

**For the owner:**
- The App permission change (§6.11).
- User-owned Projects: move them into an organisation (recommended), or ask for T4b's separate sign-in (§6.4).
- Whether 1.0 waits for T3a (§9).
