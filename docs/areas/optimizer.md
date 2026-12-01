# Area: Optimizer (asset optimization and app performance)

> **Status (2026-11-30): not built in 1.0.** These are design notes only.

Status: design notes, written before the scaffold exists. No code yet. Where a license or behavior is marked **unverified**, check it before the step that depends on it.

## 1. Scope

In scope:
- Making the derived **preview GLB** for every 3D version (Tier 0), using glTF-Transform.
- The **poster thumbnail** cache: where it lives, how it is keyed, and how it is invalidated.
- A **background job queue** for analysis (hashing, metadata, tag derivation, preview GLB, thumbnails) that keeps the UI responsive.
- **Index performance**: SQLite settings (WAL, busyTimeout, transactions), batched writes, indexes.
- **Performance targets**, **benchmark fixtures**, and the gates that check them.

Out of scope (owned elsewhere): parsing source formats (FBX/OBJ/etc. go to the 3D area, which hands this area a glTF document), rendering the preview (Rendering/3D), the scanner's traversal and watcher logic (File I/O; this area only sets its throughput and write budget), turntable video (FFmpeg stays in an optional worker image).

Hard rules this area follows:
- Derived files are **never written next to the user's assets**. They go to the app's cache directory, through the storage adapter.
- Optimization never changes the source file. The preview GLB is disposable and can always be rebuilt.
- Tags derived from the optimized GLB must be computed from the **original** document (before simplify/weld), so a tri count or bounds is never the optimized value. Re-analysis writes derived values only; it never touches user overrides.
- Code files (scripts, shaders) are never queued for analysis or thumbnails. The queue rejects them by type before a job is created.
- Every job fails safely: a bad file marks that job `failed` with a reason and never crashes the worker pool or the app.

## 2. The pipeline

### 2.1 Job flow

```
scanner (File I/O) ──> file record upsert (batched) ──> enqueue jobs keyed by (fileId, contentHash, jobKind, pipelineVersion)
                                                          │
                       ┌──────────────────────────────────┴───────────────┐
                    hash job          metadata job (exifr)        glTF job (tags, preview GLB)      thumbnail job (sharp)
                       │                                                  │
                       └──────────> results written back in batched transactions <──┘
```

Job kinds, in priority order: `hash` > `metadata` > `thumbnail` > `gltf-tags` > `preview-glb`. Items the user is looking at right now (the visible grid page, the open asset) are bumped to the front.

### 2.2 Preview GLB (glTF-Transform)

Input: a glTF document (from the GLB/glTF directly, or from the 3D area's converter for FBX/OBJ/STL/PLY).

1. **Read and validate.** Load with `@gltf-transform/core` `NodeIO`. Optionally run the Khronos glTF-Validator and keep its report; validator errors don't block a preview, but they are recorded.
2. **Derive tags from the unmodified document** (handed to step 5's tag code): animated, skinned, morph targets, tri count, vertex count, bounds, material and texture count.
3. **Optimize a copy**, using `@gltf-transform/functions`:
   - `dedup()`: merge identical accessors, meshes, materials and textures.
   - `prune()`: drop unused nodes, materials, textures and accessors.
   - `weld()`: merge duplicate vertices (needed before simplify).
   - `simplify({ simplifier: MeshoptSimplifier, ratio, error })`: **only** when the tri count is above a threshold (proposal: above 200k tris, aim for about 100k; don't simplify skinned or morph meshes in v1, because it can break weights and targets).
   - `textureCompress({ encoder: sharp, resize: [2048, 2048] })`: cap texture size (proposal: 2048 max, 1024 for "light" mode) and re-encode to WebP or keep PNG/JPEG. KTX2/Basis is left for later (see open questions).
   - Geometry compression: **Meshopt** (`EXTMeshoptCompression` + `meshopt()`) by default. Draco is optional (see section 4).
4. **Write** the preview GLB to `cache/preview/<hash[0:2]>/<contentHash>-p<pipelineVersion>.glb`.
5. **Budget.** If the output is still over a size cap (proposal: 50 MB), mark the preview `degraded` and keep it. Don't loop trying again.

Each step runs with a time limit (proposal: 120 s per preview GLB) and a memory limit (the worker's `resourceLimits`). If either is hit, the job is marked failed and the worker is recycled.

### 2.3 Thumbnails and the cache

- Images: sharp resize to fixed sizes (proposal: 256 px grid, 1024 px detail), WebP output.
- 3D poster: rendered from the preview GLB by the Rendering area (an offscreen Three.js render in a hidden window or utility process). This area owns how it's cached, not how it's drawn.
- **Cache key** = `contentHash + jobKind + size + pipelineVersion`. The path comes from the key, so a lookup never needs the database.
- **Invalidation:**
  - Content changes → a new contentHash → a new key. The old entry is orphaned and swept later.
  - Hash shortcut: when a file's `(size, mtimeMs, inode/fileId)` hasn't changed since the last scan, don't hash it again. If any of them changed, hash it, and only queue jobs if the hash changed (so a touched-but-identical file costs one hash and nothing more).
  - The pipeline or its settings change → bump `pipelineVersion` → everything gets rebuilt lazily, visible items first.
  - Rename or move → same hash → the cache is reused. Only the file record moves.
  - Delete → the record is removed. The cache entry is orphaned.
- **Sweep:** a low-priority job deletes cache entries that no live record references. It runs when idle, and also at startup when the cache is over its size cap (proposal: 5 GB default, configurable; drop the least recently used entries first).
- The cache is always safe to delete as a whole. There's a "Clear cache" action in settings.

### 2.4 Background job queue

- **Where work runs:** heavy CPU work (hashing big files, glTF-Transform, sharp, meshopt) runs in **Node `worker_threads`** inside an Electron **`utilityProcess`**, never in the main process or renderer. The utility process can crash and be restarted without taking down the window. sharp and Draco/meshopt WASM both work in worker threads (**unverified** for sharp inside an Electron utilityProcess; check this in step 1/5).
- **Pool:** a worker pool (proposal: piscina, or a small in-house pool) with concurrency `max(1, min(4, cpus - 2))` for CPU jobs. Hashing is I/O bound, so it gets its own lane (2–4 concurrent reads).
- **Durability:** jobs are stored in a SQLite `jobs` table (`id, kind, fileId, contentHash, pipelineVersion, priority, state, attempts, error, updatedAt`) with a unique index on `(fileId, kind, contentHash, pipelineVersion)`, so enqueueing twice does nothing. On startup, `running` jobs go back to `queued`. Retries: at most 2, with backoff; then `failed` with the reason shown in the UI.
- **Backpressure:** the scanner pauses when the queue is over a high-water mark (proposal: 10k queued), so memory stays bounded on a 100k-file first scan.
- **UI responsiveness:** progress goes to the renderer by IPC as throttled snapshots (at most 4 per second), never one message per file. The user can pause or cancel the queue. When the app is in the background or on battery, concurrency drops (optional).

### 2.5 Index performance (SQLite)

- Set these on every connection at open time (the step 1 gate already asks for WAL and busyTimeout):
  - `PRAGMA journal_mode = WAL;`
  - `PRAGMA synchronous = NORMAL;` (safe with WAL; the index can be rebuilt from disk)
  - `busyTimeout` around 5000 ms (Payload's db-sqlite defaults to **0**, so this must be set explicitly)
  - `PRAGMA foreign_keys = ON;`, `PRAGMA temp_store = MEMORY;`, a modest `cache_size`
  - Payload transactions turned on deliberately (they are off by default in the adapter)
- **One writer.** Payload uses libSQL; the context package lists better-sqlite3 for the index. Two drivers writing the same file can still hit `SQLITE_BUSY` even with WAL. Proposal: all scan and job result writes go through **one writer** (a single connection, in the utility process) that does batched transactions, and Payload handles user edits. See open question 1.
- **Batching:** upsert file records in transactions of about 500–2000 rows (benchmark to choose the number), using prepared statements. Never one transaction per file.
- **Indexes:** `files(path)` unique, `files(contentHash)`, `files(parentDir)`, `jobs(state, priority)`, plus the unique job key. Add indexes only when a measured query needs them.
- **Upkeep:** run `PRAGMA optimize` on close; checkpoint the WAL when idle (`wal_checkpoint(TRUNCATE)`) so the `-wal` file doesn't grow without limit during a big scan.

## 3. Performance targets (proposals; the owner confirms)

Reference machine: a mid-range laptop, 8 logical cores, 16 GB RAM, NVMe SSD, Windows 11. Each number is a gate in CI only when the CI runner is comparable; otherwise the benchmark output is recorded for comparison and doesn't fail the build.

| Metric | Target |
|---|---|
| First scan, 100k files: walk + stat + index (no hashing) | ≤ 60 s |
| First scan, 100k files: full hash (about 50 GB mixed) | runs in the background; UI usable after the walk is done |
| Rescan with nothing changed, 100k files | ≤ 15 s |
| Index write throughput (batched upserts) | ≥ 20k rows/s |
| Grid query (one 200-item page, filtered by tag) | p95 ≤ 50 ms |
| UI main-thread stall during a scan | no long task > 100 ms (renderer) |
| Image thumbnail (4K PNG → 256 WebP) | p50 ≤ 150 ms per worker |
| Preview GLB, typical prop (≤ 100k tris, 4×2K textures) | ≤ 5 s |
| Preview GLB, hero asset (1M tris, 8×4K textures) | ≤ 60 s, worker heap ≤ 2 GB |
| Memory: main + renderer idle with 100k-file index | ≤ 500 MB |
| Memory: utility process during a scan | ≤ 1.5 GB plus about 2 GB per active glTF worker (hard caps) |
| Thumbnail cache size for 100k files at 256 px | ≤ 2 GB |

## 4. Dependencies and licenses

| Package | Use | License | Notes |
|---|---|---|---|
| `@gltf-transform/core`, `/functions`, `/extensions` | read, optimize, write GLB | MIT | High confidence (the context package already lists it) |
| `meshoptimizer` (npm, WASM) | simplify + Meshopt compression | MIT | Default codec; decoding is small and fast in Three.js (`MeshoptDecoder`) |
| `draco3dgltf` / `draco3d` | optional Draco compression | Apache-2.0 | Fine to use under an MIT core; include the NOTICE. Bigger decoder; not the default |
| `sharp` | thumbnails, texture resize/encode | Apache-2.0 | Bundles **libvips, which is LGPL-3.0-or-later** (and other libraries) as prebuilt shared binaries. Dynamic linking is usually fine for an MIT app; flag it in the license check and ship the license texts. **Verify** the exact bundled-library licenses for the pinned version |
| Khronos `gltf-validator` | optional validation report | Apache-2.0 | |
| `better-sqlite3` | index writer | MIT | Native module; needs an Electron rebuild |
| `@payloadcms/db-sqlite` (libSQL) | app data | MIT (Payload); libSQL MIT, **unverified** | |
| `piscina` (if used) | worker pool | MIT | Or write a small pool in-house (no dependency) |
| `tinybench` or `mitata` (dev only) | benchmarks | MIT | Dev dependency only |
| KTX2 / Basis (`toktx`, KTX-Software) | **not in v1** | Apache-2.0 | A CLI binary; would need bundling per OS |
| FFmpeg | turntable video | LGPL/GPL | **Not bundled.** Optional worker image only |

Not used: the FBX SDK (never bundled), any Shotgun Toolkit code.

## 5. Runbook mapping

- **Step 1 (scaffold):** this area supplies the PRAGMA/busyTimeout settings and the check that they took effect, which the step 1 gate already requires.
- **Step 3 (scanning + indexing):** single writer, batched upserts, the stat-shortcut-then-hash rule, indexes, backpressure, and the jobs table. Gate additions: the 100k synthetic scan benchmark runs and records numbers; the index matches the disk after the add/change/delete/rename fixture; a rescan with nothing changed queues **zero** jobs.
- **Step 5 (metadata + thumbnails + glTF tags):** the worker pool in a utilityProcess, the preview GLB pipeline, the thumbnail cache and how it's invalidated. Gate additions: tags come from the original document (a fixture whose tri count is above the simplify threshold still reports the original count); the preview GLB passes glTF-Validator with no errors; a corrupt GLB fixture marks its job failed and the pool keeps going; bumping `pipelineVersion` rebuilds and the sweep removes orphans.
- Step 7 (preview) uses this area's output: Three.js must register `MeshoptDecoder` (and `DRACOLoader` if Draco is on).

## 6. Benchmarks and fixtures

Fixtures are **generated** by a script (deterministic seed), not committed as large binaries:
- `bench/tree-100k`: 100k files over about 5k folders, a realistic mix (60% images, 15% audio, 10% 3D, 10% engine/text, 5% code files that must be skipped), small file sizes so the walk and index are what get measured. Also a `tree-10k` for CI.
- `bench/tree-hash`: a smaller tree of large files (about 5 GB) for hashing throughput. Local only, not in CI.
- `fixtures/gltf/`: small files committed (all CC0 or made by us): static prop, skinned + animated, morph targets, multi-material, 4K-texture, about 1M-tri generated mesh (generated, not committed), corrupt/truncated GLB, glTF with a missing external buffer.
- `fixtures/images/`: PNG/JPEG/WebP/TGA at several sizes, plus a truncated file.

Bench scripts (`npm run bench:*`, written later) print JSON (`metric, value, unit, machine, commit`) to `bench/results/` so runs can be compared. A regression of more than 20% against the stored baseline on the same machine is reported. It only fails the gate if the owner opts in.

## 7. Open questions for the owner

1. **One driver or two?** Payload uses libSQL, while better-sqlite3 is listed for the index. Should the index live in the same SQLite file with one writer process, or in a separate `index.db` (simpler locking, but no cross-database foreign keys)? My recommendation is a separate `index.db` written only by the utility process.
2. **Meshopt only, or Draco too?** I recommend Meshopt only in v1 (MIT, smaller decoder, also does simplify) and leaving Draco as an option.
3. **Simplification:** is it acceptable for previews to show simplified geometry above a tri threshold, and what threshold? Should skinned and morph meshes always stay at full detail?
4. **Texture policy:** 2048 cap with WebP, or keep the original formats? Should KTX2 wait until after v1?
5. **Targets:** confirm the reference machine and the numbers in section 3, and whether benchmark regressions should fail gates or only be reported.
6. **Cache:** location (app data dir vs. a user-chosen folder), default size cap, and whether the cache should travel with a project folder.
7. **Hash algorithm:** BLAKE3 (fast, but a native or WASM dependency, license CC0/Apache-2.0) vs. Node's built-in SHA-256 (no dependency, slower). I recommend xxhash/BLAKE3 for change detection only. Please confirm.
