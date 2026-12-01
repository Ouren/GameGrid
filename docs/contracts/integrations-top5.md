# Contract: integrations top 5 (logs, video, compare, export links, change history)

> **Status (2026-11-30): built.** This contract is the build order written before the code; the as-built description is [docs/architecture/runtime.md](../architecture/runtime.md), [docs/architecture/preview.md](../architecture/preview.md), [docs/architecture/indexer.md](../architecture/indexer.md). Where they differ, the code and the architecture page win.

The lead owns this file; propose changes to the lead, don't edit it. Branch: `v1/integrations-top5` (cut from `main` after the v1 merge). Source: `docs/research/shotgrid-gaps.md` Part 2b, rows 48, 51, 43, 60, 38, 67. Owner approved 2026-11-24. Clean-room: describe and build in our own words and UI. No ShotGrid/Flow code, layout, icons or text.

Standing rules (unchanged): GameGrid never writes into user folders, never parses or previews code files, keeps storage access behind `src/storage` (`check:fs-boundary`), and treats parsed input as untrusted. Every mutating route calls `assertSameOrigin`, and `src/proxy.ts` stays in front of every route. No new dependencies without the lead's OK: MIT/ISC/BSD/Apache only, and `check:licenses` must pass. No commits, no branch switching, no `npm install`. Before reporting, run `typecheck`, `lint`, `test`, `check:fs-boundary` and `check:no-code-parsing`.

## Who writes what

| Session | Files (only these) |
|---|---|
| Bug Fixing | `src/storage/appLog.ts` (new, read-only app-log reader; lead decision 2026-11-25), `src/runtime/logs.ts` (new), `src/app/(frontend)/runtime/logs/route.ts` (new), `tests/int/logs.int.spec.ts`; all e2e for this wave (`tests/e2e/top5.e2e.spec.ts`) |
| File IO | `src/storage/classify-table.ts` (video types), `src/indexer/exportLinks.ts` (new), `src/app/(frontend)/files/[id]/history/route.ts` and `src/app/(frontend)/runtime/history/route.ts` (new, read-only), their `tests/int/*` specs |
| 2D Files | `src/analysis/video.ts` (new, analyzer `videoAnalyzer`), `tests/int/analysis-video.int.spec.ts` |
| Rendering | `src/preview/*.ts` (add `video` kind), `src/components/preview/VideoPlayer.tsx` (new), `src/components/preview/CompareView.tsx` (new, viewer part), `tests/int/preview-source.int.spec.ts` |
| UX/UI | `src/components/app/**`, `src/app/(frontend)/**` pages (not File IO's or Bug Fixing's routes), `src/prefs/schema.ts` (new pref keys) |
| Lead | `electron/**` (open-log-folder IPC), registering `videoAnalyzer` in `src/analysis/index.ts`, migrations review, this file |

## 1. Logs view and debug switch (rows 48, 51), S

- Bug Fixing, `src/runtime/logs.ts`: `readLogTail({ part: 'server', lines })`. It reads the last N lines (max 2,000, default 300) of `logs/server.log` under `GG_USER_DATA_DIR`, which is app data, never a user folder. File reads go through `src/storage/appLog.ts`: `readAppLogTail(name: 'server', maxBytes)`. It takes **no path argument**, resolves only fixed names (`server` maps to `server.log`) inside `<GG_USER_DATA_DIR>/logs`, refuses links, and caps reads at 1 MiB from the end. **Redaction** before the text leaves the server: `GG_MAIN_TOKEN` values, `Bearer …`, `gh[pousr]_…` tokens, `token=`/`access_token=` query values, and the user's home path, which becomes `~`.
- Route `GET /runtime/logs?part=server&lines=300`: JSON `{ lines: string[], truncated: boolean, sizeBytes }`, `cache-control: no-store`. No write route; "clear" is not offered in this wave.
- Debug switch: pref `diagnostics.debugLogging: boolean` (default false), persisted per profile. When it's on, runtime modules log at debug level. Env `GG_DEBUG=1` forces it on and the UI shows "forced by environment". A visible indicator appears in the app frame while it's on.
- UX/UI: a Settings > Diagnostics panel with the tail (monospace, virtualised), refresh, copy to clipboard, the debug switch, and an "Open log folder" button (`window.gamegrid.openLogFolder()`; the lead adds the IPC; it opens only `userData/logs`).

## 2. In-app video player (row 43), M

- File IO: classify `mp4`, `m4v`, `webm` and `mov` as `video`. Existing rows are reclassified on the next scan; no migration of user data.
- 2D Files: `videoAnalyzer` reads at most 4 MiB from the head, plus the tail for MP4 `moov`-at-end, through `access.readBytes`. It parses only container headers (MP4/MOV box tree with bounded depth and size, WebM/Matroska EBML header): duration, width, height, frame rate when declared, codec FourCC. It decodes no media and fails safe (`analysis error`, no tags). Tags: `video`, `has-audio` if an audio track is declared. Fuzz: at least 200 seeded malformed cases, each returning or throwing a typed error within 2 s.
- Rendering: `PreviewSource` gains `{ kind: 'video'; url: '/files/<id>/raw'; fps?: number; width?: number; height?: number; durationS?: number }`. `VideoPlayer.tsx` uses the native `<video>` (no new dependency) with play/pause, a scrubber, frame step back/forward (1/fps, default 30 when unknown, `requestVideoFrameCallback` where available), a time/frame readout and loop. It keeps the test hooks `data-testid="preview"`, `data-kind="video"` and `data-rendered`. The existing `/raw` Range support serves it. A codec the browser can't play shows "this video format can't be played here" (no crash).

## 3. Side-by-side version compare (row 60), M

- UX/UI: a "Compare" action on a version (pick another version of the same asset; it defaults to the previous one) and in the selection bar for two files. Route `/compare?a=<fileId>&b=<fileId>`. It shows two panes with name, version, status and size, plus a metadata diff table (changed keys highlighted).
- Rendering, `CompareView.tsx`: two preview panes using the existing viewers. Optional **synced views** toggle: for meshes, one camera drives both (orbit, zoom, pan); for images and sprites, synced zoom/pan; for video, synced play position. An image mode with a draggable split slider when both are images of the same size.
- No writes.

## 4. Export to authoring-file links (row 38), M

- File IO, `src/indexer/exportLinks.ts`: after each reconcile, for each export (`glb`, `gltf`, `fbx`, `obj`, `stl`, `ply`, `png`, `tga`, `dds`, `webp`) find likely authoring files (`blend`, `ma`, `mb`, `max`, `c4d`, `ztl`, `spp`, `sbs`, `psd`, `kra`, `aseprite`, `xcf`) in the same source. Match by the same stem (case-insensitive, trailing `_v\d+`, `_final`, `_export` and `_low`/`_high` suffixes ignored) in the same folder, then a parent or sibling `source`/`src`/`work` folder. Read-only: names and modified times only; no authoring-file parsing.
- Stored as derived metadata on the export: `authoring: [{ fileId, rule }]`, plus derived tag `stale-export` when any linked authoring file is newer than the export by more than 60 s. Derived tags never overwrite user overrides. 50k files must link in under 5 s (Optimizer may review).
- UX/UI: the file page shows "Made from" / "Exports" lists with the rule used, and the stale badge; the filter gains `stale-export`.

## 5. Change history view (row 67), S

- File IO: `GET /files/:id/history?limit=&before=` (read-only), returning `file-events` rows for that file (newest first, paged), with event type, time, old/new path for moves, size and checksum change. A source-wide query: `GET /runtime/history?source=&type=&since=&limit=`.
- UX/UI: a History tab on the file page, plus a "Recent changes" page with filters (source, type, since: today / 7 days / custom) and links to files. Times are shown in local time with relative hints.

## Gate

- Unit tests per item in each area's usual style. Fixtures are byte-built or generated; no real or sample assets committed.
- Bug Fixing, `tests/e2e/top5.e2e.spec.ts` against the packaged app:
  - the logs panel shows a redacted tail, and the debug switch persists across a restart;
  - a generated MP4 and WebM (made in the test, MIT-safe) play and frame-step (`data-kind="video"`, `data-rendered="true"`);
  - compare shows two mesh panes, and synced orbit moves both;
  - an export next to a newer `.blend` stub shows `stale-export`;
  - the history tab lists a create, a modify and a move.
- The full gate before the merge: typecheck, lint, test, all `check:*`, `package:dir`, `smoke:packaged`, `test:e2e`.
