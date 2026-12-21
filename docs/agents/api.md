# GameGrid API surfaces

Part 1 covers what **exists today** on `main` (including the v1.5.0 read-only agent API, MCP server, `gamegrid-cli`, and the `1.5.x` opt-in scoped agent writes), with each claim cited to its source file. Part 2 covers remaining **planned** agent capabilities.

## Part 1: exists today

### 1.1 Where the server is

- The Electron main process starts the Next.js + Payload server in a utility process. The server is bound to **`127.0.0.1` on a free port chosen at each launch** (`electron/main.ts`: `HOST`, `freePort()`, `startServer()`).
- The port is **not published anywhere for other programs**. There is no endpoint file and no fixed port, and the server's stdout goes to `userData/logs/server.log` (`electron/main.ts`). So today an outside agent has **no supported way to find the server**. Planned fix: see 2.1.
- In development (`next dev`) the server runs on the usual Next.js port, without Electron. Indexing does not start (`GG_AUTOSTART` is unset; `src/payload.config.ts`).

### 1.2 Payload REST API: `/api/<collection>`

Payload's generated REST handlers (`src/app/(payload)/api/[...slug]/route.ts`). These are Payload's standard REST operations:

| Call | Meaning |
|---|---|
| `GET /api/<slug>?where[...]=...&limit=&page=&sort=&depth=` | List, with Payload query syntax, e.g. `where[status][equals]=present` |
| `GET /api/<slug>/<id>?depth=0` | One document |
| `POST /api/<slug>` | Create (JSON body) |
| `PATCH /api/<slug>/<id>` | Update |
| `DELETE /api/<slug>/<id>` | Delete |

Access per collection, as set in `src/collections/*.ts`:

| Collection | REST read | REST write |
|---|---|---|
| `files`, `file-events`, `file-metadata`, `file-references`, `file-keys`, `clip-links`, `git-repos`, `git-commits`, `tag-assignments`, `version-reviews`, `task-events`, `task-connections`, `remote-items`, `task-links`, `task-link-comments`, `audit-runs`, `audit-run-chunks`, `audit-waivers` | yes | **no** (written by the app only) |
| `publishes` | yes | **no** (use the publish route) |
| `projects`, `folder-sources`, `assets`, `versions`, `tasks`, `milestones`, `task-labels`, `notes`, `field-definitions`, `tags`, `tag-overrides`, `profiles` | yes | yes by collection access, but **only with a same-origin `Origin`** (see below) |
| `users` | authenticated only | Payload admin only (unused by the product UI) |
| `versions.reviewStatus`, `tasks.ref`, `milestones.remote` (fields) | yes | no (server-controlled) |

> **Guard on `/api` (`src/proxy.ts`):** every request needs a loopback `Host` (`127.0.0.1`, `localhost`, `[::1]`). Every `/api` POST/PATCH/PUT/DELETE needs an `Origin` equal to the `Host`, or it gets 403 (`tests/int/proxy-guard.int.spec.ts`). **Agents must not write through `/api`**, and must never fake an `Origin` to get past the guard. Agent writes come through the planned `/agent/v1` with its own token.

Tips that hold today:
- Use `depth=0` to get ids and not nested documents. It is faster and returns less untrusted text.
- `folder-sources` documents include **absolute OS paths** in `mappings`. Don't read that collection, or strip `mappings` if you must.

### 1.3 Payload GraphQL: off
GraphQL is switched off (`graphQL: { disable: true }` in `src/payload.config.ts`) and has no routes: `/api/graphql` is not found. Nothing in the app used it.

### 1.4 GameGrid's own routes

All 69 route files live in `src/app/(frontend)/**/route.ts` (full list in [../architecture/http-routes.md](../architecture/http-routes.md)). Every **non-GET** route (`POST`, `PATCH`, `DELETE`) runs `assertSameOrigin` (`src/runtime/http.ts`): the `Origin` header must be present and must match the server's own host, or the route answers **403**. A request with no `Origin` (curl, another local program) is refused.

| Route | Method | What it does | Source |
|---|---|---|---|
| `/health` | GET | `{ ok, ...db pragmas }` | `health/route.ts` |
| `/runtime/status` | GET | Per-source state, phase and counts. No paths | `src/runtime/state.ts` |
| `/runtime/events` | GET | **SSE** live feed (see 1.5) | `src/runtime/sse.ts` |
| `/files/:id/raw` | GET | File bytes (Range and ETag). **403 for code files**. Unknown types are served as `application/octet-stream` with a sandbox CSP | `src/runtime/fileResponse.ts` |
| `/files/:id/image` | GET | Re-encoded PNG preview for older image formats (BMP, TGA, PCX, DDS, TIFF) | `src/runtime/imageResponse.ts` |
| `/files/:id/sibling?ref=` | GET | A file referenced from another file (e.g. a glTF's texture), resolved inside the root | `src/runtime/fileResponse.ts` |
| `/files/:id/thumbnail` | GET | The cached 256 px WebP, or 404. Never generated on request | `src/runtime/fileResponse.ts` |
| `/files/:id/used-by` | GET | Paged reverse-reference lookup (`file-references`) | `files/[id]/used-by/route.ts` |
| `/files/:id/os-path` | GET | **Electron main only.** Needs `x-gg-main-token`, otherwise answers 404 | `src/runtime/osPath.ts` |
| `/profiles/current`, `/profiles`, `/profiles/:id` | GET / POST / PATCH / DELETE | Read, create, switch, rename or soft-delete profiles | `profiles/**/route.ts` |
| `/versions/:id/review` | POST | `{ status, note? }`: sets the review status and appends history | `versions/[id]/review/route.ts`, `src/model/review.ts` |
| `/versions/:id/publish` | POST | `{ fileId, note? }`: publishes one file and supersedes the previous publish | `versions/[id]/publish/route.ts`, `src/model/publish.ts` |
| `/runtime/sources/:id/rescan`, `/runtime/folder-sources/:id` | GET / POST / DELETE | Start a scan now, or preview/confirm removing a watched folder source | `runtime/**/route.ts` |
| `/runtime/tasks/**` | GET / POST / PATCH / DELETE | Task CRUD, filtered queries (`/runtime/tasks/query`), labels, milestones, and two-way tracker/comment sync | `runtime/tasks/**/route.ts`, `src/tasks/http.ts`, `src/tasks/httpSync.ts` |
| `/runtime/audits/**`, `/runtime/naming/**` | GET / POST / DELETE | Run project audits, manage waivers, export reports, and save naming rules | `runtime/audits/**`, `runtime/naming/**` |
| `/runtime/focus`, `/runtime/activity` | POST | UI hints to the job queue | `runtime/focus`, `runtime/activity` |
| `/runtime/posters/pending`, `/runtime/posters/failed`, `/files/:id/poster` | GET / POST | Background 3D/2D poster loop (Electron) | `src/runtime/posters.ts`, `src/runtime/poster.ts` |
| `/git/github/:action`, `/git/repos/:id/github` | GET / POST | GitHub sign-in, polling and repo linking | `git/**/route.ts` |

The app's own pages write through **Next.js server actions** (`src/components/app/*Actions.tsx`, e.g. `tagActions.tsx`: `addTag`, `hideTag`, `resetTag`; `reviewActions.tsx`: `changeReview`, `markPublished`, `exportSummary`). Server actions are internal to the UI and are **not** an API for agents.

### 1.5 Live events: `GET /runtime/events` (SSE)
A server-sent event stream (`src/runtime/sse.ts`, `src/runtime/events.ts`):
- Event names: `fileAdded`, `fileChanged`, `fileRemoved`, `fileMoved`, `analysisDone`, `sourceStatus`, `queueStatus`.
- `data` always has `sourceId`. File events also have `fileId` and `relPath`. Payloads carry **ids and root-relative paths only**, never absolute paths.
- Events are batched every 250 ms, and a burst of more than 200 events of one kind for one source becomes `{ sourceId, overflow: true, count }`. On overflow, re-query `file-events`.
- A `: ping` heartbeat is sent every 15 s, with `retry: 3000`. At most 16 subscribers can be connected at once (more get a 503 with `Retry-After`).
- On connect, the stream sends one `sourceStatus` per source.

The SSE feed is live only. For "since when" questions, use the `file-events` collection, which is durable and append-only.

### 1.6 Review summary export (Markdown)
`buildReviewSummary` (`src/model/export.ts`) builds a Markdown report of versions, their status, notes, history and publishes, for at most 2,000 versions. Every user-typed string is escaped so it cannot become Markdown or HTML structure (`escapeMarkdown`), and only root-relative paths appear. Today it is reachable only from the UI (the `exportSummary` server action in `src/components/app/reviewActions.tsx`). There is no HTTP route for it.

### 1.7 Agent API (`/agent/v1/*`), MCP server, and `gamegrid-cli` (v1.5.0 / 1.5.x)

- **Opt-in discovery & auth:** Local agent access is disabled by default (`<userData>/agent-access.json`, toggled in Settings). While enabled, Electron main writes `<userData>/agent-endpoint.json` (`{ version: 1, url, token, pid, startedAt }`, mode `0600` on POSIX) with a per-launch random bearer token and removes it on quit or when disabled (`src/storage/agentEndpoint.ts`).
- **Security rules:** Requests must target loopback, omit foreign `Origin` headers (403), and send `Authorization: Bearer <token>` (missing/wrong token or disabled state returns 404). Access is read-only (`GET`/`HEAD`) by default. Enabling **Allow scoped reversible writes (MCP Phase 2)** (`allowWrites: true`) allows `POST` only on `/agent/v1/tags`, `/agent/v1/review-queues`, `/agent/v1/ship-gate/report`, and `/agent/v1/actions/:id/undo` (403 when writes are disabled; 405 on all other routes/methods). Responses exclude absolute OS paths, `folder-sources.mappings`, tokens, and code file contents; user- and repo-authored strings appear inside `untrusted` fields with bidi/control characters stripped.
- **Audit log & Settings Undo UI:** Every executed Phase 2 write appends an entry to `<userData>/agent-audit-log.jsonl` (capped at 1,000 entries, `src/storage/agentAuditLog.ts`). Users can inspect recent agent actions and undo reversible ones from **Settings > Connections > Local agents (MCP)** via the same-origin `/runtime/agent-actions` route even after turning scoped writes back off.
- **Endpoints (`src/app/(frontend)/agent/v1/[...path]/route.ts`, `src/agent/dispatch.ts`):**

| Route | Query / Body params | Purpose |
|---|---|---|
| `GET /agent/v1/status` | — | Server status (`readOnly`, `writesEnabled`), project/source counts, and active indexing jobs |
| `GET /agent/v1/projects` | — | Projects with source counts (no OS paths or mappings) |
| `GET /agent/v1/files/search` | `q`, `projectId`, `ext`, `assetType`, `limit` (max 100) | Search indexed non-code files |
| `GET /agent/v1/files/:id` | — | One file's normalized specs, tags, and review status |
| `GET /agent/v1/files/:id/graph` | `dir` (`both`/`uses`/`usedBy`), `depth` (`1`-`3`) | Upstream impact and downstream dependency graph |
| `GET /agent/v1/assets` | `projectId`, `status`, `limit` | Tracked production assets |
| `GET /agent/v1/versions` | `assetId`, `projectId`, `reviewStatus`, `limit` | Asset versions |
| `GET /agent/v1/review-summary` | `projectId` | Approval counts and pending / needs-changes items |
| `GET /agent/v1/readiness` | `projectId`, `levelFileId` | Level readiness, transitive approvals, missing refs, and budget warnings |
| `GET /agent/v1/audits` | `projectId`, `auditId` | Latest audit run summaries and findings (capped at 100) |
| `GET /agent/v1/notes` | `targetType`, `targetId`, `limit` | Non-deleted notes as plain text under `untrusted` |
| `GET /agent/v1/actions` | `limit` (max 200) | Recent audited Phase 2 agent write actions and undo status |
| `POST /agent/v1/tags` | `{ targetType, targetId, tag, reason?, dryRun? }` | Add a non-overwriting manual tag override (refuses code files; `dryRun` previews without writing or logging) |
| `POST /agent/v1/review-queues` | `{ projectId, name, versionIds?, fromAuditFailures?, dryRun? }` | Create a manual Review Queue from explicit IDs or unwaived audit error/warning failures (`dryRun` previews without writing or logging) |
| `POST /agent/v1/ship-gate/report` | `{ projectId }` | Draft a structured + Markdown Ship Gate blocker report (no disk writes) |
| `POST /agent/v1/actions/:id/undo` | `{}` | Revert a previous `add-tag` or `create-review-queue` action |

- **MCP server (stdio):** Bundled as `dist-cli/gamegrid-mcp.cjs` (`npm run mcp` / `gamegrid-mcp` bin, `src/agent/mcpProtocol.ts`, `src/agent/mcpServer.ts`). Implements JSON-RPC 2.0 (`initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`) with zero extra network listeners.
  - Read tools (11): `gg_status`, `gg_list_projects`, `gg_search_files`, `gg_get_file`, `gg_dependency_graph`, `gg_list_assets`, `gg_list_versions`, `gg_review_summary`, `gg_level_readiness`, `gg_list_audits`, `gg_list_notes`.
  - Phase 2 audit/write tools (5): `gg_list_agent_actions`, `gg_add_tag`, `gg_create_review_queue`, `gg_draft_ship_gate_report`, `gg_undo_agent_action`.
  - Resources: `gamegrid://docs/concepts`, `gamegrid://status`.
- **CLI (`gamegrid-cli`):** Bundled as `dist-cli/gamegrid-cli.cjs` (`npm run cli` / `gamegrid-cli` bin, `src/cli/cliMain.ts`).
  - Headless CI check (pure JS, no native modules, no code-file parsing): `gamegrid-cli check <folder> [--budgets <json>] [--max-file-mb <n>] [--format text|json|markdown] [--fail-on error|warn|none]`.
  - Live read-only queries (reads `agent-endpoint.json` or `--url`/`--token`, loopback only): `status`, `readiness`, `audits`, `review`.

## Part 2: planned

Everything below is **remaining planned work** (review-status writes, batch filter queries, export endpoints, thumbnails, and SSE bridges). Scoped tags, review queue creation, Ship Gate reports, and action undo are already shipped in `1.5.x` (see §1.7).

### 2.1 Discovery and authentication (planned)
- Agents can't use `/api` (writes need a same-origin `Origin`, `src/proxy.ts`), and they must not fake one. They get their own channel, authenticated by a token that Electron main issues.
- A setting, **Allow local agents**, off by default, with scopes chosen by the user.
- While it is on, Electron main writes `userData/agent-endpoint.json` (`{ baseUrl, token, scopes, pid, startedAt }`) with mode 0600. It deletes the file on quit and when the setting is turned off. The token is 32 random bytes, **new each launch**, and separate from `GG_MAIN_TOKEN`.
- Every agent request sends `Authorization: Bearer <token>`. The server checks it in constant time, as `tokensMatch` does in `src/runtime/osPath.ts`. A wrong or missing token gets 404, so the API does not reveal that it exists.

### 2.2 Agent API: `/agent/v1/*` (planned)
A small HTTP namespace built for agents, separate from Payload's REST:
- **Read only by default.** It calls the same model functions the UI uses: `effectiveTagsMany`, `publishStateAll`, `reviewStatusAll`, `filterFiles`, `buildReviewSummary`.
- **Shaped responses:** no `mappings`, no absolute paths and no code contents. Every user-authored string is returned inside a field marked `untrusted` (see [security.md §5](security.md#5-prompt-injection-from-gamegrid-data)).
- **Bounded:** page sizes are capped (e.g. 200), queries are limited the way saved views are (`MAX_FILTER_CLAUSES`), and requests are rate-limited.
- **Writes:** Shipped in `1.5.x` for non-overwriting `tags`, manual `review-queues` creation (explicit IDs or unwaived audit failures), `ship-gate/report`, and action `undo` (`agent-audit-log.jsonl`). Still planned if needed later:
  - `review`: review status through `setReviewStatus`, with a required reason.
  - Batch filter expressions and an OpenAPI spec for `/agent/v1`.
- **Dry run:** every batch write accepts `dryRun: true` and returns what would change, including the targets skipped because a user override exists.
- **Plain API for custom agents:** `/agent/v1` is a documented, versioned JSON-over-HTTP contract in its own right, not only the MCP server's backend. A custom agent or script reads `agent-endpoint.json` and calls it with the bearer token. An OpenAPI description will be published with the contract. The scopes, shaping and audit rules are the same as for MCP.

### 2.3 MCP server (planned, recommended surface)
Two transports are designed for, and both use the same `/agent/v1` underneath:

| Transport | How it works | Status |
|---|---|---|
| **stdio (recommended)** | The agent client starts the GameGrid MCP command. It reads `agent-endpoint.json` and calls `/agent/v1`. No new listening port; it lives and dies with the client | Phase 1 |
| **Localhost HTTP (Streamable HTTP)** | Served by the GameGrid server itself at `http://127.0.0.1:<port>/agent/mcp`, behind the same Host allowlist (`src/proxy.ts`), bearer token and no-foreign-Origin rule. For clients that can't start processes | Phase 3, only if a client needs it (owner decision 2026-11-24: stdio first) |

stdio is recommended because:
- it adds no new network surface;
- the token never leaves the user's own process tree;
- it works with the common desktop and CLI agent clients.

The server is built on `@modelcontextprotocol/sdk`. Its v1.x line is MIT (1.32.2 checked on npm 2026-11-24, with MIT/ISC dependencies such as ajv, hono, jose and express). The newer v2 packages are moving to Apache-2.0, which `scripts/check-licenses.mjs` also allows. The server holds no data of its own.

Proposed tools (read: phase 1; write: phase 2):

| Tool | Scope | Purpose |
|---|---|---|
| `gg_status` | read | Sources and their state, phase and pending counts |
| `gg_list_projects` | read | Projects with counts |
| `gg_search_files` | read | Filter files with the saved-view filter grammar (`src/model/filterSchema.ts`) + paging |
| `gg_get_file` | read | One file: fields, effective tags, review, publish state, analyzer summary |
| `gg_list_assets`, `gg_get_asset` | read | Assets with versions, tasks and notes count |
| `gg_list_versions` | read | Versions by asset, review status, or date |
| `gg_review_summary` | read | `buildReviewSummary` Markdown for a filter |
| `gg_publish_state` | read | Published, current, or changed since publish |
| `gg_changes_since` | read | `file-events` after a cursor, with a new cursor |
| `gg_list_notes` | read | Note threads on a target, converted to plain text |
| `gg_saved_views` | read | The current profile's saved views (run with `gg_search_files`) |
| `gg_godot_refs` | read | For a Godot `.tscn`/`.tres`: its `ext_resource` list with resolved or unresolved state. For a PNG: the Godot files that reference it (reverse lookup over `file-metadata` where `analyzer = godot`) |
| `gg_image_facts` | read | Width, height, alpha, frames, power-of-two and oversize for many PNGs at once (from the `image` analyzer) |
| `gg_set_tags` | tags | Add or hide tags on many targets as overrides (`setTagOverride`). Skips targets with a user override. `dryRun` |
| `gg_set_review` | review | `setReviewStatus` on versions with a required reason. Capped per call. `dryRun` |

Not planned (owner decision 2026-11-24): agent notes, tasks, custom field writes and publishing.

MCP **resources** (planned): `gamegrid://docs/concepts` (this folder), `gamegrid://project/<id>/summary`, and `gamegrid://views/<name>`.

Never offered as tools: open/reveal files, reading OS paths, reading code contents, raw bytes of non-image files, adding or removing folder sources, deleting anything, GitHub sign-in, and changing profiles or settings.

### 2.4 Other planned surfaces
- **Read-only exports** (phase 1): `GET /agent/v1/export/review-summary.md` and `/agent/v1/export/snapshot.json` (projects, assets, versions, effective tags, publish state, for a filter). These are useful for agents that cannot run MCP.
- **Thumbnails** (phase 1): `gg_get_file` can return the cached 256 px WebP (as served by `/files/:id/thumbnail`) for vision-capable agents. Agents get thumbnails only, never full image bytes (owner decision 2026-11-24).
- **Event feed for agents** (phase 3): `gg_changes_since` covers polling. An authenticated SSE or MCP resource-subscription bridge comes later.
- **CLI** (phase 3): `gamegrid-cli`, a thin client over `/agent/v1` that uses the same token file, for scripts and CI.
- **Skill pack** (phase 1): a `SKILL.md` that teaches an agent the concepts, the safety rules and the recipes. It ships with the MCP server.
