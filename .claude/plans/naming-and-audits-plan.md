# Plan: project naming schemas and audit tools

Owner request (2026-11-25): "In the next phase, create a plan to help a project maintain its own file naming schema. Create some small audit tools for the user for things like this."

Status: **plan approved, next wave after integrations top 5** (owner decisions 2026-11-25, §7). The lead writes `docs/contracts/naming-and-audits.md` from this. Research background: `docs/research/shotgrid-gaps.md` Part 2b, rows 16 (rule-based checks) and 25 (naming and folder patterns).

## 1. Goals

1. Each project can define **its own naming schema**, readable by people, and check every file against it continuously.
2. A set of **small, focused audit tools**. Each answers one question ("what breaks on case-sensitive file systems?", "what's duplicated?") with a list of files and a reason.
3. **Read-only**, like the rest of GameGrid. Audits report and suggest; they never rename, move or delete anything. A suggested name can be copied, but the user makes the change in their own tools.
4. Fast enough to run on every scan: 50k files in under 5 s for the naming check, with heavier audits run on demand in the background job queue.

Non-goals for this phase: auto-renaming, user-written scripts or raw regular expressions, and checks that read code files.

## 2. Naming schema

### 2.1 What a schema is

A schema is an ordered list of **rules**. Each rule has:
- **Scope:** folder globs (`Art/Characters/**`) plus file classes or extensions (`texture`, `fbx`). The first matching rule wins, and a file no rule matches is "not covered" (reported, not failed).
- **Pattern:** written in GameGrid's own token syntax (below), compiled to a linear-time matcher.
- **Constraints:** allowed characters, maximum name length, and a case style for the whole name.
- **Severity:** `error`, `warning` or `info`.
- **Description:** shown to users next to failures, so the schema documents itself.

### 2.2 Pattern syntax (our own design)

```
{asset:pascal}_{variant?:lower}_{lod:LOD#}.{ext:fbx|glb}
T_{asset:pascal}_{map:D|N|R|M|AO}.{ext:png|tga}
spr_{name:snake}_strip{frames:#}.png
```

- `{name:style}` is a word token. The styles are `snake`, `kebab`, `pascal`, `camel`, `lower`, `upper` and `any`.
- `{name:#}`, `{name:###}` and `{name:LOD#}` are number tokens. The `#` count is the minimum zero-padding, and literal text around the `#` is allowed.
- `{name:a|b|c}` is a choice token.
- `?` makes a token, and the separator before it, optional.
- Anything outside braces is literal text.

The compiler turns a pattern into a non-backtracking matcher. It has no user regex, so there's no ReDoS. Captured tokens (asset, variant, lod, map, frames) are stored as **parsed fields** on the file, which makes them usable in filters, group-by and highlights.

### 2.3 Where the schema lives

| Option | How | Notes |
|---|---|---|
| **A. In GameGrid's database** | Edited in Settings > Naming, per project | Works with no repo changes |
| **B. Read from the repo too** | If the project contains `.gamegrid/naming.json`, GameGrid reads it (read-only) and shows it as the active schema, locked in the editor | Lets the team commit the schema so it travels with the project. GameGrid still never writes there; an **Export** button saves the JSON for the user to commit themselves |

Both use one Zod-validated JSON format, versioned (`"schema": 1`). An invalid file shows a clear error and falls back to the database schema.

### 2.4 Presets: user defined (owner decision 2026-11-25)

GameGrid ships **no built-in engine presets**. Users build their own:
- **Save as preset:** save any schema, or a set of rules, as a named preset in GameGrid, then apply it to other projects.
- **Import and export presets** as the same JSON file, so a studio can share its house style between machines and teams. The file is checked on import, and nothing is run from it.
- **Start blank:** a new schema starts empty, with an example rule (commented as an example) and the live preview, to show the syntax.
- **Learn from my files (optional, N1 stretch):** suggest a starting rule from a folder's current names (common separators, case style, numeric suffixes), for the user to accept or edit. This only ever proposes; nothing is applied automatically.

### 2.5 Checking and results

- It runs in the indexer after each reconcile, over changed files only (a full pass when the schema changes).
- Each file gets `naming: { rule, status: pass | fail | not-covered, problems: [{ code, message }], parsed: {...}, suggestion? }`. A suggestion is offered only when a safe one can be computed: case conversion, spaces to separators, zero-padding.
- Derived tags: `naming-error` and `naming-warning`. Like all derived tags, user overrides win.
- The UI shows a badge in the browser, a "Naming" section on the file page (the rule, what's wrong, the suggestion with a copy button), and filter and highlight fields.
- **Live preview in the editor:** while editing a rule, show how many files it matches and how many pass, with 20 sample failures. This is the main way users learn the syntax.

## 3. Audit tools

### 3.1 Framework (built once, used by every audit)

- `src/audits/`: a registry of `Audit { id, title, question, params: ZodSchema, run(ctx): AsyncIterable<Finding> }`.
- `Finding { fileId?, path, severity, code, message, suggestion?, data? }`.
- An audit run is a background job (it uses the existing queue and pauses while you're busy). Results go into an `audit-runs` collection: params, counts by severity, and findings capped at 10,000 with a "truncated" flag. Nothing is silently dropped.
- **Compare with last run:** each finding is marked *new*, *still there* or *fixed*.
- **Waivers:** the user can mark a finding "accepted" with a short reason. It's stored per file and code, and hidden from later runs unless the file changes.
- **Exports:** Markdown (reusing the review-summary style) and CSV.
- **Turn into a view:** "Show these files in the browser" opens a filtered view, and "Highlight these" adds a highlight rule.
- Audits read only indexed data and stored analysis. Nothing re-reads file contents, except where a single audit says so, and then only through FileAccess.

### 3.2 First audits (each one small)

| # | Audit | Question it answers | Data it uses | Owner |
|---|---|---|---|---|
| A1 | **Naming** | Which files break the project's naming schema? | §2 results | File IO |
| A2 | **Portability** | What breaks on another OS, a console or a case-sensitive file system? Names differing only by case, Windows-reserved names (`CON`, `NUL`, …), trailing dots or spaces, paths over 260 characters, non-ASCII characters, characters some engines reject | Paths only | File IO |
| A3 | **Duplicates** | Which files are identical copies? Grouped by checksum, with total wasted space | Checksums | File IO |
| A4 | **Missing references** | Which scenes or models point at files that aren't there? (Godot `ext_resource`, glTF and OBJ textures, GameMaker resources, Unreal imports where resolvable) | Stored analysis references | Engine-specific File Types, with Godot, GameMaker and Unreal reviewing |
| A5 | **Possibly unused** | Which assets nothing references? Labelled "possibly", because code references are never read | Reverse references | Engine-specific File Types |
| A6 | **Texture hygiene** | Which textures are non-power-of-two, over a size limit, or have alpha but are named or used as opaque? For **pixel art**: sizes that aren't a multiple of the tile size, and sprite strips whose width isn't divisible by the frame count | Image metadata | 2D Files |
| A7 | **Mesh budgets** | Which models exceed a triangle, bone or material budget set per folder? | Mesh metadata | 3D Files |
| A8 | **Large files** | What's over a size threshold per type, and how much space each folder uses | Sizes | File IO |
| A9 | **Unpublished and stale** | Which published files changed since publish, and which exports are older than their source? (from the integrations wave) | Publishes, export links | File IO |

Per-project defaults (budgets, tile size, size limits) live in the same project settings as the naming schema.

### 3.3 Audits page

- A card grid, one card per audit: its question, the last run's time and counts, and a **Run** button. An "after each scan" toggle appears only for the cheap audits (A1, A2, A8).
- A results table: severity, file, message and suggestion, filterable and groupable by folder or code, with links to the file page and buttons for waive, export and show in browser.
- A project **health summary** on the home page: counts from the latest runs, linked to the details.

## 4. Safety and rules

- Nothing writes into user folders. Suggestions are text only.
- Patterns are compiled, not evaluated: no `eval` and no user regex. Bug Fixing fuzzes the pattern compiler and the audit params.
- Code files appear only as paths. A2 and A3 may list them, since they only use the path and checksum. No audit opens their contents.
- Paths in findings are relative to the source root. Exports never include absolute paths unless the user asks.
- Everything is MIT and our own code. No new dependencies are expected.

## 5. Agents (link to the agent integration plan)

Audit results are an ideal read-only agent surface. In agent phase 1, expose `list_audits`, `get_audit_run` and `run_audit` (on-demand runs within caps), plus the naming status per file. Waivers stay human-only.

## 6. Phases and sizes (M = about one team's round of work)

| Phase | Contents | Size | Teams |
|---|---|---|---|
| N1 | Schema format, pattern compiler, indexer check, derived tags, file badge and section, Settings > Naming editor with live preview, user-defined presets (save, import, export), `.gamegrid/naming.json` read | M–L | File IO (engine, repo file read), UX/UI (editor, badges), Bug Fixing (fuzz, e2e), Optimizer (the 50k under 5 s check) |
| N2 | Audit framework (registry, job, runs, compare with last run, waivers, exports), the Audits page, and A1, A2, A3 and A8 | M | File IO, UX/UI, Bug Fixing |
| N3 | A4–A7 and A9, per-project budgets and settings, the home health summary | M | Engine-specific File Types (plus Godot, GameMaker, Unreal), 2D Files, 3D Files, File IO, UX/UI |
| N4 | Agent tools for audits | S | Agent Integration, with Connections/Online |

## 7. Owner decisions (2026-11-25)

1. **Schema location:** both. Edited in GameGrid, and a committed `.gamegrid/naming.json` is read (read-only) when present and takes precedence, shown locked.
2. **Presets:** user defined. No built-in engine presets; save, import and export your own (§2.4).
3. **Order:** naming and audits (N1–N2, then N3) run **before** the Quake slice and agent phase 1.
4. **Default severity:** still open. Default to *warning*, adjustable per rule.

## 8. Carried into N3 (lead, 2026-11-25)

- "Learn from my files" (`proposeRule`).
- A real "show in browser" for every audit's results (a filter by audit run), replacing the current first-20-paths match.
