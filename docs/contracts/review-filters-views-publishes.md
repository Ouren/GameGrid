# Contract: review status, stacked filters, saved views, published outputs

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/data-model.md](../architecture/data-model.md), [docs/architecture/frontend.md](../architecture/frontend.md). Where they differ, the code and the architecture page win.

Owner request 2026-11-24: build the top four proposals from `docs/research/shotgrid-gaps.md` (our own design; nothing copied from ShotGrid). The lead owns this file. Branch: `v1/shotgrid-top4`. No new dependencies.

## Who writes what

| Session | Files |
|---|---|
| File IO | collections + migration (`src/collections/Review.ts`), `src/model/review.ts`, `src/model/publish.ts`, `src/model/filters.ts` (the filter evaluator), routes if any under `src/app/(frontend)/versions/**`, tests `tests/int/review*.int.spec.ts`, `tests/int/publish*.int.spec.ts`, `tests/int/filters*.int.spec.ts` |
| UX/UI | `src/components/app/**`, `src/app/(frontend)/**` pages (not File IO's routes), `src/prefs/schema.ts` (saved views) |
| Bug Fixing | `tests/e2e/review.e2e.spec.ts` and helpers |

No commits, no branch switching, no npm install. Same-origin guard (`assertSameOrigin`) on every mutating route. Run the five checks.

## 1. Review status per version (proposal 1)

- `versions` gains `reviewStatus`: `'pending' | 'needs-changes' | 'approved'`, default `pending`.
- New collection `version-reviews` (append-only history): `version` (rel), `status`, `note` (text, capped at 4,000 chars), `profile` (rel, nullable), `at`. REST read-only; written only through the model.
- `setReviewStatus(payload, versionId, status, { note?, profileId? })` writes a history row and updates `versions.reviewStatus` in one transaction. It is a no-op (no row) if the status and note are unchanged.
- A file's review status in the browser is the status of the newest version that includes that file (most recently created across all assets; ties go to the higher version number). Files in no version have none: for `review` and `published`, `is` and `contains` never match them, and `is-not` and `not-contains` always do.
- Limits are refused with a typed error, never silently dropped: a 51st saved view, a 21st filter clause.
- UI: status shown as icon + word + colour (never colour alone), set from the version detail, history listed newest first.

## 2. Stacked filters with all/any and "not" (proposal 2)

```ts
type FilterField = 'name' | 'path' | 'type' | 'class' | 'tag' | 'status' | 'review' | 'published' | 'source'
type FilterOp = 'is' | 'is-not' | 'contains' | 'not-contains'
interface FilterClause { field: FilterField; op: FilterOp; value: string }
interface FilterGroup { mode: 'all' | 'any'; clauses: FilterClause[] }   // max 20 clauses, one level
```

- `filterGroupSchema` (Zod) and `matchesFilter(file, group)` live in `src/model/filters.ts`: one evaluator, used by the browser's server actions. `contains` is a case-insensitive substring match; `is` is case-insensitive equality; tags use effective tags (`effectiveTagsMany`). An empty group matches everything.
- UI: removable chips in the toolbar, an all/any switch and a "not" toggle per chip, all keyboard accessible. The filter state lives in the URL, so it survives a reload.

## 3. Saved views (proposal 3)

- `fileBrowser.savedViews` in the preferences schema: `{ id, name (1–60 chars), layout, sort, filters: FilterGroup, folder?: string }[]`, at most 50 per profile, names unique per profile.
- UI: save the current view, rename, delete, apply. The active view is marked; applying a view sets the URL state.
- Presentation (owner request, 2026-11-24): a single toolbar button opens a searchable, scrolling menu of saved views instead of an always-visible list. Delete asks for confirmation.

## 4. Published-output record (proposal 4; the lead's data-model decision)

- New collection `publishes`: `version` (rel), `file` (rel `files`), `note` (capped at 4,000), `profile` (rel, nullable), `publishedAt`, `checksumAtPublish` (the file's checksum at publish time), `supersedes` (rel `publishes`, nullable), `status`: `'current' | 'superseded'`. REST read-only; written only through the model. Never deleted.
- `publishFile(payload, { versionId, fileId, note?, profileId? })`: the file must belong to the version, be present and have a checksum. Publishing a file for a version that already has a current publish of the same file (same `sourceId` + `identityKey`; never matched by basename) supersedes it: the old row becomes `superseded` and the new row points to it. One transaction.
- `getPublishState(payload, fileIds)` returns per file `{ published: boolean, current?: publishId, changedSincePublish: boolean }`, where `changedSincePublish` is true when the file's checksum now differs from `checksumAtPublish` or the file is missing.
- UI: "Mark as published" on the version detail (with a note); a badge in the browser ("published", or "changed since publish" as a warning); publish history on the version page. The `published` filter field supports `is`/`is-not` with values `yes` and `changed`.

## 5. Gate

- Model tests: status changes and history, no-op when unchanged, rollback on failure, a file's review status comes from its newest version; the filter evaluator for every field × op, all vs any, the empty group and the schema limits; saved-view limits; publishing rules (membership, missing file, supersede, changed-since-publish after a content change, never deleted).
- Packaged-app e2e: set a version to needs-changes then approved and see the browser badge and history; build a 3-chip filter with `any` and a `not`, reload and keep it; save it as a view, switch profiles (the other profile doesn't see it), switch back and apply it; publish a file, modify it on disk, see "changed since publish".
