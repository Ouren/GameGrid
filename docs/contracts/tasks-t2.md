# Contract: task tracking T2, the connector framework and GitHub read and link

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/task-sync.md](../architecture/task-sync.md) (read mode only; two-way sync is not in 1.0). Where they differ, the code and the architecture page win.

**Accepted by the lead with changes (2026-11-26); the lead owns this file.** Drafted by Task Tracking. Branch: `v1/tasks-t2`, worktree `../gamegrid-t2`, cut from `main` 5c0d7ce. It lands in the merge steps of §9. Nothing is pushed.

Plan: `.claude/plans/task-tracking-plan.md` §3 (framework), §4.1–4.4 (sync rules in **read** mode), §5.1 (Issues), §5.3 (budget), §5.5 (refs), §7 (security) and §9 (T2 row).

**Owner decisions that apply:**
- **D1:** T2 reads and links only. Writes wait for T3.
- **D4:** local-only tasks stay.
- **D5:** `GG-<n>` keeps meaning a version.
- **D6:** the main-process broker; the server never sees a token.
- **D7:** the App has Issues: read and Pull requests: read, on the repos the owner picks. Tokens expire and are refreshed. Repos are picked per project, and none is connected by default.

Standing rules:
- **Carried over from T1:** same-origin on writes, `src/proxy.ts` stays, storage only through `src/storage`, and no code-file parsing.
- **Tests never reach the network.** They use a fake broker over a mock GitHub API.
- **No tokens, account names or real repo URLs** in fixtures, logs or commits. `check:secrets` runs first.
- **MIT only.** New dependencies are listed in §6, and the lead installs them.
- **Before reporting:** run `typecheck`, `lint`, `test`, `check:fs-boundary`, `check:no-code-parsing` and `check:secrets`.

## Who writes what

| Session | Files (only these) |
|---|---|
| Task Tracking | `src/tasks/**`: new `providers/`, `sync/`, `markdown.ts`, `refs.ts`, and route handlers in `http.ts` or new `http*.ts`. The route files under `src/app/(frontend)/runtime/tasks/**` and `src/app/(frontend)/runtime/task-connections/**`. `docs/integrations/**`, including the App setup guide. `tests/int/tasks-*.int.spec.ts`, and the fake broker under `tests/helpers/`. |
| Github Czar (T2 auth) | The broker in `electron/**` and its server client (`src/github/broker.ts` or similar): the client id setting, device-flow refresh, the account-keyed token store, `accounts()` and `request()` (§2), and the test-mode mock API host. |
| Connections/Online | `src/github/budget.ts` (the shared polling budget, §4.3), the commit poller using it, and the `GGT-` pattern in `src/git/scan.ts` (§5). |
| File IO | The collections in §1, their migrations (including the `GGT-` recompute), and registration requests to the lead. |
| UX/UI | After `v1/ux-beautify` merges: the connect, link and import UI, badges, the "Edit on GitHub" locks and the remote-text rendering, all in **new** files. Edits to shared files stay small and are listed in the report. |
| Bug Fixing | The mock GitHub API suite (fixtures from GitHub's documented shapes, written fresh), the Markdown fuzz (§6), `tests/e2e/tasks-t2.e2e.spec.ts`, and the gate. |
| Lead | `package.json` (the §6 dependencies), `src/payload.config.ts` registration, migration review, and this file. |

## 1. Data (File IO)

Every collection here is REST **read-only** and written only by `src/tasks` through the local API, like `git-repos`.

### `task-connections`

One row per project and provider.

| Field | Type | Notes |
|---|---|---|
| `project` | required | |
| `provider` | `'github'` | |
| `accountId` | text | From the broker's `accounts()`. Never a token. |
| `accountUserId` | number | The GitHub user id when connected (§2). |
| `repos` | json | `[{ fullName: 'owner/name', repoId: number }]`. At most 20. Picked by the user; none by default (D7). |
| `mode` | `'read'` | The only value in T2. |
| `pollSec` | number | Default 300, minimum 60. |
| `loginMap` | json | `[{ login, profile }]`, set by the user. Logins only, never emails. |
| `cursor` | json | Per repo `{ etag, since, commentsEtag? }`, owned by the provider. |
| `state` | | `idle`, `polling`, `paused`, `needs-signin` or `error` |
| `lastPolledAt` | | |
| `lastError` | text | An error kind only. |

### `remote-items`

The local mirror of every issue and PR polled from a connected repo. It feeds the link and import pickers and resolves `#123` without network calls. It is **local only and never written anywhere else**: a cache, not the user's data. Disconnecting a project, or removing a repo from it, deletes that repo's rows (lead decision 1). Tasks and links still follow §4.4.

| Field | Notes |
|---|---|
| `connection` | |
| `remoteId` | The GraphQL node id. Unique per connection. |
| `repo`, `number` | |
| `kind` | `issue` or `pull` |
| `state` | `open` or `closed` |
| `stateReason`, `title` | `title` is capped at 256 characters. |
| `bodyMarkdown` | **Untrusted**, kept raw and capped at 64 KB. Rendered only through §6. |
| `bodyDoc` | `bodyMarkdown` as a safe document (§6), made **once**, when the row is written with a new body. Views, links, imports and retries read it and never parse again. |
| `labels` | json, names only |
| `assignees` | json, logins only |
| `milestone` | The title. |
| `url`, `remoteUpdatedAt` | |
| `missing` | boolean |
| `lastSeenAt` | |

Indexes: `(connection, repo, number)` unique, and `(connection, remoteUpdatedAt)`.

### `task-links`

At most one link per task in T2.

| Field | Notes |
|---|---|
| `task` | A relationship. Unique. |
| `connection`, `remoteItem` | |
| `base` | json: the synced field values as last applied (§4.1) |
| `syncState` | `linked`, `remote-missing` or `error` |
| `linkedAt`, `lastSyncedAt` | |
| `lastError` | |
| `errorKind` | For `error`: `apply` (the task refused the remote values) or `fetch` (reading the item failed, as in a reconcile) |
| `lastErrorAt`, `errorCount` | When the last apply failed, and how many times in a row |

A link whose **apply** failed is tried again from the mirror at the end of each pass: oldest failure first, at most 50 a pass, and only once its back-off has passed (5 minutes, doubling with each failure in a row, at most 6 hours). A **fetch** error is never retried from the mirror: the next sync page or reconcile that reads the item fixes it. If even recording an apply error fails, the repo fails as `internal` and its cursor does not move, so the update is fetched again.

Deleting a task deletes its link row. That deletion is recorded in task-events, and the remote is never touched.

### Other changes

- **`task-events` gains `source`:** `'local'` (the default) or `'github'`. Inbound changes are logged as `source: 'github'`, with no profile.
- **Migration: the `GGT-` recompute.** Recompute `git-commits.explicitRefs` from the stored messages, so that older commits get their `GGT-<ref>` refs (§5). Re-runnable, with `down()` restoring `GG-` refs only.

## 2. The broker interface (Github Czar's, `src/github/broker.ts`; Task Tracking builds against a fake with this exact shape)

Agreed with the Czar on 2026-11-26.

```ts
interface GitHubAccount { accountId: string; kind: 'github-app'; login: string /* '' until GET /user succeeded */; label: string; userId?: number; state: 'signed-in' | 'needs-signin'; expiresAt?: string } // never a token
interface BrokerRequest { accountId: string; method: 'GET'; path: string; etag?: string }
interface BrokerResponse {
  status: number
  headers: Record<string, string> // lower-case: etag, link, x-ratelimit-limit/-remaining/-reset/-resource, retry-after
  json: unknown | null            // null for 204, 3xx, 304 and any non-2xx
  movedTo?: string                // for a 3xx: the API path it points to; never followed
  limited?: 'primary' | 'secondary' // on 403/429
}
interface GitHubBroker {
  accounts(): Promise<GitHubAccount[]>
  request(r: BrokerRequest): Promise<BrokerResponse>
  isConfigured(): Promise<boolean>; startSignIn(accountId: string): Promise<unknown>; pollSignIn(accountId: string): Promise<unknown>; signOut(accountId: string): Promise<void>
}
```

How it behaves:
- **GET only in T2.** Main allows only these routes:
  - `/user`, `/user/installations` and `/user/installations/{n}/repositories`;
  - `/repos/{o}/{r}` and, under it, `/commits`, `/issues`, `/issues/{n}`, `/issues/{n}/comments`, `/issues/comments`, `/pulls`, `/labels`, `/milestones` and `/assignees`.
  Anything else throws `refused`.
- **Thrown as `GitHubError`:** `unauthorized` (needs sign-in, after main's refresh and retry; also for a needs-signin account), `not_configured`, `network`, `corrupt`, `refused`, `too_large` and `store_unavailable`. All other statuses come back for the provider to map.
- **Paging:** take the `Link rel="next"` URL, check that it starts with `https://api.github.com/`, and strip that origin. Main checks the host again.
- **Redirects** come back as 3xx, with `location`/`movedTo` only when on api.github.com, and are never followed.
  - **301/307 on a repo path (renamed repo):** the provider updates the connection's `fullName` and records it.
  - **A moved or transferred issue counts as missing (§4.4).** It is not re-pointed.
- **Rate limits:** `limited: 'secondary'` with no `retry-after` waits at least 60 s.
- **`userId`** is recorded on the connection. If it changes, the connection pauses ("a different GitHub account") instead of marking items missing.
- **Test mode (lead decision, 2026-11-26):**
  - Int tests use the Czar's in-process broker over a mock fetch, or Task Tracking's fake with the same shape.
  - E2E runs against the **packaged** app, through `tests/helpers/e2eApp.ts`.
  - The packaged build honours a mock API base only when **all** of these hold:
    - `GG_E2E=1` is set;
    - the base is exactly `http://127.0.0.1:<port>` or `http://[::1]:<port>`, with no userinfo, checked with a URL parse, not a string prefix;
    - the user-data folder is under the OS temp folder and was passed in by the test launcher.
  - Otherwise main refuses and logs one line.
  - The Czar builds the switch, with a unit test that refuses each condition when it fails on its own (a non-loopback host, userinfo, no `GG_E2E`, a non-temp user-data folder).

## 3. The provider framework (Task Tracking, `src/tasks/providers/`)

`TaskProvider` is as in plan §3, cut to read mode for T2:
- `capabilities()`
- `describe(conn)`: repos, labels, milestones, assignable logins
- `changes(conn, cursor)`: the change feed
- `get(conn, ref)`
- `listRepos(account)`

There's no `create`, `update` or `comment` until T3. Errors use `ProviderError`, with the kinds from `src/github/types.ts` plus `gone`.

**GitHub provider, over the broker:**
- **Change feed:** `GET /repos/{o}/{r}/issues?state=all&sort=updated&direction=asc&since=<cursor>&per_page=100` with `If-None-Match`. A 304 costs nothing.
- Items with `pull_request` become `kind: 'pull'`.
- Every response is checked with zod. Anything off is `corrupt`, never a crash.
- **Caps:** at most 10 pages per repo per pass; `more` carries over to the next pass.
- **Missing items:** a linked item that comes back 404 or 410, or has been transferred, is reported as missing (§4.4).
- **Repo picker:** `GET /user/installations`, then `/user/installations/{id}/repositories`.

## 4. Sync rules, read mode (Task Tracking, `src/tasks/sync/`)

### 4.1 Synced fields

Remote wins, and the engine writes with `context.ggSync = true`.

| Local field | From GitHub | Rule |
|---|---|---|
| title | issue title | Remote wins. |
| description | the body, converted through §6 | Remote wins. |
| status | open / closed | Closed → `done`. Open while local is `done` → `todo`. Open while local is todo, in-progress or blocked: local keeps its status, because GitHub has no such distinction. |
| assignees | logins, through `loginMap` | Remote wins for mapped logins. Unmapped logins show as text on the link, not as assignees. |

- **Not synced in T2, shown read-only from `remote-items`:** labels, milestone and comments. Local labels and milestones stay local. Comments come in T3, so there are no comment reads in T2.
- **Local only:** priority, due date, local labels and milestone, asset, version and file links, and custom fields.

### 4.2 Locks

The "Edit on GitHub" rule is enforced in `validateTask`:
- On a linked task in read mode, a change to a synced field without `ggSync` is refused with the message "This field comes from GitHub: edit it there."
- **One exception, status:** while the issue is open, local moves between todo, in-progress and blocked are allowed. Moving to `done`, or out of `done` while the issue is closed, is refused.
- Board moves (`/move`) get the same 400.

### 4.3 Polling

- One scheduler per running app, following the pattern of `src/github/poller.ts`:
  - one pass at a time;
  - each connection polls on its own `pollSec`;
  - a per-connection `waitingUntil`, exponential back-off, and a pause after 3 failures.
- **The shared budget,** in Connections' `src/github/budget.ts`, is read from the `x-ratelimit-*` headers across commits and issues. Below 20% left, intervals stretch ×4. At 0, everything waits for the reset.
- **Sync now:** one route (§7).
- **Daily reconcile:** linked items not seen in 7 days get one `GET` each.
- **Sync now also reconciles** every linked item of that connection (one `GET` each, the longest unseen first, at most 50), so a deleted issue shows as missing at once. At most once per 10 minutes per connection; the 10 minutes start only with a reconcile that asked GitHub something. Skipped while the shared budget is waiting. Its calls count against the shared budget like every other.
- Sync runs only while the app is open.

### 4.4 Nothing is silently deleted

- **The remote item is gone or unreachable:** the link becomes `remote-missing`, and the task, its history and its notes stay. The user can **Unlink**, which makes the task fully local and editable, or **Re-link** it to another item.
- **Disconnecting a project, or removing a repo from it:** links become unlinked, and tasks become local with their last values. The repo's `remote-items` mirror rows are deleted (§1). They're a cache. No task, history or note is deleted, and nothing remote is touched.
- **Deleting a linked task locally:** this removes only the local task and its link. The issue is never touched.

### 4.5 Linking and importing

- **Link:** pick an item from the repo (searching `remote-items`), or paste `#123`, `owner/repo#123` or an issue URL from a connected repo.
  - **Preview first (lead decision 2):** `POST /runtime/tasks/:id/link` with `dryRun: true` returns `{ changes: [{ field, from, to }] }` for the synced fields that would change. When the title or description differ, the UI asks before linking (`dryRun: false`). Without `dryRun: false`, nothing is written.
  - **On link:** the synced fields take the remote values. Every replaced value is written to task-events with `source: 'github'` and its **old value kept** (`from` holds it; for the description, `from` is the old document itself when its JSON is 64 KB or less, and otherwise `{ truncated: true, doc }`, where `doc` keeps the leading blocks that fit, or the first block's text cut until it fits; so the history can always show what was replaced). This is the one place where task-events keeps description content.
- **Import:**
  - Filter by repo, state, labels and milestone, then **dry-run**, which returns the count and the first 20 titles. Confirm to create tasks.
  - At most 500 per import.
  - Items that are already linked are skipped and counted.
  - Created tasks have no milestone or labels; priority is `none`.
- **Unlink:** the task keeps its current values and becomes local.

## 5. Refs (Task Tracking `refs.ts`; Connections `scan.ts`)

- **`GGT-<ref>`** in a commit message links the commit to the task with that `ref` (never the row id). `explicitRefs` becomes `/\b(GGT?)-(\d{1,9})\b/g`. `GG-` stays a version, and the two patterns can't match each other.
- **`#123`, `owner/repo#123` and GitHub issue and PR URLs,** in commits of a **connected** repo, link to the task linked to that item. They never resolve outside connected repos.
- **Closing keywords** in commit messages and in polled PR bodies (`fixes`, `closes`, `resolves` and their forms, `#n`) show "will close #n" on the task. **GameGrid never changes status itself:** the next poll brings the closed state in.
- **What counts as a mention:** in text from the issue's own repo, a bare `#n`; anywhere, `owner/repo#n` or the issue's or pull's full URL. A bare `#n` or `owner/repo#n` counts only where no name character comes right before it, so `superowner/repo#n` and `other/repo#n` never count as `owner/repo#n` or a bare `#n`.
- **PR refs:** PRs in `remote-items` whose bodies mention a linked issue are listed on the task, read-only.
- `commitsForTask(taskId)` and `pullsForTask(taskId)` are computed from stored data, like `linkCommitsToVersions`.

## 6. Safe Markdown (Task Tracking `markdown.ts`)

New dependencies (MIT, checked 2026-11-26): `mdast-util-from-markdown` 2.1, `mdast-util-gfm` 3.1 and `micromark-extension-gfm` 3.0.

`markdownToDoc(md)`:
1. Cut the input at 64 KB (on a whole character).
2. **Pre-check** (`markdownGuard.ts`, linear). The parser is synchronous and grows much faster than linearly on some shapes, so text past any of these limits skips it and gets the plain-paragraph fallback straight away: 20 KB or 1,500 lines (lines end at 
, 
 or a lone 
, as the parser's do; text that looks fenced counts at a quarter, never not at all); 6 containers opened on one line, or a marker indented more than 24 columns; 600 container lines, or 120 opening two or more; 500 emphasis delimiters (`* _ ~`) in a paragraph or 2,500 in all; 250 brackets (`[ ]`) in a paragraph or 1,200 in all; 1,500 `<` or backticks; 2,400 `|`. The check is a fast path, not the bound: see the time limit below.
3. Parse with HTML **off**. Raw HTML becomes literal text.
4. Map the result onto the **note allowlist** (`src/model/noteBody.ts`): paragraphs, headings 1–3, lists, quotes, code, bold, italic, strike, inline code and links.
5. Validate with `validateNoteBody`. If the document exceeds a limit, fall back to plain paragraphs. Any failure in the parse or the mapping (a stack overflow included) also falls back. The output is never refused, never raw, and the function never throws. The mapping itself is depth-limited and never recursive without a bound.

**The time limit** (the real bound). The parse never runs on the server's event loop. It runs in a worker thread (`src/jobs/workers/markdown.worker.ts`, bundled into the packaged app like the FBX worker and found through `GG_WORKER_DIR`), one parse at a time. A parse that takes more than 250 ms terminates the worker and gets the plain fallback; a new worker starts at once for the next one. With no worker (development), bodies get the plain fallback. A body whose parse ran out of time is remembered by its checksum and gets the plain fallback straight away until it changes, so a hostile issue costs the worker its time once. Parses for someone waiting (Link) go ahead of the background sync's. A worker that does not start within 10 s is stopped and replaced on the next parse. Between items, the sync yields to other requests. Tested: every known hostile shape finishes in under 300 ms through `bodyToDocSafe` (`tasks-markdown-parse.int.spec.ts`), and the packaged smoke test loads the worker.

This runs once per new body, before the mirror row is written (`remote-items.bodyDoc`), outside any database transaction. Views, links, imports and retries read the stored document and never parse; a row without one shows the plain text until the next sync.

Mapping rules:
- **Images** become a link reading "🖼 alt (image on GitHub)", and nothing loads.
- **Tables** become code blocks.
- **Task lists** become "☐" / "☑" text.
- **Links:** http, https and mailto only. Anything else becomes plain text. `http` and `https` links open **only in the system browser**, through main, and never inside the app window.
- **Titles, labels and logins** are plain text, capped (256 / 50 / 39), with control and bidi characters stripped.
- Nothing renders as HTML anywhere.
- Remote text is never logged.

## 7. Routes (Task Tracking; same origin on writes; under `/runtime`)

| Route | Purpose |
|---|---|
| `GET /runtime/task-connections?project=` | |
| `POST /runtime/task-connections` | `{ project, accountId, repos }` |
| `PATCH /runtime/task-connections/:id` | repos, pollSec, loginMap |
| `DELETE /runtime/task-connections/:id` | Disconnects (§4.4). |
| `GET /runtime/task-connections/repos?account=` | The repo picker. It calls GitHub, so only the app's own pages may ask: `Sec-Fetch-Site: same-origin` or a same-origin `Origin`, else 403. An unknown account is 404. |
| `POST /runtime/task-connections/:id/sync` | Sync now. |
| `GET /runtime/task-connections/:id/items?q=&state=&kind=&label=&cursor=` | Searches `remote-items`. |
| `POST /runtime/task-connections/:id/import` | `{ filter, dryRun }` |
| `POST /runtime/tasks/:id/link` | `{ connection, ref, dryRun }`, where ref is `#n`, `owner/repo#n` or a URL; `dryRun: true` returns the preview (§4.5) |
| `POST /runtime/tasks/:id/unlink` | |
| `GET /runtime/tasks/:id/github` | The link, the remote item (with the body as a safe doc), PR refs, commits and the "will close" notes. |

Errors are `{ error }`, with status:
- 400: a bad request; 403: not same-origin; 404: no such thing, or GitHub has no such repo or issue (or it moved);
- 409: a conflict (already linked, already connected, also when two requests race on the same unique index), or sign in to GitHub again;
- 429: GitHub asked us to wait; 502: GitHub could not be reached or answered oddly; 503: GitHub is not set up in this copy of GameGrid.

## 8. The App setup guide (Task Tracking, `docs/integrations/github-app-setup.md`)

- **Permissions:** Repository Metadata: read, Contents: read, Issues: read, Pull requests: read. No write permissions in T2.
- Device flow on, user-token expiry **on**, installed on the chosen repos only.
- How to connect a project, and what GameGrid never does: delete issues, write in T2, or touch repos that aren't connected.
- `docs/integrations/github-tasks.md` moves the read-and-link parts from **planned** to **available**, after the merge.

## 9. Merge steps

| Step | What | Depends on |
|---|---|---|
| **S1** | §1 collections and migrations; the provider interface and GitHub provider over the **fake** broker; the sync engine (read mode, locks, missing); refs; the `GGT-` recompute; tests | File IO's migration |
| **S2** | Safe Markdown (§6), the routes (§7) and the setup guide (§8); tests and the Markdown fuzz | Lead installs the §6 dependencies |
| **S3** | UI in new files: connect and repo picker, link and import, badges, locks, remote text | `v1/ux-beautify` merged |
| **S4** | The real broker wired in place of the fake; e2e against the test-mode mock API host; the guide marked available | The Czar's broker |

## Gate

- **Unit and int tests, with the fake broker over the mock API:**
  - ETag 304, `since` cursors and pages;
  - a 403/429 rate limit with `retry-after`, and budget stretching;
  - 401 → needs-signin;
  - corrupt JSON → error, never a crash;
  - PRs kept apart from issues.
- **Sync, with a table test per row of §4.1:**
  - status nuance while open;
  - the locks and the board's 400;
  - remote-missing and unlink;
  - disconnecting deletes no task, history or note (mirror rows only);
  - link preview: `dryRun` writes nothing, and its `changes` equal what the real link writes; the old title and description are kept in task-events.
- **Refs:** `GGT-` vs `GG-`, `#n` only in connected repos, URLs, closing keywords, and the recompute migration up and down.
- **Markdown:** a fuzz of at least 500 cases (script and HTML, javascript: links, images, deep nesting, huge tables, bidi), where the output always passes `validateNoteBody` and never contains HTML.
- **Import:** dry-run count equals the real count, the 500 cap, linked items skipped.
- **E2E (S4), against the unpackaged app with the loopback mock API base (§2; the packaged build is an open question):**
  - connect a project to a mock repo;
  - import 3 issues;
  - a remote close shows done after Sync now;
  - a locked title shows "Edit on GitHub";
  - unlink makes the task editable;
  - a `GGT-` commit shows on the task;
  - a deleted remote issue shows "missing on GitHub".
  - *As built (S4):* every item above runs in the packaged app, against the loopback mock (tests/e2e/tasks-github.e2e.spec.ts). A deletion shows through Sync now's reconcile (§4.3).
- **Performance (Optimizer):** a 20k-item `remote-items` search and a 500-item import, against the T1 bars: a first page in 300 ms or less, and no blocking call over 250 ms.
- **The full gate:** `npm run ci:local`.
