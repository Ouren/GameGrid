# Domain Glossary

Canonical terminology used across GameGrid code, docs, UI copy, and agent prompts.

| Term | Meaning | Primary modules / collections |
|---|---|---|
| **Project** | A workspace container holding assets, versions, tasks, milestones, labels, tags, audits, and assigned folder sources. At least one project always exists (deleting the last recreates empty `"My project"`). | `projects`, `src/model/entityLifecycle.ts`, `src/collections/Projects.ts` |
| **Folder Source** | A read-only root directory on disk mapped per OS and watched by an indexer. Can be assigned to a Project or left `Unassigned`. | `folder-sources`, `src/indexer/`, `src/runtime/sourceLifecycle.ts` |
| **File** | An indexed record on disk identified stably by `(sourceId, identityKey)` and classified as `asset`, `engine-binary`, or `code`. Disk files are never modified or deleted by GameGrid. | `files`, `src/storage/` |
| **Engine File** | An auto-generated engine bookkeeping file (e.g., Godot `.import`/`.uid`, Unity `.meta`/`Library/`, GameMaker sprite frame PNGs) hidden from default lists unless attached to user work or toggled visible. | `src/lib/engineFiles.ts`, `src/model/engineFiles.ts` |
| **Asset** | A named production deliverable within a Project (mesh, texture, audio, level, etc.) holding ordered Versions. | `assets`, `src/model/entityLifecycle.ts` |
| **Version** | An immutable-numbered snapshot (`v1`, `v2`, ...) under an Asset linking one or more indexed Files, carrying review status and Publish history. Version numbers never reuse deleted numbers. | `versions`, `src/model/entityLifecycle.ts` |
| **Review** | Append-only review transition (`version-reviews`) recording a Version's approval state (`pending`, `needs-changes`, `approved`) and optional note. | `version-reviews`, `src/model/review.ts` |
| **Publish** | An append-only record (`publishes`) marking a hashed, present File inside a Version as `current` or `superseded` (`supersedes_id`). | `publishes`, `src/model/publish.ts` |
| **Note** | Rich-text comment (or soft-deleted tombstone when replies exist) attached to an Asset, Version, or Task; opt-in synced to GitHub issues via `task-link-comments`. | `notes`, `src/model/notes.ts` |
| **Reference / FileKey** | Engine-neutral directed dependency edge (`file-references`: `targetPath` or `targetKey`) and exported identifier (`file-keys`) linking files cleanly across moves and renames. | `file-references`, `file-keys`, `src/model/references.ts` |
| **Audit / Waiver** | Project-wide rule checks (`naming`, `portability`, `duplicates`, `large-files`, `missing-references`, `possibly-unused`, `stale-exports`) stored in chunked runs (`audit-runs`, `audit-run-chunks`) with fingerprint-scoped acceptances (`audit-waivers`). | `src/audits/`, `audit-runs`, `audit-waivers` |
| **Task / Milestone** | Local production task (`GGT-<ref>`) and milestone linked optionally through tracker-neutral `task-connections`, `remote-items`, and `task-links` with explicit user-confirmed GitHub writes. | `tasks`, `milestones`, `src/tasks/` |
| **Profile & Prefs** | Passwordless local user profile storing appearance, density, filters, column widths, saved views, and selected `currentProject` (`profiles`, `gg_profile` cookie). | `profiles`, `src/profiles/`, `src/prefs/` |
| **Single Writer** | Dedicated FIFO-queued SQLite worker connection (`writerWorker.mjs`) used for all write transactions so native libSQL connections never leak across transactions or lose commits. | `src/lib/singleWriter.ts`, `src/lib/writerPrewarm.ts` |
