# Area: Connections / Online

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/git-and-github.md](../architecture/git-and-github.md), [docs/architecture/task-sync.md](../architecture/task-sync.md). Where they differ, the code and the architecture page win.

Owner area for everything that reaches outside the local database: local git repositories, the GitHub adapter, the local Next server's network surface, and the adapter interfaces that keep a later cloud, sync or relay possible.

Sources: `gamegrid-context-package.md` (sections 2, 3, 5, 6, 7, 8) and `.claude/plans/v1-loop-runbook.md` (step 8). Where this doc says "verify", the fact must be checked against the library's or GitHub's docs before code depends on it.

## 1. Scope

### In v1

- **Local git (read-only).** Read branches, tags, commits (log, author, date, message, changed paths) and blobs from a local `.git` with isomorphic-git. GameGrid never writes to a repository: no commit, checkout, fetch, push or config change.
- **Git reading runs in its own process (1.1).** An added folder is untrusted, and a crafted pack can make the reader loop without ever yielding. In the packaged app every ref and history read runs in a fresh child process (`src/jobs/workers/git.worker.ts`), which is ended past a time limit, a heap limit or 3 GiB of its own memory, and gets none of the server's environment; one object may unpack or rebuild to at most 64 MiB. A repo whose read is stopped twice on the same refs is marked in `git-repos.scanFailure` and left alone until its refs or pack files change (or the reader is updated). Without `GG_WORKER_DIR` (development) the reads run in-thread with the soft limits only.
- **Linked worktrees outside the added folder (1.1).** A `.git` file may point outside the folder only to a real worktree: a local `<repo>/.git/worktrees/<name>` folder, with no link on the way to it or to its `gitdir` and `commondir` files, whose `gitdir` file names that `.git` file back and whose `commondir` is that `.git`. Network and device paths, and on Windows any drive other than the added folder's own and the system drive (a drive letter can be a network drive), are refused from their spelling, before anything touches them. Each check is given 5 seconds, all of one detection 20. The read-only access this grants belongs to a handle used for that one repo, and the reader process checks the link again. A refused link is listed with `scanFailure.reason = 'link-refused'` and the check that failed; nothing behind it is read. Commits read through it earlier are removed, unless the target is only unreachable. A pointer that does not name a worktree folder (a submodule of a repository outside the folder, say) is not a repository, and no error. `git-repos.linkedRepoKey` (`in-folder`, or a hash, never a path) names the repository a row was read from; if it changes, the row is reset, its confirmed GitHub link included.
- **simple-git fallback (optional).** Used only when isomorphic-git can't read a repo (some packfile, worktree or submodule layouts; which ones needs checking). Off by default; turned on per project in settings, and only if a `git` binary is found on PATH.
- **GitHub adapter.** A GitHub App, signed in through OAuth (device flow recommended, see §4). It lists the repos the app is installed on, reads commits and links commits to Versions. It polls the REST API instead of using webhooks, respects rate limits, and keeps tokens in the OS keychain.
- **Commit-to-Version linking.** A link record between a commit (local or GitHub) and a Version, made by a rule that matches the commit or by hand. Links made by hand are user overrides: re-scanning never removes or changes them (the same rule as tag overrides).
- **Local server binding.** The Next/Payload server inside Electron listens on loopback only, rejects foreign Host and Origin headers, and accepts no connections from the LAN.
- **Cloud-ready interfaces.** `GitHostAdapter`, `GitSource`, `SecretStore`, and placeholder `SyncTransport` / `RelayClient` with no implementation. `StorageAdapter` is owned by step 2; this area only adds rules that keep a remote implementation possible.

### Out of v1

- Cloud backend, hosted sync, multi-tenancy, login or user accounts (package section 7).
- Webhooks. They need a public endpoint; they come later through a relay.
- GitLab, Gitea and other hosted git adapters. Perforce (tabled).
- Smart commits (status changes from commit messages) and GitHub check runs: open items, not built.
- Writing to git or GitHub (issues, comments, statuses).
- Git LFS content. Pointer files are recognised and shown as LFS pointers; GameGrid doesn't fetch the objects.
- Parsing or previewing code files from repos. Only commit metadata and changed-path lists; blobs are read only for asset types the scanner already handles, never for scripts or shaders.

## 2. Interfaces (TypeScript sketches, not final code)

Adapters return plain data, never library objects, so a remote implementation can replace them later. Every method returns a typed result; library errors never leak to the UI.

```ts
type Result<T> = { ok: true; value: T } | { ok: false; error: AdapterError };
type AdapterError =
  | { kind: 'not_found' | 'unauthorized' | 'forbidden' }
  | { kind: 'rate_limited'; resetAt: Date }
  | { kind: 'network' | 'timeout' }
  | { kind: 'corrupt'; detail: string }      // bad repo or bad API payload
  | { kind: 'unsupported'; detail: string }; // e.g. a repo layout isomorphic-git can't read

interface CommitRef {
  repoId: string;          // GameGrid id for the repo source
  sha: string;
  authorName: string; authorEmail: string; authoredAt: Date;
  message: string;         // stored and shown as plain text, never rendered as HTML
  parents: string[];
  changedPaths?: string[]; // optional: costly to compute for local repos
}

// Local repos and hosted repos share this shape.
interface GitSource {
  listBranches(): Promise<Result<{ name: string; headSha: string }[]>>;
  listTags(): Promise<Result<{ name: string; sha: string }[]>>;
  log(opts: { ref: string; since?: Date; limit: number; cursor?: string }):
    Promise<Result<{ commits: CommitRef[]; nextCursor?: string }>>;
  readBlob(sha: string, path: string, maxBytes: number): Promise<Result<Uint8Array>>;
}

interface GitHostAdapter {
  id: 'github';            // later: 'gitlab' | 'gitea'
  connect(): Promise<Result<{ account: string }>>;   // starts the OAuth flow
  disconnect(): Promise<void>;                        // revokes and deletes the token
  listRepos(): Promise<Result<{ fullName: string; defaultBranch: string }[]>>;
  source(fullName: string): GitSource;
  poll(repo: string, state: PollState): Promise<Result<{ commits: CommitRef[]; state: PollState }>>;
}

interface PollState { etag?: string; lastSha?: string; nextAllowedAt?: Date }

interface SecretStore {          // OS keychain / Electron safeStorage behind this
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

interface CommitLinker {         // rule matches; manual overrides live in their own table
  suggest(commit: CommitRef): Promise<{ versionId: string; rule: string }[]>;
}

// Placeholders only: no v1 implementation, no network code.
interface SyncTransport { push(changes: unknown[]): Promise<Result<void>>; pull(since: string): Promise<Result<unknown[]>> }
interface RelayClient  { subscribe(topic: string, onEvent: (e: unknown) => void): () => void }
```

Rules for every adapter:

- No `fs`, `http` or `child_process` imports outside adapter modules (the same lint or grep check as step 2).
- Dependencies (fs, HTTP client, secret store, clock) are passed in to the constructor, so tests can inject fakes.
- Paging and limits are always explicit. No call reads a whole history or a whole blob without a cap.
- Paths stay logical (folder source id plus relative path). Only `StorageAdapter` turns them into OS paths; a local git source gets its path from the storage adapter, never from a hard-coded string.

## 3. Dependencies and licenses

| Package | Use | License | Notes |
|---|---|---|---|
| isomorphic-git | Local repo reading | MIT | Pure JS, no native code. Its log and changed-path API still needs checking (listed as unverified in the package). |
| simple-git | Optional fallback | MIT | Wraps the system `git` binary, which is GPL-2.0. It runs as a separate process and isn't bundled, so our MIT license is unaffected. **Flag:** never ship a `git` binary in the installer without the owner's review. |
| @octokit/core + plugins | GitHub REST client | MIT | Prefer `core` plus only the plugins needed, over the full `@octokit/rest`. |
| @octokit/auth-oauth-device | Device-flow sign-in | MIT | Needs no client secret (see §4). |
| @octokit/plugin-throttling, @octokit/plugin-retry | Rate limits and retries | MIT | |
| Electron `safeStorage` | Encrypt tokens at rest with the OS keychain | MIT (part of Electron) | Recommended. |
| keytar | OS keychain | MIT | **Flag:** archived and unmaintained (verify). Use only if `safeStorage` doesn't work out. |
| msw or nock (dev only) | Mocked GitHub API in tests | MIT | |
| nodegit | — | — | **Do not use**: libgit2 is GPL-2.0 with a linking exception, and the package hasn't been published since 2020. Already on the package's avoid list. |

No Shotgun Toolkit code is copied. Confirm every license above with the step-1 license-check script before installing.

## 4. Security notes

**Local server binding**
- Listen on `127.0.0.1` (and `::1` if needed), never `0.0.0.0`. Pick a random free port at launch.
- Check the `Host` header against `127.0.0.1:<port>` / `localhost:<port>` to block DNS rebinding. Check `Origin` on requests that change data.
- The Electron main process makes a secret at each launch and hands it to the app window; the server requires it on API calls (cookie or header). Then other local programs, and web pages in the user's browser, can't drive the API.
- No default Payload admin credentials. With no login in v1, the per-launch secret is the access control. Turn off Payload REST/GraphQL routes the UI doesn't use, or put them behind the same check.
- Electron: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. GitHub links open in the system browser, not in the app window.

**GitHub sign-in and tokens**
- Use the GitHub App's OAuth **device flow**. A desktop app can't keep a client secret safe, and the device flow doesn't need one. The loopback-redirect web flow is the alternative, but its token exchange needs the secret (verify for GitHub Apps).
- Ask for the least access: read-only Contents and Metadata, on the repos the user installs the app on. No write permissions in v1.
- GitHub App user tokens expire after 8 hours and refresh tokens after 6 months, when expiry is on. Refreshing needs no client secret for tokens obtained through the device flow ([GitHub docs](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens), checked 2026-11-25; an earlier version of this note said otherwise). A refresh returns a new pair and the old pair stops working, so refreshes must not run in parallel and the new pair must be saved. The step-8 code did not refresh; renewal in the Electron main process is part of the follow-on GitHub sign-in work. If a refresh fails, show "needs sign-in".
- Tokens (access and refresh) go only through `SecretStore`. Never in SQLite, Payload config, logs, crash reports or the app window. Only the main process reads them; the window only sees "connected as <login>".
- On disconnect, revoke the grant through the API, then delete the stored tokens.
- The desktop app never needs the GitHub App's private key (that's for server-to-server calls). It must never be in the repo or the installer.
- Redact `Authorization` headers and token-shaped strings in all logs.

**Data from outside**
- Commit messages, author names and repo names are untrusted text. Show them as plain text, never as HTML or as Markdown with raw HTML allowed.
- API payloads are checked with Zod. A payload that doesn't match becomes a `corrupt` error, not a crash.
- Local repo reads have caps on object size, commits per scan and time per call. A corrupt pack or broken ref gives `corrupt` for that repo and the rest of the app carries on.
- Never run repo hooks, follow config `include` paths or fetch submodule URLs. With the simple-git fallback on, run only read commands (`log`, `show`, `for-each-ref`, `cat-file`) with hooks disabled (`-c core.hooksPath=` pointed at an empty folder).

## 5. Polling and rate limits

- Poll each linked repo's default branch, plus any branches the user pins. Default interval 5 minutes, with a "refresh now" button. Poll only while the app is open; there's no background service.
- Send conditional requests with `If-None-Match` (ETag). GitHub doesn't count a 304 against the rate limit (verify for user tokens).
- Read `x-ratelimit-remaining` and `x-ratelimit-reset`. Below 10% remaining, slow polling down. At 0, or on a 403/429 with `retry-after`, stop until the reset time and show it in the UI. The throttling and retry plugins do the backoff.
- Fetch only commits newer than `lastSha` / `since`, page through them, and cap each poll (for example 500 commits). The first import of a big repo is spread over several polls.
- Save `PollState` per repo so a restart doesn't refetch everything.

## 6. Commit-to-Version linking

- Proposed rules (owner to decide): a Version reference in the commit message (such as `GG-<id>` or a `GameGrid-Version:` trailer), or a commit that changes a file the Version points to.
- Links made by a rule are "derived". Links added or removed by hand are overrides in their own table. Re-scanning recomputes derived links only and never touches overrides, the same pattern as tags.
- The same linker serves local and GitHub commits. A commit seen in both places (same SHA in the same repo) is stored once.

## 7. Runbook mapping

- **Step 8** (local git + GitHub adapter, polling): all of this area's build work. Gate: fixture-repo tests, mocked GitHub API, no real tokens in the repo.
- **Step 1** (scaffold): the loopback-only binding, Host/Origin checks, per-launch secret and Electron hardening belong here, not later. Proposed addition to step 1's gate.
- **Step 2** (storage adapter): `StorageAdapter` should follow the §2 rules so a remote implementation stays possible. This area reviews it; step 2 owns it.
- **Step 4** (data model): needs `RepoSource`, `Commit` and `CommitLink` (derived and override) collections.

## 8. Tests

Everything runs offline: no real tokens, no calls to github.com, no network in CI.

- **Fixture repos:** a test helper builds them with isomorphic-git (`init`, `commit`, `branch`, `tag`) in a temp folder at test time, so no binary `.git` folders are committed. Cases: empty repo, one branch, several branches and tags, a merge, a renamed file, an LFS pointer file, a detached HEAD.
- **Malformed repos:** a truncated pack, a broken ref, a missing object, an oversized object. Each must return `corrupt` or `unsupported` within the time cap, without throwing.
- **GitHub adapter with a mocked API** (msw or nock): device flow succeeds, user denies, code expires; token refresh succeeds and fails; 304 with ETag; paging; rate limit near zero, at zero, and 403 with `retry-after`; 401 shown as "needs sign-in"; a malformed payload becomes `corrupt`.
- **SecretStore:** an in-memory fake in unit tests. One test checks that a fake token string never reaches SQLite, logs or window IPC.
- **Linker:** rule match; a manual link survives a re-scan; a manual unlink survives a re-scan; the same SHA from local and GitHub is stored once.
- **Server binding:** the server refuses a foreign `Host` header and a request without the per-launch secret, and isn't listening on any non-loopback interface.
- **Repo hygiene:** a CI grep for token patterns (`ghp_`, `gho_`, `ghu_`, `ghr_`, `github_pat_`, `-----BEGIN`) fails the build on a match. Fake tokens in tests use an obviously fake format that the grep doesn't match.

## 9. Open questions for the owner

1. Who registers and owns the GitHub App (name, org)? Is shipping its client ID in the open-source build fine? Forks would register their own.
2. Device flow (recommended) or loopback-redirect web flow for sign-in?
3. Which convention links a commit to a Version: an ID like `GG-123`, a commit trailer, file-path matching, or all three?
4. Default poll interval (5 minutes proposed), and poll only while a project is open?
5. Ship the simple-git fallback in v1, given it needs a system `git` binary (GPL-2.0, not bundled)?
6. Should GameGrid read a local repo's remote URL and offer to link it to the matching GitHub repo?
7. Confirm smart commits and check runs both stay out of v1.
8. The future webhook relay: self-hosted by the user, or a hosted GameGrid service? This shapes `RelayClient` but doesn't block v1.
9. Can step 1's gate take the loopback-binding checks in §7?
10. GitHub App token expiry: resolved. The follow-on sign-in design keeps expiry on and renews tokens; device-flow refresh needs no client secret.
11. Where does the owner enter the GitHub client id? v1 reads `GG_GITHUB_CLIENT_ID` (set by Electron from its settings) until a settings screen exists.
