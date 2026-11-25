# Agent integration plan (post-v1)

Owner: Agent Integration (GameGrid) session. Drafted 2026-11-24 against `v1/completion`, revised the same day with the owner's answers and the lead's Phase 0 fix. Status: **proposal for the lead to contract after the v1 merge**. No code is changed in this phase.
Docs for agents and staff: `docs/agents/` (README, concepts, api, security, recipes). Facts about today's code are cited there.

## 1. Goal and owner decisions

Let staff point AI agents at their own GameGrid, Tokyo Retro first. Owner decisions (2026-11-24):
- **What agents do:** read-only reporting, triage and tagging, and setting review status. **No** notes, tasks, custom fields or publishing by agents.
- **Writes:** tags and review status only. Each is opt-in, scoped and audited. Tag writes never overwrite a user's tag override.
- **Assets that matter most:** pixel-art PNGs (sprites, tiles, sheets) and Godot `.tscn`/`.tres`.
- **Agent client:** still undecided, so the design is MCP over stdio first, plus a documented plain API. Localhost HTTP only if a client later needs it.
- **Also decided:** a separate agent profile, a per-launch token, thumbnails only, every write audited plus read counts, and no remote agents (§6).

Every v1 security property stays: 127.0.0.1 only, the Host allowlist, same-origin writes, `GG_MAIN_TOKEN`-gated OS paths, `safeStorage` tokens, no writes into project folders, code hashed only, and Open as an allowlist.

## 2. Surfaces evaluated

| Surface | Verdict | Why |
|---|---|---|
| **Agent HTTP API `/agent/v1/*`** | **Recommended (the foundation, and the plain API for custom agents)** | One place for the token check, scopes, response shaping, untrusted-text marking, rate limits and audit. A documented, versioned JSON contract (with OpenAPI) that custom agents can call directly |
| **MCP over stdio** | **Recommended transport** | The client starts it, so there is no new network surface and the token stays in the user's process tree. Works with the common desktop and CLI clients. A thin client over `/agent/v1` |
| MCP over localhost (Streamable HTTP at `/agent/mcp`) | Designed for; build it only if the chosen client needs it | Same server, same guards (Host allowlist, bearer, no foreign Origin). For clients that can't start processes |
| Payload REST/GraphQL | **Not for agents** | Writes now need the app's own Origin (`src/proxy.ts`); agents must not fake it. No identity or audit, `folder-sources.mappings` holds absolute paths, and responses aren't shaped |
| Read-only exports (MD/JSON) | Phase 1 (cheap) | `buildReviewSummary` exists. A JSON snapshot helps agents without MCP |
| Event feed | Polling in phase 1, push in phase 3 | `gg_changes_since` over the durable `file-events`. SSE is UI-only, capped at 16 subscribers |
| CLI | Phase 3 | Agents with MCP don't need it |
| **Skill pack** | Phase 1 | `SKILL.md` built from `docs/agents`: rules, recipes, dry-run etiquette |

SDK: `@modelcontextprotocol/sdk` 1.32.2 is MIT, with MIT/ISC dependencies (npm, 2026-11-24). Its v2 line moves to Apache-2.0, which is also allowed by `scripts/check-licenses.mjs`. Pin v1.x.

## 3. Security model (full text: `docs/agents/security.md`)

- **Phase 0 is done (lead, uncommitted, v1 gate).** `src/proxy.ts` adds the Host allowlist (DNS rebinding) and refuses `/api` writes without a matching Origin. 7 tests are in `tests/int/proxy-guard.int.spec.ts`. Bug Fixing still has to confirm it in the packaged app.
- **The consequence for agents:** `/api` is closed to them, so they need their own authenticated channel.
- **Opt-in:** Settings → Agents → *Allow local agents*, off by default.
- **The token:** Electron main issues a per-launch 32-byte token in `userData/agent-endpoint.json`, readable only by the OS user. Requests need `Authorization: Bearer`, a loopback Host, and no foreign Origin. A wrong token gets 404.
- **Scopes:** `read` (default), `tags`, `review`. The server holds them and they are off by default.
- **Tag writes:** go through `setTagOverride`. `tag-overrides` gets an `author` field, and agents may change only their own overrides. Targets that have a user override are skipped and reported.
- **Review writes:** go through `setReviewStatus` with a required reason and a per-call cap.
- Every write runs `dryRun` first, is attributed to an agent profile, and gets a row in the append-only `agent-audit` collection.
- **Never exposed:** absolute paths and `mappings`, code contents, tokens, open/reveal, deletes, folder-source or settings changes, publishing.
- **Prompt injection:** user and file text is returned under `untrusted`, normalised and length-capped. The agent recommends and the person decides.
- **The real boundary is the OS user.** Any program running as the user can read the SQLite file directly. The agent surface makes access safe and auditable; it can't sandbox a hostile local process.

## 4. Phases, owners, sizes

Sizes: S ≈ ≤1 day, M ≈ 2–4 days, L ≈ 1–2 weeks of one session's work.

### Phase 0: harden what exists. **Done** (lead, `src/proxy.ts`), pending the packaged check by Bug Fixing
| # | Work | Owner | Size | State |
|---|---|---|---|---|
| 0.1 | Same-origin guard on `/api` writes (REST and GraphQL); smoke test sends `origin` | Lead | S | done, uncommitted |
| 0.2 | Host allowlist (127.0.0.1, localhost, [::1]) on all routes | Lead | S | done, uncommitted |
| 0.3 | Tests (`tests/int/proxy-guard.int.spec.ts`) + packaged-app check | Lead + Bug Fixing | S | tests pass; packaged check pending |

### Phase 1: read-only agent access
| # | Work | Owner | Size |
|---|---|---|---|
| 1.1 | Contract `docs/contracts/agent-api.md`, built from this plan and `docs/agents/api.md` Part 2 | Lead (input: Agent Integration) | S |
| 1.2 | Setting + endpoint file + per-launch token in Electron main; delete on quit or toggle-off | File IO (Electron main) + UX/UI (setting) | M |
| 1.3 | `/agent/v1` read routes: token check, shaping and untrusted marking, paging and rate limits, over `filterFiles`, `effectiveTagsMany`, `publishStateAll`, `reviewStatusAll`, `buildReviewSummary`. Includes `gg_image_facts` and `gg_godot_refs` (reverse lookup), daily read counts per agent and tool, and an OpenAPI doc | File IO | L |
| 1.4 | Exports `review-summary.md`, `snapshot.json`; 256 px thumbnails for vision agents (never full image bytes) | File IO | S |
| 1.5 | MCP server over stdio (`@modelcontextprotocol/sdk` v1.x): read tools, resources, untrusted-data tool descriptions. No localhost transport in phase 1 (owner decision) | Connections/Online | M |
| 1.6 | Ship the MCP command with the app (entry point, licence check, Windows and macOS) | Building/Mastering | M |
| 1.7 | Skill pack + staff setup guide; flip `docs/agents` from planned to exists | Agent Integration | S |
| 1.8 | Tests: token and Host; no absolute path or code in any response; injection fixtures (hostile PNG and Godot names, notes) | File IO + Bug Fixing | M |

### Phase 2: tags and review status (scoped, audited)
| # | Work | Owner | Size |
|---|---|---|---|
| 2.1 | `agent-audit` collection + migration; agent profiles; `author` on `tag-overrides`. Read counts per agent start in phase 1 (1.3) | File IO | M |
| 2.2 | `gg_set_tags`: dry run, cap, skip-user-overrides, audit | File IO + Connections/Online | M |
| 2.3 | `gg_set_review`: dry run, reason required, cap, audit | File IO + Connections/Online | S |
| 2.4 | Settings → Agents: scopes, Activity (audit) view, revoke | UX/UI | M |
| 2.5 | Analyzer signals for agents: e.g. a derived `godot-unresolved-refs` tag and a `missing-textures` tag for glTF and GameMaker; review whether PNG facts need a frame-grid hint | Godot, 2D Files, 3D Files, GameMaker | M |

Not planned (owner): agent notes, tasks, custom fields and publishing.

### Phase 3: extras (as demand shows)
| # | Work | Owner | Size |
|---|---|---|---|
| 3.1 | `gamegrid-cli` over `/agent/v1` | Python Handler or Connections/Online | M |
| 3.2 | Push events (MCP subscriptions or an authenticated SSE bridge) | Connections/Online | M |
| 3.3 | Quake/TrenchBroom tools once the Quake slice lands | Quake Czar | S–M |
| 3.4 | Localhost MCP transport, if it wasn't built in phase 1 | Connections/Online | M |

**Order:** Phase 1 comes after the v1 merge, alongside the ShotGrid top-5 wave or the Quake slice, since they touch different files. Phase 2 comes after about a week of real staff use of Phase 1. Agent Integration reviews each contract and keeps `docs/agents` current.

## 5. Risks

1. **Prompt injection** through PNG and Godot names, `res://` paths, notes and commit messages, leading to unwanted tags or review changes. Mitigated by read-only by default, untrusted marking, dry runs, caps, a required reason for review, and the agent recommending while the person decides. Server-side caps matter more than advice.
2. **Phase 0 not yet confirmed in the packaged app.** Until it is, open `/api` writes remain possible in a build that lacks the proxy.
3. **Token-file theft** by software running as the user. Same trust level as the user's files and the SQLite file. Mitigated by the off-by-default setting and per-launch rotation.
4. **Load from polling** on big projects. Mitigated by page caps, rate limits, no SSE for agents, and deferring work while the user is active (`src/jobs`).
5. **Licence drift** (MCP SDK v2 moves to Apache-2.0, which is allowed). Pin v1.x and re-run the licence gate.

## 6. Owner decisions (2026-11-24)

The owner accepted all six proposed defaults:
1. **Transport:** MCP over **stdio** first. Localhost Streamable HTTP is built only if a client later needs it (phase 3.4).
2. **Attribution:** a separate **agent profile** per agent. Agent writes are never attributed to a staff member's profile.
3. **Token:** **per-launch**. There is no persistent token. Agents reconnect after an app restart.
4. **Images:** **thumbnails only** (the cached 256 px WebP) plus image facts. Agents never get full image bytes.
5. **Audit:** **every write** gets a full `agent-audit` row, plus **read counts** per agent (daily, per tool). Read contents are not logged.
6. **Remote agents:** **none**. Local agents only, on the same machine and OS user.

Open questions: none at present. New ones go to the lead.
