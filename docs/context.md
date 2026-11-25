# GameGrid v1: context package for Claude Code

Read this first. It is the complete planning context for GameGrid v1 as of 2026-11-23. All decisions below were confirmed by the project owner unless marked otherwise. Research findings are marked with their confidence.

## 1. What GameGrid is

GameGrid is an MIT-licensed, self-hostable production tracker for games, VFX, animation, and interactive media. It is a modern replacement for Autodesk ShotGrid (now Flow Production Tracking). The core concepts are projects, assets and shots, tasks, versions and publishes, playlists and review, and notes.

v1 is narrower than ShotGrid. It is a single-user, local-first desktop app that indexes and displays the user's own folders, with a games-first focus.

## 2. Confirmed decisions

### Scope and users
- **Audience:** games-first.
- **Users:** single user per instance. The app runs on the user's own machine.
- **Login:** none in v1. The machine account is the security boundary.
- **Cloud:** no cloud features in v1. Storage and file access go through adapter interfaces so a cloud backend can be added later.
- **Notes:** threaded notes only in v1. Realtime collaborative editing (for example Hocuspocus) is out of v1.
- **Sync and hosted cloud:** after v1. No sync between local instances, and no multi-tenancy, in v1.
- **FPTR importer:** after v1.

### Architecture
- **Desktop shell:** Electron wraps a local Next.js server.
- **Application core:** Payload CMS (MIT) with Next.js App Router.
- **Local database:** SQLite through Payload's SQLite adapter (`@payloadcms/db-sqlite`).
- **Storage:** local folders with per-OS path mapping, behind a storage adapter interface.
- **Custom fields:** runtime JSONB field definitions with Zod validation. Not generated Payload collections.
- **Permissions:** not in v1 beyond single-user access.

### Integrations
- **Git v1:** local repositories (read with isomorphic-git) plus a GitHub adapter (GitHub App: OAuth, webhooks, commit linking). GitLab and Gitea come after v1. This reverses the earlier local-only decision, on the owner's instruction; T5 is reopened.
- **Perforce:** out of scope until the owner asks for it.

### Tags
- Some tags are derived automatically from file contents. Example: a glTF with animation data gets an animated tag.
- Derived tags are overridable. Overrides are stored apart from derived values, so re-analysis never undoes a correction.

### Engine assets
- **In scope (visual assets):** Godot scenes and resources (.tscn, .tres); GameMaker sprites, rooms, and objects; Unreal Blueprints, materials, Niagara particle systems, textures, and meshes.
- **Out of scope (code):** GDScript, GML scripts, C++, shader source files.
- **Unreal binaries (.uasset, .umap):** tracked and tagged in v1. Previews come only through an export step run in the user's own Unreal install.
- **.umap files:** tracked by file metadata only (path, size, checksum, type from the extension). No content parsing in v1, since no MIT parser covers them.

### Previews
- **Depth:** sprite and mesh animation playback in the browser. Particle effects approximated.
- **v1 scope:** GameMaker sprites, and Godot scenes limited to their meshes and sprites.
- **Not previewed in v1:** GameMaker rooms, Godot full scene composition, particle systems, material graphs.

### 3D formats
- **Tier 0:** every 3D version gets a derived preview GLB (optimized with glTF-Transform), a poster thumbnail, and optionally a turntable video.
- **Tier 1 (v1, browser-native):** GLB/glTF, FBX (via ufbx or Three.js FBXLoader), OBJ with MTL, STL, PLY.
- **Tier 2 (after v1, server-side converters):** USD/USDZ, Alembic, DAE, 3DS, 3MF. Run in optional worker images.
- **Tier 3 (track only):** .ma, .mb, .max, .c4d, .ztl, .spp, .uasset.

### Licensing
- The core is MIT-only.
- Clean-room only for Shotgun Pipeline Toolkit (proprietary license). Do not copy its code.
- Never bundle the Autodesk FBX SDK.
- Blender (GPL), FFmpeg (LGPL or GPL), and OpenUSD (TOST license) stay in separate optional worker images.
- Avoid libgm, FModel, and nodegit (GPL or GPL-linked terms).

## 3. Recommended stack

| Concern | Choice | License | Confidence |
|---|---|---|---|
| Desktop shell | Electron | MIT | High for license; the Next.js-server pattern is an inference |
| App core | Payload CMS + Next.js (App Router) | MIT | High |
| Local DB | Payload SQLite adapter (Drizzle + libSQL) | Payload MIT; SQLite public domain; libSQL license unverified | Medium |
| UI | Mantine, TanStack Table, React Grid Layout | MIT | Per the original brief |
| Notes | Tiptap core only (no paid extensions) | MIT core; comments, history, and DOCX are paid | High |
| Charts | Recharts | MIT | Per the brief |
| 2D previews | PixiJS | MIT | Per the brief |
| 3D previews | React Three Fiber, Drei, Three.js | MIT | Per the brief |
| Folder watching | chokidar or @parcel/watcher | MIT | Medium |
| Traversal | fast-glob or tinyglobby | MIT | Medium |
| Index | better-sqlite3 | MIT | Medium |
| Thumbnails | sharp (libvips license unverified) | Apache-2.0 | Medium |
| Git (local) | isomorphic-git; simple-git optional CLI fallback | MIT | Medium |
| Glb optimization | glTF-Transform | MIT | High |
| Glb validation | Khronos glTF-Validator | Apache-2.0 | High for license |
| FBX reading | ufbx | MIT or public domain | High |
| Godot parsing | godot_parser | MIT | Medium |
| GameMaker parsing | yy-typings | MIT OR Apache-2.0 | Medium |
| Unreal parsing | UAssetAPI (MIT) or CUE4Parse (Apache-2.0) | Per listed license | Medium |
| Validation | Zod | MIT | High |

Avoid: libgm (GPL-3.0), FModel (GPL-3.0), nodegit (libgit2 GPLv2 linking exception; last publish 2020), fluent-ffmpeg (deprecated), Tauri (needs a static export that Payload can't use).

## 4. Data model outline

The entities below are the v1 starting point. Field definitions are runtime JSONB with Zod validation.

- **Project:** name, root folders, settings.
- **Folder source:** a local folder root, with per-OS path mappings.
- **Asset:** a file or group of files, with type (character, environment, prop, and so on), status, and tags.
- **Version:** a reviewable revision of an asset, linked to files and thumbnails.
- **File:** path, size, checksum, type, and derived metadata.
- **Tag:** name, scope, and whether it's derived or manual. Overrides are stored in their own table so re-analysis never undoes them.
- **Task:** owner, status, and links to assets or versions. Lightweight in v1.
- **Note:** rich text (Tiptap core), with threaded replies, linked to an asset or version.

Entity names are a starting point and should be confirmed during the data-model work.

## 5. Research findings to build on

### Folder watching, indexing, and git (T4)
- Node's `fs.watch` is Stable and supports recursion on Linux. Known issues: no events on Windows when the watched folder itself is moved; unreliable on NFS, SMB, and Docker mounts.
- chokidar (MIT, v6) and @parcel/watcher (MIT, native with a WASM fallback) are the watcher options.
- Traversal: fast-glob, tinyglobby, and fdir (all MIT). Content search: @vscode/ripgrep (MIT).
- Metadata: exifr (MIT). Thumbnails: sharp (Apache-2.0) or jimp (MIT, pure JS, slower).
- Git: isomorphic-git (MIT, pure JS) reads branches, tags, commits, and blobs from a local `.git`. simple-git (MIT) is an optional CLI fallback.
- Unverified: recursive `fs.watch` reliability at scale, libvips/ripgrep/ffmpeg licenses, isomorphic-git's log API, Node's `node:sqlite` stability.

### Desktop shell and database (T3)
- Payload (MIT) with `@payloadcms/db-sqlite` is the most direct local path. The SQLite adapter uses Drizzle and libSQL; transactions are off by default, and `busyTimeout` defaults to 0. Enable WAL and transactions deliberately.
- Electron (MIT) bundles Node and Chromium, so `next start` can run in the main or a utility process. No official Electron guide for this was found; the pattern is an inference.
- Tauri's Next.js guide requires `output: 'export'`, which Payload can't use. Tauri is not the shell.
- Unverified: whether Payload requires a Node server (inferred), Electron packaging issues with asar, the current db-sqlite version.

### Engine formats (T7)
- **Godot 4:** .tscn and .tres are text. godot_parser (MIT) reads them. Mesh and sprite data lives in glTF and PNG files. gdtoolkit covers scripts only, so it's out of scope.
- **GameMaker:** .yy and .yyp are JSON-like text. Sprites are PNG frames next to their .yy files. yy-typings (MIT OR Apache-2.0) models room .yy files. Source for the format note is a 2022 page, so it may be stale for newer GameMaker versions.
- **Unreal 5:** .uasset and .umap are binary. UAssetAPI (MIT) reads .uasset headers and exports to JSON; it doesn't mention .umap. CUE4Parse (Apache-2.0) is a broader alternative. Engine-based glTF export runs in the editor; Python scripting runs only in the editor or headless via a commandlet (syntax unconfirmed).
- Unverified: Godot CLI export flags, GameMaker EULA and @bscotch/yy license, Unreal commandlet syntax, and Godot's import-cache format.

### Auto-derived 3D tags (T6)
- **Animation:** glTF-Transform `listAnimations()`; Three.js `GLTFLoader` returns `animations`. FBX takes map to ufbx animation stacks.
- **Skeleton and bones:** glTF skins list joints (count per skin, union across skins). FBX bones aren't required for skinning, so FBX bone counts need care.
- **Morph targets:** glTF primitive `targets`; FBX blend channels.
- **Materials and textures:** glTF-Transform `listMaterials()` and `listTextures()`.
- **Triangles:** index count or vertex count divided by 3, after checking the primitive mode. Not a documented helper.
- **Bounding box:** glTF POSITION accessors carry exact min and max. These are local-space values.
- **Validator gap:** the Khronos validator's documented output doesn't include these counts. Check its JS report before relying on it.
- Unverified: Three.js morph and skeleton property names, ufbx bounds helpers, Autodesk's current FBX SDK terms.

## 6. Open items

These don't block the first build steps, but they must be settled before 1.0.

- GitHub linking model detail: commit-to-Version linking is in v1; smart commits and check runs are open. Webhooks need a publicly reachable endpoint, which a local-first app doesn't have. Decided: poll the GitHub API in v1. Webhooks come later through a relay.
- Whether the Khronos validator's JS report includes per-asset counts.
- Distribution of optional converter worker images (Blender, FFmpeg, OpenUSD, Unreal export).
- 3D Tier 2 converter scope (USD, Alembic, DAE/3DS/3MF).
- Concrete design of the cloud-ready adapter interfaces.
- Check the GameMaker EULA and the @bscotch/yy license before relying on that package.
- Check the Unreal EULA before shipping a converter that calls the engine.

## 7. Out of scope for v1

- Perforce (P4) adapter. Tabled until the owner asks for it.
- Hosted git adapters other than GitHub (GitLab, Gitea).
- Code parsing and previews (GDScript, GML, C++, shader source).
- Full engine runtime embedding (Godot or GameMaker web export).
- GameMaker rooms and Godot full scene composition previews.
- Cloud features, multi-tenancy, and login.
- Tier 2 converters (after v1).
- Quake / TrenchBroom (planned for after v1; owner decisions 2026-11-24): view and fly through `.map` files, with no editing. MIT-only and clean-room: no TrenchBroom, id Software, ericw-tools or other GPL code. Producers and content creators each run their own GameGrid. Thumbnails use the angled style. First slice: Valve 220 `.map` preview with PNG textures, FuncGodot texture and scene links, fly camera, producer views and thumbnails. WAD, palettes, Standard alignment and BSP come later. Design: `docs/engines/quake.md`. QuakeC (`.qc`, `.qh`) is code: hashed only.

## 8. Suggested first build steps

1. **Project scaffold:** Electron shell around a Payload + Next.js app, with SQLite. Confirm that Payload's SQLite adapter starts cleanly inside Electron.
2. **Storage adapter:** interface plus a local-folder implementation with per-OS path mapping.
3. **Folder scanning and indexing:** traversal, watching, and an index in SQLite. Add the file record model.
4. **Data model:** entities, the JSONB field-definition layer with Zod validation, and tags with derived and override values.
5. **Metadata and thumbnails:** exifr for images, sharp for thumbnails, and the glTF tag derivation pipeline with glTF-Transform.
6. **Engine parsers:** Godot (godot_parser), GameMaker (yy-typings), and Unreal metadata (UAssetAPI). Start with GameMaker sprites and Godot meshes for preview.
7. **Preview:** browser-based GLB and sprite playback with Three.js and PixiJS.
8. **Local git:** read commits, branches, and tags from local repositories via isomorphic-git.

Each step can be built and tested on its own. Steps 1 and 2 unblock everything else.

## 9. Constraints for the code session

- Keep the core MIT. Check every new dependency's license before adding it. Flag anything GPL or proprietary.
- Don't copy code from Shotgun Pipeline Toolkit. Work from public docs only.
- Don't bundle the Autodesk FBX SDK.
- Don't parse or preview code files (scripts, shaders). Track only visual assets.
- Keep storage and file access behind adapter interfaces. No hard-coded local paths outside the adapter.
- Treat engine-file parsing as untrusted input: parsers should fail safely on malformed files.
- Don't let tag re-analysis overwrite user overrides.

## 10. Sources

- Planning docs in the GameGrid project: wayfinder/gamegrid-v1/map.md and the ticket docs (t1 through t7) and handoff.md.
- ShotGrid research report: task wf-5ff67ed1-cd11-8b30-accf-828bb14d4837.
- Original GameGrid brief (the owner's project instructions).
