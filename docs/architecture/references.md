# References between files

An engine-neutral store for "this file refers to that file, of this kind", so that any analyzer can report references and any file page can show "Used by". Engines (Godot, GameMaker, others) only provide strings. Nothing in the tables, the module or the panel names an engine.

Checked against the code on the branch `v1.1/godot-links`, made from 9112dea (2026-12-03). The Godot analyzer (version 3) and the `godot-sidecar` analyzer report into it; the file-page panels and the used-by route are built; the e2e spec is written but not run.

## Main files

| File | What it does |
|---|---|
| `src/collections/References.ts` | `file-references` and `file-keys`: read-only over REST, written through the local API only |
| `src/migrations/20261203_120000_file_references.ts` | Both tables, their indexes, the `payload_locked_documents_rels` columns; `down()` drops them and keeps the older columns |
| `src/model/references.ts` | Validation, replace, resolution, relink, the two reads (`usedBy`, `usesOf`) and the kind labels |
| `src/analysis/types.ts` | `ReferenceOut`, `KeyOut`, and the optional `references` and `keys` of `AnalysisResult` |
| `src/analysis/runner.ts` | Stores what an analyzer returns, then resolves it |
| `src/runtime/index.ts` | Runs `relinkUnresolved` after each scan, in the same `link()` step as the export links |

## Tables

`file-references` (`file_references`), one row per reference: `sourceFileId` (indexed), `analyzer`, `kind`, `ordinal` (order inside the source), `targetFileId` (indexed; null while unresolved), `targetPath`, `targetKey`, `via` (`path`, `case`, `key`; null when unresolved), `ambiguous`. Composite index `(sourceFileId, analyzer)`.

`file-keys` (`file_keys`), one row per key a file declares: `writerFileId` (indexed; the file whose analysis wrote the row), `analyzer`, `key` (indexed), `ownerFileId` (indexed; the file the key identifies, null until resolved), `ownerPath`. Composite index `(writerFileId, analyzer)`. Not unique on `key`: copied packs repeat keys.

Ids are file record ids as text. File records are never deleted (a gone file becomes `missing`), so rows stay; reads only count a source whose record is `present`.

## Analyzer contract

`AnalysisResult.references?: ReferenceOut[]` and `keys?: KeyOut[]`.

- `undefined`: the analyzer does not emit that list; its rows stay. An analyzer that stops emitting references or keys after a version bump must return `[]` to retire its old rows.
- An array, even an empty one, replaces every row of that kind for (file, analyzer).
- `notApplicable` deletes both lists for (file, analyzer). A failed run changes nothing.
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

`REFERENCE_LIMITS = { perFile: 5000, keysPerFile: 50, path: 1024, key: 200, kind: 32 }`. `validateReference`, `validateKey`, `validateReferences` and `validateKeys` return cleaned values and drop, never repair or cut: a `..`, `.` or empty segment, a leading `/`, a backslash, a drive letter or scheme, a control character, an over-long value, a bad kind, or a reference with neither path nor key. Paths are stored NFC. Duplicates by (kind, path, key) collapse; the first stays. The result of a replace says how many entries were dropped and whether the per-file limit cut the list.

## Resolution

Per reference, in this order, within the referring file's folder source:

1. **Path.** The record is looked up by identity key, asking for both the case-sensitive and the case-folded form (the root's case sensitivity is not known here). An exact relPath gives `via = 'path'`; a case-folded match gives `'case'`. A record that is not present does not count.
2. **Key.** The owners of `targetKey` in `file-keys` that are present records of the same source. The owner whose folder shares the most leading folders with the referring file's folder wins (ties: the shorter path, then the lower one). `via = 'key'`; `ambiguous` when more than one distinct owner.
3. Otherwise unresolved (`targetFileId` null).

A key row's owner is its `ownerPath` resolved like a path, or the writer file itself when it has none.

`relinkUnresolved(payload, { signal, maxRows = 20000, pageSize = 500 })` runs after every scan as a queued `audit` job at priority 2 (it waits while the app is busy, and stopping the source cancels it). It looks, keyset-paged by id with a pause between pages, at key rows and references that have no target or whose target is no longer present, keys first. Only rows whose source file is present are read. The `maxRows` budget is shared equally between the four phases (keys without owner, keys whose owner is gone, then the same for references), and a phase that runs out resumes after its last row on the next run (the position is kept in memory), so rows that can never resolve do not starve the rest; `truncated` says the budget ran out. It updates only the rows that changed and counts, rather than throws on, a row it cannot resolve.

## Read API

- `usedBy(payload, targetFileId, { excludeKinds?, kinds?, limit = 50, afterId? })` returns `{ total, totalIsLowerBound, byKind, rows, nextAfterId? }`. It is an indexed lookup on `targetFileId`, never a scan of files, and only rows whose source is present count. At most 5000 reference rows are looked at per pass; if more exist, `totalIsLowerBound` is true. The counts always start from the first row; `afterId` pages the listing.
- `usesOf(payload, sourceFileId, { limit = 200 })` returns rows in analyzer, then `ordinal` order, each with a `state`: `ok`, `case`, `moved` (found by key although a path was given), `ambiguous`, `missing` (unresolved, or the target is not present) or `unknown-target` (the stored id no longer exists), and the target's `{ id, name, relPath, assetType, status }` or the stored `targetPath` and `targetKey`.
- `deleteForAnalyzer` and `deleteForFile` clean up. File records are not deleted today, so the runner uses `deleteForAnalyzer` (on `notApplicable`); call `deleteForFile` wherever a record ever is.

## Kind labels

Call `registerReferenceKind('scene-instance', { uses: 'Instances', usedBy: 'Instanced by' })` once at start-up. `referenceKindLabels(kind)` returns the wording, or the kind capitalised ("sub-resource" gives "Sub resource") for both when none is registered. The panel groups by kind and takes its headings from there, so an engine adds wording without touching the panel.

## The panels

`src/components/app/ReferencePanels.tsx` (server-rendered, engine-neutral) shows two lists on every file page, code files included (index data only; nothing is read).

- **Uses** (`usesOf`, up to 200): grouped by kind with `referenceKindLabels(kind).uses`, 20 per group and the rest under "Show all N". Each row is a link, the path, and a state as words plus a shape: `moved (found by id)`, `case differs`, `ambiguous`, `missing`. A target that is not there is text (its name and its path or key), never a link. Nothing is shown when the file refers to nothing.
- **Used by** (`usedBy`, kinds `import-of` and `uid-of` left out): grouped by kind with `.usedBy` wording, counts from `byKind`, 50 rows, `at least N` when `totalIsLowerBound`. "Show more" (`UsedByMore`) asks `GET /files/:id/used-by?after=<reference id>&limit=<1..100, default 50>`, which answers `{ rows, nextAfterId, total, totalIsLowerBound, byKind }` or a fixed error sentence (404 not found, 400 bad request, 500). The panel shows when the file has rows, refers to something, or has a Godot analysis row; otherwise it is left out (there is no cheap indexed test for "sits in an engine project"). With no rows it says: "Nothing indexed refers to this file. Code files are never read, so a script may still load it." It never says "unused".
- The Godot wording is registered once in `src/components/app/godotReferenceKinds.ts`. A source file with an `import-of` row gets an "Imported by Godot" card from its sidecar's `godot-sidecar` result.

The Godot card (`godotFactsView.ts`, `GodotFactsCard.tsx`) words the stored `godot` and `godot-sidecar` results, checked and capped like the Quake card; the scene analyzer stores `rootInstancesScene` for the "Inherited scene" row.

## Tests

`tests/int/references.int.spec.ts` (validation, a seeded random loop, replace semantics, resolution, relink, both reads, the runner with a stub analyzer) and `tests/int/references-migration.int.spec.ts` (up, down, up).


Known limits: a reference is re-resolved only while it is unresolved or its target is gone, so one resolved by key is not moved to a nearer owner that appears later, and one marked `moved` stays so after the file moves back to the written path until its source is analyzed again.
