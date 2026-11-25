# GameGrid

A local-first production tracker for game teams. GameGrid watches the folders where your game's assets live, indexes and analyses them, and lets you track assets, versions, reviews and tasks, all on your own machine. There is no cloud service and no login.

Licensed under [MIT](LICENSE).

## What it does

- **Indexes your folders.** It watches the folders you add, detects new, changed, moved and deleted files, and keeps a history of file events. It never writes into your project folders.
- **Analyses assets.**
  - Images: size, format and thumbnails.
  - 3D: glTF/GLB, FBX (binary), OBJ, STL and PLY, with triangle counts, bounds, skins, morph targets and animations.
  - Engine files: Godot `.tscn`/`.tres`, GameMaker `.yy`/`.yyp`, Unreal `.uasset` package summaries.
- **Previews.** A 3D viewer with lighting and viewport presets, a sprite player, images, and background-rendered posters for the file browser.
- **Tracks production.** Projects, assets and versions, published outputs with "changed since publish", per-version review status with history, tasks, threaded notes, tags with user overrides, custom fields, stacked filters, saved views, group-by, highlights and Markdown review summaries.
- **Git and GitHub.** It reads local git history (branches, tags, commits linked to files). It can poll GitHub, with the token kept in the OS keychain through Electron `safeStorage`.
- **Profiles.** Named local profiles, each with its own preferences, and a resizable, collapsible layout.

**Code is never parsed or previewed.** Scripts and shaders (GDScript, GML, C#, C/C++, HLSL/GLSL, QuakeC and others) are tracked by checksum only.

## Stack

Electron runs a Next.js + [Payload CMS](https://payloadcms.com) server in a utility process, bound to `127.0.0.1` on a random port. Data is stored in SQLite (libSQL). Previews use Three.js and PixiJS. The UI is built with Mantine.

## Requirements

- Node.js 24 and npm
- Windows 10/11. This is the tested platform; macOS and Linux builds are untested.

## Getting started

```sh
npm ci
cp .env.example .env    # local-only values; change PAYLOAD_SECRET
npm run dev             # web UI at http://localhost:3000 (no desktop features)
```

To build and run the desktop app:

```sh
npm run package:dir     # builds Next, the standalone server and Electron into release/<timestamp>/
npm run smoke:packaged  # starts the packaged app and checks that the server and UI respond
```

## Checks

| Command | What it checks |
|---|---|
| `npm run typecheck` | TypeScript |
| `npm run lint` | ESLint |
| `npm test` | Vitest unit and integration tests |
| `npm run test:e2e` | Playwright against the packaged Electron app (run `package:dir` first) |
| `npm run check:no-code-parsing` | Code-file extensions appear only in `src/lib/codeFiles.ts`, and nothing parses them |
| `npm run check:fs-boundary` | File system access stays inside `src/storage` |
| `npm run check:licenses` | Every shipped dependency has an allowed licence and its licence file |
| `npm run check:asset-licenses` | Vendored artwork has credits and a licence |

Some tests run against real projects or sample models only when you point them at a folder with `GG_REAL_GODOT`, `GG_REAL_GAMEMAKER`, `GG_REAL_UNREAL` or `GG_SAMPLES_DIR`. Without those variables, the tests skip. Real-project tests check that the folder is left unchanged.

## Security model

- The server listens only on loopback. `src/proxy.ts` refuses non-loopback `Host` headers, which blocks DNS rebinding, and refuses cross-origin writes to `/api`.
- Mutating app routes require a same-origin request.
- File paths stay in the Electron main process, behind a per-launch token. "Open with default app" works from an allowlist of asset and document types, and never opens executables or scripts.
- Parsers treat every file as untrusted input and fail safely. They are fuzz-tested.

## Project layout

```
electron/        desktop shell: main process, preload, open allowlist
src/app/         Next.js routes and pages
src/collections/ Payload collections (data model)
src/storage/     the only place that touches the file system
src/indexer/     folder watching and reconciling
src/analysis/    per-format analyzers
src/engine/      engine and FBX readers
src/preview/     preview sources; src/components/preview/ holds the viewers
src/runtime/     background jobs, posters, live updates
src/migrations/  committed SQLite migrations
tests/           int/ (Vitest), e2e/ (Playwright), helpers/
docs/            design context, contracts, engine notes, research, agent docs
```

## Documentation

- [docs/context.md](docs/context.md): goals, scope and constraints
- [docs/contracts/](docs/contracts/): feature contracts
- [docs/engines/](docs/engines/): notes on engines and formats (Godot, GameMaker, Unreal, Unity, FBX, Quake)
- [docs/agents/](docs/agents/README.md): how AI agents will connect to GameGrid (planned)
