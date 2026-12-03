# Adding an issue tracker

GameGrid's tasks sync with GitHub Issues today. This page says what another tracker (GitLab, Jira, Linear…) must provide, and the rules every tracker follows. It describes the seams that exist; it is not a plan to add one.

## The two interfaces (server side)

Both live in `src/tasks/providers/types.ts`. The sync engine (`src/tasks/sync/engine.ts`) and the write flow (`src/tasks/sync/writes.ts`) talk only to these; nothing in them names a tracker.

**`TaskProvider`: reads.** It turns the tracker into `RemoteItemData` and never touches the database.
- `changes(accountId, repo, cursor)`: everything changed since the cursor, oldest first, in pages.
- `get(accountId, repo, number)`: one item, plus its fields exactly as the tracker returned them (`raw`), which a write compares against.
- `listRepos`, `resolveRepo`: the containers the account can reach, and renames.
- Optional, for writes: `repoInfo` (who can see a container, whether the person can push), `assignees` (who can be assigned), `appCanWriteIssues` (whether the app's own permission allows writes), `milestones` (to send a milestone by title).
- Optional, for custom fields: `issueFieldDefs` (the tracker's field definitions: id, name, type, options) and `issueFieldValues` (one item's values). Without them, priority, dates, effort, the stage and the asset name stay local.

**`TaskWriter`: writes.** A linked task's fields are edited locally and synced by state ([github-hybrid-tasks.md](github-hybrid-tasks.md)); the writer only sends what the person pressed Send for. Every write is one call that waits for the person's confirmation and answers one of four outcomes:
- `saved`: written; with the value it replaced (for the change log).
- `conflict`: the tracker's value is no longer the one the person edited from; nothing written.
- `not_sent`: nothing written, with one reason from a closed list (offline, signed out, cancelled, expired, no permission, …).
- `unknown`: the answer was lost; it may or may not have been written.

Its methods:
- `send(target, changes, raw)`: every unsent change of one item, in one confirmation (`TrackerChanges`: title, description, state, a milestone the tracker has, labels and assignees to add and remove, custom field values).
- `create(target, fields)`: a new item from a task (title, description, assignees, labels, custom field values). A create answers `saved` with the new item's number.
- `customFields`: whether `send` and `create` may carry custom field values. Off until the tracker's writes of them are proven; the fields are then held, never sent by surprise.
- `requestGrant(accountId, containerIds)` and `revoke(accountId, containerId?)`: the person's permission to write, given in main's window.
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
3. **Online only, one write at a time.** A write that can't go fails with a clear message; nothing is queued.
4. **Never resent by itself.** A lost answer is read again and shown; a create that may exist warns before it can be made again.
5. **A conflict asks the person.** The write carries the value the person edited from; if the tracker holds something else, both are shown.
6. **The task follows the tracker.** After a write, the item is read again and the task takes what the tracker holds; the replaced value is kept in the change log.
7. **Untrusted input.** Everything the tracker returns is hostile until checked: size limits, plain text, Markdown only through the worker with its time limit.
8. **Clean-room and MIT only.** No copied client UI, text or code.

## Adding one

1. A provider (`TaskProvider`) and its tests against a mock server with no network.
2. Main's side: the named operations, grants, confirmation window and content checks for that tracker, with a security review.
3. A `TaskWriter` over main's operations, and its tests against a fake writer.
4. The provider id on the connection (`task-connections.provider`), and the setup screens.
5. The change log needs nothing new: a write's entries use the tracker-neutral names `remote:<field>[:element][:unsure|:mine-kept]` and `remote-created` (source `sent`).
