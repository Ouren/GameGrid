# Step 5 contract: metadata, thumbnails, glTF tags

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/analysis.md](../architecture/analysis.md), [docs/architecture/storage.md](../architecture/storage.md). Where they differ, the code and the architecture page win.

The lead (main session) owns this file; propose changes to the lead, don't edit it. Branch: `v1/step-5-analysis`. Dependencies already installed: exifr 7.1.3, @gltf-transform/core, functions and extensions 4.5.1, sharp 0.35.5. No other installs.

## Who writes what

| Session | Files (only these) |
|---|---|
| File IO | `src/storage/fileAccess.ts`, `src/storage/cacheStore.ts`, exports in `src/storage/index.ts`, `tests/int/fileaccess.int.spec.ts` |
| 2D Files | `src/analysis/types.ts`, `src/analysis/runner.ts`, `src/analysis/image.ts`, `src/analysis/index.ts`, `src/collections/FileMetadata.ts` (+ register it in `src/payload.config.ts`, + migration `npm run payload -- migrate:create analysis`), `tests/int/analysis-image-unit.int.spec.ts` |
| 3D Files | `src/analysis/gltf.ts`, `tests/int/analysis-gltf-unit.int.spec.ts` |
| Bug Fixing | `tests/int/analysis.int.spec.ts`, `tests/helpers/fixtures3d.ts`, `tests/helpers/fixtures2d.ts` |

No commits, no branch switching, no npm install. Everyone runs `npm run typecheck`, `lint`, `test`, `check:fs-boundary`, `check:no-code-parsing` before reporting.

## 1. FileAccess (File IO), `src/storage/fileAccess.ts`

```ts
export function createFileAccess(opts: { payload: Payload; adapter: StorageAdapter }): FileAccess
export interface FileAccess {
  get(fileRecordId: string | number): Promise<FileDoc | null>            // the `files` doc
  openRead(fileRecordId: string | number, range?: { start: number; end?: number }): Promise<ReadableStream<Uint8Array>>
  readBytes(fileRecordId: string | number, maxBytes?: number): Promise<Uint8Array>
  /** Sibling for multi-file assets (glTF .bin/textures, OBJ+MTL). `ref` is untrusted: URI-decoded,
   *  resolved against the file's folder, must stay inside the root, must be an indexed `files` record. */
  resolveSibling(fileRecordId: string | number, ref: string): Promise<FileDoc | null>
  close(): Promise<void>                                                   // unmounts cached roots
}
```

- Resolves the record's `sourceId` to its `folder-sources` doc via `toStorageSource`, mounts lazily, caches mounts.
- Refuses with typed errors (export them): `FileNotFoundError` (no record, or status not `present`), `CodeFileExcludedError` (record `class: 'code'`), `OffLimitsRefError` (sibling ref is absolute, has a URL scheme, or leaves the root). Size-cap errors come from the adapter (`FileTooLargeError`).

## 2. CacheStore (File IO), `src/storage/cacheStore.ts`

```ts
export function createCacheStore(opts?: { dir?: string }): CacheStore   // dir default: process.env.GG_CACHE_DIR, else throw
export interface CacheStore {
  put(key: string, bytes: Uint8Array): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  has(key: string): Promise<boolean>
  delete(key: string): Promise<void>
}
```

Keys are relative POSIX paths like `thumbnails/<sha256hex>-256.webp`; reject `..`, absolute paths and backslashes. The cache lives only in the app-data folder, never in a user root. Electron main will pass `GG_CACHE_DIR=<userData>/cache` later (lead does that).

## 3. Analysis (2D Files), `src/analysis/`

```ts
export interface Analyzer {
  id: string                // 'image', 'gltf'
  version: number           // bump to force re-analysis
  accepts(file: FileDoc): boolean
  analyze(ctx: { file: FileDoc; access: FileAccess; signal?: AbortSignal }): Promise<AnalysisResult>
}
export interface AnalysisResult { tags: string[]; metadata: Record<string, unknown>; thumbnail?: Uint8Array /* webp */ }

export function runAnalysis(deps: { payload: Payload; access: FileAccess; cache: CacheStore; analyzers: Analyzer[] },
                            fileRecordId: string | number): Promise<RunReport>
export function analyzePending(deps, opts?: { sourceId?: string; concurrency?: number }): Promise<RunReport[]>
export const defaultAnalyzers: Analyzer[]   // [imageAnalyzer, gltfAnalyzer]
export interface RunReport { fileRecordId: string | number; ran: string[]; skipped: string[]; failed: { analyzer: string; error: string }[] }
```

Collection `file-metadata` (REST read-only): `fileRecordId` (text, indexed), `analyzer` (text), `analyzerVersion` (number), `checksum` (text), `data` (json), `thumbnailKey` (text, optional), `error` (text, optional), `analyzedAt` (date). Unique on fileRecordId + analyzer.

`runAnalysis` rules:
- Skips files with `class: 'code'` or status not `present` (never calls the analyzer).
- Skips an analyzer when its row already has the same `checksum` and `analyzerVersion` (cache hit).
- On success: upsert the row, `applyDerivedTags(payload, { relationTo: 'files', value: id }, analyzer.id, tags)`, store the thumbnail as `thumbnails/<checksum hex>-256.webp`.
- On failure (throw, malformed file): upsert the row with `error`, keep `data` and tags from the last success untouched, never throw out of `runAnalysis`.
- `analyzePending` runs all present non-code files lacking a current row, bounded concurrency (default 2).

## 4. Image analyzer (2D Files), `src/analysis/image.ts`, id `image`

Accepts ext png, jpg, jpeg, webp, gif (not tga/psd in v1). Uses sharp metadata and exifr (never read GPS: `gps: false`; strip any GPS keys).
- metadata: `width`, `height`, `format`, `channels`, `hasAlpha`, `frames` (pages, 1 if single), `exif` (selected non-GPS fields only, optional).
- tags: `image`; `animated` if frames > 1; `alpha` if hasAlpha; `power-of-two` if both sides are powers of two; `oversize` if either side > 4096.
- thumbnail: fit inside 256x256, webp. sharp `limitInputPixels` at its default (268,402,689) and a `readBytes` cap of 256 MiB.

## 5. glTF analyzer (3D Files), `src/analysis/gltf.ts`, id `gltf`

Accepts ext glb, gltf. Must NOT use glTF-Transform `NodeIO` file paths (that bypasses the storage adapter and the fs-boundary rule). Read GLB bytes via `access.readBytes`; for `.gltf`, parse JSON and load each `buffers[].uri` / `images[].uri` through `access.resolveSibling` + `readBytes`; data: URIs allowed; anything else refused → analysis error. Cap 512 MiB per file.
- metadata: `animations` (count), `animationNames`, `skins`, `joints` (unique joints across skins), `morphTargets` (max targets on any primitive), `materials`, `textures`, `meshes`, `primitives`, `vertices`, `triangles` (TRIANGLES: indices/3 or vertices/3; TRIANGLE_STRIP/FAN: n-2; points/lines: 0), `bounds` `{ min: [x,y,z], max: [x,y,z] }` in mesh-local space (union of POSITION accessor min/max, ignoring node transforms; document this).
- tags: `gltf`; `animated` if animations > 0; `skinned` if skins > 0; `morph-targets` if morphTargets > 0; `textured` if textures > 0; `high-poly` if triangles > 100,000.
- No thumbnail in step 5 (3D posters are the rendering step).
- Malformed or truncated files throw a normal Error (no crash, no hang).

## 6. Gate (runbook step 5)

Fixture GLBs (built in tests with the glTF-Transform `Document` API, never real game assets) produce the expected tags and exact metadata: animated, skinned, morph targets, triangle count, bounds. Plus: re-analysis after a user override keeps the override; cache hit skips the analyzer; a changed file re-analyzes; code files are never read; malformed files record an error and keep previous tags; `.gltf` sibling refs can't leave the root; thumbnails land in the cache dir, not the root.
