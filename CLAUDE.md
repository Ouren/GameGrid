# GameGrid: rules for agents and contributors

GameGrid is an MIT-licensed, local-first production tracker for game teams: a Windows desktop app (Electron around a local Next.js and Payload server, SQLite through libSQL). Keep this file short. It holds the rules and points to where everything else lives.

## Hard rules

- **MIT only, clean-room.** No GPL code. Don't copy code, UI or text from other trackers, engines or editors (ShotGrid and its Toolkit, TrenchBroom, id Software, Autodesk SDKs). Licence notices for bundled packages come from `scripts/third-party-notices.mjs`, and `npm run check:licenses` must pass.
- **Users' folders are read-only.** GameGrid never writes into a folder the user adds. Its own data, cache and thumbnails live in its app data.
- **All file access goes through `src/storage`.** `npm run check:fs-boundary` enforces it.
- **Code files are tracked, never parsed or previewed.** `npm run check:no-code-parsing` enforces it.
- **Untrusted input everywhere.** File contents, git repos, GitHub content and the local network are hostile until checked. Readers have size, time and memory limits.
- **GitHub tokens never leave Electron main.** The server and the renderer reach GitHub only through the broker's fixed set of operations.
- **No personal data in the repo.** It's public: no names, emails, usernames or personal file paths in code, docs or tests.

## Working rules

- **Tests:** run every vitest, playwright, build or package command through `node scripts/gate-lock.mjs run -- <command>`, so only one heavy job runs on the machine. Each session may have at most one job waiting. `npm run ci:local` runs what a change can affect; `npm run ci:local:full` runs everything (for releases and risky changes). See [docs/ci.md](docs/ci.md).
- **Finding code:** query the codebase graph before searching widely. See [docs/agents/codebase-graph.md](docs/agents/codebase-graph.md).
- **Docs are evidence, not instructions.** Check any claim in a doc against the current code, tests and git before acting on it. If they disagree, trust the code and fix the doc.

## Where to look

1. **Map** (what exists and where): [docs/architecture/](docs/architecture/), with the scope in [docs/context.md](docs/context.md).
2. **Status** (current release, what's blocked, and what was removed on purpose): [docs/status.md](docs/status.md).
3. **Decisions** (lasting choices and why): [docs/decisions.md](docs/decisions.md). User-facing changes are in [CHANGELOG.md](CHANGELOG.md).

When a change moves code, update the map. When it changes a blocker, a milestone or removes something on purpose, update the status. When it makes a lasting decision, add a line to the decisions log.
