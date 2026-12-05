# Architecture map

What exists in the code and where. Each page covers one segment: its purpose, main files and entry points, how data flows, invariants and limits, how it is tested, and known gaps. Every page says which commit it was checked against; when a change moves code, update its page (see `CLAUDE.md`).

Scope is in [../context.md](../context.md). Current release, blockers and what was removed on purpose are in [../status.md](../status.md); lasting decisions are in [../decisions.md](../decisions.md). The pages in [../areas/](../areas/) and [../contracts/](../contracts/) are the original designs and build orders, written before the code; where they differ from these pages, the code and these pages win.

## Desktop shell and server edge

| Page | Code |
|---|---|
| [desktop.md](desktop.md) | `electron/`, `src/desktop/`: main process, server start, window and preload, open and reveal, GitHub token broker, quit and drain |
| [http-routes.md](http-routes.md) | `src/proxy.ts`, every `route.ts` under `src/app/`: route table and same-origin guards |
| [runtime.md](runtime.md) | `src/runtime/`: runtime state, server-sent events, file bytes, posters, logs, history |

## Data

| Page | Code |
|---|---|
| [data-model.md](data-model.md) | `src/collections/`, `src/model/`, `src/migrations/`, `src/payload.config.ts` |
| [database.md](database.md) | `src/lib/`: the single writer, commit-failure recovery, SQLite settings, code files hashed only |
| [prefs-and-profiles.md](prefs-and-profiles.md) | `src/prefs/`, `src/profiles/` |

## Files on disk

| Page | Code |
|---|---|
| [storage.md](storage.md) | `src/storage/`: the only code that touches the filesystem; read-only folder sources, cache, app data |
| [indexer.md](indexer.md) | `src/indexer/`: walking, hashing, rename and move detection, reconcile |
| [engine-files.md](engine-files.md) | `src/lib/engineFiles.ts`, `src/model/engineFiles.ts`: engine-written files (`.import`, `.uid`, Unity `.meta`) hidden from lists, counts, Recent changes and audits, not dropped |
| [jobs.md](jobs.md) | `src/jobs/`: the job queue, worker threads, offload helpers, the git reader process |

## Analysis and preview

| Page | Code |
|---|---|
| [analysis.md](analysis.md) | `src/analysis/`: the runner and every analyzer |
| [references.md](references.md) | `src/model/references.ts`, `src/collections/References.ts`: engine-neutral references between files, their resolution and "Used by" |
| [engine.md](engine.md) | `src/engine/`: shared limits and errors, mesh readers, and the engine readers (format details in [../engines/](../engines/)) |
| [preview.md](preview.md) | `src/preview/`, `src/components/preview/` |

## Producer features

| Page | Code |
|---|---|
| [tasks.md](tasks.md) | `src/tasks/` (local tasks, Markdown pipeline) |
| [task-sync.md](task-sync.md) | `src/tasks/sync/`, `src/tasks/providers/`: tracker seam, GitHub two-way issue, comment and milestone sync, read-only issue history |
| [git-and-github.md](git-and-github.md) | `src/git/`, `src/github/` |
| [naming-and-audits.md](naming-and-audits.md) | `src/naming/`, `src/audits/` |

## User interface and tooling

| Page | Code |
|---|---|
| [frontend.md](frontend.md) | pages under `src/app/(frontend)/`, `src/components/app/`, `src/components/tasks/` |
| [scripts.md](scripts.md) | `scripts/`: gate and test selection, source checks, build and packaging, licenses (see also [../ci.md](../ci.md), [../installer.md](../installer.md)) |

For agents working on the code, [../agents/codebase-graph.md](../agents/codebase-graph.md) explains how to query the repo's knowledge graph before searching.
