# Step 8 contract: local git and the GitHub adapter (polling)

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/git-and-github.md](../architecture/git-and-github.md). Where they differ, the code and the architecture page win.

The lead owns this file. Branch: `v1/step-8-and-ux` (shared with the UX backlog wave; see `.claude/plans/v1-ux-backlog.md`). Installed: isomorphic-git 1.44.19 (MIT). No other installs. Brief: `docs/areas/connections-online.md`.

## Ownership in this wave (all sessions share one checkout)

| Session | Files |
|---|---|
| Connections/Online | `src/git/**`, `src/github/**`, `src/collections/Git.ts` (collection configs only), `src/app/(frontend)/git/**` routes if needed, `tests/int/git*.int.spec.ts`, `tests/int/github*.int.spec.ts` |
| File IO | **the only writer of `src/migrations/**` and of collection registration in `src/payload.config.ts`** in this wave. Connections and others ask File IO to register collections and create migrations. |
| Bug Fixing | `tests/int/step8-gate.int.spec.ts`, `tests/helpers/fixturesGit.ts` |
| Lead | Electron (`electron/**`), `package.json`, this file |

No commits, no branch switching, no npm install. Run `typecheck`, `lint`, `test`, `check:fs-boundary`, `check:no-code-parsing`.

## 1. Local git (Connections)

- Read-only, via isomorphic-git. The Node `fs` it needs is passed in **only from inside `src/storage`**: File IO adds a narrow `gitFs(source)` helper there on request. `check:fs-boundary` must stay green. No `simple-git` and no system `git` binary in v1.
- Detect a repo at a folder-source root or at any parent inside the root (a `.git` folder, or a `.git` file pointing to a worktree). `.git/` stays ignored by the indexer.
- Read branches, tags, HEAD and the commit log (bounded: latest 5,000 per branch, configurable). For each commit: oid, message (capped), author name and time (no emails stored unless the owner opts in later), parents, and changed paths (diff against the first parent, capped at 10,000 paths per commit).
- Collections (REST read-only): `git-repos` (sourceId, rootRelPath, defaultBranch, headOid, lastScanAt, githubRepo?) and `git-commits` (repo, oid unique per repo, message, authorName, authoredAt, parents, changedPaths json, linkedFiles json, explicitRefs json, source 'local' | 'github'). Ask File IO to register and migrate them.
- Linking: a commit links to `files` records by changed path (relPath under the source). A `versions` doc links to a commit when its files changed in that commit: expose `linkCommitsToVersions(payload, repoId)` and data the UI can show. Explicit links: an ID like `GG-123` in the message, stored in `explicitRefs`.
- Runtime: after each indexer `reconciled` event, rescan the repo if HEAD or refs moved (a cheap check first).

## 2. GitHub adapter (Connections), polling only in v1

- A `GitHostAdapter` interface (cloud-ready) and a `githubAdapter` using `fetch` against the REST API. Device-flow sign-in. **Don't register a GitHub App or ship a client id**: read it from settings; until the owner provides one, the UI says "GitHub not configured".
- Tokens: kept by the Electron main process with `safeStorage` (OS keychain-backed). The server asks for them over IPC and never writes them to SQLite, logs or files. The lead adds the IPC in `electron/`; Connections defines the server-side `TokenStore` interface and an in-memory test double.
- Polling: every 5 minutes by default, only while the app is open; `ETag` / `If-None-Match`; honours `X-RateLimit-Remaining` and `Retry-After` (back off, never hammer); pauses after repeated failures. Polls new commits on the default branch of linked repos and stores them like local ones (`source: 'github'`).
- Remote match: offer to link a local repo to `owner/name` from its `origin` URL. Never link automatically.
- Smart commits and check runs: out of v1.

## 3. Gate (runbook step 8)

- A fixture repo built in the test with isomorphic-git (`init`, write files, `commit`, branch, tag, merge): branches, tags, log, changed paths, commit-to-file and commit-to-version linking, `GG-123` refs, rescan on HEAD change, a linked-worktree `.git` file.
- The GitHub adapter against a **mocked** API (no network, no real tokens): pagination, ETag 304, rate-limit back-off, 401 handling, device flow success and expiry.
- A search over `src/` and `tests/` finds no token, client secret or real repo URL.
