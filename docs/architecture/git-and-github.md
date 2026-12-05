# Git and GitHub

Local git repositories found in folder sources are read (never written) with isomorphic-git, and their branches, tags and commits are stored in `git-repos` and `git-commits`, linked to files and versions. Commits of repos the user links to GitHub are also polled from GitHub's API through a broker in the desktop app's main process, sharing one rate budget with issue sync. Checked against the code at commit 4c6cdd3 (2026-12-05).

This page covers the server side. The main-process half of the broker (tokens, device-flow sign-in, the allowed routes) is in [desktop.md](desktop.md).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/git/runtime.ts` | `syncSourceDoc()`: one folder source, never throws, logs by error name only | `src/runtime/sourceLifecycle.ts` `syncGit()`, a `git-poll` job (priority 2) queued after each indexer reconcile |
| `src/git/handle.ts` | `gitHandle()`: the read-only `fs` from `src/storage` `gitFs()`, the root path, and the source | `runtime.ts` |
| `src/git/repo.ts` | `detectRepos()`, `locateGit()`, `readHead()` | `sync.ts`, `offload.ts` |
| `src/git/refs.ts` | `listRefs()`: branches and tags in one pass, packed-refs parsed once, capped | `scan.ts`, `offload.ts` |
| `src/git/scan.ts` | `readRefs()`, `readRepo()` (bounded history walk with changed paths), `explicitRefs()`, `createTreeMemo()`, `GitReadError` | `offload.ts`, the git worker; `explicitRefs()` also by `src/github/poller.ts` |
| `src/git/offload.ts` | `readRefsOffThread()`, `readRepoOffThread()`: run the reads in a child process; `refsFingerprint()`; `closeGitWorker()`; `GIT_WORKER_LIMITS` | `sync.ts` |
| `src/git/task.ts` | The message shapes between server and reader (`GitTask`, `GitReply`), `MEMORY_MARKER` | `offload.ts`, the worker |
| `src/jobs/workers/git.worker.ts` | Child-process entry: builds its own `gitFs()`, runs one read, answers, exits | started by `offload.ts` `inReader()` as `git.worker.cjs` |
| `src/jobs/workers/gitGuard.ts` | `installGitGuard()`: caps inflated objects and `Buffer.concat` inside the reader | `git.worker.ts` |
| `src/storage/processWatchdog.ts` | `PROCESS_WATCHDOG`: thread source that kills the reader past its memory cap or lifetime | `git.worker.ts` |
| `src/storage/gitFs.ts` | `gitFs()`: read-only, root-confined `fs` for isomorphic-git; `linkWorktree()` | `handle.ts`, `git.worker.ts` |
| `src/git/sync.ts` | `syncSource()`, `syncRepo()`, `storeCommitsForRepo()`, `linkCommitsToVersions()`, `fileIdsForPaths()`, `parseGithubRemote()`, `linkGithubRepo()` | `runtime.ts`; `src/github/poller.ts`; `src/app/(frontend)/git/repos/[id]/github/route.ts` |
| `src/collections/Git.ts` | `git-repos` (`scanFailure`, `linkedRepoKey`, plus widen-only `remoteProvider` and `instanceUrl`) and `git-commits`, REST read-only | `payload.config.ts` |
| `src/github/writeOps.ts` | The issue, comment and milestone write contract shared by the server and main: ops (`issue.create`, `issue.update`, `comment.create`, `comment.update`, `comment.delete`, `milestone.create`, `milestone.update`, `milestone.delete`), argument checks, `envelope()`, outcomes, `GitHubWriterLike` (1.1–1.2; see [task-sync.md](task-sync.md)) | task sync's GitHub writer, main's writer, `src/desktop/ipcBroker.ts` |
| `src/github/invisibleText.ts` | `hidesCharacters()` (text that would hide characters from the person confirming a write) and `showInvisible()` | `writeOps.ts`; main's content check and confirmation window |
| `src/github/avatarUrl.ts` | `githubAvatarFetchUrl()`: the only image address GameGrid fetches for a GitHub person (https, `avatars.githubusercontent.com`, `/u/<id>` or `/in/<id>`, `v`, `s=64`) | `src/tasks/providers/github.ts`, `src/desktop/githubAvatar.ts` |
| `src/github/broker.ts` | `GitHubBroker` interface, `BrokerRequest`/`BrokerResponse`, `RESPONSE_HEADERS`, `DEFAULT_ACCOUNT_ID` | adapter, service, `src/desktop/ipcBroker.ts` |
| `src/github/budget.ts` | `createGithubBudget()`, `getGithubBudget()` (one per process) | adapter, poller, `src/tasks/sync/start.ts` |
| `src/github/adapter.ts` | `createGithubAdapter()`: `listCommits()` over the broker | `runtime.ts` |
| `src/github/poller.ts` | `createGithubPoller()`: polls linked repos' default-branch commits | `runtime.ts` |
| `src/github/runtime.ts` | `startGithubPolling()`, `stopGithubPolling()`, `getGithub()`, `getGithubBroker()`, `getGithubStatus()` | `payload.config.ts` `onInit` (desktop only), `service.ts`, task sync |
| `src/github/service.ts` | `githubStatus()`, sign-in start/poll/cancel, sign-out, `githubRefreshNow()` | `src/app/(frontend)/git/github/[action]/route.ts` |

## How data flows

**Local scan.**
1. After each indexer reconcile, `src/runtime/sourceLifecycle.ts` queues a `git-poll` job that calls `syncSourceDoc()` → `sync.ts` `syncSource()` with a deadline of `GIT_JOB_TIMEOUT_MS`.
2. `repo.ts` `detectRepos()` looks for a `.git` folder or `.git` file at the root and up to `MAX_DEPTH` levels below, skipping `.git` and `node_modules`, stopping after `MAX_DIRS` folders. A found repo is not searched further. `locateGit()` follows a `gitdir:` pointer and `commondir` for linked worktrees.
3. For each repo, `syncRepo()`. With the worker on (see below) it first computes `offload.ts` `refsFingerprint()` on the server thread from file names only: HEAD, ref names and ids, the packed-refs hash, the pack file names and `READER_VERSION`. A repo whose last read was stopped `GIVE_UP_AFTER` times on the same fingerprint is skipped (unless forced) and reports the stored reason.
4. `readRefsOffThread()` reads refs (`scan.ts` `readRefs()`). If `refsHash` is unchanged, the stored failure is cleared and the repo is skipped. Otherwise the `git-repos` row is written at once (so the repo is listed before its history is read), with `originSuggestion` from `parseGithubRemote()`.
5. `readRepoOffThread()` reads history (`readRepo()`): HEAD's tip first, then every branch, newest committer time first, each commit once across branches, skipping commits already stored; changed paths are diffed against the first parent with a bounded tree memo. Past the soft time limit it returns what it has with `timedOut`.
6. `storeCommits()` writes new `git-commits` rows with `linkedFiles` (file ids for changed paths) and `explicitRefs`, then the repo row gets `refsHash`, `lastScanAt` and `scanFailure: null`. A repo that started late in a job and timed out is not marked as read, so the next job reads it fully.
7. A read stopped from outside (`time`, `memory`, `crashed`) or reported `corrupt` is recorded in `git-repos.scanFailure` `{ reason, key, failures }` by `recordFailure()`; `src/components/app/GitRepos.tsx` shows it. Any other error (a broken worker, the database) is thrown, not blamed on the repo.

**The reader process (`offload.ts` `inReader()`).** Used when `GG_WORKER_DIR` is set and the handle has a source (`usesGitWorker()`); otherwise (development, most tests) the same reads run in-thread with the soft limits only. Each read forks a fresh `git.worker.cjs` with `--max-old-space-size`, a minimal environment (`readerEnv()`: no server settings or secrets), and stdout ignored. The reader installs `gitGuard.ts`, starts the watchdog thread, says `ready`, gets one task, answers, and is killed. The server kills it at the hard limit (`refsTimeoutMs` for refs, job time + `graceMs` for history). A death is classed `memory` when stderr holds `MEMORY_MARKER` or "out of memory", else `crashed`; stderr is never logged.

**Linking.** Commits link to `files` by changed path (`fileIdsForPaths()`), and to versions by `linkCommitsToVersions()`, computed from stored rows each time: a version links when one of its files changed in the commit, or when the message names `GG-<version id>`. `GGT-<ref>` names a task and is used by task sync ([task-sync.md](task-sync.md)). A GitHub repo is linked only when the user confirms it: `POST /git/repos/:id/github` → `linkGithubRepo()` (same-origin; `owner/name` or null), which also clears the stored ETag and last sha.

**GitHub commit polling.**
1. In the desktop app, `payload.config.ts` calls `startGithubPolling(payload, { broker: createIpcBroker() })`, then `startTaskSync()`. `startGithubPolling()` builds the adapter and poller on `getGithubBudget()` and starts the timer; the first poll runs after one interval.
2. Each `tick()` reads `git-repos` with a `githubRepo`, skips repos still in `waitingUntil`, and stops early while `budget.waitMs()` > 0.
3. `adapter.ts` `listCommits()` asks `GET /repos/{repo}/commits?per_page=100` through `broker.request()` (with the stored ETag on page 1), checks the budget before each page, feeds it every response, follows `Link rel="next"` only on the API host, stops at the last known sha or after `maxPages` (default 5, then `more`). A 304 is nothing new; 403/429 become `rate_limited` or `forbidden`; a 3xx is `moved` (never followed); bad JSON is `corrupt`.
4. `poller.ts` `pollRepo()` stores commits with `storeCommitsForRepo(..., 'github')` (no changed paths: the endpoint has none) and saves the ETag, last sha and poll time.
5. `unauthorized` stops the pass as `needs-signin`, `not_configured` as `not-configured`; a rate limit is a per-repo wait (not a failure) noted in the budget; `moved`/`not_found` back off that repo alone; other errors back off 1, 2, 4... intervals and pause the poller at `MAX_FAILURES`. The next tick is scheduled at the interval × `budget.stretch()`.
6. `service.ts` serves the Settings screen: status, device-flow sign-in (the device code stays in main; the browser sees the user code and URL), cancel, sign-out, and "Check now" (`poller.checkNow()`). A successful sign-in resumes the poller and polls once.

**The broker, server side.** `src/github/broker.ts` is only an interface: `isConfigured()`, `accounts()`, `startSignIn()`, `pollSignIn()`, `cancelSignIn()`, `signOut()`, `request()`, and optional `avatar()` (one avatar image through main's fixed `github.avatar` op, no token). `request()` takes `method: 'GET'` only, returns statuses (except 401, which it throws as `unauthorized` after its own refresh), lower-case headers limited to `RESPONSE_HEADERS`, and `movedTo` for a 3xx it does not follow. The server's implementation is `src/desktop/ipcBroker.ts` `createIpcBroker()`, which can name only the operations in its `OPS` list. The main-process implementation is described in [desktop.md](desktop.md). Issue sync's `createGithubProvider()` (`src/tasks/providers/github.ts`, registered in `src/tasks/providers/registry.ts` with `githubDescriptor` from `tracker.ts`) layers on top of `broker.request()` and `getGithubBudget()` for issues, issue comments (`comments()`, `issueComments()`, `comment()`), read-only issue history (`history()`), milestones, Issue Fields, repository labels (`labels()`) and linked pull request state, reviews and check-runs (`pullState()`). Issue and comment writes (1.1+) don't go through `request()`: the same IPC carries `github.write` and the grant ops to main's separate writer, which `createIpcBroker()` also returns as a `GitHubWriterLike` (see [task-sync.md](task-sync.md) and [desktop.md](desktop.md)).

**The shared budget (`budget.ts`).** Tracks only the `core` resource. Within one reset window the lowest `remaining` wins and reports from older windows are ignored (two pollers share it). `waitMs()` is the longest of a `retry-after` block and, at 0 remaining, the time to reset. `stretch()` is `STRETCH` (4) below `LOW_FRACTION` (20%) of the limit, else 1.

## Invariants and limits

- **User folders are read-only.** `gitFs()` refuses every write (`EROFS`), never reads code files (`isCodeFile()`), refuses non-regular files such as pipes, and confines every path, links included, to the source root (or to worktree gitdirs granted by `linkWorktree()`). It is the one place git touches `fs`; `check:fs-boundary` enforces that. Paths it returns are for isomorphic-git only and are never stored or sent.
- **Untrusted repos.** Pointer files (HEAD, `.git`, `commondir`) over `MAX_POINTER_BYTES` (4,096) are not read; parsing avoids backtracking patterns. Commit and tag objects over `MAX_OBJECT_BYTES` (64 KB) are not parsed. Object ids from parsed objects must match `OBJECT_ID`. Origin URLs over `MAX_URL_CHARS` (2,048) are ignored. packed-refs over `MAX_PACKED_REFS_BYTES` (32 MB) is refused; loose refs walk at most 10,000 entries per kind; ref names at most 512 characters; ref files over 1,024 bytes are not read; `MAX_REFS` 2,000 branches and 2,000 tags (plus HEAD's branch).
- **History caps** (`DEFAULT_GIT_LIMITS`): `maxCommitsPerBranch` 5,000, `maxCommitsTotal` 20,000, `maxPathsPerCommit` 10,000, `maxPathsTotal` 200,000, `maxPathCharsTotal` 16,000,000, `maxMessageChars` 2,000; `MAX_PARENTS` 64; `MAX_QUEUE` 2,000; `TREE_MEMO_ENTRIES` 200,000; paths over 4,096 characters stop the diff. No author email is stored; names are capped at 200.
- **Reader limits** (`GIT_WORKER_LIMITS`): `refsTimeoutMs` 30 s, `graceMs` 30 s, `heapMb` 1,024, `maxRssBytes` 3 GB; watchdog lifetime = hard limit + 30 s, checked every 100 ms; `MAX_INFLATED_BYTES` 64 MB per object (zlib `maxOutputLength` and `Buffer.concat`). `GIT_JOB_TIMEOUT_MS` 60 s per job; `GIVE_UP_AFTER` 2.
- **No auto-linking.** `originSuggestion` is a suggestion; only `linkGithubRepo()` sets `githubRepo`, after the user confirms. `parseGithubRemote()` matches github.com only.
- **No token on the server.** Nothing in `src/github` holds or logs a token; every read goes through `broker.request()`, which is GET only. Issue writes go to main's writer, confirmed by the person in its window.
- **Polling limits.** `DEFAULT_POLL_MS` 5 min; `MAX_FAILURES` 3; rate-limit waits clamped to 60 s - 1 h; budget `MAX_WAIT_MS` 1 h, secondary limits without `retry-after` at least 60 s, resets more than 1 h 5 min ahead ignored. Commit messages from GitHub are cut to 2,000 characters. Polling runs only while the app is open.

## How it is tested

- `tests/int/git-scan.int.spec.ts`, `git-sync.int.spec.ts`, `git-root-repo.int.spec.ts`, `git-many-refs.int.spec.ts`: detection, refs, history, changed paths, no emails, rescan only when refs move, version links, the link route, corrupt repos, 20k refs, job time-outs, hostile repos, the tree memo.
- `tests/int/git-worker.int.spec.ts`: the reader process on good and hostile repos (self-referencing deltas, zlib bombs, huge trees, a 4-billion-object index), the memory cap, hostile pointer files, giving up and retrying after a new pack, the reader's environment, path caps, late-job repos, a missing worker.
- `tests/int/storage-gitfs.int.spec.ts`: writes refused, escapes refused, code files never read, linked worktrees.
- `tests/int/step8-gate.int.spec.ts`: the fixture repo, a GitHub mock with paging and ETags, no committed tokens or real repo URLs.
- `tests/int/github-adapter.int.spec.ts`, `github-budget.int.spec.ts`, `github-broker.int.spec.ts` (the main-process broker), `ui-github.int.spec.ts`; `tests/int/quake-worker-bundle.int.spec.ts` (worker bundles stay pure).
- Packaged e2e: `tests/e2e/git.e2e.spec.ts`, `git-root.e2e.spec.ts`, `github-signin.e2e.spec.ts`.

## Known gaps

- A linked worktree whose repository is outside the source root is read only through `gitFs().linkWorktree()` (rules in [../areas/connections-online.md](../areas/connections-online.md)). `locateGit()` checks it on a handle of its own (`handle.ts` `linkedHandle()`), `syncRepo()` takes one such handle per repo (`handleFor()`), and the reader process checks it again. On Windows, a worktree whose repository is on a drive other than the source's own and the system drive is not read.
- `closeGitWorker()` is exported but nothing in `src` calls it; each reader is killed after its own read, and its watchdog lifetime ends it if the server dies.
- Without `GG_WORKER_DIR` (development) there is no fingerprint and no give-up: a repo that keeps failing is tried again on every job, in-thread, with soft limits only.
- `src/runtime/sourceLifecycle.ts` sums all repo errors into one source status line ("a repository could not be read"); the reason per repo is only in `scanFailure`.
- The poller's state (failures, waits) is in memory and resets on restart.

**Differences from [step-8-git.md](../contracts/step-8-git.md) and [github-sign-in.md](../integrations/github-sign-in.md):**
- §2 describes an adapter using `fetch` and a server-side `TokenStore` that asks main for tokens over IPC. As built, the server never gets a token: main makes every request, and the adapter calls `broker.request()`.
- §1 says repos are detected "at any parent inside the root"; the code looks at the root and up to 4 levels below.
- The contract has no out-of-process reader, `scanFailure`, or pointer, object and inflate caps; they were added later.

## Related docs

- [desktop.md](desktop.md) (main-process broker, IPC), [task-sync.md](task-sync.md), [tasks.md](tasks.md)
- [../contracts/step-8-git.md](../contracts/step-8-git.md), [../contracts/tasks-t2.md](../contracts/tasks-t2.md)
- [../integrations/github-sign-in.md](../integrations/github-sign-in.md), [../integrations/github-app-setup.md](../integrations/github-app-setup.md)
- [../areas/connections-online.md](../areas/connections-online.md), [../areas/file-io.md](../areas/file-io.md), [../agents/security.md](../agents/security.md)
