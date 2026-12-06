# Data model

The Payload collections that hold GameGrid's data, the model functions in `src/model/` that enforce the rules no single collection can, and how the schema is built from migrations. Checked against the code at commit b8a6e26 (2026-12-06).

What each entity means to a user is in [../agents/concepts.md](../agents/concepts.md) and [../context.md §4](../context.md#4-data-model-outline). This page covers how they are stored and guarded.

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/payload.config.ts` | Registers every collection, the SQLite adapter (WAL on, `busyTimeout`, transactions on, `push: false`), GraphQL off, and `onInit` (database wrappers, then `migrate()`, then the runtime) | Payload, the Next.js server |
| `src/collections/Projects.ts` | `projects`; refuses delete while tasks, milestones or labels point at it (`refuseWhileTracked`) | Payload |
| `src/collections/Files.ts`, `FileEvents.ts`, `FileMetadata.ts` | The file index, its append-only history, analyzer output | Written by the indexer, the analysis runner and `src/naming/pass.ts` |
| `src/collections/References.ts`, `ClipLinks.ts` | `file-references`, `file-keys` (engine-neutral references and keys; see [references.md](references.md)); `clip-links` (user-chosen or rejected external animation clip pairings per model) | Written by `src/model/references.ts` and `src/preview/clipMatches.ts` |
| `src/collections/Git.ts` | `git-repos`, `git-commits` | Written by `src/git` |
| `src/collections/Model.ts` | `folder-sources`, `assets`, `versions`, `tasks`, `notes`, `field-definitions`, `tags`, `tag-assignments`, `tag-overrides` | Payload; hooks call `src/model/*` and `src/tasks/hooks` |
| `src/collections/Review.ts` | `version-reviews`, `publishes` | Written by `src/model/review.ts`, `publish.ts` |
| `src/collections/TaskCollections.ts` | `milestones`, `task-labels`, `task-events`, plus `assignTaskRef` | Payload; rules in `src/tasks` |
| `src/collections/TaskSync.ts` | `task-connections`, `remote-items`, `task-links`, `task-link-comments`, plus the `taskSyncCascades` schema hook | Written by `src/tasks` |
| `src/collections/Profiles.ts` | `profiles` (see [prefs-and-profiles.md](prefs-and-profiles.md)) | Payload, `src/profiles` |
| `src/collections/Users.ts` | `users`, Payload's built-in auth collection for the admin panel | Payload admin |
| `src/audits/collections.ts` | `audit-runs`, `audit-run-chunks`, `audit-waivers` (outside this segment; listed for completeness) | `src/audits` |
| `src/model/index.ts` | Re-exports the model modules below (not `tx.ts`, `folderSourceDelete.ts` or the two schema files directly) | Server code |
| `src/model/tx.ts` | Shared `inTransaction()`, `txDb(payload, req)`, and `chunked()` transaction helpers (imported by `tags.ts`, `reconcile.ts`, `folderSourceDelete.ts`, `audits/store.ts`, and `entityLifecycle.ts`) | `src/model/*`, `src/audits/store.ts`, `src/indexer/reconcile.ts` |
| `src/model/entityLifecycle.ts` | Transactional `createAssetWithV1`, `recordNextVersion`, `addFilesToVersion`, `removeFileFromVersion`, count-guarded `deleteVersion`/`deleteAsset`, `projectCountsFor`, `projectOverviewData`, and `reallyDeleteProject` (revokes tracker grants pre-tx, unassigns folders, deletes project-scoped rows nulling `notes.parent_id`/`publishes.supersedes_id` first, leaves `Projects.ts` `refuseWhileTracked` intact, recreates `"My project"` when deleting the last project) | `src/components/app/{entityActions,assetActions,projectActions}.tsx` |
| `src/model/folderSourceDelete.ts` | `previewFolderSourceRemoval()`, `removeFolderSource()`: stops the source's watcher/scan before the transaction, deletes indexed/derived DB rows owned by the source while preserving `assets`, `versions` and `tasks` (stripping links to removed files), resets shared file mounts and never touches disk | `/runtime/folder-sources/:id` (`src/app/(frontend)/runtime/folder-sources/[id]/route.ts`) |
| `src/migrations/index.ts`, `src/migrations/manifest.ts` | Ordered migrations and `EXPECTED_MIGRATIONS` manifest used by `ensureMigrated()` (`src/lib/fastMigrate.ts`) | `onInit` in `payload.config.ts` |

## Collections

Access is one of two patterns. **Open**: read, create, update and delete all return true. **Read-only**: read only; the app writes through the local API, which ignores access rules. v1 has one user and no login, so open is safe only behind the request guard in `src/proxy.ts` (Host allowlist, same-origin writes; see [../agents/security.md](../agents/security.md)).

| Slug | Access | Hooks and rules (source) |
|---|---|---|
| `projects` | open | `customFieldsHook('projects')`; optional `defaultConnection` and `defaultRepo` for online-first task creation; `refuseWhileTracked` before delete |
| `folder-sources` | open | Validates `mappings` (`mappingsSchema`, per-OS, at least one) and `ignore`; refuses a root that is or sits inside the app's data (`rootHoldsAppData`); `defaultSourceProject`; `afterChange`/`afterDelete` added by `withRuntimeHooks` |
| `files` | read-only | Unique `(sourceId, identityKey)`; `namingStatus`/`namingSeverity` copied from the naming result |
| `file-events` | read-only | Append-only by access; types `added`, `changed`, `moved`, `removed`, `restored` |
| `file-metadata` | read-only | Unique `(fileRecordId, analyzer)` |
| `file-references`, `file-keys` | read-only | `file-references` is indexed on `sourceFileId`, `targetFileId` and `(sourceFileId, analyzer)`; `file-keys` on `writerFileId`, `key`, `ownerFileId` and `(writerFileId, analyzer)`; nothing is unique |
| `git-repos`, `git-commits` | read-only | No email addresses stored (comment in `Git.ts`). `git-repos.scanFailure` (JSON `{ reason, key, failures }`, written by `src/git/sync.ts`) records why the last read failed; null once a read succeeds. A refused worktree link is `{ reason: 'link-refused', link }`. `git-repos.linkedRepoKey` says which repository the row was read from: `in-folder`, or a hash naming a worktree's outside repository; `remoteProvider` and `instanceUrl` widen the row for non-GitHub hosts |
| `assets` | open | `customFieldsHook('assets')` |
| `versions` | open | `number` counts up per asset on create, never renumbered and never reused (the asset keeps its hidden `lastVersionNumber`, raised in the creating transaction, so a deleted version's number stays taken); `reviewStatus` has field access create/update false |
| `tasks` | open | `taskHooks` (from `src/tasks/hooks`), `customFieldsHook('tasks')`, `assignTaskRef`; `ref`, `descriptionText`, `owner` are not writable by requests; `maxRows` from `TASK_LIMITS` |
| `notes` | open | `notesBeforeValidate`, `notesBeforeDelete` (`src/model/notes.ts`) |
| `field-definitions` | open | `fieldDefinitionHook`; unique `(entity, key)` |
| `tags` | open | Name trimmed and lower-cased; unique name |
| `tag-assignments` | read-only | `targetKeyHook`; unique `(tag, targetKey, analyzer)` |
| `tag-overrides` | open | `targetKeyHook`; unique `(tag, targetKey)` |
| `version-reviews` | read-only | `beforeChange` refuses anything but create; `beforeDelete` always refuses |
| `publishes` | read-only | `beforeDelete` always refuses |
| `milestones`, `task-labels` | open | `milestoneHooks`/`labelHooks`; a hidden key column (`nameKeyOf`) with a unique `(project, key)` index makes names unique per project regardless of case |
| `task-events` | read-only | Hooks refuse update and delete on the local API too; `task` is a plain number (the task ref) so the log outlives the task |
| `task-connections`, `remote-items`, `task-links`, `task-link-comments` | read-only | No token stored; `task-connections` carries `mode`, `pendingCreates`, `pendingSends` (persisted offline resend queue), `cursor` (including `commentsEtag`/`commentsSince`), and widen-only `instanceUrl`/`providerConfig`; `remote-items` carries `bodyTruncated`, `remoteKey`, `pullStateCache`, `events` (read-only issue history, max 200) and `eventsEtag`; `task-link-comments` pairs `notes` (`ON DELETE SET NULL`, so `deleteOnGithub` survives local deletion) with `task-links` (`ON DELETE CASCADE`), unique on `(link, note)` and `(link, remoteId)`; `taskSyncCascades` makes six foreign keys `ON DELETE CASCADE` and stops start-up if one is missing |
| `profiles` | open | See [prefs-and-profiles.md](prefs-and-profiles.md) |
| `users` | Payload default | `auth: true`, no extra fields |

Task refs: `assignTaskRef` raises a row in the `counters` table (`TASK_REF_COUNTER = 'task-ref'`) inside the creating transaction, so numbers are never reused. That table is created by a migration, not a collection.

## How data flows

1. **Start-up.** `onInit` wraps the libSQL client (see [database.md](database.md)), then calls `ensureMigrated(payload)` (which verifies `EXPECTED_MIGRATIONS` against `payload_migrations` on warm DBs and runs full `payload.db.migrate()` on fresh or upgrade DBs). With `GG_AUTOSTART=1`, deferred autostart (`bootSignals.ts`) starts the runtime, GitHub polling, and task sync right after first SSR paint.
2. **A user edit** (REST or server action) goes through the collection hooks. `customFieldsHook(entity)` loads the entity's `field-definitions` and validates `customFields` with a strict Zod object built by `buildCustomFieldsSchema()`. A create checks required fields. An update checks only when it changes `customFields`, merges stored and sent values, and keeps values whose definition was deleted (`customFields.ts`).
3. **Review.** `review.ts` `setReviewStatus()` runs in one transaction (`tx.ts` `inTransaction()`): it appends a `version-reviews` row, updates `versions.reviewStatus`, and may create a task (`createReviewTask`) or list open linked tasks. No row is written when status and note are unchanged.
4. **Publish.** `publish.ts` `publishFile()` checks the file is in the version, present and hashed, then creates a `current` row and marks earlier current publishes of the same file in the same version (same id, or same `sourceId` + `identityKey`) as `superseded`. A file can be current in several versions at once. One transaction.
5. **Tags.** Analyzers call `tags.ts` `applyDerivedTags()`, which replaces only that analyzer's assignments on one target. Users call `setTagOverride()`. Effective tags = derived + `add` - `remove` (`effectiveTagsMany()`).
6. **Filtering and highlights.** `filters.ts` `filterFiles()` calls `loadFilterFacts()`, which loads only the facts the clauses use (tags, review, published, naming). Above `BULK_THRESHOLD` files it reads whole-library facts (`reviewStatusAll()`, `publishStateAll()`, `effectiveTagNamesFor()`); below it asks in chunks. `matchesFilter()` is pure. `highlights.ts` `highlightFiles()` merges all rules' clauses into one fact load, then `evaluateHighlights()` (first matching rule wins).
7. **Notes.** `notes.ts` `notesBeforeValidate()` sets the author from the `gg_profile` cookie on create, refuses author changes and restoring a tombstone, blanks a deleted note's body to `EMPTY_NOTE_DOC`, validates the body with `noteBody.ts` `validateNoteBody()`, and copies the thread's target onto a reply.
8. **Export.** `export.ts` `buildReviewSummary()` reads versions, assets, reviews, profiles and current publishes in chunks of 400 and returns Markdown. Every user string goes through `escapeMarkdown()`. The server writes no file.

## Migrations

- Kept in `src/migrations/`, named `YYYYMMDD_HHMMSS_<name>.ts`. Generated ones have a matching `.json` drizzle snapshot. Hand-written SQL migrations have none (e.g. `20261125_050000_source_project_backfill`, `20261125_070000_task_assignees_from_owner`, `20261125_080000_task_search`, `20261126_012300_commit_refs_ggt`, and the 1.1–1.2 widen/index migrations below).
- `push: false`: dev, tests and the packaged app all build the schema from the same migrations. A new one is made with `npm run payload -- migrate:create <name>` (comment in `payload.config.ts`) and must be added to `src/migrations/index.ts`.
- They run in order at every start, in `onInit`, after `reportFailedCommits()`, so a failed COMMIT stops the run instead of logging "Migrated".
- All 39 migrations in `src/migrations/index.ts`:
  - **1–25 (1.0):** `initial`, `files`, `model`, `analysis`, `git_profiles`, `review_publish`, `notes_author`, `field_definitions_order`, `file_events_history`, `audits`, `audit_run_stale`, `files_naming_columns`, `audit_runs_status_index`, `audit_run_chunks`, `source_project_backfill`, `tasks_t1`, `task_ref`, `task_assignees_from_owner`, `task_search`, `tasks_t2`, `commit_refs_ggt`, `task_links_item_unique`, `task_links_error_kind`, `remote_items_body_doc`, `git_scan_failure`.
  - **26–34 (1.1):** `20261201_065907_git_linked_repo_key`, `20261201_120000_two_way_sync`, `20261202_054737_hybrid_tasks`, `20261202_150000_task_steps`, `20261202_160000_milestone_remote`, `20261202_230000_profiles_deleted`, `20261203_002759_clip_links`, `20261203_120000_file_references`, `20261203_190710_last_version_number`.
  - **35–39 (1.2):**
    - `20261204_140000_perf_indexes`: composite and lookup indexes `file_metadata_analyzer_idx` (`file_metadata(analyzer)`), `file_metadata_thumbnail_key_idx` (`file_metadata(thumbnail_key)`), `sourceId_status_class_idx` (`files(source_id, status, class)`), and `status_class_ext_idx` (`files(status, class, ext)`).
    - `20261204_150000_tracker_seam`: widen-only columns `task_connections.instance_url`, `task_connections.provider_config`, `remote_items.remote_key`, `git_repos.remote_provider`, and `git_repos.instance_url`.
    - `20261205_040000_project_default_tracker`: `projects.default_connection` and `projects.default_repo` for online-first task creation.
    - `20261205_150000_github_depth`: `task_connections.pending_sends` (persisted offline resend queue, default `'[]'`) and `remote_items.pull_state_cache` (conditional PR status/review/check-runs cache).
    - `20261205_220000_github_comments_history`: generated migration creating `task_link_comments` (with `ON DELETE CASCADE` on `link_id` and `ON DELETE SET NULL` on `note_id`) and adding `remote_items.events` and `remote_items.events_etag`.

## Invariants and limits

- History is append-only: `version-reviews`, `task-events` and `file-events` cannot be edited over REST; the first two also refuse on the local API. `publishes` are never deleted while their version exists; deleting a version, asset, or whole project (`deleteVersion`, `deleteAsset`, `reallyDeleteProject` in `src/model/entityLifecycle.ts`) requires matching counts, nulls self-references (`notes.parent_id`, `publishes.supersedes_id`) before deletes, unassigns folder sources instead of deleting files on disk, revokes local tracker grants without modifying GitHub, and recreates empty `"My project"` if the deleted project was the last.
- A note with replies is never removed (`has-replies`); deleting it means a tombstone. With a cookie, only the author may change or remove a note. Local API calls carry no cookie, so server actions must check the author themselves (comment in `notes.ts`).
- `noteBody.ts` `NOTE_LIMITS`: `maxBytes` 200 KB, `maxDepth` 20, `maxNodes` 5000, `maxTextChars` 20,000, `maxHrefChars` 2048. Links must be absolute `http:`, `https:` or `mailto:`. It rejects; it never repairs.
- Filters: `MAX_FILTER_CLAUSES` = 20, `MAX_FILTER_VALUE` = 200 characters, one level only. `parseFilterGroup()` throws `FilterLimitError` over the limit.
- Highlights: `MAX_HIGHLIGHT_RULES` = 20, `MAX_HIGHLIGHT_WORD` = 24.
- Profiles: `MAX_SAVED_VIEWS` = 50 (`limits.ts` `assertViewLimits()`, checked on the raw input before normalising).
- Review and publish notes: `MAX_NOTE_LENGTH` = 4000. Export: `MAX_EXPORT_VERSIONS` = 2000, else `ExportLimitError`.
- Custom fields: key matches `FIELD_KEY_PATTERN` (`/^[a-z][a-z0-9_]{0,39}$/`), label up to 120, up to 200 options, types `text`, `number`, `boolean`, `select`, `date`, `url`.
- Batching: `tx.ts` `CHUNK` = 400 for `in` queries; `tags.ts` `TARGET_CHUNK` = 400; `filters.ts` `BULK_THRESHOLD` = 400.
- `remote-items.bodyMarkdown` is untrusted GitHub text, capped at `BODY_MAX` (from `src/tasks/providers/github`); `bodyDoc` is the safe note document made once when the row is written.
- Export output holds only root-relative paths: an absolute-looking `relPath` is replaced by the file name.
- No collection stores tokens or email addresses (comments in `TaskSync.ts`, `Git.ts`). `folder-sources.mappings` does hold absolute paths.

## How it is tested

- Collections and hooks: `tests/int/model.int.spec.ts`, `api.int.spec.ts`, `source-default-project.int.spec.ts`, `folder-source-remove.int.spec.ts`, `project-scope.int.spec.ts`, `schema-tasks*.int.spec.ts`.
- Custom fields: `model-customfields-unit.int.spec.ts`, `customfields-order.int.spec.ts`, `customfields-stale.int.spec.ts`.
- Filters and highlights: `filters.int.spec.ts`, `filters-limits.int.spec.ts`, `filters-scale.int.spec.ts`, `highlights.int.spec.ts`, `highlights-scale.int.spec.ts`.
- Notes: `notes-body.int.spec.ts`, `notes-migration-down.int.spec.ts`.
- Review, publish, export: `review.int.spec.ts`, `review-routes.int.spec.ts`, `publish.int.spec.ts`, `export.int.spec.ts`, `export-links.int.spec.ts`; e2e `tests/e2e/review.e2e.spec.ts`.
- Tags: `tags-many.int.spec.ts`. History: `history.int.spec.ts`.
- Migrations: `schema-tasks-migration.int.spec.ts`, `schema-tasks-t2-migration.int.spec.ts`, `schema-tasks-search.int.spec.ts`, and the migration cases in `commit-failure.int.spec.ts`.
- Fuzz (task side, using the note and filter rules): `task-fuzz-description.int.spec.ts`, `task-fuzz-filter.int.spec.ts`.

## Known gaps

- `tags.ts` previously carried a duplicate `inTransaction()`, now unified in `src/model/tx.ts` (`inTransaction()`, `txDb()`).
- The doc comment on `publish.ts` `publishFile()` says a publish supersedes one "with the same name". The code (and the contract) match by record id or `sourceId` + `identityKey`, never by name. The comment is stale.
- The comment on `review.ts` `reviewStatusForFiles()` says "NEWEST version (highest id)". The code ranks by `createdAt`, then version number, then id, which matches the contract.
- `validatePreferences()` measures the 64 KB limit as `JSON.stringify(...).length` (UTF-16 characters), not bytes.
- `users` keeps Payload's default access; how the admin login is used in the shipped app was not checked **(unverified)**.
- Audit collections are documented only by slug here; their writers are outside this segment.

## Related docs

- [../agents/concepts.md](../agents/concepts.md), [../context.md](../context.md)
- [../contracts/review-filters-views-publishes.md](../contracts/review-filters-views-publishes.md), [../contracts/group-reveal-export-highlights.md](../contracts/group-reveal-export-highlights.md)
- [../contracts/tasks-t1.md](../contracts/tasks-t1.md), [../contracts/tasks-t2.md](../contracts/tasks-t2.md), [../contracts/naming-and-audits.md](../contracts/naming-and-audits.md), [../contracts/step-5-analysis.md](../contracts/step-5-analysis.md), [../contracts/step-8-git.md](../contracts/step-8-git.md)
- [../areas/file-io.md](../areas/file-io.md) §6 (the `files` record; built with extra `namingStatus`/`namingSeverity` columns and size/checksum fields on `file-events`)
- [database.md](database.md), [prefs-and-profiles.md](prefs-and-profiles.md)
