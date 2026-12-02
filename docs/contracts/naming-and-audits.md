# Contract: naming schemas (N1) and audit framework (N2)

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/naming-and-audits.md](../architecture/naming-and-audits.md). Where they differ, the code and the architecture page win.

The lead owns this file; propose changes to the lead, don't edit it. Branch: `v1/naming-audits` (cut from `main` after the integrations top 5). The full plan is in `.claude/plans/naming-and-audits-plan.md`, and this contract is its N1 and N2. Owner decisions (2026-11-25):
- the schema lives in GameGrid **and** in a committed `.gamegrid/naming.json` (read-only; the repo file wins);
- presets are **user defined** (no built-in engine presets);
- the default severity is *warning*;
- this wave runs before the Quake slice and agent phase 1.

Standing rules:
- **Read-only on user folders:** nothing is renamed, moved, written or deleted, and suggestions are text only.
- **No user regex and no `eval`:** patterns are compiled by our own code.
- **No code files:** none is ever parsed or opened. Code files may appear in findings by path and checksum only.
- **Storage access** goes only through `src/storage`.
- **Mutating routes** call `assertSameOrigin`.
- **No new dependencies.**
- **Before reporting:** no commits, no branch switching, no `npm install`. Run `typecheck`, `lint`, `test`, `check:fs-boundary` and `check:no-code-parsing`.

## Who writes what

| Session | Files (only these) |
|---|---|
| File IO | `src/jobs/queue.ts` (add job kind `audit` only; lead decision 2026-11-25), `src/naming/**` (new: schema, compiler, evaluator, suggester, learn-from-files), `src/storage/projectConfig.ts` (new: reads `.gamegrid/naming.json`), the indexer hook in `src/indexer/**`, `src/audits/**` (new: framework and audits A1, A2, A3, A8), the `audit-runs` and `audit-waivers` collections and their migration, routes under `src/app/(frontend)/naming/**` and `src/app/(frontend)/runtime/audits/**` (API only; the user-facing **Audits page is UX/UI's `/audits`**, lead decision 2026-11-25, to avoid a route/page clash), their `tests/int/*` specs |
| UX/UI | Settings > Naming (rule editor, live preview, presets save/import/export), the naming badge, the file-page Naming section, naming filter and highlight fields, the Audits page and results table, a small home health summary; `src/components/app/**`, the frontend pages, `src/prefs/schema.ts` |
| Bug Fixing | `tests/int/naming-fuzz.int.spec.ts` (at least 500 seeded patterns and names: every case returns within 50 ms, throws only `NamingError`, and the matcher is linear), `tests/e2e/naming-audits.e2e.spec.ts` |
| Optimizer | Review only: the naming pass over 50k files under 5 s, and A3 over 50k under 3 s. Report numbers to the lead |
| Lead | `src/model/filterSchema.ts` (adds the filter field `naming`), registering collections in `src/payload.config.ts`, migration review, this file |

## N1. Naming schemas

### 1. Format (`src/naming/schema.ts`, Zod, versioned)

```jsonc
{ "schema": 1,
  "rules": [{
    "id": "textures", "description": "Textures: T_<Asset>_<Map>",
    "scope": { "folders": ["Art/**"], "classes": ["texture"], "extensions": [] },
    "pattern": "T_{asset:pascal}_{map:D|N|R|M|AO}.{ext:png|tga}",
    "chars": "ascii-safe", "maxLength": 64, "severity": "warning" }] }
```

- At most 200 rules, patterns of at most 256 characters, and 40 tokens per pattern. A rule matches if any of its folder globs matches (the globs reuse the ignore matcher's glob code) and its class or extension does. The first matching rule wins.
- `chars` is one of `ascii-safe` (`A–Z a–z 0–9 _ - .`), `ascii` or `any`.

### 2. Pattern language (`src/naming/compile.ts`)

- **Tokens:**
  - `{name:style}`, with style one of `snake kebab pascal camel lower upper any`;
  - `{name:#}`, where the `#` count is the minimum padding and a literal prefix or suffix is allowed, as in `LOD#` or `v###`;
  - `{name:a|b|c}`;
  - an optional `?` after the name.
- Everything else is literal. `\{` and `\}` escape a brace.
- The compiler produces a deterministic left-to-right matcher with no backtracking. It may use an internal generated regex **only if** every quantifier is possessive-equivalent, meaning adjacent tokens can't match the same characters ambiguously. If two adjacent tokens could overlap, for example `{a:any}{b:any}`, the compiler rejects the pattern with a clear message. Errors are `NamingError` with a column position.
- Matching is case-sensitive, except extensions, which match case-insensitively. Names are matched in NFC.
- **Token names GameGrid reads:** `asset` is the asset's name, `version` a version marker and `type` the asset's type (one of its eight types). Create asset in Files fills its name and type from them (src/naming/assetFromFiles.ts); any other token name is just a name.

### 3. Evaluation

- `evaluateName(path, fileClass, schema)` returns `{ ruleId?, status: 'pass' | 'fail' | 'not-covered', problems: { code, message }[], parsed: Record<string, string>, suggestion?: string }`.
- Problem codes: `pattern`, `chars`, `length`, `case`, `separator`, `padding`, `choice`.
- `suggest()` only offers a name when the fix is mechanical: case conversion, spaces or wrong separators to the rule's separator, or zero-padding. Otherwise there's no suggestion.
- **Indexer hook:** after each reconcile, evaluate changed files. When the schema changes, re-evaluate all files as a background job. The result is stored in file metadata under `naming`, with the derived tags `naming-error` and `naming-warning`; user overrides win.
- **Learn from my files** (stretch): `proposeRule(folder)` looks at up to 2,000 names and proposes one rule (separator, case style, numeric suffix padding). It is only ever a proposal.

### 4. Where it's stored

- **In GameGrid:** `projects.settings.naming` (the field already exists and is unused). Validated on save.
- **In the repo:** `src/storage/projectConfig.ts` reads `.gamegrid/naming.json` at a source root: at most 256 KiB, no links followed, parsed as JSON and then Zod-checked. If it exists and is valid, it's the active schema, and the editor shows it read-only with "From the repo". If it's invalid, the UI shows the error and the GameGrid schema is used. It's re-read when the watcher sees that file change.
- **Presets:** stored per profile in prefs under `naming.presets` (a name plus a schema, at most 50). Import and export use the same JSON format. Import validates and never runs anything.

### 5. Routes

- `GET /naming/schema?project=`: returns `{ active, source: 'repo' | 'app', appSchema, repoError? }`.
- `PUT /naming/schema?project=`: same-origin. Refused with 409 when the repo file is active.
- `POST /naming/preview`: same-origin, read-only. Takes `{ project, rule }` and returns `{ matched, passed, failed, samples: [{ path, problems, suggestion }] (20) }` within 2 s for 50k files.
- `POST /naming/propose`: same-origin. Takes `{ sourceId, folder }`.

## N2. Audit framework and first audits

### 6. Framework (`src/audits/`)

- The registry: `Audit { id, title, question, cheap: boolean, params: ZodSchema, run(ctx): AsyncIterable<Finding> }`.
- `Finding { fileId?, path (relative to source), severity, code, message, suggestion?, data? }`.
- Runs go through the job queue (a new job kind `audit`, priority 2, which pauses while the app is busy).
- The `audit-runs` collection stores `{ auditId, project, params, startedAt, finishedAt, counts{error,warning,info}, findings[] (cap 10,000), truncated, status }`.
- **Compare with last run:** a finding's key is `auditId + code + path`. Each finding is marked `new`, `still` or `fixed`, and the fixed ones from the previous run are listed separately.
- The `audit-waivers` collection: `{ auditId, code, fileId, checksum, reason (1–200), at }`. A waiver hides its finding while the file's checksum is unchanged.
- **Exports:**
  - `GET /runtime/audits/runs/:id/export?format=md|csv`: paths stay relative, and absolute paths are included only with `&absolute=1`.
  - CSV cells beginning `= + - @` get a leading `'` (formula-injection guard).
- **Other routes:**
  - `GET /runtime/audits` lists audits with their last run.
  - `POST /runtime/audits/:id/run` (same-origin) starts a run.
  - `GET /runtime/audits/runs/:id?status=&code=&cursor=`.
  - `POST` and `DELETE /runtime/audits/waivers` (same-origin).
- "After each scan" is allowed only for audits marked `cheap`. It's a per-project toggle in `projects.settings.audits`.

### 7. First audits

| Id | Checks | Severity |
|---|---|---|
| `naming` (cheap) | Every file whose naming status is `fail` (severity from its rule). `not-covered` counts are reported as info, one finding per folder rather than per file | rule's own |
| `portability` (cheap) | Names that differ only by case within a folder; Windows-reserved stems (`CON PRN AUX NUL COM1–9 LPT1–9`, any extension); trailing dot or space; any of `< > : " \| ? *` or control characters; full path over 260 characters (as on Windows, the source root plus the relative path); a segment over 255 bytes; non-ASCII (info) | error / warning / info as listed in code |
| `duplicates` | Groups by checksum with at least 2 files (size > 0), giving the group size and wasted bytes. Code files are included by path and checksum only | info |
| `large-files` (cheap) | Over a threshold per class. Defaults are 50 MB (image, texture), 200 MB (mesh), 500 MB (video, other), stored in `projects.settings.audits.largeFiles`. Plus the top 20 folders by bytes | warning |

## Gate

- Unit tests for the compiler (every token, escapes, rejected ambiguous patterns, NFC), the evaluator, the suggester, the repo-file reader (size cap, invalid JSON, links), each audit, compare-with-last-run, waivers and the CSV guard.
- Bug Fixing's fuzz, as listed above.
- E2E against the packaged app:
  - create a rule in the editor, see the live preview counts, and see the badge on a failing file with a copyable suggestion;
  - a `.gamegrid/naming.json` in a fixture source locks the editor and wins;
  - export and import a preset;
  - run the portability audit, see findings, waive one, rerun, and see it hidden and the counts change;
  - export the run as CSV and MD;
  - before and after the run, a snapshot of the fixture folder is unchanged (readOnlyGuard).
- Optimizer's performance numbers.
- The full gate: `npm run ci:local`.
