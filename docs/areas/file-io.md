# Area: File IO

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/storage.md](../architecture/storage.md), [docs/architecture/indexer.md](../architecture/indexer.md). Where they differ, the code and the architecture page win.

Owner area for how GameGrid v1 sees files on disk: the storage adapter, per-OS path mapping, traversal, watching, checksums, the file-record index in SQLite, rename/move detection, ignore rules and the code-vs-asset classifier.

Sources: `gamegrid-context-package.md` (sections 2, 3, 5, 6 T4, 8, 9) and `.claude/plans/v1-loop-runbook.md` (steps 2 and 3). Related: `docs/areas/shader-files.md` (shader extension table, hashing of shader files). Status: design draft, 2026-11-23. No code exists yet.

## 1. Scope

In scope:

- `StorageAdapter` interface, designed so a cloud backend can be added after v1 without changing callers.
- `LocalFolderAdapter`: the only v1 implementation.
- Folder sources with per-OS root mappings (one logical root, a path per OS).
- Traversal (initial scan and reconciliation scans).
- Watching, with fallbacks for the known Windows and network-share problems.
- Checksums and the change fingerprint.
- The `files` record model and its SQLite index (through Payload collections).
- Rename and move detection.
- Ignore rules.
- The classifier: `code` (tracked, excluded from parsing and preview), `asset` (visual asset, handed on to metadata/parsers), `engine-binary` (metadata only, e.g. `.umap`), `ignored`.
- The read API every other area uses to get bytes.

Out of scope (owned elsewhere): parsing file contents, thumbnails, tag derivation, the asset/version model, git. Those areas receive files only through this area's API (section 8).

Hard rules this area enforces:

1. No `fs`, `fs/promises`, `node:fs`, `chokidar`, `fdir` or `@parcel/watcher` import outside `src/storage/**` (runbook step 2 gate).
2. Paths stored in the database are **root-relative POSIX paths** (`/` separators, no drive letter, no leading slash). Absolute OS paths never leave the adapter.
3. Files classified as `code` are never parsed, decoded as text, or previewed, and their bytes are never handed to any other area. The adapter may stream them through the hasher as opaque bytes for change detection (consistent with `shader-files.md`); see open question 3.
4. Every read goes through the adapter, which enforces "inside a registered root" (no `..`, no symlink escape).

## 2. Interfaces

TypeScript sketches. Names are proposals; the implementing step may rename them.

### 2.1 Paths and roots

```ts
/** Root-relative, POSIX separators, normalized NFC, no leading "/", no "..". */
type RelPath = string & { readonly __brand: 'RelPath' };

type OsKey = 'win32' | 'darwin' | 'linux';

interface FolderSource {
  id: string;                       // stable id, stored on every file record
  name: string;                     // "Main art repo"
  mappings: Partial<Record<OsKey, string>>; // { win32: 'D:\\Art', darwin: '/Volumes/Art', linux: '/mnt/art' }
  caseSensitive: 'auto' | boolean;  // 'auto' = probe at mount
  ignore: string[];                 // extra gitignore-style patterns for this root
  watchMode: 'auto' | 'native' | 'poll' | 'off';
  pollIntervalMs?: number;          // poll mode; default 5000
  followLinks?: boolean;            // default false
}

interface PathMapper {
  /** Resolve the source's root on the current OS; error if no mapping. */
  rootFor(source: FolderSource, os?: OsKey): string;
  /** OS absolute path -> RelPath. Throws OutsideRootError. */
  toRel(source: FolderSource, abs: string, os?: OsKey): RelPath;
  /** RelPath -> OS absolute path. Only callable inside src/storage. */
  toAbs(source: FolderSource, rel: RelPath, os?: OsKey): string;
  /** Case-folded key used for identity on case-insensitive roots. */
  identityKey(source: FolderSource, rel: RelPath): string;
}
```

Path-mapping rules:

- Use `path.win32` / `path.posix` explicitly (never the ambient `path`) so every OS's rules can be tested on any OS.
- Windows: accept drive paths and UNC (`\\server\share\...`); handle the `\\?\` long-path prefix internally; flag reserved names (`CON`, `NUL`, ...) and trailing dots/spaces.
- Normalize names to Unicode NFC (macOS can return NFD).
- Case: probe each root once at mount (no writes: `stat` the root under a case-flipped spelling) and store the result. On case-insensitive roots, identity uses a case-folded key; the stored path keeps the real casing.
- Symlinks / junctions: not followed by default; recorded as `link` entries. Following is a per-root opt-in, and the resolved target must still be inside the root.

### 2.2 Storage adapter

```ts
interface FileStat {
  rel: RelPath;
  kind: 'file' | 'dir' | 'link';
  size: number;
  mtimeMs: number;
  /** Platform identity if available: dev+ino (POSIX), volume serial + file index (Windows). */
  fileId?: string;
}

type ChangeEvent =
  | { type: 'add' | 'change'; rel: RelPath; stat: FileStat }
  | { type: 'unlink'; rel: RelPath }
  | { type: 'addDir' | 'unlinkDir'; rel: RelPath }
  | { type: 'rootLost' | 'rootRestored'; reason: string } // root moved, deleted or unmounted
  | { type: 'overflow' };                                 // events dropped -> reconcile

interface WatchHandle { close(): Promise<void>; readonly mode: 'native' | 'poll' }

interface StorageAdapter {
  readonly kind: 'local'; // later: 's3' | 'gdrive' | ...
  readonly capabilities: {
    watch: boolean;         // cloud backends may only offer polling or webhooks
    fileIds: boolean;
    rangeReads: boolean;
  };
  mount(source: FolderSource): Promise<MountedRoot>;
}

interface MountedRoot {
  readonly source: FolderSource;
  /** Async iterator so huge trees never sit in memory. */
  list(opts?: { signal?: AbortSignal }): AsyncIterable<FileStat>;
  stat(rel: RelPath): Promise<FileStat | null>;
  /** Streams for parsers. Refuses 'code' files and anything outside the root. */
  openRead(rel: RelPath, range?: { start: number; end?: number }): Promise<ReadableStream<Uint8Array>>;
  /** Small-file convenience with a hard cap (default 64 MiB). */
  readBytes(rel: RelPath, maxBytes?: number): Promise<Uint8Array>;
  /** Content hash (section 5). Internal path; never returns bytes. */
  hash(rel: RelPath, signal?: AbortSignal): Promise<string>;
  watch(onEvent: (e: ChangeEvent) => void): Promise<WatchHandle>;
  unmount(): Promise<void>;
}
```

Cloud-readiness: everything is async, keyed by `RelPath`, streamed and cancellable. Nothing exposes an OS path, a file descriptor or a Node `fs.Stats`. A cloud adapter maps `fileId` to an object id or etag and `watch` to polling or webhooks; `capabilities` tells the indexer what it can rely on.

No write methods in v1: GameGrid tracks files, it does not move or change them. Thumbnails and caches go to the app-data folder through a separate `CacheStore` inside `src/storage`, never into user roots.

### 2.3 Indexer (above the adapter)

```ts
interface Indexer {
  /** Full scan + diff against the index. Also the recovery path after overflow or rootRestored. */
  reconcile(sourceId: string, signal?: AbortSignal): Promise<ReconcileReport>;
  start(sourceId: string): Promise<void>; // mount + reconcile + watch
  stop(sourceId: string): Promise<void>;
  on(event: 'fileIndexed' | 'fileRemoved' | 'fileMoved', cb: (rec: FileRecord) => void): () => void;
}

interface ReconcileReport { added: number; changed: number; removed: number; moved: number; errors: number; durationMs: number }
```

The indexer is the only writer of `files` rows. Downstream areas (metadata, thumbnails, tags, assets) subscribe to its events.

## 3. Traversal

Recommendation: **fdir**, with ignore filtering applied during the walk (prune ignored directories rather than filtering afterwards).

| Option | License | Notes |
|---|---|---|
| fdir | MIT | Fastest of the three in published benchmarks, zero dependencies, per-directory exclude callback. Returns paths; we `stat` ourselves, which we need for size/mtime anyway. |
| tinyglobby | MIT | Glob API on top of fdir + picomatch. Useful only if we want glob semantics. |
| fast-glob | MIT | Mature, larger dependency tree, slower. |

Fallback: a small hand-written `fs.opendir` walker (no dependency, naturally streaming and abortable). Decide in step 3 with a benchmark on a 200k-file synthetic tree.

Traversal rules: `stat` with bounded concurrency (about 32 local, 4 on network roots); log and skip `EACCES`/`EPERM`/`ENOENT` per entry without aborting; abortable via `AbortSignal`; yields `FileStat` incrementally.

## 4. Watching

Watcher events are **hints**. Reconciliation is the source of truth, so correctness never depends on a watcher.

| Option | License | Strengths | Weaknesses |
|---|---|---|---|
| chokidar (v4+) | MIT | Pure JS (no native build for Electron), polling mode (`usePolling`) that works on SMB/NFS, `awaitWriteFinish` for big exports. | Native mode wraps `fs.watch`, so it inherits the Windows moved-root problem; more memory on very large trees. |
| @parcel/watcher | MIT | Native backends (ReadDirectoryChangesW, FSEvents, inotify, Watchman), fast at scale, coalesced events, snapshots for "what changed while closed". | Native addon: prebuilds for Electron's ABI on every target; no network-share support. |
| `fs.watch` recursive | Node built-in | No dependency. | Same known issues; we would rebuild what chokidar does. |

Recommendation (confirm in step 3): **chokidar** for v1, since it needs no native build and has the polling mode network shares need anyway. Kept behind `MountedRoot.watch`, so @parcel/watcher can be swapped in later. See open question 1.

Mode selection per root (`watchMode: 'auto'`):

- Local fixed disk: native events.
- UNC path, mapped network drive, SMB/NFS mount (detected from the path form and `fs.statfs` type where available), Docker bind mount: **poll** at `pollIntervalMs`, plus a periodic reconcile (default every 10 min).
- `off`: reconcile on app start and on demand only.

Known problems and handling:

- **Windows moved/renamed root**: no event arrives when the watched folder itself is moved or deleted. Mitigation: a root health check every 5 s (`stat` the root, compare its `fileId`). On mismatch or absence, emit `rootLost`, stop the watcher, mark the source offline (records stay, status `offline`), and retry; when it returns, emit `rootRestored` and reconcile.
- **Network shares**: native events unreliable or absent, so poll. A transient `ENOENT` on the root means "offline", never "everything deleted".
- **Event storms** (git checkout, big export): debounce per path (~300 ms) and coalesce; above a queue threshold (e.g. 5,000 pending) drop the queue and emit `overflow`, which triggers a reconcile.
- **Half-written files**: `awaitWriteFinish` (size stable ~2 s) before hashing; after hashing, re-check size+mtime and retry if they changed.
- **Mass-delete guard**: if a reconcile would remove more than 50% of a root's records, treat it as a lost root and ask the user before marking anything missing.

## 5. Checksums

Two levels:

1. **Fingerprint** (every scan, no read): `size + mtimeMs + fileId`. Unchanged fingerprint means unchanged file.
2. **Content hash** (on add, on fingerprint change, and for move candidates): streamed and cancellable, in a `worker_threads` pool sized `cpus - 1` (max 2 on network roots).

Algorithm: **SHA-256 via `node:crypto`**. No dependency, hardware-accelerated on most CPUs, and a long-lived content id a cloud backend can also compute. If profiling shows hashing dominates, add xxh3 via `xxhash-wasm` (MIT) or BLAKE3 via `hash-wasm` (MIT) as a faster change-detection hash in its own column. Stored as `sha256:<hex>` so the algorithm can change later.

Code files: hashed as opaque bytes inside the adapter only (needed for move detection), never decoded or exposed. If the owner prefers "never open code files at all", they get `checksum: null` and are tracked by fingerprint only (open question 3).

## 6. File record and SQLite index

Stored in a Payload collection `files` (admin UI and access control come for free), with extra indexes added through the SQLite adapter's migrations.

```ts
interface FileRecord {
  id: string;
  sourceId: string;          // FolderSource id
  relPath: RelPath;          // real casing
  identityKey: string;       // case-folded on case-insensitive roots
  name: string;              // basename
  ext: string;               // lowercased, no dot
  kind: 'file' | 'link';
  class: 'asset' | 'engine-binary' | 'code';
  assetType: string;         // 'gltf' | 'fbx' | 'png' | 'tscn' | 'yy' | 'uasset' | 'shader-source' | 'other' | ...
  size: number;
  mtimeMs: number;
  fileId?: string;
  checksum: string | null;   // 'sha256:...'; null until hashed
  status: 'present' | 'missing' | 'offline' | 'error';
  firstSeenAt: string;
  lastSeenAt: string;        // set by reconcile
  lastHashedAt?: string;
  errorCode?: string;        // last read failure, for the UI
}
```

Ignored files get no record at all.

SQLite indexes: unique `(sourceId, identityKey)`; `(checksum)`; `(sourceId, fileId)`; `(sourceId, status)`.

An append-only `file_events` table (`fileRecordId`, `type: added | changed | moved | removed | restored`, `fromPath`, `toPath`, `at`) keeps history so moves keep asset and version links intact and the UI can show "moved from".

Database settings come from step 1 (WAL, `busyTimeout`, transactions on). The indexer writes in batched transactions (about 500 rows) so a large first scan does not block the UI.

Derived metadata, tags and user overrides live in other collections keyed by `files.id`, never on the file record, so re-indexing can never overwrite a user override.

## 7. Rename and move detection

Asset links point at the record `id`, so the goal is to keep the `id` across renames and moves.

Within one reconcile pass, or one debounced watcher batch, collect the `unlink` and `add` sets, then match in order:

1. **Same `fileId`** and size: a move (most reliable on the same volume).
2. **Same checksum and size**, exactly one candidate on each side: a move.
3. **Same checksum, several candidates**: prefer the same basename, then the nearest directory; if still ambiguous, treat as delete + add. Never guess between duplicates.
4. Otherwise: a real delete and a real add.

Unmatched deletes become `status: 'missing'` with a grace period (open question 4), not a hard delete, so a file restored from backup or a slow sync reattaches by checksum.

Directory moves: a `unlinkDir` + `addDir` pair is resolved by matching its children; the batch window must cover the whole subtree (if the watcher overflows, reconcile handles it).

Case-only renames on case-insensitive roots: same `identityKey`, so `relPath` is updated in place.

## 8. How other areas get files

Other areas import only `src/storage/index.ts`: types, `Indexer` events, and a narrow `FileAccess` service.

```ts
interface FileAccess {
  get(fileRecordId: string): Promise<FileRecord | null>;
  openRead(fileRecordId: string, range?: { start: number; end?: number }): Promise<ReadableStream<Uint8Array>>;
  readBytes(fileRecordId: string, maxBytes?: number): Promise<Uint8Array>;
  /** Sibling lookup for multi-file assets (glTF + .bin, OBJ + MTL, .yy + PNG frames, res:// paths). Stays inside the root. */
  resolveSibling(fileRecordId: string, relativeRef: string): Promise<FileRecord | null>;
}
```

- `openRead` / `readBytes` refuse `class: 'code'` (`CodeFileExcludedError`) and anything outside the root (`..`, absolute refs, symlink escape). glTF `uri`, MTL `map_Kd`, Godot `res://` and GameMaker paths are untrusted input and must go through `resolveSibling`.
- Parsers (step 6) and metadata (step 5) get streams or bytes, never paths. Read errors are typed (`NotFound`, `Offline`, `TooLarge`, `CodeFileExcluded`, `OutsideRoot`) so parsers can fail safely.
- The renderer process never receives absolute paths. Previews load bytes through an app protocol (e.g. `gamegrid-file://<fileRecordId>`) served by the main process via `FileAccess` (to coordinate with the rendering and build areas).
- Enforcement: ESLint `no-restricted-imports` for the modules in rule 1, overridden for `src/storage/**`, plus a grep check in CI as a backstop.

## 9. Ignore rules and classifier

### Ignore rules

Evaluated during traversal (prune directories) and on watcher events, with gitignore semantics via **`ignore` (MIT)**.

Order: built-in defaults, then a root-level `.gamegridignore` (gitignore syntax), then the per-source `ignore` patterns from settings. `.gitignore` is honoured only if the user opts in per root, because art repos often ignore exports the user wants tracked (open question 6).

Built-in defaults:

- VCS and tools: `.git/`, `.svn/`, `.hg/`, `node_modules/`, `.vs/`, `.idea/`, `.vscode/`
- Engine caches and build output: Godot `.godot/`, `.import/`; Unreal `Intermediate/`, `Saved/`, `DerivedDataCache/`, `Binaries/`; Unity `Library/`, `Temp/`, `Obj/` (harmless if absent)
- OS junk: `Thumbs.db`, `desktop.ini`, `.DS_Store`, `._*`, `$RECYCLE.BIN/`, `System Volume Information/`
- Temp and lock files: `*.tmp`, `*~`, `~$*`, `*.swp`, `*.blend1`, `*.blend@`, `.~lock.*`
- Godot `*.import` sidecars: hidden from the asset list but recorded, so the Godot parser can reach them through `resolveSibling` (decide in step 6).

### Classifier

Pure function, extension-first. It never opens a file to decide.

```ts
type FileClass = 'asset' | 'engine-binary' | 'code' | 'ignored';
function classify(rel: RelPath, isIgnored: (rel: RelPath) => boolean): { class: FileClass; assetType: string };
```

| Class | Extensions (initial table, data-driven, extensible in settings) | Handling |
|---|---|---|
| `code` | Scripts: `gd`, `gml`, `cs`, `c`, `cc`, `cpp`, `cxx`, `h`, `hpp`, `inl`, `py`, `lua`, `js`, `ts`. Shaders (shared with `shader-files.md`): `gdshader`, `gdshaderinc`, `shader`, `glsl`, `vert`, `frag`, `comp`, `hlsl`, `hlsli`, `fx`, `usf`, `ush`, `wgsl`, `metal`, `cginc`, `shadergraph`, `shadersubgraph` | Record path, size, mtime, checksum. Never parsed, decoded or previewed; `FileAccess` refuses to return bytes. Shown as "excluded (code)" unless the owner prefers hiding them. |
| `asset` | 3D: `glb`, `gltf`, `bin` (glTF buffers), `fbx`, `obj`, `mtl`, `stl`, `ply`, `blend`*. 2D: `png`, `jpg`, `jpeg`, `webp`, `gif`, `tga`, `bmp`, `psd`*, `kra`*, `aseprite`*, `exr`*, `hdr`*, `svg`*. Engine text: `tscn`, `tres`, `scn`*, `yy`, `yyp`. Audio/video*: `wav`, `ogg`, `mp3`, `mp4` | Hashed, indexed, offered to metadata and parsers. *Starred: tracked and hashed; no parser or preview in v1 unless another area adds one. |
| `engine-binary` | `uasset`, `umap` | Hashed and indexed; metadata only (path, size, checksum, type from extension). `.umap` content is never parsed. Any `.uasset` reading belongs to the parsers area. |
| `ignored` | matched by the ignore rules | Not indexed (pruned during traversal). |
| unknown | any other extension | `asset` with `assetType: 'other'`: tracked and hashed, never parsed (open question 8). |

Notes handed to other areas:

- `.svg` is an asset but must never be rendered as live HTML in the app (script risk); thumbnailing it is a rendering-area decision.
- `.tscn` / `.tres` can embed GDScript or shader code as sub-resources. The classifier works at file level, so the Godot parser (step 6) must skip embedded `GDScript` and `Shader` resource bodies.
- GameMaker keeps `.gml` next to `.yy` files; `.gml` is `code`, the `.yy` is an asset.
- The table lives in one file (`src/storage/classify-table.ts`) so it is reviewed and tested in one place. Shader extensions must stay in sync with `shader-files.md`.

## 10. Dependencies and licenses

Re-verify with the step 1 license check at install time; versions are not pinned yet.

| Package | Use | License | Notes |
|---|---|---|---|
| `node:fs`, `node:path`, `node:crypto`, `node:worker_threads` | IO, path rules, hashing, hash pool | Node.js (MIT) | built-in |
| chokidar | watching (recommended) | MIT | pure JS; depends on readdirp (MIT) |
| @parcel/watcher | watching (alternative) | MIT | native addon; check Electron prebuilds |
| fdir | traversal (recommended) | MIT | zero dependencies |
| tinyglobby, fast-glob | traversal (alternatives) | MIT | |
| ignore | gitignore-syntax matching | MIT | |
| picomatch | plain globs, if needed | MIT | |
| xxhash-wasm, hash-wasm | optional faster hash | MIT | only if profiling needs it |

No GPL or proprietary dependency is needed in this area. Nothing here touches Shotgun Toolkit code or the FBX SDK.

## 11. Runbook mapping

**Step 2: storage adapter + local-folder implementation with per-OS path mapping**

- `RelPath`, `PathMapper`, `FolderSource`, `StorageAdapter`, `MountedRoot`, `LocalFolderAdapter` (`list`, `stat`, `openRead`, `readBytes`, `hash`; `watch` may throw `NotImplemented` until step 3).
- Classifier and its table (no IO, so it fits here; step 3 consumes it).
- `FileAccess` with the code-file and outside-root guards.
- The restricted-import lint rule.

**Step 3: scanning + indexing**

- Traversal with ignore pruning; `files` and `file_events` collections and indexes; `Indexer.reconcile`; watcher with mode selection; root health check; move detection; missing-file grace; hash worker pool.

## 12. Tests and gates

Step 2 gate (runbook: path-mapping unit tests on win/mac/linux; no `fs` imports outside the adapter):

- Path mapping, table-driven, each OS's rules run on every CI OS through `path.win32` / `path.posix`: drive letters, UNC, `\\?\`, mixed separators, trailing slashes, `.` and `..` segments, NFC/NFD names, case folding, paths outside the root (must throw), the root itself, paths over 260 characters on Windows.
- The same logical file under the three OS mappings resolves to the same `RelPath`.
- `openRead` refuses code files, `..`, absolute refs, and symlinks or junctions escaping the root (fixture).
- Classifier tests: every listed extension, uppercase extensions, double extensions, no extension, dotfiles, unknown extensions.
- Import check: the ESLint rule passes, and `grep -rEn "from ['\"](node:)?fs(/promises)?['\"]|chokidar|fdir|@parcel/watcher" src --include=*.ts --include=*.tsx | grep -v '^src/storage/'` prints nothing.

Step 3 gate (runbook: fixture tree with add, change, delete, rename; the index matches the disk):

- A fixture tree in a temp dir per test. Sequence: initial scan; add; change content (same size, new mtime); delete; rename in place; move across directories; directory move; case-only rename; duplicate-content files moved (the ambiguous case must not mis-link). After each step, assert **index == disk** with a helper that lists the disk independently and diffs it against `files`.
- Record `id` survives rename and move.
- Code files get `class: 'code'`, and a spy proves no code-file bytes reach `FileAccess` callers or any parser.
- Ignored directories are never descended into (spy on the walker).
- Watcher tests with real events on each CI OS, and again with poll mode forced; timing via wait-for-condition, not fixed sleeps.
- Root lost: rename the root while watching; expect `rootLost`, records kept with status `offline`; restore; expect a reconcile with no spurious deletes.
- Overflow: create 10k files quickly; expect `overflow`, then reconcile, then index == disk.
- Mass-delete guard: delete more than half of a root; expect the prompt state, no records marked missing.
- Half-written file: append during hashing; the stored checksum matches the final content.
- Bad input: unreadable file, file deleted mid-scan, odd names (emoji, trailing dots or spaces on Windows): the scan finishes and marks `status: 'error'` where needed.
- Benchmark (recorded, not gating): first scan and no-change rescan of a 200k-file synthetic tree; informs fdir vs custom walker and chokidar vs @parcel/watcher.

## 13. Open questions for the owner

1. **Watcher**: start with chokidar (pure JS, polling for network shares) and keep @parcel/watcher as a later swap, or take @parcel/watcher's native speed now and ship native prebuilds for Electron?
2. **Network shares**: are SMB/NFS roots a v1 target, or local disks only? This decides how much polling and offline-root work goes into step 3.
3. **Hashing code files**: hash them as opaque bytes for change and move detection (current proposal, matches `shader-files.md`), or never open them at all and track them by fingerprint only?
4. **Missing files**: purge after 7 days, or keep missing records until the user purges them?
5. **Symlinks and junctions**: never followed by default, opt-in per root. OK?
6. **`.gitignore`**: honour it by default, or opt-in per root (current proposal: opt-in)?
7. **Code files in the UI**: show them as "excluded", or hide them (still recorded)?
8. **Unknown extensions**: track and hash as `other`, or ignore by default?
9. **Audio and video**: track-only in v1 (proposal), or ignore?
10. **Read-only**: confirm v1 never writes, renames or deletes inside user roots (the adapter has no write methods).
11. **First cloud backend**: any target in mind (S3-compatible, Google Drive, a NAS API)? It affects whether `fileId` is required and whether `watch` needs a webhook variant.
