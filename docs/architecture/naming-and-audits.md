# Naming schemas and audits

Naming checks every indexed file name against a project's rules; audits answer questions about a project (naming, portability, duplicates, large files, missing references, possibly unused files, and stale exports) from the index. **Both are read-only on user folders: they only report and suggest. Nothing is renamed, moved, written or deleted, and a suggestion is text for the user to copy.** Checked against the code at commit 4c6cdd3 (2026-12-05).

The one file read from a user folder is `.gamegrid/naming.json`. Everything else comes from the index in SQLite. Results are written only to GameGrid's own database.

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/naming/schema.ts` | Zod schema of the naming JSON (`namingSchema`, `namingRuleSchema`), `parseNamingSchema()`, `schemaIssues()` | `active.ts`, `http.ts`, `propose.ts`, `src/prefs/schema.ts` (presets), `src/components/app/NamingSettings.tsx` |
| `src/naming/compile.ts` | Our own pattern parser and matcher: `parsePattern()`, `compilePattern()`, `NamingError` | `schema.ts` (validation), `evaluate.ts`, `src/components/app/namingDraft.ts` |
| `src/naming/evaluate.ts` | `prepareRule()` (scope), `checkName()`, `passes()`, `evaluateName()` | `pass.ts`, `http.ts`, `propose.ts`, `src/audits/naming.ts` |
| `src/naming/suggest.ts` | `rebuildName()`, `toStyle()`, `ruleSeparator()`: a mechanical fix, or none | `evaluate.ts` `checkName()` |
| `src/naming/classes.ts` | `classesOf()`, `extensionOf()`: scope classes from extension and indexer class; no file is opened | `evaluate.ts`, `src/audits/largeFiles.ts` |
| `src/naming/active.ts` | `getActiveSchema()`: repo file or app schema. Also `findProject()`, `projectSources()` | `pass.ts`, `http.ts`, `src/audits/*`, `src/components/app/loadNamingView.ts` |
| `src/naming/pass.ts` | `namingPass()` over one folder source; `requestNamingPass()` after a schema change; `announceNaming()` | `src/runtime/sourceLifecycle.ts` `checkNaming()`, `http.ts`, `src/audits/projectMove.ts` |
| `src/naming/facts.ts` | `namingFactsFor()`, `namingFactsAll()`: stored verdicts for filters | `src/model/filters.ts` (`naming` filter field) |
| `src/naming/propose.ts` | `proposeRule()`: "learn from my files", one proposed rule | `http.ts` `handlePropose()` |
| `src/naming/http.ts` | Route handlers for `/naming/schema`, `/naming/preview`, `/naming/propose` | `src/app/(frontend)/naming/*/route.ts` |
| `src/storage/projectConfig.ts` | `readRepoNaming()`: reads `.gamegrid/naming.json` through a mounted root | `active.ts` |
| `src/audits/types.ts` | `Audit`, `Finding`, `AuditContext`, run shapes | all of `src/audits` |
| `src/audits/registry.ts` | `AUDITS` = naming, portability, duplicates, large-files, budgets, missing-references, possibly-unused, stale-exports; `findAudit()` | `run.ts`, `waivers.ts`, `export.ts` |
| `src/audits/run.ts` | `startAudit()`, `execute()`, compare with last run, `loadRun()`, `runPage()`, `listAudits()`, `runAfterScan()`, `markRunsStale()` | `http.ts`, `src/runtime/sourceLifecycle.ts`, `projectMove.ts` |
| `src/audits/store.ts` | Plain-SQL chunked storage of a run's lists: `saveResult()`, `readRunList()`, `deleteRuns()`, `setRunsStale()` | `run.ts` |
| `src/audits/waivers.ts` | `addWaiver()`, `removeWaiver()`, `listWaivers()`, `waiversFor()`, `fingerprint()` | `http.ts`, `run.ts` |
| `src/audits/export.ts` | `exportRun()` to Markdown or CSV; `csvCell()` | `http.ts` `handleExport()` |
| `src/audits/http.ts` | Route handlers under `/runtime/audits` | `src/app/(frontend)/runtime/audits/**/route.ts` |
| `src/audits/naming.ts` | Audit `naming` (A1, cheap) | registry |
| `src/audits/portability.ts` | Audit `portability` (A2, cheap) | registry |
| `src/audits/duplicates.ts` | Audit `duplicates` (A3, not cheap) | registry |
| `src/audits/missingReferences.ts` | Audit `missing-references` (A4, not cheap) | registry |
| `src/audits/possiblyUnused.ts` | Audit `possibly-unused` (A5, not cheap; skips script-reading engine folders) | registry |
| `src/audits/largeFiles.ts` | Audit `large-files` (A8, cheap) | registry |
| `src/audits/budgets.ts` | Audit `budgets` (soft-warn triangle/material/bone/LOD/VRAM/duration/size budgets against `.gamegrid/budgets.json` + local overrides, waiveable) | registry |
| `src/audits/staleExports.ts` | Audit `stale-exports` (A9, cheap) | registry |
| `src/audits/util.ts` | `yieldNow()`: cooperative event-loop yield + abort check | `missingReferences.ts`, `possiblyUnused.ts`, `staleExports.ts` |
| `src/audits/projectMove.ts` | Not an audit: when a folder source changes project, re-runs naming, marks runs stale, re-runs after-scan audits | `src/runtime/index.ts` (folder-sources change hook) |
| `src/audits/collections.ts` | Collections `audit-runs`, `audit-run-chunks`, `audit-waivers`, all REST read-only | `src/payload.config.ts` |

## How data flows

**Which schema applies** (`active.ts` `getActiveSchema()`): for each folder source of the project, oldest first, `readRepoNaming()` reads `.gamegrid/naming.json`. The first valid one wins (`source: 'repo'`). Otherwise the app schema in `projects.settings.naming` is used. An invalid repo file gives `repoError`; an invalid stored schema gives `appError` and is ignored.

**Patterns** (`compile.ts`): tokens `{name:style}` (snake, kebab, pascal, camel, lower, upper, any), `{name:#}` with padding and literal prefix or suffix (`LOD#`), `{name:a|b}`, optional `{name?:...}`; `\{ \} \\` escape. `parsePattern()` refuses `/`, bad escapes, duplicate names and adjacent tokens that could split a name two ways (`checkAmbiguity()`). Matching is a Pike VM (`run()`) over the NFC name: it keeps every state at once and never backtracks. Extensions match case-insensitively.

**Evaluating one name** (`evaluate.ts`): the first rule whose scope covers the path decides (folder globs via `buildIgnoreMatcher()`, then extensions, then classes). `checkName()` reports `pattern`, `case`, `separator`, `padding`, `choice`, `chars`, `length` problems by re-matching with loosened rules (`Relax`). `rebuildName()` (`suggest.ts`) offers a name only when case, separators or padding fix it, and only if the result passes the whole rule.

**The naming pass** (`pass.ts` `namingPass()`):
1. Triggered after every reconcile by `src/runtime/sourceLifecycle.ts` `checkNaming()` (changed files only, if the schema hash is the same; else all), after a schema save by `requestNamingPass()`, and after a project move.
2. Runs as a job of kind `audit`, priority 2, in the job queue (`src/jobs/queue.ts`: limit 1, CPU job). One pass per source at a time.
3. Reads `files` rows a page at a time with plain SQL and pauses between pages and every `CHECK_SLICE = 500` names.
4. A cache key (sha1 of schema hash, class, path) skips files whose result is unchanged.
5. Writes in batches of `WRITE_BATCH = 200` files per transaction: `file_metadata` rows with analyzer `naming`, the `files.naming_status` and `naming_severity` columns, and derived tags `naming-error` / `naming-warning` (a failure with severity `info` gets no tag). User tag overrides are not touched.
6. `announceNaming()` publishes a `fileChanged` event so pages refetch.

**Routes** (`src/naming/http.ts`):
- `GET /naming/schema?project=`: the `ActiveSchema`.
- `PUT /naming/schema?project=`: same-origin; 409 when the repo file is active; 400 with issues if invalid; saves via `updateProjectSetting()` (`src/storage`) and queues a full pass if the active schema changed.
- `POST /naming/preview`: same-origin, read-only. Counts matched, passed and failed over the index; explains the first `PREVIEW_SAMPLES = 20` failures in path order.
- `POST /naming/propose`: same-origin. Takes `{ sourceId, folder }`, reads up to `MAX_PROPOSE_NAMES = 2000` indexed non-code names under that folder, and returns `proposeRule()`'s proposal. Nothing is saved.

**An audit run** (`run.ts`):
1. `POST /runtime/audits/:id/run` (same-origin) calls `startAudit()`: validates params with the audit's Zod schema, creates an `audit-runs` row `queued`, and enqueues `execute()` as an `audit` job, priority 2. A queued run with the same params is reused.
2. `execute()` loads the project's present files once (`loadFiles()`, plain SQL, paged), sorted by path, and iterates `audit.run(ctx)`.
3. Each finding gets `findingKey()` = sha1 of audit id, code, source id and path. Keys of the previous done run decide `new` or `still`; previous findings not seen now become `fixed`.
4. Findings are sorted worst first and capped at `MAX_FINDINGS = 10_000` (`truncated` set). Keys are kept in full for the next comparison.
5. `saveResult()` writes findings, fixed and keys in `audit-run-chunks` (500, 500 and 5000 items per row), each its own short transaction, then marks the run `done`.
6. `prune()` keeps the newest `KEEP_RUNS = 20` finished runs per audit and project.
7. After each reconcile that changed something, `runAfterScan()` starts the cheap audits listed in `projects.settings.audits.afterScan`.

**Reading results** (`src/audits/http.ts`): `GET /runtime/audits?project=` (list with last run), `GET /runtime/audits/runs/:id?status=&severity=&code=&cursor=` (pages of `PAGE_SIZE = 200`), `GET /runtime/audits/runs/:id/export?format=md|csv[&absolute=1]`, `GET|POST|DELETE /runtime/audits/waivers`, `DELETE /runtime/audits/waivers/:id`. Writes call `assertSameOrigin()`.

**Waivers** (`waivers.ts`): a waiver names audit, code and file id, a reason of 1 to `MAX_REASON = 200` characters, and the file's `fingerprint()` (checksum, or `size:mtime` when there is none). It hides the finding only while the fingerprint is unchanged. Findings without a file id cannot be waived.

**The audits**:
- `naming`: one `naming-fail` finding per failing file, with the rule's severity and the suggestion; `naming-not-covered` info per folder; `naming-no-schema` if there are no rules. Skips `.gamegrid/`.
- `portability`: for each file and folder segment, once: `reserved-name`, `trailing-dot-space`, `invalid-char`, `segment-too-long` (over `MAX_SEGMENT_BYTES = 255` UTF-8 bytes) as errors; `non-ascii` as info; `case-collision` (same folder, NFC lower-case equal) as error; `path-too-long` (root length on this OS plus relative path over `MAX_FULL_PATH = 260`) as warning.
- `duplicates`: groups by checksum and size, size over 0, two or more files; one info finding per file, most wasted bytes first. Code files are included by path and checksum only.
- `missing-references` (A4): queries `usesOf()` (`src/model/references.ts`) per file (yielding every 200 files) and emits a `missing-reference` warning for each unresolved `state === 'missing'` target (`kind`, `targetPath`, `targetKey`).
- `possibly-unused` (A5): queries `usedBy(..., { excludeKinds: SIDECAR_KINDS, limit: 1 })` per file and emits a `possibly-unused` info finding when `total === 0`. Strictly skips any file inside a Godot, Unity, GameMaker or Unreal project folder (`SCRIPT_READING_ENGINES` / `underScriptEngine()` via `engineMarker()`), because scripts are never parsed so absence of an indexed reference proves nothing there.
- `large-files` (A8): warning when a file is over the limit for its kind (`DEFAULT_LIMITS` in MB: image 50, texture 50, mesh 200, video 500, other 500; project values in `projects.settings.audits.largeFiles`, then run params); plus `folder-size` info for the `TOP_FOLDERS = 20` biggest folders.
- `budgets`: soft-warn audit evaluating `fileSpecsFor()` (triangles, material slots, bones, missing LODs, texture dimensions/VRAM, audio duration, video/audio size) against `.gamegrid/budgets.json` merged with local `projects.settings.budgets` overrides (`never` hard-blocks Approve/Publish; waiveable cleanly).
- `stale-exports` (A9, cheap): looks up the `stale-export` derived tag (`effectiveTagNamesFor(..., [{ value: STALE_TAG, exact: true }])`) and emits a `stale-export` warning for each present file whose authoring source is newer.

## Invariants and limits

- Read-only on user folders: audits read the index only (`types.ts`: "it never changes a file"); the naming pass reads only `.gamegrid/naming.json` (`pass.ts` header). Exports are returned as responses; the server writes no file (`export.ts`).
- No user regex and no `eval`: patterns are compiled by `compile.ts`; schema text is only checked, never run (`schema.ts` header).
- No code file is opened or parsed. `classesOf()` uses extension and indexer class; code appears in findings by path and checksum only.
- `.gamegrid/naming.json` (`projectConfig.ts`): at most `MAX_REPO_CONFIG_BYTES = 256 KiB`, UTF-8, JSON; neither the folder nor the file may be a link; errors are fixed text, never a path or file content. Read through `src/storage` (`MountedRoot.readBytes`), inside `check:fs-boundary`.
- Exports keep paths relative unless `absolute=1`. `csvCell()` prefixes `'` to cells starting with `= + - @`, tab or return. Markdown text goes through `escapeMarkdown()`.
- Collections `audit-runs`, `audit-run-chunks`, `audit-waivers` are REST read-only (`collections.ts`).
- Schema caps (`schema.ts`): `MAX_RULES = 200`, `MAX_SCOPE_ENTRIES = 50`, rule id 1-64 chars, description 500, `maxLength` 1-255, default severity `warning`, default chars `ascii-safe`.
- Pattern caps (`compile.ts`): `MAX_PATTERN_LENGTH = 256`, `MAX_TOKENS = 40`, `MAX_CHOICES = 40`, `MAX_CHOICE_LENGTH = 40`, `MAX_PADDING = 20`; names over `MAX_NAME_CHARS = 1024` never match.
- Presets: per profile in prefs, at most 50 (`src/prefs/schema.ts` `cleanPresets()`).

## How it is tested

- `tests/int/naming.int.spec.ts`: compiler, evaluator, suggester, schema. `tests/int/naming-default-severity.int.spec.ts`.
- `tests/int/naming-fuzz.int.spec.ts`: 1500 seeded cases, each within 50 ms, only `NamingError` thrown, and linear step counts when the name doubles.
- `tests/int/audits.int.spec.ts` and `tests/int/n3-audits.int.spec.ts`: naming pass and its tag rows, `readRepoNaming()`, naming routes, run compare and waivers, chunked storage, pruning, after-scan audits, routes and cross-origin refusal, waiver paging, project move, `csvCell()`, each audit (including A4 `missing-references`, A5 `possibly-unused` skipping Godot/Unity/GameMaker/Unreal folders, and A9 `stale-exports`), and 50k-file timings (preview within 2 s, duplicates under 3 s).
- `tests/int/ui-naming.int.spec.ts`, `project-settings.int.spec.ts`, `source-default-project.int.spec.ts`.
- e2e: `tests/e2e/naming-audits.e2e.spec.ts`, with a `readOnlyGuard` snapshot of the fixture folder before and after.

## Known gaps

- Seven audits exist in `registry.ts` (A1–A5, A8, A9). Other audit ids from the original plan (A6, A7) are not built.
- `proposeRule()` reads names from the whole folder subtree (prefix match on `rel_path`), not just the folder itself.
- A naming-pass result whose file moved to another source is "left to its own source" (`pass.ts` comment); whether it is ever cleaned up is **(unverified)**.
- Contract performance targets "naming pass over 50k under 5 s" are only reported by the 50k test, not asserted **(unverified)**.

**Where the code differs from [docs/contracts/naming-and-audits.md](../contracts/naming-and-audits.md):**
- Matching uses a Pike VM, never a generated regex (the contract allowed one under conditions).
- A finding's key includes the source id (`auditId + code + sourceId + path`), not only `auditId + code + path`.
- Run lists live in a separate `audit-run-chunks` collection; runs also store `keys`, `fixed`, `error` and `stale`, and only 20 runs are kept.
- A waiver's `checksum` is a fingerprint: the checksum, or size and time when there is none.
- Duplicates group by checksum and size, not checksum alone.
- Naming verdicts are also stored as columns `files.naming_status` / `naming_severity` (migration `src/migrations/20261125_043130_files_naming_columns.ts`); info-severity failures get no tag.
- Routes add `severity=` on run pages, `GET /runtime/audits/waivers` (list) and `DELETE /runtime/audits/waivers/:id`.
- `proposeRule()` takes a list of names; the route takes `{ sourceId, folder }`.
- `portability` also flags folders, not only files, and reports `case-collision` as an error.

## Related docs

- [Contract: naming schemas and audits](../contracts/naming-and-audits.md)
- [File IO area](../areas/file-io.md), [UX/UI area](../areas/ux-ui.md)
- [Security model for agent access](../agents/security.md)
- [Scripts](scripts.md) (`check:fs-boundary`, `check:no-code-parsing`)
