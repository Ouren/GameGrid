# Area: 2D Files

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/analysis.md](../architecture/analysis.md), [docs/architecture/preview.md](../architecture/preview.md). Where they differ, the code and the architecture page win.

Owner session: 2D Files. Status: plan, no code yet. Runbook steps: **5** (metadata, thumbnails, derived tags) and **7** (sprite preview).

## 1. Scope

### Formats in v1

| Format | Metadata | Thumbnail | Derived tags | Notes |
|---|---|---|---|---|
| PNG (incl. APNG) | exifr + header read | sharp | full | Main sprite and texture format. GameMaker frames are PNG. |
| JPEG | exifr | sharp | full (alpha always false) | |
| WebP (incl. animated) | exifr + sharp metadata | sharp | full | sharp reports `pages` for animated WebP. |
| GIF | sharp metadata | sharp (first frame) | full | Animated GIF counts as `animated`. |
| TGA | own header parser | own decoder, then sharp | full | sharp/libvips can't read TGA. Needs a small decoder written in-house. |
| PSD | none yet (classified by extension only). Planned: own header parser, optionally `ag-psd` (not installed) for the composite | placeholder icon | none yet. Planned: size, layer count, alpha | Not implemented. `ag-psd` is a candidate dependency, not in `package.json`. Plan: flattened composite only, no layer rendering. |
| KTX2 | none yet (classified by extension only). Planned: header read, optionally `ktx-parse` (not installed) | placeholder icon | none yet. Planned: size, mip count, format, array/cube | Not implemented. `ktx-parse` is a candidate dependency, not in `package.json`. Plan: no transcoding (the Basis transcoder is a large WASM blob). |
| DDS | own header parser | placeholder icon | size, mip count, format (DXT/BC) | Header only. |

### Out of v1
- TIFF, EXR, HDR (TIFF could come later through sharp; EXR needs another library).
- Decoding KTX2/DDS pixels, PSD layer previews, Aseprite (.ase/.aseprite) files (strong candidate for v1.1).
- SVG (script and external-entity risk).
- Video thumbnails are **optional**: only through the FFmpeg worker (section 6).
- Code files (scripts, shaders) are never parsed or previewed, even ones that sit beside images.

## 2. Pipeline

Runs when a file is ingested or changes (the watcher is owned by the File I/O area). Every stage sits behind an interface so storage and decoders can be swapped.

```
detect -> probe -> metadata -> thumbnail -> derive tags -> group into sequences -> persist
```

1. **Detect**: decide the format from magic bytes; the extension is only a hint. A mismatch gets a `format-mismatch` warning, not a crash. TGA has no magic number: extension plus header checks.
2. **Probe** (cheap, bounded): read at most the first 64 KiB to get width, height, channels/alpha, frame count, and mip count. Reject the file before decoding if limits are exceeded (section 7).
3. **Metadata**: exifr (EXIF/XMP/ICC; GPS not read by default). Raw metadata is stored as JSON on the file record.
4. **Thumbnail**: `ThumbnailService` interface with adapters:
   - `SharpThumbnailer` (default): fit to 256 px and 1024 px, WebP output, `failOn: 'error'`, `limitInputPixels` set, `sequentialRead`.
   - `JimpThumbnailer` (fallback): used when sharp's native binary fails to load (unsupported platform or broken install) or sharp refuses the input. Pure JS, slower; runs off the main thread.
   - `PlaceholderThumbnailer`: icon by format (KTX2, DDS, PSD with no composite, any failure).
   Output goes through the storage adapter (`BlobStore.put(hash, bytes)`), keyed by content hash plus thumbnailer version, so re-thumbnailing is idempotent.
5. **Derive tags**: pure function `derive2DTags(probe) -> DerivedTag[]` (section 3). It writes only to the derived table. Overrides live in their own table and are applied when tags are read, so re-analysis never overwrites them.
6. **Sequences and sheets** (section 4).
7. **Persist**: Version → File → Thumbnail and derived tags, in one transaction.

All decoding runs in a worker thread (or Electron utility process) with a timeout, so a bad file can't block the main process or the Next.js request path.

## 3. Derived tag schema

Stored per file version. Each tag = `{ key, value, source: 'derived', analyzer: '2d@<semver>', derivedAt }`. Overrides = `{ key, value, source: 'manual', at }` in a separate table; the effective value is the override if there is one, otherwise the derived value.

| Key | Type | Rule |
|---|---|---|
| `image.width` / `image.height` | int | From probe. |
| `image.format` | enum | png, jpeg, webp, gif, tga, psd, ktx2, dds |
| `image.alpha` | bool | Has an alpha channel. An optional pixel scan (behind a setting) narrows this to "has at least one pixel with alpha below 255". |
| `image.pot` | bool | Width and height are both powers of two. |
| `image.square` | bool | width == height |
| `image.animated` | bool | Frame count > 1 (APNG, GIF, WebP), **or** the file is a member of a frame sequence or GameMaker sprite. |
| `image.frameCount` | int | Frames in the file, or members of the sequence. |
| `image.fps` | number? | From GIF/APNG/WebP delays, or the GameMaker sprite playback speed. |
| `image.mipCount` | int? | KTX2/DDS only. |
| `image.gpuFormat` | string? | KTX2 vkFormat / DDS FourCC (e.g. BC7, ETC1S, UASTC). |
| `image.colorSpace` | enum? | srgb / linear / unknown (ICC or KTX2 DFD). |
| `image.layerCount` | int? | PSD only. |
| `image.oversize` | bool | A side is over a configurable texture budget (default 4096). |
| `sprite.kind` | enum? | `sheet`, `sequence`, `gamemaker`, or not set. |
| `sprite.frameSize` | `{w,h}`? | For sheets and GameMaker sprites. |

Tag keys use dotted names so the 3D area (`mesh.*`) and engine areas (`gm.*`, `godot.*`) share one namespace without clashing.

## 4. Sprite sheets and frame sequences

One shared model, to be agreed with the Engine-specific session (engine areas fill it in; this area owns the generic cases):

```ts
interface SpriteSource {
  kind: 'sheet' | 'sequence' | 'gamemaker';
  frames: FrameRef[];                  // ordered
  frameSize: { w: number; h: number };
  fps?: number;
  origin?: { x: number; y: number };   // GameMaker xorigin/yorigin
  loop?: boolean;
}
type FrameRef =
  | { fileId: string }                                                          // one file per frame
  | { fileId: string; rect: { x: number; y: number; w: number; h: number } };   // sheet cell
```

- **Frame sequences**: files in one folder that match `<base>[_-.]?<digits>.<ext>`, with at least 2 members of the same size and format. Gaps in the numbering get a warning but are allowed. Grouped as one Asset with many Files. Detection is a pure function over a file list.
- **Sprite sheets**: only from an explicit description: a TexturePacker/Aseprite JSON sidecar (hash or array format), or a grid the user enters (cols × rows, padding). No guessing a grid from the pixels in v1.
- **GameMaker sprites**: the GameMaker parser (Engine area, step 6) reads the sprite `.yy` (frames, layers, width/height, origin, playback speed) and finds the frame PNGs by GUID next to it. It outputs a `SpriteSource` of kind `gamemaker`; this area thumbnails the first frame and derives `image.*` tags. For multi-layer sprites, v1 uses the composited frame PNG that GameMaker writes, not separate layers (to check against fixtures).
- **Preview (step 7)**: PixiJS (MIT) `AnimatedSprite` built from `SpriteSource`, loading frames through the app's file route (never raw filesystem paths). Play, pause, step, an fps slider, and a toggle to show the origin.

## 5. Dependencies and licenses

| Package | License | Use | Status |
|---|---|---|---|
| sharp | Apache-2.0 | thumbnails, metadata | OK |
| libvips (prebuilt `@img/sharp-libvips-*`) | LGPL-3.0-or-later for the prebuilt bundle (libvips itself LGPL-2.1-or-later; the bundled libraries are mostly permissive) | native decoder | **Flag.** LGPL loaded as a separate shared library is compatible with an MIT app. Packaging must keep it as a separate file the user can replace (not statically linked, unpacked from the asar archive) and ship its license notices. Check the exact licenses in the installed package's `THIRD-PARTY-NOTICES` during step 5. |
| exifr | MIT | EXIF/XMP/ICC | OK |
| jimp | MIT | fallback thumbnailer | OK |
| ag-psd | MIT | PSD composite and layer count | **Not installed** (not in `package.json`); planned only. Check the license if adopted. |
| ktx-parse | MIT | KTX2 header | **Not installed** (not in `package.json`); planned only. Check the license if adopted. |
| PixiJS | MIT | sprite preview (step 7) | OK |
| TGA decoder | in-house | TGA decode (uncompressed + RLE, ~150 lines) | rather than depend on an unmaintained package |
| DDS header parser | in-house | header parse (<100 lines) | |
| FFmpeg | LGPL or GPL depending on the build | video thumbnails | **Optional worker only**, never bundled with the core app. No fluent-ffmpeg (deprecated). |

No Shotgun Toolkit code, no FBX SDK, nothing GPL in the core app.

## 6. Video thumbnails (optional)

- Only if the FFmpeg worker image is installed (worker distribution belongs to the Build area). The core app calls a `VideoThumbnailer` across a process boundary: spawned CLI with arguments passed as an array, never through a shell, plus a timeout and an output size cap.
- With no worker: a placeholder thumbnail, no duration.

## 7. Hardening against malformed files

- Magic-byte check before any decoder. Limits checked **before** decoding: file ≤ 512 MiB (configurable), pixels ≤ 268 M (sharp `limitInputPixels`), each side ≤ 32768, frames ≤ 2000, PSD layers ≤ 5000.
- Each decode runs in a worker with a timeout (default 15 s) and a memory ceiling; on breach the worker is killed and the file marked `analysis: failed` with a reason code. One bad file never fails a whole ingest batch.
- Header parsers (TGA, DDS, KTX2, PSD) read through a bounds-checked `ByteReader` that throws a typed `MalformedFileError`; it guards against truncation, integer overflow in `w*h*bpp`, and offsets past the end of the file.
- exifr reads only the blocks needed; its errors are caught and logged as warnings, and metadata becomes `{}`.
- No ImageMagick and no shelling out for images.
- Failed files keep their record and their manual tags; re-analysis can be retried.

## 8. Fixtures and tests

`fixtures/2d/` (small files made by a generation script, CC0, committed):
- `pot_256_rgba.png`, `npot_300x200_rgb.jpg`, `alpha_channel_opaque.png`
- `anim_8f.gif`, `anim_4f.apng`, `anim_6f.webp`, `static.webp`
- `rle_32bit.tga`, `uncompressed_24bit.tga`, `bottom_left_origin.tga`
- `simple_3layers.psd`, `no_composite.psd`
- `bc7_mips.dds`, `etc1s_mips.ktx2`, `cube.ktx2`
- `walk_0001..0008.png` (sequence), `gap_01,02,04.png` (sequence with a gap)
- `sheet_4x2.png` + `sheet_4x2.json` (TexturePacker hash format)
- GameMaker `spr_player/` with `.yy` and frame PNGs (shared with the Engine area; made in a scratch project, not taken from any commercial game)
- Malformed: truncated PNG, PNG header claiming 100000×100000, TGA with a bad RLE count, DDS with the wrong magic number, KTX2 with a level offset past the end, a 0-byte file, a JPEG renamed `.png`, a random-bytes `.psd`.

Tests:
- **Unit**: `derive2DTags` table tests (one row per fixture, expected tags); sequence detection over file lists; header parsers under truncation (every prefix length of each fixture must throw `MalformedFileError` or succeed, never hang or crash).
- **Override invariant**: derive → override `image.animated=false` → re-derive → the effective value is still `false`.
- **Integration (step 5 gate)**: ingest `fixtures/2d`; expected thumbnails exist, malformed files are `analysis: failed`, and the batch completes.
- **jimp fallback**: force the sharp adapter to be unavailable; PNG and JPEG fixtures still get thumbnails.
- **Step 7 gate**: GameMaker `spr_player` and `walk_*` render in PixiJS (screenshot check, frame count matches).

## 9. Runbook mapping

- **Step 5**: sections 2, 3, 5, 7; 2D fixtures run alongside the glTF fixtures in the same gate.
- **Step 6 (Engine area)**: GameMaker `.yy` → `SpriteSource` (the section 4 contract).
- **Step 7**: PixiJS preview of `SpriteSource` (section 4), with the GameMaker fixture.

## 10. Open questions for the owner

1. TGA and PSD in v1 (TGA via a decoder written in-house, PSD composite only), or move them to v1.1?
2. KTX2/DDS: is a placeholder thumbnail (header data only) acceptable, or is a pixel preview needed (adds the Basis WASM transcoder)?
3. Never read GPS from EXIF (proposed), or read it and store it?
4. Should `image.alpha` mean "has an alpha channel" (proposed) or "has transparent pixels"?
5. Is the default texture budget for `image.oversize` 4096?
6. Aseprite files: v1 or v1.1?
7. Is it OK to ship libvips under the LGPL (license notices included, kept as a separate replaceable shared library)?
8. Should frame sequences be grouped into one Asset automatically, or only after the user confirms?
