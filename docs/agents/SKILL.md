# GameGrid Agent Skill (Read-Only MCP & CLI)

GameGrid exposes a local, read-only interface for AI assistants and CI pipelines.

## Setup (MCP)

1. Open GameGrid.
2. Go to **Settings > Connections > Local agents (MCP)**.
3. Enable **Allow local agents (read-only)**.
4. Copy the MCP config snippet shown there into your MCP client configuration:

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

- All endpoints are read-only (`GET`/`HEAD` only) and bound to loopback (`127.0.0.1`, `localhost`, `[::1]`).
- Off by default; per-launch 32-byte token compared in constant time (`404` on invalid/missing token).
- Foreign `Origin` headers are refused (`403`).
- Absolute OS paths, `folder-sources.mappings`, code file contents, and GitHub tokens are never exposed.
- User- and repo-authored strings appear inside `untrusted` fields and are NFKC-normalized with control and bidi characters stripped.
