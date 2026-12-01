# Task tracking and integrations plan (GitHub first)

> **Superseded on boards (1.0 release):** only **organisation-owned** GitHub Projects are planned (1.1). Personal boards
> are not planned: a GitHub App user sign-in cannot reach user-owned Projects (confirmed against GitHub's docs in the
> two-way design). What this plan says about personal boards (D2, section 5.4, Q7, Q8, T4) is kept as history only.

Owner: **Task Tracking & Integrations (GameGrid)** session. Status: **Phase 1 (plan only)**, 2026-11-24. The lead writes the contracts that come out of it in `docs/contracts/`. User-facing description: `docs/integrations/github-tasks.md` (marked planned).

The owner's ask: producers track and create tasks in GameGrid, connected to GitHub Issues and GitHub Projects first, with other tools (GitLab, Jira, Linear, Trello and others) added later.

Ground rules carried into every phase:
- MIT only.
- Single user, local first, with no GameGrid server, cloud or login. Each staff member runs their own copy.
- Nothing is silently deleted.
- No owner names, emails or org details go into anything sent to outside services.

## Decisions (owner, through the lead, 2026-11-24)

| # | Decision | Effect on this plan |
|---|---|---|
| D1 | **Issue writes:** read and link first, then two-way, with a preview and a first-time confirm | T2 is read and link only; T3 adds writes (§4.5) |
| D2 | **Superseded: organisation-owned boards only (see the note above).** Earlier decision: **Boards:** "Some are on personal, some are on org. We need to support both." | A second auth path for personal boards (§5.4). Org boards use the GitHub App; personal boards use a separate OAuth App device-flow token with `read:project` or `project` only. |
| D3 | **Installing the GitHub App, and token expiry:** "ask me later" | T1 needs no GitHub decision. Decision gate G2, before T2, asks about the App, token expiry and refresh, and the main-process broker (§9). |
| D4 | **Local-only tasks stay**; agents read tasks read-only; "needs changes" offers a task, ticked, never silent | §2.3, T5 |
| D5 | **Task refs must not break `GG-123`**, which means a version today | `GGT-<n>` for tasks (§5.5) |
| D6 | **Main-process broker: yes, in T2** (lead, G2, 2026-11-24), before the second token kind arrives | The server asks main to make GitHub calls, and tokens never leave main (§7.1). The other G2 items (repos, App install, expiry) stay with the owner. |
| D8 | **Two-way sync** (owner, 2026-11-27, through the lead): issues, comments, assignees and Projects, offline, "when the user sets up syncing" | Designed in `docs/integrations/github-two-way-sync.md` (ADR below). For outbound work it replaces §3.3, §4 and §5.1–§5.2 here. (D7, the owner's App answer for T2, is recorded in `docs/contracts/tasks-t2.md`.) |

### ADR D8: GitHub two-way sync (2026-11-27, status: proposed, for the lead's review)

**Context.**
- The owner now wants writes, comments, assignees and Projects, offline. Under D1 those were to come after T2.
- GitHub offers no conditional writes and no idempotency keys, and a GitHub App user token can't reach user-owned Projects v2 (design §6).

**Decision.**
- **Opt-in per connection** through an explicit setup step. Main holds its own write grants, created only through a native dialog that names public repos.
- **Writes are a closed set of narrow named operations** in a new main module owned by the GitHub Czar. There are no delete, comment-edit or label-creation operations. Sets go as adds and removes.
- **An outbox in SQLite** sends one write at a time. A write whose outcome is unknown is never resent by itself.
- **Conflicts are narrow:** the same field changed on both sides since the last successful sync. They're never resolved automatically (lead). Everything else merges field by field, and every replaced value is kept in full for Restore.
- **Projects:** organisation-owned through the App. User-owned only through a separate `project`-scope sign-in (T4b), if the owner asks for it.

**Consequences.**
- The owner changes the App's permissions to Issues: read and write (T3) and organisation Projects: read and write (T4), and each installation owner approves the change.
- D2's "both personal and org boards" needs either moving boards into an organisation or T4b.
- Writes add a publishing risk, which is limited by consent and scope in main, not by argument checks.
- About 8–10 weeks of work in five steps (design §9, revision 2: main approves each write itself).
- **Recommendation:** 1.0 ships read-only, and writes come in 1.1.

Open owner decisions are in §8, each listed against the gate that needs it.

---

## 1. Gap review: what producers can and can't do today

Every claim here was checked in the code on branch `v1/naming-audits`.

### Can do today

| What | Where |
|---|---|
| Create, edit and delete a task with a title, a free-text **owner**, a status and custom fields | `src/collections/Model.ts:141-155`, `src/components/app/entityActions.tsx:62-126` |
| Use four fixed statuses: todo, in-progress, blocked, done | `Model.ts:150`, `entityActions.tsx:20` |
| Link a task to at most **one asset** and **one version** | `Model.ts:151-152` |
| See and add tasks from an asset or version page (the `fixed` link) | `src/components/app/TaskList.tsx:119-123` |
| Filter the tasks page by **status only**, in one list | `src/app/(frontend)/tasks/page.tsx:16-45` |
| Load tasks capped at 500, newest id first, scoped to the current project | `src/components/app/serverHelpers.tsx:93-107` |
| Add custom fields to tasks (text, number, boolean, select, date, url). A due date is possible only as a custom `date` field. | `Model.ts:184-187` |

### Can't do today

| Gap | Evidence |
|---|---|
| **No description or body**, so a task is only a one-line title | `Model.ts:146-154` |
| **No assignee identity.** `owner` is free text, so "my tasks" can't exist. Local profiles exist but tasks don't use them. | `Model.ts:149`; `src/collections/Profiles.ts:7-11` |
| **No due date, priority, labels or milestones** as built-in fields | `Model.ts:146-154` |
| **No board view** and no grouping by status, assignee or milestone. No sorting, no paging past 500. | `tasks/page.tsx`, `TaskList.tsx:142-209`, `serverHelpers.tsx:104` |
| **No links to files**, and no more than one asset or version per task | `Model.ts:151-152` |
| **No comments or notes on tasks.** Notes target only assets and versions. | `Model.ts:169` |
| **No task filters or saved views.** The filter language is for files only, and saved views live only in the file browser's preferences. | `src/model/filterSchema.ts:9`; `src/prefs/schema.ts:53-54` |
| **No review-to-task flow.** A version can be set to `needs-changes`, but nothing creates a task. | `src/collections/Review.ts:9`; `Model.ts:129-136`; `src/model/review.ts:36` |
| **No task history.** Deleting a task is a hard delete, and edits aren't recorded. | `TaskList.tsx:133-140`; `entityActions.tsx:117-126` |
| **GitHub polls commits only**, with no Issues and no Projects | `src/github/types.ts:92-104`; `src/github/poller.ts:1-6, 80-112` |
| **`GG-123` references point at version ids, not tasks.** A commit can't reference a task today. | `src/git/scan.ts:22-24`; `src/git/sync.ts:198-257` (`ref.slice(3)` checked against version ids) |
| **The sign-in requests no scopes** (no `scope` parameter), so permissions come from the owner's GitHub App. An expired user token is treated as signed out, with no refresh, although GitHub allows refreshing device-flow App tokens without the client secret (§5.4). | `src/github/adapter.ts:128-141, 201`; `src/github/types.ts:7-13` |
| **Agents can't touch tasks**, by owner decision | `.claude/plans/agent-integration-plan.md:9, 78` |

Doc drift to fix later: `docs/research/shotgrid-gaps.md:49` says "tasks have due dates only", but tasks have no built-in due date (only a custom `date` field).

---

## 2. The producer experience

The goal is a producer's whole day in GameGrid: see what's open, who has it, what's late, and what blocks a milestone, with a click from any task to the asset, version or file it's about. Whether a task also lives on GitHub is shown, but it never gets in the way.

### 2.1 Task fields (local model, phase T1)

| Field | Type | Notes |
|---|---|---|
| title | text, 1–256 | GitHub's title limit is the cap |
| description | rich-text doc | Same ProseMirror/Tiptap JSON and validator as notes (`src/model/noteBody.ts`) |
| status | todo / in-progress / blocked / done | Kept fixed locally. Remote statuses are mapped per connection (§4.4). |
| assignees | relationship → `profiles`, hasMany | A profile can be matched to a GitHub login per connection. The old `owner` text is kept and shown as "Owner (text)" until migrated. |
| priority | none / low / medium / high / urgent | Local field. It can be mapped to a Projects field or labels. |
| dueDate | date | Local field. It can be mapped to a Projects date field. |
| labels | relationship → `task-labels`, hasMany | Per project, with a colour. Separate from the file `tags`, which are analyser-driven. |
| milestone | relationship → `milestones` | A new collection: project, title, dueOn, state open/closed |
| asset, version | existing | Unchanged |
| files | relationship → `files`, hasMany | New |
| customFields | existing | Unchanged |
| createdAt, updatedAt | Payload's own | Shown in lists |

### 2.2 Views (UX/UI)

- **List view** (today's view, upgraded): sortable columns, real paging past the 500-row cap (server side, the way `src/lib/pagedRows.ts` reads large tables), and grouping by status, assignee, milestone, label or priority.
- **Board view:** one column per status, assignee or milestone. Dragging a card changes that field. On a linked task, the drag queues an outbound write with a preview (§5).
- **My tasks:** assignee = the current profile (the profile cookie from `src/profiles`). A "My tasks" entry in the app frame, plus a card on the home page showing open, due soon, overdue and blocked tasks.
- **Task detail:** description, linked asset, version and files with thumbnails, comments (notes targeting the task), sync state and a "View on GitHub" link.
- **Milestone view:** progress (done out of total), due date, and overdue tasks.
- **Filters and saved views**, reusing the existing filter system:
  - Add a task field set to the filter language: status, assignee, priority, label, milestone, due (overdue, this week, none), linked-to (asset, version, file), provider, sync-state and text. It uses the same clause and group shape, operators and limits as `src/model/filterSchema.ts`, in a sibling `taskFilterSchema`.
  - Saved views in `src/prefs/schema.ts` gain `scope: 'files' | 'tasks'`. Existing views default to `files`, so they carry over unchanged.

### 2.3 Review-to-task flow

When a reviewer sets a version to **needs changes** (`setReviewStatus`, `src/model/review.ts:36`), the review form offers **"Create a task for these changes"**:
- On by default, set per project in Settings.
- Pre-filled: title "Changes: <asset> v<n>", description from the review note, linked to the version and its asset, assignee from the version's last publisher (a profile) if known.
- Tasks are never created silently. The checkbox is visible, and unticking it creates nothing.
- When the version is later **approved**, open tasks linked to it get a "Mark done?" prompt. This is a suggestion, not an automatic change.
- If the project has a GitHub connection set to "new tasks go to GitHub", the created task is also offered as an issue. That's an outbound write, so the preview from §5 applies.

### 2.4 Links from tasks to assets, versions and files

- On asset, version and file pages, the task panel lists every task linking there, with sync badges.
- Commits can reference a task as **`GGT-<task id>`**. The existing `GG-<n>` means a version (`src/git/sync.ts:198`) and keeps that meaning, so no current link breaks.
- For linked GitHub issues, commit messages with `#123`, `owner/repo#123` or `fixes #123` (and the other GitHub closing keywords) link the commit to the task through its issue. The local link is read-only, and the commit is never pushed anywhere.

---

## 3. The connector framework (provider-neutral)

Code lives in `src/tasks/` (new). There's one sync engine and one provider per tool. Providers never touch Payload, and the engine never talks HTTP.

```ts
type ProviderId = 'github' | 'gitlab' | 'jira' | 'linear' | 'trello' // extended later

interface ProviderCapabilities {
  boards: boolean           // a board or project with item fields (GitHub Projects v2, Jira boards)
  customFields: boolean
  milestones: boolean
  labels: boolean
  multiAssignee: boolean
  comments: boolean
  richText: 'markdown' | 'adf' | 'plain'
}

/** An opaque, provider-owned cursor: ETags, `since` times, GraphQL end cursors. Stored as JSON. */
type SyncCursor = { v: 1; data: unknown }

interface RemoteRef { provider: ProviderId; connectionId: string; remoteId: string; number?: number; url: string }

interface RemoteItem {
  ref: RemoteRef
  kind: 'issue' | 'pull' | 'draft' | 'card'
  title: string
  bodyMarkdown: string              // UNTRUSTED (§7.4)
  state: 'open' | 'closed'
  closeReason?: 'completed' | 'not_planned' | 'duplicate'
  assignees: string[]               // remote logins or ids; no emails
  labels: string[]
  milestone?: string
  boardFields: Record<string, RemoteFieldValue>  // e.g. Projects "Status", "Priority", "Iteration"
  remoteUpdatedAt: string
  version: string                   // ETag, updatedAt or the provider's row version, for "expected" checks
}

interface ChangePage {
  items: RemoteItem[]
  comments: RemoteComment[]
  missing: RemoteRef[]      // seen before, now 404, 410, transferred or no access
  cursor: SyncCursor
  more: boolean
  notModified: boolean
  budget: { remaining?: number; resetAt?: string; retryAt?: string }
}

interface TaskProvider {
  readonly id: ProviderId
  capabilities(conn: Connection): ProviderCapabilities
  /** Fields, status options, labels, milestones and assignable users, for the field map UI. */
  describe(conn: Connection): Promise<RemoteSchema>
  /** The webhook-less change feed: everything changed since `cursor`, in pages. */
  changes(conn: Connection, cursor: SyncCursor | null): Promise<ChangePage>
  get(conn: Connection, ref: RemoteRef): Promise<RemoteItem | { missing: true; reason: MissingReason }>
  create(conn: Connection, draft: RemoteDraft): Promise<RemoteItem>
  update(conn: Connection, ref: RemoteRef, patch: RemotePatch, expectedVersion?: string): Promise<RemoteItem>
  comment(conn: Connection, ref: RemoteRef, bodyMarkdown: string): Promise<RemoteComment>
  /** Two-way field translation, driven by the connection's saved field map. */
  readonly fieldMap: FieldMapper
}
```

Errors reuse the kinds already in `src/github/types.ts:39-59`, lifted into a neutral `ProviderError`: `not_configured`, `unauthorized`, `forbidden`, `not_found`, `rate_limited` (with `retryAt`), `network`, `corrupt`, plus `conflict` and `gone`.

### 3.1 Data (File IO owns the collections and migrations)

| Collection | Purpose | REST access |
|---|---|---|
| `task-connections` | Per project: provider, display label, target (repos, and the project board id and number), field map, status map, profile↔login map, mode (`read` or `two-way`), poll interval, a "new tasks go to remote" default, and the cursor JSON | Read-only. Written by `src/tasks` only. |
| `task-links` | Task ↔ remote item: connection, `remoteId` (GraphQL node id), number, url, `remoteVersion`, `remoteUpdatedAt`, `lastSyncedAt`, **base snapshot** (the synced field values as last agreed), `syncState`, `lastError` | Read-only |
| `task-outbox` | Outbound writes waiting to go: op, payload, preview text, created by which profile, attempts, `state` (queued, sent, failed, cancelled) | Read-only |
| `task-sync-log` | **Append-only** audit of every outbound write and every inbound change applied. Never deleted, like `version-reviews` (`Review.ts:15-41`). | Read-only |
| `milestones`, `task-labels` | Local fields (§2.1) | Open, like `tasks` |

The `syncState` values are:
- `linked`: in step.
- `pending-push`: a local edit is waiting in the outbox.
- `conflict`: needs the user.
- `remote-missing`: the remote item is gone or unreachable.
- `unlinked`: the user detached it; the history is kept.
- `error`: the last attempt failed. `lastError` holds the kind, never a body or a token.

### 3.2 Change feed and scheduling (no webhooks)

- One scheduler per running app, in the server process, built on the pattern in `src/github/poller.ts`: a timer, one pass at a time, a per-target `waitingUntil`, exponential back-off, and a pause after 3 failures.
- Each connection stores its own cursor. A pass:
  1. calls `changes(cursor)` until `more` is false or the page budget runs out;
  2. applies each item through the merge rules (§4);
  3. writes `task-sync-log`;
  4. moves the cursor only after the database transaction commits.
- Missing detection: providers report items that come back 404 or 410, have moved, or have lost access. A light **reconcile pass**, once a day or on "Check links now", calls `get` for linked items not seen in 7 days.
- There's a "Sync now" button. Sync runs only while the app is open; nothing runs in the background after exit.

### 3.3 Offline behaviour

- Every local edit works offline. Edits to linked tasks go to `task-outbox` as `queued` and show "Waiting to sync".
- When connectivity returns (the next good pass), the outbox drains **oldest first, one item at a time**. Each write sends `expectedVersion`. If the remote moved meanwhile, the item becomes `conflict` instead of overwriting (§4.2).
- The outbox can be reviewed: cancel a queued write, or retry a failed one. Writes are never dropped silently. A cancelled write stays in the log as `cancelled`.

---

## 4. Two-way sync rules

### 4.1 Which fields sync

| Field | GitHub v1 | Default direction |
|---|---|---|
| title, description | issue title and body | two-way |
| status | issue open/closed **and** the Projects Status option (via the status map) | two-way |
| assignees | issue assignees (via the profile↔login map) | two-way |
| labels | issue labels (by name, created on GitHub only after confirmation) | two-way |
| milestone | issue milestone (matched by title) | two-way |
| priority, dueDate, other mapped fields | Projects single-select, date, number or text fields, if mapped | two-way if mapped, otherwise local-only |
| comments | issue comments ↔ notes on the task | inbound always; outbound only when the user posts with "Also post on GitHub" ticked |
| asset, version and file links, custom fields, local labels not mapped | — | **local-only**, never sent |

### 4.2 Who wins: a field-level three-way merge

Each link stores a **base snapshot**: the field values both sides last agreed on. On every pass, each field is compared three ways (base, local, remote):
- Only remote changed: take the remote value and log it as inbound.
- Only local changed: send it to the outbox (two-way mode) and log it.
- Both changed to the **same** value: no action.
- Both changed to **different** values: a **conflict**. The local value stays on screen, and the task shows both values with **Keep mine** / **Take GitHub's** / **Edit**. A conflict is never resolved automatically, and the remote is never overwritten without the user choosing.
- Sets (labels, assignees) merge element by element: additions and removals from both sides are combined, and only an add on one side against a remove on the other is a conflict.
- Descriptions: if both changed, it's a conflict with a side-by-side view. There's no automatic text merge in v1.
- In **read** mode (T2, per D1), the remote always wins for synced fields. Local edits to synced fields are disabled, with "Edit on GitHub" shown instead. Local-only fields stay editable.

### 4.3 Nothing is ever silently deleted

- When a remote item is deleted, transferred, made private or loses access, the link becomes `remote-missing`. The task, its history and its comments stay, and a banner offers **Unlink** or **Re-link**.
- Deleting a linked task in GameGrid asks:
  - **Unlink and delete locally** (the default): the remote is untouched.
  - **Also close on GitHub**: an outbound write with a preview.
- GameGrid **never deletes** GitHub issues or project items. It doesn't request the rights to.
- Removing an item from a Projects board is an explicit action with a preview. It's never a side effect of unlinking.
- Imported remote comments that later vanish are marked "deleted on GitHub" and kept, the same way notes keep tombstones (`Model.ts:172-173`).
- Local task deletion for linked tasks becomes a soft delete, kept for 30 days in "Recently removed". Unlinked local tasks keep today's confirmed hard delete (`TaskList.tsx:186-202`), but each delete is logged.

### 4.4 Status mapping

Local statuses stay fixed (todo, in-progress, blocked, done). Each connection holds a map:
- Projects Status option ↔ local status. The map is suggested by name ("Todo", "In Progress", "Blocked", "Done") and confirmed in setup.
- Issue `closed` → `done`. Moving to `done` locally closes the issue as **completed**.
- A remote option with no mapping shows as "GitHub: <option>" text, and the local status is left alone.

### 4.5 Every outbound write is previewed and confirmed

- Before any write, a **preview** shows the exact effect in plain words, for example: "Create issue in <repo>: title …, labels …, assignees …, add to board <name> with Status 'In Progress'". Body text is shown exactly as it will be sent.
- **The first write of each kind per connection always needs a click to confirm.** The kinds are create, update, close, comment, label-create and board-change.
- After that, the user may tick "Don't ask again for <kind> on this connection". This can be undone in Settings, and it is off by default.
- **Bulk changes always confirm**, whatever that setting says. A bulk change is anything touching more than one item, such as a board drag that changes several items or a review flow creating several tasks.
- Nothing GameGrid adds on its own goes into an outbound body: no local file paths, profile names or machine names. The preview is the full payload.

### 4.6 Audit log of outbound changes

- `task-sync-log` is append-only, and a hook blocks updates and deletes, like `Review.ts:21-33`.
- Each row records:
  - the time, connection, operation and remote ref;
  - a field-level before/after summary;
  - the result (ok, conflict or error kind);
  - the profile that confirmed it;
  - the outbox id.
- It never contains tokens or raw HTTP. Bodies are stored as a hash plus their first 200 characters.
- Settings → Integrations → **Activity** shows it, filterable by task, connection or result, with CSV export using the existing export helpers.

---

## 5. GitHub v1

### 5.1 Issues (REST)

- **Read:**
  - `GET /repos/{owner}/{repo}/issues?state=all&sort=updated&direction=asc&since=<cursor>&per_page=100` with `If-None-Match`. A 304 costs nothing against the limit.
  - Rows with `pull_request` are kept as **PR refs** (linkable, shown read-only), not as tasks.
  - Comments come from `GET /repos/{owner}/{repo}/issues/comments?since=…`, the repo-wide feed: one call per repo, not per issue.
- **Create:** `POST /repos/{o}/{r}/issues` with title, body, assignees, labels and milestone.
- **Update:** `PATCH /repos/{o}/{r}/issues/{n}` for title, body, state, `state_reason`, assignees, labels and milestone.
- **Comment:** `POST …/issues/{n}/comments`.
- **Schema:** `GET …/labels`, `…/milestones` and `…/assignees`, each with an ETag.
- Optimistic checks: before a PATCH, the engine compares the stored `remoteUpdatedAt` with a fresh conditional GET (304 = unchanged). If they differ, it re-merges first.
- Linking: **Link existing issue** (paste a URL or number, or pick from the repo list), **Create issue from task**, and **Import issues** (by label or milestone filter, with a preview showing the count).

### 5.2 Projects v2 (GraphQL)

- Setup: pick an **organisation-owned** board (through the GitHub App account). Personal boards are not planned. The `describe` step reads its fields: Status (single-select), plus iteration, date, number, text and single-select fields, each with ids and option ids. The user maps them in the field map UI.
- Read: `node(id: $project) { … on ProjectV2 { updatedAt items(first: 100, after: $c) { nodes { id updatedAt content { … on Issue { id number repository { nameWithOwner } } … on PullRequest { … } … on DraftIssue { title } } fieldValues(first: 20) { … } } pageInfo { … } } } }`.
- **Cost control:**
  - Each pass first runs a 1-point query for the project's `updatedAt`, and skips paging when it hasn't changed.
  - Paging is capped (default 10 pages, or 1,000 items, per pass). `rateLimit { cost remaining resetAt }` is read on every response.
  - Boards poll every 10 minutes (issues every 5, as today).
  - GitHub also now has REST endpoints for org project items (`/orgs/{org}/projectsV2/{n}/items`). Use them for reads if they accept ETags; GraphQL is the fallback. **To verify in T4.**
- Write:
  - `addProjectV2ItemById` adds a linked issue to the board.
  - `updateProjectV2ItemFieldValue` sets Status and mapped fields.
  - `clearProjectV2ItemFieldValue` clears a mapped field. It's only ever used on a mapped field and only after confirmation.
- Draft issues on the board: shown read-only, with **Convert to issue** as an outbound write.
- Board view in GameGrid: when a connection has a board, the Board view can use **the board's own Status columns** in its order. Local columns are the alternative.

### 5.3 Polling budget

- Two limits apply:
  - **REST:** 5,000 requests an hour for a user token. GitHub documents more for some org plans. GameGrid reads `x-ratelimit-*` on every response, as `adapter.ts:92-104, 209-212` already does.
  - **GraphQL:** a points budget of about 5,000 an hour for user tokens, plus a secondary limit of 2,000 points a minute and 100 concurrent requests across REST and GraphQL. GitHub says these can change.
- **One shared budget tracker** covers commits, issues and projects. When the REST budget drops below 20%, it stretches intervals.
- Secondary limits on content creation (GitHub documents per-minute and per-hour caps on POST, PATCH and PUT): the outbox sends at most 1 write a second and stops at the first 403 or 429 carrying `retry-after`.
- Estimate for a normal team: 3 repos and 1 board at 5- and 10-minute intervals. Mostly 304s, so under 200 REST calls and under 100 GraphQL points an hour.

### 5.4 Auth, scopes and least privilege (two account kinds, D2) (the personal-board account here is not planned)

Checked against GitHub's docs on 2026-11-24. The sources are listed at the end of this section.

What the code does today:
- Device flow with a client id from settings, and no `scope` parameter (`adapter.ts:128-131`).
- Refresh-token fields are present (`types.ts:7-13`), which means it is a **GitHub App** user token. Its permissions are set on the App, capped by what the user can access, and it reaches only repos where the App is installed.

GitHub's documented limits that shape the design:
- **Fine-grained PATs can't reach user-owned Projects.** It is in GitHub's list of current fine-grained token limitations ("Using fine-grained personal access token to access Projects owned by a user account"). GitHub says the gaps are not permanent.
- **GitHub Apps and user-owned Projects v2:** GitHub's docs don't say either way. Community reports, and GitHub's own `gh-aw` guide, say Apps can't reach them. Treat it as unsupported until a T4 spike proves otherwise.
- **OAuth App scopes for Projects:** `read:project` gives read-only access to user and organization projects, and `project` gives read and write. The Projects API docs ask for `read:project` for queries and `project` for mutations.
- **OAuth Apps have no issues-only scope.** `repo` grants full access to private repositories, code included. `public_repo` covers public repos only. So a personal-board token must **not** be used for private issues.
- **The OAuth App device flow needs no client secret** ("The `client_secret` is not needed for the device flow"). Device flow must be turned on in the app's settings. OAuth tokens don't expire unless expiring tokens are switched on (then 8 hours, with a refresh token lasting 6 months).
- **Refreshing a GitHub App user token needs the client secret, *unless the token came from the device flow*.** So GameGrid, which uses the device flow, **can refresh without holding a secret**. The refresh gap (`adapter.ts:201`) is closable in T2. A used refresh token, and the old access token, stop working at once, so the new pair must be written to the token store before any further call.
- **Board items you can't see** come back with type `REDACTED`. The docs don't say what else such an item returns.

#### Account kinds

| Account kind | How you get it | Grants (least privilege) | Used for |
|---|---|---|---|
| **GitHub App user token** (exists today) | Device flow with the owner's App client id | Repository: Metadata R, Contents R (commits, already), **Issues R** (T2) or **R/W** (T3), Pull requests R. Organization: **Projects R** or **R/W**. | Commits, issues, PR refs and **org-owned** boards. Only on repos and orgs where the App is installed. |
| **Personal-board token** (new) | Device flow with a **second, owner-registered OAuth App**, a separate client id in settings. No secret ships. | **`read:project`** (read mode) or **`project`** (two-way). **Never `repo` or `public_repo`.** | **User-owned** boards only: items, field values and field updates. |
| **Classic PAT** (fallback) | The user creates it on GitHub and pastes it in Settings | The same two scopes only. Setup refuses a token whose `X-OAuth-Scopes` header lists more than that. | For people who can't use the device flow. Not recommended: it is manual and harder to audit. |

A fine-grained PAT is **not offered** for personal boards, because GitHub documents that it can't reach them. It stays a possible fallback for org boards, using the org Projects permission.

#### How the two tokens work together on a personal board

- The personal-board token lists items and sets fields. It knows each item's content id. For **public** repo issues, it can also read the issue itself with `read:project`, subject to the redaction above.
- Issue data (title, body, labels, assignees) is fetched with the **GitHub App token**, wherever the App is installed on that repo. That includes personal accounts, because GitHub Apps can be installed on personal repos, which is a separate question from personal *Projects*.
- An item whose issue neither token can read shows as **"Item on board (no access with your connections)"** and is never invented.
- **T4 spike, to settle before T4 is contracted:** which fields come back for items in private repos when the token has only the `project` scope. If GitHub's answer is "only with `repo`", the owner decides: either accept limited items, or allow `repo` on an opt-in basis per account. That choice is shown at sign-in and is **not** the default.

#### Token store and display

- Tokens are stored per account in the same Electron-main store (§7.1).
- Each connection names its account per role: `issuesAccount` and `boardAccount`.
- Connection settings and the board header show it, for example "Board 'Art pipeline' — personal board, via <login> (personal-board access, read only)".
- Signing out of one account leaves the other alone.

#### Before T2 (gate G2), for the owner

- Install the App on which repos and orgs, and with which permissions.
- Whether user-token expiry stays on. Recommended: **on**. Device-flow refresh needs no secret, so expiring tokens cost nothing.
- ~~Whether the lead builds the main-process broker~~: decided, yes in T2 (D6).

#### Before T4 (gate G4), for the owner

- Register the OAuth App for personal boards.
- Whether personal boards may ever use `repo`. Recommended: **no**.

Sources:
- [OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)
- [OAuth device flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
- [Projects API](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects)
- [Fine-grained PAT limits](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
- [Refreshing App user tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens)
- [App vs OAuth App](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/deciding-when-to-build-a-github-app)

### 5.5 How issue, PR and task references work (D5)

**Today:** `explicitRefs` matches only `GG-<n>` (`src/git/scan.ts:22-24`), and `linkCommitsToVersions` reads `GG-<n>` as **version id n** (`src/git/sync.ts:198, 255-257`). Contract step 8 §1 calls it an "explicit link".

**Proposal: one prefix per kind, and existing meanings never change.**

| Reference | Meaning |
|---|---|
| `GG-<n>` in a commit | A **version** (unchanged, forever). Old commits keep their links. |
| `GGT-<n>` in a commit | A GameGrid **task** id (new) |
| `#123`, `owner/repo#123`, GitHub issue/PR URLs | The issue or PR in a **connected** repo. If it's linked to a task, the commit shows on that task. |
| `fixes`/`closes`/`resolves #123` | Shown as "will close #123" on the task. **GameGrid doesn't change status itself**: GitHub closes the issue, and the next poll brings `done` in. |
| PR bodies and titles | Not polled in v1. PR refs come only from the issues feed and board items. |

How it's built:
- `explicitRefs` becomes `/\b(GGT?)-(\d{1,9})\b/g` and stores normalised strings (`GG-12`, `GGT-7`). `\bGG-` can't match inside `GGT-`, so version links can't pick up task refs, and the reverse is true too.
- Version linking keeps reading only `GG-` entries, and task linking reads only `GGT-`.
- Stored commits already have `explicitRefs` without `GGT-`. A one-off recompute from the stored message, a cheap File IO migration in T2, fills them in. Until it runs, task linking falls back to parsing the message, as sync.ts already does for versions.
- Tasks show their ref with a **Copy ref** button (`GGT-42`), so nobody types `GG-42` by mistake.
- Remote numbers (`#123`) only ever resolve inside repos the project has connected, so a stray `#5` in an unrelated repo links nothing.

### 5.6 Libraries

- **No new dependency is needed for the API.** The existing adapter is `fetch` + `zod` (`adapter.ts:1-6`), and the GraphQL calls are plain POSTs with zod-checked responses.
- `@octokit/rest` and `@octokit/graphql` are MIT and acceptable if Connections prefers them. They are not required.
- Markdown rendering (§7.4): `mdast-util-from-markdown` + `micromark-extension-gfm` + `mdast-util-gfm` (unified collective, MIT). Check each licence at install time. **Not DOMPurify** (MPL-2.0 / Apache-2.0, not MIT), and nothing that renders HTML.

---

## 6. Second providers (later; the interface must already fit them)

| Provider | Board | Change feed (no webhooks) | Notes |
|---|---|---|---|
| GitLab | Issue boards (by labels) | `updated_after` on issues; ETags | Self-hosted URL per connection |
| Linear | Workflow states | GraphQL `updatedAt` filter | API key or OAuth; MIT SDK exists, optional |
| Jira Cloud | Board/sprint | JQL `updated >= …` | Rich text is ADF, so `richText: 'adf'` converts to and from the same safe doc |
| Trello | Lists | `actions?since=` | Cards only |

Rule: a provider must map to the four local statuses plus a field map. Anything else stays remote-only and is shown as text.

---

## 7. Security

### 7.1 Tokens stay in Electron main

- Today, main keeps tokens encrypted with `safeStorage` in `userData/github-token.bin` (`electron/main.ts:29-54`), and the server asks for them over `process.parentPort` (`src/desktop/ipcTokenStore.ts`). New providers and connections use **the same `TokenStore`, keyed by account** (D2), and **nothing writes tokens to SQLite**.
- **Account-labelled store:**
  - Main keeps one encrypted file holding a map: `accountId → { kind: 'github-app' | 'github-projects-oauth' | 'github-classic-pat', login, label, scopes or permissions, tokens }`.
  - The IPC ops become `tokens.get|set|clear` with an `accountId`, plus `accounts.list`, which returns labels and kinds only, **never tokens**.
  - Today's `github-token.bin` is read once as account `github-app:default`, so existing sign-ins keep working.
  - The server and UI see account ids, labels, logins and kinds. They never see token values.
- **Refresh (T2):** for device-flow App tokens, refresh with `client_id` + `refresh_token` and no secret (§5.4). The new pair is written to main **before** any further call, because the old pair dies on use. Only one refresh runs per account at a time, behind a lock, so a race can't leave the account signed out.
- **Main-process broker: DECIDED, yes, in T2 (D6, 2026-11-24).** Today the server process holds the token in memory for each request. Nothing stores it, but it is there. In the broker option, main makes the HTTPS call to the allowlisted GitHub hosts, and the server sends only method, path and body. The token would never leave main.
  - Cost: about M for the lead in `electron/`, plus moving the adapter's `send` behind IPC.
  - Benefit: a compromised renderer or server bundle can't read tokens.
  - Built in T2, so the personal-board token kind (T4) lands on the broker from the start. The server gets no `tokens.get`. Main exposes only `github.request(accountId, method, path, body, etag)` to the allowlisted hosts, plus refresh, and returns status, headers and JSON. The adapter keeps its zod checks and rate-limit handling on the server side.
- Classic PATs entered by the user go **straight to main** over the preload bridge and never through a Payload field or REST route.

### 7.2 Outbound network rules

- Requests go only to `https://api.github.com` and `https://github.com`, or a configured GitHub Enterprise host per connection, entered by the user.
- `redirect: 'error'` as now (`adapter.ts:64-70`). Only `Link` pagination URLs on the same host are followed (`adapter.ts:114-119`).
- Every response is zod-checked. Anything unexpected is `corrupt`, not a crash.

### 7.3 Logs and server boundary

- `redactLine` already removes `Bearer`, `gh*_` and `github_pat_` tokens, and `token=` values (`src/runtime/logs.ts:69-77`). Provider code logs **error kinds only**, never bodies.
- New routes and server actions call `assertSameOrigin` (`src/runtime/http.ts:11`). All `/api` writes stay behind the same-origin and loopback guard in `src/proxy.ts:3-41`.
- The sync collections are REST read-only (like `git-repos`, `Git.ts:11`) and are written only by `src/tasks`.

### 7.4 Untrusted GitHub text

Issue titles, bodies, comments, labels and logins are **untrusted input**:
- **Titles, labels and logins** render as plain React text only. They're capped (title 256, label 50, login 39) and stripped of control and bidi-override characters.
- **Bodies and comments:**
  1. Parse the Markdown to mdast with HTML **disabled**. Raw HTML shows as literal text.
  2. Map the result into the **same allowlist document** notes use (`src/model/noteBody.ts`: paragraphs, headings 1–3, lists, quotes, code, bold, italic, strike, code, links).
  3. Validate it with `noteBody`.
  4. Render it with the existing read-only note renderer.
- Nothing becomes `dangerouslySetInnerHTML`.
- **Images are never auto-loaded.** `![alt](url)` becomes a "🖼 alt (image on GitHub)" link. Tables and task lists become plain text or code blocks in v1.
- **Links:** http, https and mailto only (the noteBody rule). They open in the system browser through main's existing open path, after showing the URL. They're never navigated in-app.
- Size caps: bodies are cut at 64 KB before parsing, and any GitHub-sized content stays inside the noteBody limits.
- Outbound: local rich text is converted to Markdown by a small serializer over the same allowlist, so nothing GameGrid sends can carry HTML either.
- Agents (if approved, T5) get the **sanitized plain text** of remote bodies, labelled as untrusted content.

### 7.5 Privacy

- No emails are fetched or stored. Logins and display names only, the same rule as commits (`Git.ts:5`, `types.ts:61`).
- The profile↔login map stays local.
- Connection setup shows exactly which org, repos and board are reached.

---

## 8. Questions for the owner (with recommended defaults)

Answered on 2026-11-24 (see Decisions at the top): Q2 issue writes (D1), Q3 local-only tasks (D4), Q5 agents read-only (D4), Q6 review-to-task offered and ticked (D4), and boards (D2, since narrowed to organisation-owned only).

Still open, by the gate that needs them. **T1 needs none of them.**

| # | Gate | Question | Recommended default |
|---|---|---|---|
| Q1 | G2 (before T2) | Which GitHub orgs and repos for each GameGrid project? | Connect only the repos each project uses |
| Q4a | G2 | May the org (and any personal accounts) install the GameGrid GitHub App with the §5.4 permissions: Issues R in T2, R/W in T3; PR R; Org Projects R or R/W? | Yes, on the chosen repos only |
| Q4b | G2 | Should GitHub App user tokens expire? | **Yes, keep expiry on.** Device-flow refresh needs no client secret (§5.4), so GameGrid refreshes them itself. |
| Q4c | G2 (lead) | Build the main-process broker (§7.1)? | **Decided: yes, in T2 (D6)** |
| Q7 | **Dropped (no personal boards).** G4 (before T4) | Register a second, OAuth App for personal boards (`read:project` or `project` only)? | Yes; turn on its device flow |
| Q8 | **Dropped (no personal boards).** G4 | If items in private repos on personal boards need `repo` to be readable (the T4 spike), may personal-board accounts opt in to `repo`? | **No.** Show such items as "no access" and keep issue data on the App token. |

---

## 9. Phases, sizes and owning sessions

Sizes: S ≈ 1–2 days, M ≈ 3–5, L ≈ 1–2 weeks, XL > 2 weeks. Each phase ends at a lead gate.

Order and decision gates (D3):
- **T1** needs no GitHub decision. It can be contracted as soon as the current follow-ups merge.
- **G2** (Q1, Q4a–c) is put to the owner while T1 runs, and is answered before T2 is contracted.
- **G4** (Q7, Q8) comes before T4.
- T3 and T4 can run in either order after T2. T4 depends on T2's account-labelled token store, not on T3.

| Phase | What | Size | Owners |
|---|---|---|---|
| **T0** | This plan and the doc; the lead turns them into `docs/contracts/tasks-t1.md` and onward | S | Task Tracking (plan), Lead (contract) |
| **T1 Local producer tasks** | Fields (§2.1), `milestones`, `task-labels`, assignees→profiles (migrating `owner` text), notes on tasks, list paging and grouping, board, my tasks, home card, task filters and saved-view scope, review-to-task, task change log | **L** | File IO (collections, migrations, `owner` migration); Task Tracking (`src/tasks` model rules, filter schema, review hook); UX/UI (list, board, detail, my tasks, review form); Bug Fixing (int + e2e) |
| **T2 Framework + GitHub read & link** | `TaskProvider`, the sync engine, `task-connections` and `task-links`, the scheduler and shared budget, issues read, link and import, PR refs, `GGT-` and `#123` refs, safe Markdown, device-flow token refresh (no secret), the account-labelled token store, the `GGT-` recompute migration, the App permissions guide | **L** | Task Tracking (engine, provider); Connections/Online (adapter transport, refresh, shared budget, `git/scan` refs); File IO (collections); UX/UI (connect, link and import UI, badges); Bug Fixing (mock GitHub API suite, no network); Lead (Electron token store keyed by account; the main-process broker, D6) |
| **T3 GitHub writes** | Outbox, preview + first-time confirm, create, update, close and comment, three-way merge and the conflict UI, `task-sync-log` and the Activity view, soft delete for linked tasks | **L** | Task Tracking; UX/UI (preview, conflict, activity); File IO; Bug Fixing (merge rules table tests, offline/outbox e2e) |
| **T4 Projects v2, organisation-owned** (the personal parts of this row are not planned) | A spike first (personal-board item visibility, §5.4). Then board pick (org via the App, personal via the OAuth device-flow account), field and status map, cost-aware GraphQL polling (check the REST items endpoint), add-to-board and field updates, the GameGrid board using remote columns, the "via account" display, drafts read-only | **L** (+S spike) | Task Tracking; Connections (GraphQL transport, second device flow, cost tracking); Lead (second account kind in main); UX/UI (field map, board, account picker); Bug Fixing |
| **T5 Agents (D4: read-only)** | Read-only `tasks.list` and `tasks.get` with sanitized remote text | S | Agent Integration; Task Tracking (data shape) |
| **T6 Second provider** | GitLab or Linear, chosen by the owner, to prove the interface | M | Task Tracking; Connections |

Cross-cutting:
- **Optimizer** reviews scheduler cost and large-list paging in T1 and T2.
- **Building/Mastering** checks that any new MIT dependency (the mdast/micromark set) packages cleanly in T2.

Gate checks each phase:
- `typecheck`, `lint`, `test`, `check:fs-boundary` and `check:no-code-parsing`.
- A search over `src/` and `tests/` finds no token, client secret or real repo or org names.
- The mock-API tests cover 304, rate limits, 401 and refresh, missing remote, conflict and the offline outbox.

## 10. Out of scope (v1 of this work)

- Webhooks, and any GameGrid server or relay.
- Gantt and schedules, time logs (`shotgrid-gaps.md:49-50`), and smart-commit status changes (step-8 §2).
- Deleting remote items.
- Syncing PR reviews.
- Several GitHub accounts per copy. One account per provider, as today (`types.ts:15`).
