# References between files

An engine-neutral store for "this file refers to that file, of this kind", so that any analyzer can report references and any file page can show "Used by". Engines (Godot, GameMaker, others) only provide strings. Nothing in the tables, the module or the panel names an engine.

Checked against the code at commit 4c6cdd3 (2026-12-05). The Godot (`godot` v7, `godot-shader` v1, `godot-sidecar` v2), GameMaker (`gamemaker` v6) and Unreal (`unreal` v3) analyzers report into it; the file-page panels, the `/files/:id/used-by` route, and the `missing-references` and `possibly-unused` audits read it.

## Main files

| File | What it does |
|---|---|
| `src/collections/References.ts` | `file-references` and `file-keys`: read-only over REST, written through the local API only |
| `src/migrations/20261203_120000_file_references.ts` | Both tables, their indexes, the `payload_locked_documents_rels` columns; `down()` drops them and keeps the older columns |
| `src/model/references.ts` | Validation, replace, resolution, relink, the two reads (`usedBy`, `usesOf`) and the kind labels |
| `src/analysis/types.ts` | `ReferenceOut`, `KeyOut`, and the optional `references` and `keys` of `AnalysisResult` |
| `src/analysis/runner.ts` | Stores what an analyzer returns, then resolves it |
| `src/runtime/sourceLifecycle.ts`, `src/runtime/relink.ts` | (`sourceLifecycle.ts` owns the order; it composes the schedulers of `relink.ts`.) After a scan with changes, in the `link()` step with the export links: `resolveArrived` (`resolveWaitingOn` for the files that arrived; the ids stay queued when it fails), then one `relinkUnresolved` job per source (`createRelinkScheduler`, key `references:relink:<source>`; a request while it runs queues one more pass). A `project.godot` that is added, removed or moved marks the source's Godot analyses (scenes and resources, `.uid` and `.import` sidecars) out of date (`invalidateAnalyses`). A file that is removed, or moved to a code name, is queued for analysis once, which retires what it wrote |

## Tables

`file-references` (`file_references`), one row per reference: `sourceFileId` (indexed), `analyzer`, `kind`, `ordinal` (order inside the source), `targetFileId` (indexed; null while unresolved), `targetPath` (indexed), `targetKey` (indexed), `via` (`path`, `case`, `key`; null when unresolved), `ambiguous`. Composite index `(sourceFileId, analyzer)`.

`file-keys` (`file_keys`), one row per key a file declares: `writerFileId` (indexed; the file whose analysis wrote the row), `analyzer`, `key` (indexed), `ownerFileId` (indexed; the file the key identifies, null until resolved), `ownerPath` (indexed; the targeted relink asks for rows by it). Composite index `(writerFileId, analyzer)`. Not unique on `key`: copied packs repeat keys.

Ids are file record ids as text. During scans, file records are never deleted (a gone file becomes `missing`), so rows stay and reads only count a source whose record is `present`; removing a folder source via `removeFolderSource()` (`src/model/folderSourceDelete.ts`) deletes that source's `file-references` and `file-keys` rows cleanly.

## Analyzer contract

`AnalysisResult.references?: ReferenceOut[]` and `keys?: KeyOut[]`.

- `undefined`: the analyzer does not emit that list; its rows stay. An analyzer that stops emitting references or keys after a version bump must return `[]` to retire its old rows.
- An array, even an empty one, replaces every row of that kind for (file, analyzer).
- `notApplicable` deletes both lists for (file, analyzer). A failed run changes nothing.
- If storing the lists fails on a file's first analysis, the error is written to the row that run created (it is not left looking done).
- The runner stores keys, then references, references in transactions of 400 rows (keys in one), right after the metadata row and the derived tags, and resolves each list after storing it. An analyzer that starts emitting lists must bump its `version`, or files that already have a stored result are not run again.

```ts
// An engine plugging in: strings only.
return {
  tags: [],
  metadata,
  references: [
    { kind: 'texture', targetPath: 'art/hero.png', targetKey: 'uid-1234' }, // the path wins; the key finds it after a move
    { kind: 'script', targetPath: 'code/hero.gd' }, // a code file may be a target: only its id is stored
  ],
  keys: [{ key: 'uid-5678' }], // this file is identified by that key
}
// A sidecar naming its source: keys: [{ key: 'uid-9', ownerPath: 'art/hero.png' }]
```

Paths are relative to the folder source's root, with forward slashes, no leading slash and no `..`. Kinds match `/^[a-z][a-z0-9-]{0,31}$/`.

## Validation and limits

`REFERENCE_LIMITS = { perFile: 5000, keysPerFile: 50, path: 1024, key: 200, kind: 32 }`. `validateReference`, `validateKey`, `validateReferences` and `validateKeys` return cleaned values and drop, never repair or cut: a `..`, `.` or empty segment, a leading `/`, a backslash, a drive letter or scheme, a control character, an over-long value, a bad kind, or a reference with neither path nor key. Paths are stored NFC. Duplicates by (kind, path, key) collapse; the first stays. A reference or key may carry an optional `scope`: a folder path (same rules as a path) inside which its key is unique, such as an engine project folder. The store keeps it inside the stored key (the scope, U+001F, then the key; `usesOf` shows the key without it), so a key resolves only to an owner declared with the same scope, with no schema change. Absent scope: the whole folder source. An invalid scope drops the entry. The result of a replace says how many entries were dropped and whether the per-file limit cut the list.

## Resolution

Per reference, in this order, within the referring file's folder source:

1. **Path.** The record is looked up by identity key, asking for both the case-sensitive and the case-folded form (the root's case sensitivity is not known here). An exact relPath gives `via = 'path'`. With no exact file, the folder source's present files are also searched by relPath, case-insensitively (one `like` query per chunk of 20 unresolved paths, read in id order a page at a time, up to 10 pages of 500, then an exact `toLowerCase` check per path, so unrelated substring matches cannot cut the real file off), so a reference written `tex.png` finds `Tex.png` on a case-sensitive root, where the identity key keeps the case. A case-folded match gives `'case'`, and `ambiguous` when more than one file matches that way (files that differ only in case; on a case-insensitive root the unique identity key allows only one, so it is never ambiguous there). Limits: SQLite folds only ASCII in `like`, so a case-only difference in a non-ASCII letter is not found; and paths with no exact file cost one bounded query per chunk of 20 on the folder source (not one each). A record that is not present does not count.
2. **Key.** The owners of `targetKey` in `file-keys` that are present records of the same source. The owner whose folder shares the most leading folders with the referring file's folder wins (ties: the shorter path, then the lower one). `via = 'key'`; `ambiguous` when more than one distinct owner.
3. Otherwise unresolved (`targetFileId` null).

A key row's owner is its `ownerPath` resolved like a path, or the writer file itself when it has none.

`resolveWaitingOn(payload, { fileIds?, keys?, signal?, pageSize? })` is the targeted pass: for files that appeared, came back or moved, and for keys that just got an owner, it re-resolves only the key rows whose owner path is one of the files, and the reference rows that point at one of them, name one of their paths, or name one of the keys ; every matching row is visited, 5000 at a time by id, and `signal` cancels it). The runner calls it after storing keys (so a scene analysed before its uid owner resolves) and after a file's keys go (an analyzer stops accepting it, drops a key, or the file goes missing: rows resolved through them read as unresolved again), and the runtime calls it for every file a scan added, restored or moved: as a queued `audit` job at priority 2 (key `references:arrived:<source>`, `createArrivedResolver`), not inline in the link step, and always, also when the full relink pass is due: that pass only visits rows with no target or a gone one and resumes from saved cursors, while the targeted pass also fixes rows that already point at a present file (a reference resolved by case moves to the exact file when it arrives). The arrived ids leave the set only after the lookup worked; duplicates merge. A reference resolved by key to an old location also moves to a new file at its written path, and `usesOf` reads `moved` or `case` from the target's current path, not from how the row was found.

`relinkUnresolved(payload, { signal, maxRows = 20000, pageSize = 500, sourceId? })` runs after a scan that added, moved, removed or restored a file (and after the first scan of a source; a plain content change does not start it, `needsFullRelink` in `src/runtime/relink.ts`) as a queued `audit` job at priority 2, one per source, limited to rows whose source file is in that folder source (it waits while the app is busy, and stopping a source cancels only its own job). It looks, keyset-paged by id with a pause between pages, at key rows and references that have no target or whose target is no longer present, keys first. Only rows whose source file is present are read. The `maxRows` budget is shared equally between the four phases (keys without owner, keys whose owner is gone, then the same for references), and a phase that runs out resumes after its last row on the next run (the position is kept in memory), so rows that can never resolve do not starve the rest; `truncated` says the budget ran out. It updates only the rows that changed and counts, rather than throws on, a row it cannot resolve.

## Read API

- `usedBy(payload, targetFileId, { excludeKinds?, kinds?, limit = 50, afterId? })` returns `{ total, totalIsLowerBound, byKind, rows, nextAfterId? }`. It is an indexed lookup on `targetFileId`, never a scan of files, and only rows whose source is present count. At most 5000 reference rows are looked at per pass; if more exist, `totalIsLowerBound` is true. The counts always start from the first row, also on a call with `afterId` (that call scans from the start for them, then lists the page).
- `usesOf(payload, sourceFileId, { limit = 200 })` returns rows in analyzer, then `ordinal` order, each with a `state`: `ok`, `case`, `moved` (found by key although a path was given), `ambiguous`, `missing` (unresolved, or the target is not present) or `unknown-target` (the stored id no longer exists), and the target's `{ id, name, relPath, assetType, status }` or the stored `targetPath` and `targetKey`.
- `deleteForAnalyzer` and `deleteForFile` clean up (`deleteForFile` returns the analyzers that have a metadata row for the file, not only those with reference or key rows). During scans, file records are marked `missing` rather than deleted (only removing an entire folder source deletes its rows via `removeFolderSource()`). The runner uses `deleteForAnalyzer` on `notApplicable` and when an analyzer stops accepting a renamed file (its tags, row and thumbnail go with them), and `deleteForFile` for a file that is `missing` (its analyses are marked out of date, so they run again when it returns). The analysis pass walks only present non-code files, so the runtime queues a removed file (or one renamed to a code name) once through `enqueueRetire` (its own job key, `retire:<id>`, so that it is never merged into a running analysis of the same file), and the runner retires it. A row stored before the location marker (`_relPath` in its data) existed is re-run by the analyzer version bump (now `godot` 7, `godot-sidecar` 2), not by the move check.
- **Stale results are dropped.** A run notes the source's invalidation generation (`invalidationMark`) before it reads anything. `invalidateAnalyses(deps, { sourceId, analyzer, exts, folders? })` records a generation for the folders it covers (`noteInvalidation`; the runtime also notes it the moment a `project.godot` change arrives) and marks only the stored analyses of files under those folders out of date. Right before it writes, a run checks that no later invalidation covers its file and that the file is still present, not code and at the same path; otherwise it stores nothing and reports `{ analyzer, error: 'superseded' }` (`SUPERSEDED`), and the runtime runs that file again. After its writes it checks once more: an invalidation that came in meanwhile sets the row's version to 0, and a file that went meanwhile is retired.
- A file whose path changes with the same bytes is analysed again: a result that emits references or keys stores the path it was built from in its data (`_relPath`, reserved).
- `usedBy` counts only rows of present sources against the 5000-row cap; rows of missing sources are skipped, with a read bound of ten times the cap.

## Kind labels

Call `registerReferenceKind('scene-instance', { uses: 'Instances', usedBy: 'Instanced by' })` once at start-up. `referenceKindLabels(kind)` returns the wording, or the kind capitalised ("sub-resource" gives "Sub resource") for both when none is registered. The panel groups by kind and takes its headings from there, so an engine adds wording without touching the panel.

## The panels

`src/components/app/ReferencePanels.tsx` (server-rendered, engine-neutral) shows two lists on every file page, code files included (index data only; nothing is read).

- **Uses** (`usesOf`, up to 200): grouped by kind with `referenceKindLabels(kind).uses`, 20 per group and the rest under "Show all N". Each row is a link, the path, and a state as words plus a shape: `moved (found by id)`, `case differs`, `ambiguous`, `missing`. A target that is not there is text (its name and its path or key), never a link. Nothing is shown when the file refers to nothing.
- **Used by** (`usedBy`, kinds `import-of`, `uid-of` and `meta-of` left out): grouped by kind with `.usedBy` wording, counts from `byKind`, 50 rows, `at least N` when `totalIsLowerBound`. "Show more" (`UsedByMore`) asks `GET /files/:id/used-by?after=<reference id>&limit=<1..100, default 50>`, which answers `{ rows, nextAfterId, total, totalIsLowerBound, byKind }` or a fixed error sentence (404 not found, 400 bad request, 500). The panel shows when the file has rows, refers to something, or has a Godot/Unity analysis row; otherwise it is left out (there is no cheap indexed test for "sits in an engine project"). With no rows it says: "Nothing indexed refers to this file. Code files are never read, so a script may still load it." It never says "unused".
- The Godot wording is registered once in `src/components/app/godotReferenceKinds.ts`, and Unity wording in `src/analysis/unityKinds.ts`. A source file with an `import-of` row gets an "Imported by Godot" card from its sidecar's `godot-sidecar` result; a file with a `meta-of` row gets an "Imported by Unity" card from its `.meta` `unity-meta` result.
- **Interactive graph** (`src/model/dependencyGraph.ts`, `GET /files/:id/graph`, `src/components/app/DependencyGraph.tsx`): lazy-loaded multi-hop upstream and downstream SVG explorer (`1–3` hops, `Both` / `Impact` / `Uses` filter, zoom controls, hover neighborhood highlight, and missing target distinction).

The Godot card (`godotFactsView.ts`, `GodotFactsCard.tsx`) words the stored `godot` and `godot-sidecar` results, checked and capped like the Quake card; the scene analyzer stores `rootInstancesScene` for the "Inherited scene" row, and `rejectedReferences` (a count of `res://` paths with a hidden, bidi or unsafe character, shown as a warning) instead of dropping them silently. Godot uids are scoped to the nearest `project.godot` folder (the `scope` of the key and of each reference to it), so two projects in one source never resolve to each other's files; the `godot-sidecar` analyzer (version 2) scopes its keys the same way.

## Tests

`tests/int/references.int.spec.ts` (validation, a seeded random loop, replace semantics, resolution, relink, both reads, the runner with a stub analyzer), `tests/int/references-migration.int.spec.ts` (up, down, up), `tests/int/godot-links-ui.int.spec.ts`, and packaged e2e `tests/e2e/godot-links.e2e.spec.ts` and `godot-material-shader.e2e.spec.ts`.


Known limits: a reference is re-resolved only while it is unresolved or its target is gone, or when a file arrives, moves or declares its key (the targeted pass), so one resolved by key is not moved to a nearer owner that appears later; a case-only difference between a written path and a new file at it is not found by the targeted pass (the periodic relink only revisits unresolved rows).
