# GameMaker project formats: review notes for step 6

> **Status (2026-12-05): built in 1.0–1.2 (`gamemaker` v6).** See §8 (as-built notes) at the bottom of this page and [../architecture/engine.md](../architecture/engine.md), [../architecture/analysis.md](../architecture/analysis.md), [../architecture/engine-files.md](../architecture/engine-files.md), and [../architecture/preview.md](../architecture/preview.md). Sections 1–7 preserve the original pre-1.0 reference notes.

Author: GameMaker Engine specialist (advisory). Parser owner: Engine-specific File Types session.
Sources: `docs/areas/engine-file-types.md`, `docs/contracts/step-6-engine.md` (§3), and general knowledge of GameMaker (2.3 to 2024.x). No real project, EULA or package was opened for this note, and nothing was fetched from the web.
**Everything here is from memory unless marked "verified". Treat every field name and number as unverified until it is checked against a project the owner made in their own install (open question A9).**

## 1. Project layout

```
MyGame/
  MyGame.yyp                  project manifest (JSON), the only .yyp
  sprites/<name>/<name>.yy    sprite definition
  sprites/<name>/<frameId>.png            composite frame image
  sprites/<name>/layers/<frameId>/<layerId>.png   per-layer images
  objects/<name>/<name>.yy    object definition
  objects/<name>/Create_0.gml, Step_0.gml, Draw_0.gml, Collision_<obj>.gml ...   CODE: never read
  rooms/<name>/<name>.yy      room definition
  rooms/<name>/RoomCreationCode.gml                                            CODE: never read
  scripts/<name>/<name>.yy + <name>.gml                                        CODE: never read
  folders/*.yy                IDE tree folders (virtual, not disk folders), unverified for newest versions
  tilesets/, paths/, sounds/, shaders/ (.vsh/.fsh = code), fonts/, timelines/, animcurves/, sequences/, notes/, extensions/, texturegroups/ (unverified list)
  datafiles/                  Included Files, arbitrary user data
  options/                    platform option files
```

Notes:
- Frame PNG names are GUIDs (the frame's `name` and each layer's `name`), not `frame_0.png`. The mapping is in the sprite `.yy`, not in file order. Do not guess from sorting filenames.
- The `.yyp` lists resources as `{ "id": { "name": "spr_player", "path": "sprites/spr_player/spr_player.yy" } }` (old style; newer keeps the `id` shape, unverified). Paths use forward slashes, relative to the `.yyp` folder.
- Event `.gml` files sit next to the object `.yy`. Their names encode the event: `Create_0`, `Step_0` (step, sub 0/1/2 = normal/begin/end), `Draw_0`, `Alarm_3`, `Collision_<objectName>`, `Other_4`, and so on. Record the path only, never read the file.

## 2. The .yy format across versions

### Old style (2.3 up to about 2022 releases)
JSON with **trailing commas** in nearly every array and object, and a trailing comma before the closing brace of nested objects. Keys are plain: `"resourceType": "GMSprite"`, `"resourceVersion": "1.0"`, `"name": "spr_player"`, `"tags": []`, `"parent": { "name": "Sprites", "path": "folders/Sprites.yy" }`.

### Newer style (2023.x and later, unverified for which release exactly)
Adds marker keys and a `%Name` key: `"$GMSprite": ""` (type marker, value may be a version string such as `"v2"`, unverified), `"%Name": "spr_player"` next to `"name"`, and `"resourceVersion": "2.0"`. Child objects get their own markers: `"$GMSpriteFrame": ""`, `"$GMImageLayer": ""`, `"$GMSequence": "v1"`, `"$GMRoom"`, `"$GMObject"`, `"$GMProject"`. Whether `"resourceType"` is still present, and whether trailing commas are still written, is **unverified**. The parser must accept all four combinations (markers or not, trailing commas or not).

Reader rules (both styles):
- Detect the resource kind from `resourceType` first, then from any key starting with `$GM` as fallback. Do not trust the folder name.
- Unknown keys are ignored. Missing keys give `null` or omitted, not a failure.
- Key order is not meaningful.

### Sprite fields worth reading (old-style names; newer likely identical, unverified)
| Want | Where |
|---|---|
| Size | top-level `width`, `height` (integers) |
| Frames | `frames[]`; each has `name` (GUID), `compositeImage`, `images[]`. Frame count = `frames.length`. Composite PNG = `<spriteFolder>/<frame.name>.png` |
| Layers | top-level `layers[]` (`name` GUID, `displayName`, `visible`, `opacity`, `blendMode`); layer PNG = `<spriteFolder>/layers/<frame.name>/<layer.name>.png` |
| Origin | `origin` (enum, unverified: 0 top-left, 1 top-centre, 2 top-right, 3 middle-left, 4 centre, 5 middle-right, 6 bottom-left, 7 bottom-centre, 8 bottom-right, 9 custom) and `sequence.xorigin` / `sequence.yorigin` (the real pixel values; read these) |
| Playback speed | `sequence.playbackSpeed` (number) with `sequence.playbackSpeedType` (0 = frames per second, 1 = frames per game frame, unverified). Default 30 FPS-ish. Also `sequence.length` (frame count as float) and `sequence.playback` (loop mode enum, unverified) |
| Bounding box | `bbox_left/right/top/bottom`, `bboxMode`, `collisionKind`: parseable but not needed in v1 |
| Sprite type | `type`: 0 bitmap, 1 SWF, 2 Spine (unverified). Spine/SWF sprites have no frame PNGs; do not report 0 frames as corrupt |
| 9-slice, tiling | `nineSlice`, `HTile`, `VTile`: ignore |

Composite versus layers: `compositeImage` names a frame image; the file on disk is the composite. If the composite PNG is missing, the contract says resolve what exists and set `fileRecordId: null` for the rest. The area doc suggests falling back to the first layer; that is a preview decision (step 7), not a parser one.

Frame ids and `FrameId` references inside `images[]` and `compositeImage` are `{ "name": "<guid>", "path": "sprites/<n>/<n>.yy" }` objects, not strings. A parser that expects a string will mis-read them.

## 3. Room and object fields worth tracking

**Room** (`rooms/<name>/<name>.yy`)
- `roomSettings.Width`, `roomSettings.Height` (capital W/H, a common slip), `persistent`, `inheritRoomSettings`.
- `layers[]`: each has `resourceType` (`GMRInstanceLayer`, `GMRTileLayer`, `GMRBackgroundLayer`, `GMRAssetLayer`, `GMRPathLayer`, `GMREffectLayer`; newer style `$GMRInstanceLayer`), `name`, `visible`, `depth`, and nested `layers[]` (layer groups, so the count must recurse with the depth limit).
- Instance count = sum of `instances[]` over instance layers. Each instance has `objectId: { name, path }`, `x`, `y`, `scaleX`, `scaleY`, `rotation`, plus `creationCodeFile` (a `.gml` path: record only).
- `views[]`, `viewSettings.enableViews`, `physicsSettings`: optional for later.
- `parent` (IDE folder) and `parentRoom` (room inheritance) are references, not containment.

**Object** (`objects/<name>/<name>.yy`)
- `spriteId` and `spriteMaskId`: either `null` or `{ name, path }`. `null` is common.
- `parentObjectId`: same shape or `null`.
- `eventList[]`: each `{ eventType, eventNum, collisionObjectId }` (+ `resourceType: "GMEvent"`). Event count = array length. Do not map `eventType` to a `.gml` file path in v1 unless the owner wants it; the mapping rules are fiddly.
- `visible`, `solid`, `persistent`, `physicsObject`: simple booleans, optional.

**Project** (`.yyp`)
- `resources[]` count by type, derived from each `id.path` prefix (`sprites/`, `objects/`, `rooms/`, ...), not from a folder name field, which may be absent.
- Also present (unverified names): `Folders`, `RoomOrderNodes`, `IncludedFiles`, `TextureGroups`, `AudioGroups`, `MetaData.IDEVersion` (useful as a derived tag, e.g. `gm:ide=2024.x`), `defaultScriptType`.
- `MetaData.IDEVersion` is a string; keep it as a string, never `parseFloat` it.

## 4. Edge cases for the step-6 fixtures

Synthetic fixtures only (A9). Build them by hand from this note, then compare to a real project once the owner supplies one.

1. Old-style sprite, 3 frames, trailing commas everywhere, composite PNGs present: `frames: 3`, 3 `frameFiles` resolved.
2. New-style sprite (`$GMSprite`, `%Name`), same content: identical metadata.
3. New-style markers **with** trailing commas, and old-style markers **without** trailing commas: both parse.
4. Sprite with 1 frame (no `animated` tag), and with 0 frames (empty `frames`): no crash, `frames: 0`.
5. Frame PNG referenced but missing from the file index: `fileRecordId: null`, not an error.
6. Layer PNGs present but composite missing.
7. Sprite whose `name` differs from its folder or file name: use the JSON `name`, and keep the path from the file record.
8. Spine/SWF sprite type with no PNGs.
9. Object with `spriteId: null`, `parentObjectId: null`, no events; and an object with several events including a collision event.
10. Room with nested layer groups and instances in two layers; room with zero layers.
11. `.yyp` with 0 resources, and with a resource whose `path` is `../../etc/passwd`, an absolute path, a UNC path, or a drive letter: counted, never resolved outside the project.
12. Trailing comma at the top level, after the last array item, and in an empty array (`[,]` is invalid and must throw `EngineParseError`, not be accepted).
13. UTF-8 BOM at file start; CRLF line endings; one very long line (a 5 MB minified `.yy`).
14. Huge numbers (`1e999`), negative sizes, `width` as a string, `frames` as an object instead of an array: wrong types give `null`/omitted or `EngineParseError`, never a thrown `TypeError`.
15. Strings containing `//`, `/* */`, `,]` and `,}` inside quoted text: the tolerant reader must not treat them as comments or trailing commas.
16. Duplicate keys: last one wins, deterministically.
17. Marker text in a fixture `.gml` body (e.g. `SECRET_MARKER_GML`): assert `readBytes`/`openRead` never touched any `.gml`, and the marker is nowhere in the row. Names and paths may appear; contents may not.
18. Depth bomb (`[[[[...` 10000 deep) and a 1M-item array: error at `LIMITS.depth` / `LIMITS.sections`, in time.
19. Unicode escapes (`é`, surrogate pairs, a lone surrogate) in names.

## 5. Mistakes to watch for when reviewing the parser

- A regex trailing-comma stripper that rewrites commas inside string values (`"a,}"`). It must be string-aware, or be a real tolerant tokenizer.
- Accepting comments, `NaN`, single quotes or unquoted keys (the contract says no).
- Recursive descent without a depth counter (stack overflow is a `RangeError`, not an `EngineParseError`).
- Running `JSON.parse` after comma stripping on a 32 MB string without checking `LIMITS.textBytes` first.
- Treating `compositeImage.FrameId` as a string; using `frame.name` as a filename without checking it is a plain GUID (no `/`, `..`, `\`).
- Building PNG paths from JSON text and letting `..` or an absolute path through. Frame GUIDs and `path` values are untrusted data; normalize and reject escapes.
- Taking `frames` from `sequence.length` (a float) instead of `frames.length`.
- Treating `playbackSpeed` as FPS without looking at `playbackSpeedType`.
- Reading `xorigin`/`yorigin` from the top level when they live under `sequence`.
- `Width` vs `width` in rooms.
- Reading `.gml`, `.vsh`, `.fsh`, or the `creationCodeFile` / `RoomCreationCode.gml` target. Only paths are allowed.
- Treating the folder name as the resource name or type.
- Assuming one marker style per project: old and new `.yy` files may sit side by side in an upgraded project (unverified, but plausible).
- Guessing when `resourceType` is unknown: succeed with the raw string.
- Snapshot tests that depend on object key order.
- Failing the whole analysis when one frame PNG is missing.
- Parsing `IDEVersion` (strings like `2024.8.1.171`) as a number.

## 6. License and EULA concerns

- **GameMaker EULA**: unverified. Nobody has read it here. Reading and indexing project files the user already owns, with our own parser and no GameMaker code, runtime or assets shipped, is likely fine, but the owner must read the current EULA before release. Check: any clause on reverse engineering or tools that read project formats; any clause on redistributing project files or sample assets (relevant to committing real `.yy` / `.yyp` fixtures to an MIT repo); any clause on use of the GameMaker name or logo (use the plain-text name only, no logo).
- **@bscotch/yy**: do not depend on it, not even as a devDependency, until someone has read the npm `license` field and the repo LICENSE and confirmed it is MIT-compatible. It also writes files and pulls in extra dependencies we do not need. Step 6 uses our own tolerant reader, so nothing is lost. `check:licenses` should reject it if it appears in the lockfile without a recorded exception.
- **yy-typings**: listed in the area doc as MIT OR Apache-2.0; also unverified. Reading reference only; no dependency in step 6 (the contract adds none).
- **Real fixtures**: engine-written `.yy` / `.yyp` files are small JSON and probably carry little copyrightable content, but that is a legal question. Keep fixtures synthetic until A9 is answered.
- Do not copy field lists from `@bscotch/yy` or `yy-typings` source verbatim; write our own Zod schema from observed files.

## 7. Open questions for the owner

1. Which GameMaker versions must v1 support: pre-2023 (trailing commas, `resourceType`), 2023+ (`$GM…`, `%Name`), or both? Recommendation: both.
2. Can you create a tiny project in your own install (one 3-frame sprite, one object with a few events, one room with two layers), saved once in an older IDE and once in the current one, so every field name here can be verified? May those be committed after the EULA check?
3. Has anyone read the current GameMaker EULA and the @bscotch/yy and yy-typings licenses? Who signs off?
4. Is "GameMaker" as a plain-text name in the UI acceptable, with no logo?
5. Spine and SWF sprites: show "no preview" in v1 (recommended), or out of scope?
6. Rooms and objects: metadata only in v1 (recommended), or list the objects used in a room as linked Files?
7. Should an object's event `.gml` paths be listed in the UI (path only), or hidden? (Ties to area question 7 on code files.)
8. Store the IDE version as a derived tag (`gm:ide=…`)?

## 8. As-built notes (analyzer v6 & enhanced rendering)

- **Parser & analyzer (`src/engine/gamemaker/yy.ts`, `helpers.ts`, `model.ts`, `src/analysis/gamemaker.ts` v6)**:
  - Both legacy (`resourceType`) and 2023+ (`$GM*`, `%Name`) markers are supported at the root and on all nested room layers, assets, and sequence tracks.
  - Full resource coverage: `GMSprite` (layers + layer fallback when composite PNG is absent, sprite type bitmap/SWF/Spine, bbox, 9-slice, playback mode, variable per-frame durations, texture group), `GMRoom` (nested layers, `GMRAssetLayer` sprites/sequences, `GMRPathLayer`, `parentRoom`, views, persistent, creation-code presence flag only), `GMObject` (flags, variables, expanded event labels), `GMProject` (`.yyp` room order, texture/audio groups, configs, included file count), `GMTileSet`, `GMSound` (sibling audio resolution), `GMFont` (glyph table + `<name>.png` atlas resolution), `GMPath`, `GMAnimCurve`, `GMSequence`, `GMParticleSystem`, `GMShader` (type enum only; `.vsh`/`.fsh` excluded as code in `src/lib/codeFiles.ts`), `GMTimeline` (step numbers only), `GMScript`, `GMNote`, and `GMExtension`.
- **Thumbnails & browser integration (`src/runtime/gmThumbnail.ts`, `src/runtime/fileResponse.ts`, `src/components/app/browserActions.tsx`)**:
  - `GET /files/:id/thumbnail` delegates `.yy` sprites, fonts, tilesets, and objects (with cycle-safe parent inheritance) to the resolved underlying image file's cached 256px WebP thumbnail, and renders/caches server-side composited 256px WebP room overview thumbnails (`renderGameMakerRoomThumbnail()`, cached in `CacheStore` under `thumbnails/gm-room-v1-<sha256>-256.webp` derived via `roomThumbnailKeyFor()` / `roomThumbnailHashFor()` from sanitized room metadata plus referenced tile/sprite/asset/instance image checksums via `FileAccess`, so sprite PNG edits invalidate and refresh room posters automatically; `tests/int/gm-thumbnail.int.spec.ts`).
  - The Files browser surfaces GameMaker subtypes and matching icons via `loadEngineSubtypes()`.
- **Rendering (`src/preview/gamemaker.ts`, `src/engine/gamemaker/{roomDecode,model}.ts`, `src/components/preview/gamemaker/`)**:
  - `SpritePlayer`: frame stepping, scrubber, keyboard controls, FPS override, ping-pong/once/variable frame durations, zoom & background switcher, Origin/Collision/Mask/9-slice overlays, layer toggles, and Compare `sync.play`.
  - `GMObject` previews via its sprite (or inherited parent sprite) with optional collision mask overlay; `GMSound` delegates to `AudioPlayer`; `GMTileSet` renders in `GmTilesetViewer` (with animated tile playback), alongside `GMFont`, `GMPath`, `GMAnimCurve`, and `$GMSequence` timeline playback (`GmSequenceViewer.tsx`, exposed in Compare as `gm-sequence` as well).
  - `GMRoom` renders in `GmRoomViewer` (available side-by-side in Compare with `inCompare: true`), supporting cycle-guarded `parentRoom` layer inheritance, worker-decoded `roomDecode.ts` supporting both `TileSerialiseData` and RLE `TileCompressedData` with `MAX_ROOM_TILES` bomb caps, mirror/flip/rotate tile bitflags, depth-sorted layers, pan/zoom, layer toggles, viewport/grid/label overlays, and click-to-inspect.
