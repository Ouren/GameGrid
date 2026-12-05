# Adding an issue tracker

GameGrid's tasks sync with GitHub Issues today. This page says what another tracker (GitLab, Jira, Linear…) must provide, and the rules every tracker follows. It describes the seams that exist; it is not a plan to add one.

## Descriptors, registry and the two server interfaces

Client-safe tracker metadata lives in `src/tasks/providers/tracker.ts`, live registration in `src/tasks/providers/registry.ts` (`globalThis.__ggTrackerRegistry`), and the server-side read/write interfaces in `src/tasks/providers/types.ts`. The sync engine (`src/tasks/sync/engine.ts`), query hydration (`src/tasks/query.ts`), routes (`src/tasks/httpSync.ts`), and the write flow (`src/tasks/sync/writes.ts`) talk only to these; nothing in them hard-codes GitHub.

**`TrackerDescriptor` & `TrackerCapabilities` (`tracker.ts`).** Pure, browser-safe description of a tracker (`BUILT_IN_DESCRIPTORS` ships descriptors for `github`, `gitlab`, `forgejo`, and `gitea`, with `fallbackDescriptor()` for unknown kinds):
- Nouns (`itemNoun`, `containerNoun`, `changeRequestNoun`), `defaultBaseUrl`, `parseRef(input, containers, baseUrl)` -> `RemoteRef` (`{ container, key, number? }`), `itemUrl()`, and `containerUrl()`.
- `capabilities`: `customFields`, `milestones`, `labels` (`'none' | 'apply' | 'manage'`), `assignees`, `comments` (`true` on `githubDescriptor`), `pullRequests`, `stepStatus`, `selfHosted`, and `maxBody` (`MIRROR_BODY_MAX` = 65,536 for GitHub/Forgejo/Gitea, 1,000,000 for GitLab).

**`TaskProvider`: reads (`types.ts`).** It turns the tracker into `RemoteItemData` and never touches the database.
- `id` (`TrackerKind`) and optional `describe()` -> `TrackerDescriptor`.
- `changes(accountId, repo, cursor)`: everything changed since the cursor, oldest first, in pages.
- `get(accountId, repo, number)`: one item, plus its fields exactly as the tracker returned them (`raw`), which a write compares against.
- `listRepos`, `resolveRepo`: the containers the account can reach, and renames.
- Optional, for people and avatars: `people`, `me`, `avatar` (re-encoded server-side to cached 44 px WebP, never fetched with a token).
- Optional, for writes and metadata: `repoInfo` (visibility and push access), `assignees`, `appCanWriteIssues`, `milestones` and `milestoneList`, `labels` (ETag-cached repository labels with hex colours), and `pullState` (PR lifecycle `open|draft|merged|closed`, review state `none|approved|changes|pending`, and check-runs `none|pass|fail|running`, returning `{ unavailable: true }` or `{ waitingUntil }` without throwing).
- Optional, for issue comments and history (`capabilities.comments`): `comments(accountId, repo, cursor)` (repo-wide incremental feed with `commentsEtag`/`commentsSince`), `issueComments(accountId, repo, number)` (per-issue backfill on link), `comment(accountId, repo, commentId)` (single-comment read returning `{ notFound: true }` on 404/410), and `history(accountId, repo, number, etag?)` (read-only issue events, capped at newest 200).
- Optional, for custom fields: `issueFieldDefs` (the tracker's field definitions: id, name, type, options) and `issueFieldValues` (one item's values). Without them, priority, dates, effort, the asset name and version fields stay local.

**`TaskWriter`: writes.** A linked task's fields are edited locally and synced by state ([github-hybrid-tasks.md](github-hybrid-tasks.md)); the writer only sends what the person pressed Send for. Every write is one call that waits for the person's confirmation and answers one of four outcomes:
- `saved`: written; with the value it replaced (for the change log).
- `conflict`: the tracker's value is no longer the one the person edited from; nothing written.
- `not_sent`: nothing written, with one reason from a closed list (offline, signed out, cancelled, expired, no permission, …).
- `unknown`: the answer was lost; it may or may not have been written.

Its methods:
- `send(target, changes, raw)`: every unsent change of one item, in one confirmation (`TrackerChanges`: title, description, state, a milestone the tracker has, labels and assignees to add and remove, custom field values).
- `create(target, fields)`: a new item from a task (title, description, assignees, labels, custom field values). A create answers `saved` with the new item's number.
- Optional, for opted-in comments (`capabilities.comments`): `createComment(target, body)`, `updateComment(target, commentId, body, expected)`, and `deleteComment(target, commentId, expected)` (up to 10 comment writes per Send, each confirmed in main's window).
- Optional, for explicit milestone writes (`capabilities.milestones`): `createMilestone(target, fields)`, `updateMilestone(target, number, changes, expected)`, and `deleteMilestone(target, number, expectedTitle)` (confirmed one milestone at a time in main's window; never triggered implicitly by task `send`).
- `customFields`: whether `send` and `create` may carry custom field values. Off until the tracker's writes of them are proven; the fields are then held, never sent by surprise.
- `requestGrant(accountId, containerIds)`, `revoke(accountId, containerId?)`, and `grants(accountId)`: the person's permission to write, given and queried in main.
- `issueUrl(container, number?)`: a link to an item, or to the container's list of items (shown when a create may already exist).

Whether a write can go now (signed in, online, granted) is not a method: each call answers it, as `not_sent` with its reason. The tracker's own rules (how a value is compared, its state names and reasons, its Markdown, its label case rules) live inside its implementation, never in the shared code. GitHub's is `src/tasks/providers/githubWriter.ts`, over the contract in `src/github/writeOps.ts`.

## Where the trust boundary is (Electron main, per tracker)

The server and the page never hold a token and never call the tracker directly. For each tracker, Electron main owns:
- the tokens, and every network call, through a closed set of named operations (GitHub: `src/desktop/githubBroker.ts`, `src/desktop/githubWrites.ts`);
- the person's permission to write (a grant per container, given only in main's own window);
- the confirmation window for each write, drawn from one canonical envelope of what will be sent;
- the content checks on what is sent, and an audit log with no body text.

## The rules

1. **Tokens stay in main.** The server and the renderer reach a tracker only through main's fixed operations.
2. **Every write is confirmed by the person in main's window**, with Cancel as the default. No standing approvals, no background writes.
3. **One write at a time; offline sends only re-ask.** A Send pressed while offline persists the task id and expected remote snapshot in `task-connections.pendingSends` (`src/tasks/sync/resendQueue.ts`); on reconnect the scheduler checks the snapshot and offers at most 5 queued tasks per tick through main's confirmation window, skipping into conflict if the remote item changed meanwhile. Nothing is ever sent without main's window.
4. **Never resent silently.** A lost answer is read again and shown; a create that may exist (`pendingCreates`) warns before it can be made again.
5. **A conflict asks the person.** The write carries the value the person edited from; if the tracker holds something else, both are shown.
6. **The task follows the tracker.** After a write, the item is read again and the task takes what the tracker holds; the replaced value is kept in the change log.
7. **Untrusted input.** Everything the tracker returns is hostile until checked: size limits, plain text, Markdown only through the worker with its time limit.
8. **Clean-room and MIT only.** No copied client UI, text or code.

## Adding one

1. A provider (`TaskProvider`) and its tests against a mock server with no network.
2. Main's side: the named operations, grants, confirmation window and content checks for that tracker, with a security review.
3. A `TaskWriter` over main's operations, and its tests against a fake writer.
4. Register the live tracker with `registerTracker({ descriptor, provider, writer, accounts })` (`src/tasks/providers/registry.ts`), wire `task-connections.provider` (plus `instanceUrl` / `providerConfig` for self-hosted instances), and add the setup screens.
5. The change log needs nothing new: a write's entries use the tracker-neutral names `remote:<field>[:element][:unsure|:mine-kept]` and `remote-created` (source `sent`).
