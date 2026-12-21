# GameGrid Agent Skill (MCP & CLI)

GameGrid exposes a local, read-only-by-default interface for AI assistants and CI pipelines, with optional audited, reversible scoped writes (MCP Phase 2).

## Setup (MCP)

1. Open GameGrid.
2. Go to **Settings > Connections > Local agents (MCP)**.
3. Enable **Allow local agents (read-only)**.
4. *(Optional)* Enable **Allow scoped reversible writes (MCP Phase 2)** to allow non-overwriting tags, Review Queue creation, Ship Gate reports, and action undo.
5. Copy the MCP config snippet shown there into your MCP client configuration:

```json
{
  "mcpServers": {
    "gamegrid": {
      "command": "node",
      "args": ["<path-to-gamegrid-mcp.cjs>"]
    }
  }
}
```

GameGrid writes a per-launch discovery file (`agent-endpoint.json`) with a random bearer token when enabled and removes it on quit. The MCP server reads that file on every call, so restarting GameGrid reconnects automatically.

## Available MCP Tools (Read-Only)

- `gg_status` — server status, project/source counts, active indexing jobs
- `gg_list_projects` — list projects (no OS paths or mappings)
- `gg_search_files` — search indexed non-code files by name, path, extension, asset type, or project
- `gg_get_file` — inspect specs (triangles, VRAM, dimensions, duration), tags, and review status
- `gg_dependency_graph` — upstream impact and downstream dependencies (1–3 hops)
- `gg_list_assets` — list production assets
- `gg_list_versions` — list asset versions and review status
- `gg_review_summary` — approval counts and pending / needs-changes queue
- `gg_level_readiness` — level approval %, performance rollups, missing references, and budget warnings
- `gg_list_audits` — latest audit summaries and up to 100 findings per audit
- `gg_list_notes` — non-deleted notes as normalized plain text

## Available MCP Tools (Phase 2 — Audited & Reversible)

Requires **Allow scoped reversible writes (MCP Phase 2)** in Settings (except `gg_list_agent_actions`, which is read-only):

- `gg_list_agent_actions` — list recent audited agent write actions and whether each has been undone
- `gg_add_tag` — add a non-overwriting manual tag override to a non-code file, asset, or version (supports `dryRun: true`)
- `gg_create_review_queue` — create a manual Review Queue from explicit `versionIds` or unwaived audit error/warning failures (`fromAuditFailures: true`; supports `dryRun: true`)
- `gg_draft_ship_gate_report` — draft a structured + Markdown Ship Gate blocker report (no disk writes)
- `gg_undo_agent_action` — revert a previous `add-tag` or `create-review-queue` action by `actionId`

Users can also inspect recent actions and undo them from **Settings > Connections > Local agents (MCP)** even after disabling scoped writes.

## CLI Usage (`gamegrid-cli`)

### Headless CI check (no desktop app or database required)

```bash
node dist-cli/gamegrid-cli.cjs check ./my-game-folder --format markdown --fail-on error
```

Options:
- `--budgets <file.json>` — custom budget overrides matching GameGrid's budgets schema
- `--max-file-mb <n>` — large-file warning threshold (default `100`)
- `--format text|json|markdown` — report output format (default `text`)
- `--fail-on error|warn|none` — exit code 1 threshold (default `error`)

### Live queries against a running GameGrid instance

```bash
node dist-cli/gamegrid-cli.cjs status
node dist-cli/gamegrid-cli.cjs readiness --project 1
node dist-cli/gamegrid-cli.cjs audits --project 1 --audit missing-references
node dist-cli/gamegrid-cli.cjs review --project 1
```

## Security Guarantees

- Read-only by default (`GET`/`HEAD` only); `POST` is permitted only on `/agent/v1/tags`, `/agent/v1/review-queues`, `/agent/v1/ship-gate/report`, and `/agent/v1/actions/:id/undo` when the separate scoped-writes toggle is enabled (`403` when disabled, `405` on all other routes/methods).
- Bound to loopback (`127.0.0.1`, `localhost`, `[::1]`) and off by default; per-launch 32-byte token compared in constant time (`404` on invalid/missing token).
- Foreign `Origin` headers are refused (`403`).
- Scoped writes never overwrite user tag overrides, never modify files on disk or code files, and never touch GitHub.
- Absolute OS paths, `folder-sources.mappings`, code file contents, and GitHub tokens are never exposed.
- User- and repo-authored strings appear inside `untrusted` fields and are NFKC-normalized with control and bidi characters stripped.
