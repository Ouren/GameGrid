# Quake family and TrenchBroom: format guide and implementation proposal

> **Status (2026-12-05): built in 1.0.** For the as-built code map see [../architecture/engine.md](../architecture/engine.md), [../architecture/analysis.md](../architecture/analysis.md), [../architecture/preview.md](../architecture/preview.md), and §6 below. The text below preserves the original 2026-11-24 format guide and design.

Owner: Quake Czar session. Written 2026-11-24.
Audience: lead, Rendering (viewer and fly camera), File IO (`FileAccess`), Bug Fixing (fixtures, fuzz).

**Trust tags.** **[doc]** = stated by a public prose source (§7.5). **[calc]** = our own arithmetic or geometry. **[repo]** = checked in this repo. **[design]** = our choice. **[UNVERIFIED]** = memory, inference, a search snippet or conflicting sources; confirm before relying on it (§10). Web pages were read through a summarising fetch tool, so check exact literals against real files. Untagged layouts in §1 are [doc].

**This design is clean-room.** It is built from public format documentation. No code from TrenchBroom, id Software's tools or engine source, or ericw-tools was read or ported. Keep it that way (§7.2).

---

## 0. Scope and recommendation

**Owner decisions (2026-11-24):**
1. GameGrid should preview TrenchBroom files and let the user fly around inside them.
2. **Reading, viewing and navigation only. No editing.**
3. **GameGrid stays MIT-only.** An internal GPL build based on TrenchBroom was considered and **rejected by the owner on 2026-11-24**: no GPL build and no TrenchBroom-based code. TrenchBroom is the tool the team authors in; GameGrid only displays the files.
4. The purpose is **visibility**: content creators and producers can see the work.
5. **Each person installs GameGrid and points it at the folders.** Nothing needs to be shared outside the app.
6. **GameGrid creates thumbnails** for these files, in the **angled** style (§2.10).

**Non-goals [design]:** editing or saving maps, writing any file into a user folder, compiling (qbsp, vis, light), launching games or tools, running TrenchBroom compile profiles, collision, gameplay simulation, playing entity logic.

**Recommended order [design]:**

| Phase | Content |
|---|---|
| 1 (first slice, §8) | Valve 220 `.map` analysis, **thumbnails** and preview with PNG textures; FuncGodot texture and scene links; fly camera; producer views |
| 1b | WAD2/WAD3 textures and palettes. Standard-format alignment, gated on the black-box test (§2.4); until then Standard maps draw with an "approximate texture alignment" notice |
| 2 | `.bsp` BSP29 analysis and preview (embedded textures, no lightmaps), then lightmaps and `.lit` |
| 2b | BSP30 (Half-Life) and BSP2/2PSB preview, each after black-box checks |
| 3 | Track-and-summarise: `.pak`, `.mdl`, `.spr`, `.lmp`, `.fgd`, `.def`; Quake 2 `.wal`/IBSP38 preview if the owner needs it |

`docs/context.md` records the Quake scope. Phase 1 started 2026-11-26.
---

## 1. The files in a TrenchBroom project

TrenchBroom has no project file [UNVERIFIED]. A "project" is a folder of `.map` files plus whatever they reference (WADs, definition files, game config) and whatever compilers leave behind.

| File | Role | v1 handling |
|---|---|---|
| `.map` | Source level: text, brushes and entities | analyse, preview |
| `.wad` | Texture archive (WAD2 Quake, WAD3 Half-Life) | analyse, texture source |
| `.bsp` | Compiled level | analyse; preview in phase 2 |
| `.lit` | Coloured lightmaps next to a BSP | used by the BSP preview |
| `.ent` | Either plain entity text overriding a BSP, or XML entity definitions | detect which; summarise |
| `.pak` | Game data archive | list entries only |
| `.lmp` | Palette, colormap or 2D picture | palette source |
| `.mdl`, `.spr` | Models and sprites | headers only |
| `.fgd`, `.def` | Entity definitions | classname counts only |
| `GameConfig.cfg`, `CompilationProfiles.cfg` | TrenchBroom settings | **not parsed in v1** (§1.10) |
| `autosave/`, `*-crash.map`, `*-crash.txt`, `.pts`, `.prt` | Backups, crash dumps, leak and portal files | see §1.11 |

### 1.0 Detection: never trust the extension

| Ext | Collides with | Accept only when |
|---|---|---|
| `.map` | **JavaScript/CSS source maps** (very common), linker maps, other games | see below |
| `.wad` | Doom `IWAD`/`PWAD` (16-byte entries) | magic `WAD2` or `WAD3` |
| `.bsp` | Source `VBSP`, Quake 3, Raven `RBSP` | int32 29 or 30, `BSP2`, `2PSB`, or `IBSP` + 38 (46: detect only) |
| `.pak` | Unreal `.pak` (magic in a footer), SiN `SPAK`, ZIP, others | `PACK` and a directory that validates |
| `.mdl` | Half-Life `IDST` (Source reportedly the same [UNVERIFIED]), Simulink, many others | `IDPO` + version 6 |
| `.spr` | other formats | `IDSP` + 1 (Quake) or 2 (Half-Life) |
| `.def` | Windows module-definition files [UNVERIFIED] | contains a `/*QUAKED` block |
| `.ent` | two unrelated Quake uses | first non-blank byte: `{` or `//` = entity text, `<` = XML definitions [calc] |

**`.map` sniff [design]:** read only a bounded head (64 KiB, through `openRead` with a range; skipped comments count toward it). Skip a BOM, whitespace and `//` lines and require `{`. Accept when it is followed by another `{` or by quoted pairs separated by whitespace only, and the head shows a `"classname"` or a brush face line. A head with `{`, a quoted string and `:` is a JSON source map: reject at once. Before reading anything, skip a name whose part before `.map` is a code file by `isCodeFile` (the source maps of scripts), because source maps can embed source code; add no new code-extension literals, which would trip `check:no-code-parsing`. The size cap and any error apply **only after the sniff passes**. [repo] The runner writes a metadata row even for a rejected file: either add a "not applicable" result that writes nothing, or store `{notQuake: true}` and hide such rows on the file page and in `getPreviewSource`. Either way, no tags and no error, or every web project would fill with analysis errors. One exception to the silent rejection: if the first token after the BOM, whitespace and comments is `Version` followed by `2`, it is a Doom 3 map [UNVERIFIED]; report "unsupported map dialect" (the code-file name skip still comes first).

### 1.1 `.map`

Plain text, LF or CRLF, `//` comments.

```
file     := entity*
entity   := '{' ( '"key"' '"value"' | brush )* '}'
brush    := '{' face+ '}'            // classic
          | '{' primitive '}'        // brushDef, patchDef2, brushDef3, patchDef3
```

**Face lines:**

```
Standard:  ( x y z ) ( x y z ) ( x y z ) TEX xoff yoff rot xscale yscale
Valve 220: ( x y z ) ( x y z ) ( x y z ) TEX [ ux uy uz uoff ] [ vx vy vz voff ] rot xscale yscale
```

- Valve 220 maps carry worldspawn `"mapversion" "220"`. **Detect per face** (is the token after the name `[`?); do not rely on the key or header [design].
- The three points define a plane. They need not lie on the visible face. With points p1, p2, p3 in file order, the **outward** normal is `normalize((p3 − p1) × (p2 − p1))`, and the brush is the intersection of `n·x ≤ n·p1` over its faces [doc; checked [calc] on all six faces of the published box example]. Points run clockwise seen from outside. One doc (QuArK) gives the opposite cross product; it fails that box. Do not use it.
- Collinear points make an invalid face. A closed brush needs at least 4 planes.
- Numbers may be floats and `-0`. **Exponent notation must be accepted:** it occurs in the owner's test map (§11), where points are often not integers either.
- Texture names are unquoted tokens and may contain `{ * + - ! # /`. After the third point, take the next whitespace-delimited token as the name [design]. Whether TrenchBroom ever quotes a name containing spaces is [UNVERIFIED]; accept a quoted name too.
- **Escaping of `"` and `\` inside values is [UNVERIFIED].** [design] Parse by tokens, not lines. A quote preceded by an odd number of backslashes does not end a string; keep the characters raw; values may span lines (another importer allows both). A value ending in a lone backslash, such as a Windows path, would run past its quote, so cap value length and, if that rule fails, retry treating the quote at end of line as closing. `//` inside a quoted string is not a comment. Include quotes and backslashes in the black-box save test.

**Parsing rules fixed in step 1** (as built in `src/engine/quake`):
- **Quotes:** the strict rule applies first. Closing a quote that follows an odd number of backslashes is only a retry, used when there is no strict close, what follows it is invalid, or the string is too long. What may follow: after a key, a quote; after a value, a quote, `{` or `}`; after a quoted texture name, a number or `[`; or the line ends there or continues with `//`. The sniff uses the same retry (it also lets `:` through, so JSON is rejected). This is a heuristic until TrenchBroom's escaping is verified.
- **Numbers:** `nan`, `nan(ind)`, `inf` and `infinity` (signed, any case) are read as non-finite values for geometry to deal with; any other non-number rejects the file. No editor is verified to write these.
- **Header comments** `// Game:` and `// Format:` are read only before the first entity and within the first 64 KiB; the first non-empty value of each wins.
- **Skipped `brushDef` and patch blocks:** a brace counts when preceded by whitespace, the block word or a counted brace, and followed by whitespace, the end of the file or `//`.
- **`wad` entries:** take what follows the last slash, cut at the last `:`, trim characters up to U+0020, then reject empty names, dot names and names with control characters.
- **Dropped brushes** are counted per entity: an entity whose brushes were all dropped is still a brush entity, never a point entity. **Duplicate `_tb_id`** values are listed with how often each is declared; the first wins.

**Entities.** `worldspawn` (usually first; do not require it) holds the static world brushes. A **brush entity** contains brushes (`func_door`, `trigger_*`). A **point entity** has none and uses `"origin" "x y z"`. Brush entities may also have `origin`.

| Key | Meaning |
|---|---|
| `wad` | Semicolon-separated WAD paths, often absolute (they can contain a user name) |
| `message` | Level title |
| `sky` | Skybox name in several source ports; `skyname` in GoldSrc [UNVERIFIED] |
| `worldtype`, `sounds` | Quake theme and track; sources disagree on `worldtype` value names |
| `angle` | Yaw in degrees, 0 = +X (east), counterclockwise, 90 = +Y; −1 up, −2 down |
| `angles` | "pitch yaw roll" |
| `mangle` | yaw pitch roll for `light*` classes, otherwise like `angles`; `info_intermission` uses pitch (positive down) yaw roll |
| `_tb_mod`, `_tb_def` | TrenchBroom mods and definition file; value syntax [UNVERIFIED] |

Precedence between `angle`, `angles` and `mangle` is [UNVERIFIED].

**TrenchBroom specifics:**
- Header comments `// Game: <name>` and `// Format: <name>`: optional hints only.
- Format names in game configs: `Standard`, `Valve`, `Quake2`, `Quake2 (Valve)`, `Quake3 (legacy)`, `Quake3 (Valve)`, `Hexen2`.
- **Groups** are `func_group` entities with `_tb_type _tb_group`, `_tb_name`, `_tb_id`; nested groups and member entities point at a parent with `_tb_group`. Linked groups add `_tb_linked_group_id` and `_tb_transformation` (16 numbers). Each copy's brushes are already written out: **never apply the transform again.**
- **Layers** can be hidden, locked or omitted from export. They are stored as `func_group` entities with `_tb_` keys. Key names (`_tb_type _tb_layer`, `_tb_layer`, `_tb_layer_omit_from_export`, hidden/locked/sort-index keys) are [UNVERIFIED]; two are known only from search snippets.
- **Hidden and omit state is inherited** through nested groups to their brushes and member entities; resolve it iteratively. Keep each brush's layer and group id when drawing it as world: never merge first.
- Treat `_tb_linked_group_id` as an opaque string. A game config may name `_tb_textures` as the worldspawn attribute instead of `wad` [UNVERIFIED]; if it holds paths, store file names only, as for `wad`.
- A `func_group` carrying `_tb_type` is editor structure: draw it as world geometry. It often has **no brushes** (a group of entities); leave it out of point-entity and brush-entity counts and report groups and layers separately.
- The `_tb_*` parent links are untrusted: they can form cycles.

**Variants:**

| Variant | Difference | v1 |
|---|---|---|
| Quake 2 (Standard or Valve) | up to three trailing values: contents, surface flags, value (a search snippet gives a different order). Optional per face [UNVERIFIED: snippet]. For Quake2 (Valve), position and order [UNVERIFIED] | parse, keep raw |
| Hexen 2 | one extra unused number per face (a converter doc puts it after yscale) | parse, ignore |
| Daikatana | extra colour fields; syntax [UNVERIFIED] | tolerate trailing numbers |
| Quake 3 legacy / Valve | classic face lines, usually with the triple [UNVERIFIED: partly snippets] | parse |
| `brushDef` | `( p )( p )( p ) ( ( a b c ) ( d e f ) ) shader n n n`; 2D basis [UNVERIFIED] | count, do not draw |
| `patchDef2` | shader, `( W H 0 0 0 )`, grid of `( x y z u v )`; quadratic Bezier 3×3 sub-patches; row/column order [UNVERIFIED] | count, do not draw in v1 |
| `brushDef3`, `patchDef3` | idTech4 plane-based forms; plane sign has one forum example | skip the block, report |
| QuArK extended texture positioning | looks Standard but has a `//TX1` or `//TX2` comment; Standard UV rules give silently wrong results | detect and warn |

After `yscale`, read numeric tokens until the next `(` or `}` and interpret by count (0, 1, 3 or more) [design]. The TrenchBroom manual is inconsistent about Quake 3 patch support, so accept `patchDef2` regardless.

**Games TrenchBroom ships** (incomplete [UNVERIFIED]): Quake, Quake 2, Quake 3 (partial), Hexen 2, Half-Life (experimental), Daikatana, Generic, and some others. Users can add their own game configs.

**Tracker extracts:** format (standard, valve220, mixed), variant and game hint; entity, point-entity, brush-entity, brush, face, patch and invalid-brush counts; classname histogram; texture names with face counts; WAD **file names only**; worldspawn `message`, `sky`, `worldtype`, `mapversion`; player starts; bounds from built geometry (not from plane points).

### 1.2 `.wad` (WAD2, WAD3) and miptex

All integers little-endian.

| Header (12 bytes) | | Directory entry (32 bytes) | |
|---|---|---|---|
| char[4] | `WAD2` / `WAD3` | i32 | lump offset |
| i32 | entry count | i32 | size on disk |
| i32 | directory offset | i32 | size uncompressed |
| | | u8, u8, u16 | type, compression, padding |
| | | char[16] | name, NUL-padded, may be unterminated |

Lumps need not be contiguous, and files may hold unused space.

| Type | WAD2 | WAD3 |
|---|---|---|
| 0x40 | palette | spray decal, miptex-like [UNVERIFIED] |
| 0x42 | qpic | qpic |
| 0x43 | sound, unused | **miptex** (page read plus snippet) |
| 0x44 | **miptex** | |
| 0x45 / 0x46 | 0x45 console flat | font. A page read says 0x45, snippets say 0x46: treat both as "not a texture" |

Dispatch on magic first: 0x43 means different things. **Compression** was reportedly never implemented. Any nonzero value is "unsupported lump"; do not write a decompressor [design].

**Miptex (40-byte header):** `char name[16]; u32 width; u32 height; u32 offsets[4]`. Offsets are relative to the miptex start. Mip *i* is `(w>>i)×(h>>i)` 8-bit indices; follow the offsets, do not assume they are packed. Sources disagree on multiples of 8 or 16: accept any positive size whose mips fit. We only read mip 0 [design].

- **WAD2:** no per-texture palette; it needs a global one.
- **WAD3:** after mip 3: `u16 count` (≤ 256), then `count × RGB`. The count is snippet-supported in places; bounds-check it and tolerate trailing bytes.
- `gfx.wad` reportedly holds `CONCHARS`, a headerless 128×128 block typed like a texture (exact type byte [UNVERIFIED]). Match that name plus size 16384 **before** any miptex parse and treat it as not a texture. Validate every other miptex header before trusting the type byte.

**Names** (15 characters usable). Case-insensitive matching is [UNVERIFIED]; match with ASCII case folding and flag collisions [design].

| Prefix | Quake | Half-Life |
|---|---|---|
| `*` | liquid (`*lava`, `*slime`, else water) | |
| `!` | | liquid |
| `sky*` | sky: 256×128, two layers, index 0 transparent on the front one | `sky` shows the skybox [UNVERIFIED] |
| `+0`–`+9`, `+a`–`+j` | animation, alternate sequence | `+0`–`+9`, `+A` toggle |
| `-0`–`-9` | | random tiling |
| `{` | cut-out in modern ports, index 255 [UNVERIFIED for ports] | cut-out using index 255 of the texture's own palette |
| `clip`, `skip`, `hint`, `hintskip`, `origin`, `trigger` | tool textures (`trigger` is only a convention) | similar, upper case [UNVERIFIED] |

**Tracker extracts:** flavour, entry count, texture names and sizes (cap the list), lumps by type, unsupported lumps. Needs only the header, the directory and 40 bytes per miptex, so use ranged reads.

### 1.3 `.bsp`

Every lump is `(i32 offset, i32 length)` from the start of the file.

**BSP29 (Quake):** `i32 version = 29`, 15 lumps, 124-byte header. Lump order: 0 entities, 1 planes, 2 textures, 3 vertices, 4 visibility, 5 nodes, 6 texinfo, 7 faces, 8 lighting, 9 clipnodes, 10 leaves, 11 marksurfaces, 12 edges, 13 surfedges, 14 models.

| Record | Bytes | Fields |
|---|---|---|
| plane | 20 | f32 normal[3], f32 dist, i32 type |
| vertex | 12 | f32[3] |
| edge | 4 | u16 v0, v1 (edge 0 unused) |
| surfedge | 4 | signed; negative means edge −e walked backwards. **The Quake spec says 16-bit; int32 is [UNVERIFIED] for Quake 1** (§10) |
| face | 20 | u16 plane, u16 side, i32 firstSurfedge, u16 numSurfedges, u16 texinfo, u8 styles[4], i32 lightOffset (−1 none) |
| texinfo | 40 | f32 s[3], f32 sOffset, f32 t[3], f32 tOffset, u32 miptex, u32 flags (1 = special, no lightmap) |
| model | 64 | f32 mins[3], maxs[3], origin[3], i32 headnode[4], i32 visLeafs, i32 firstFace, i32 numFaces. Model 0 is the world |

The Quake spec gives field names and C type names; **the byte widths (4/2/1), and so these record sizes, are assumed** [UNVERIFIED] ([calc] sums). A prose BSP30 page agrees on the 20-byte plane and the 40-byte texinfo and miptex. Confirm by lump-length divisibility and index ranges.

**Texture lump:** `i32 count`, `i32 offset[count]` relative to the lump start, then miptex records (§1.2). Offset −1 (missing) and all-zero mip offsets (external) are [UNVERIFIED] for BSP29; handle both as "external".

**Entities lump:** the `{ "key" "value" }` text of §1.1 without brushes. A NUL terminator and `"model" "*N"` links from brush entities to model N are [UNVERIFIED].

We **do not need** nodes, leaves, clipnodes, marksurfaces or visibility to view a map, so we never parse them. That removes every tree walk from the attack surface [design].

**BSP2 and 2PSB:** magic `BSP2` or `2PSB`, same lumps. Edges, faces, leaves, nodes, marksurfaces and clipnodes are widened; 2PSB (deprecated) keeps 16-bit leaf and node boxes. **No prose source gives the record layouts**; they are [UNVERIFIED]. Entities, textures, planes, vertices, texinfo and models are not on the changed list, so analysis (entities, texture names, bounds) should work without them; preview does not. That those lumps are byte-identical is only an expectation [UNVERIFIED]: check divisibility and index ranges.

**BSPX:** optional block after the last lump (4-byte aligned): `BSPX`, i32 count, then `char name[24], i32 offset, i32 length`. Names include `RGBLIGHTING` and `DECOUPLED_LM`. Ignore all in v1 [design].

**BSP30 (Half-Life):** version 30; one unfinished prose page gives the same 15-lump order as BSP29 and 20-byte planes, 40-byte texinfo and miptex. Textures are embedded (with a per-texture palette) or external (all four mip offsets zero, found in a WAD3). Lighting is RGB. Face, surfedge and leaf layouts matching BSP29 is [UNVERIFIED]. A Blue Shift variant swaps lumps 0 and 1 [UNVERIFIED]: if lump 0 is not entity text but lump 1 is, treat them as swapped.

**Quake 2:** `IBSP`, u32 38, 19 lumps, 160-byte header. Order: entities, planes, vertices, visibility, nodes, texinfo, faces, lighting, leaves, leaffaces, leafbrushes, edges, surfedges, models, brushes, brushsides, pop, areas, areaportals. Face 20 bytes (u16 plane, u16 side, u32 firstEdge, u16 numEdges, u16 texinfo, u8 styles[4], u32 lightOffset). **Texinfo 76 bytes:** the two axis+offset groups, u32 flags, u32 value, `char name[32]`, u32 next. Textures are external `textures/<name>.wal`. Model size 48 is [UNVERIFIED].

**`.wal` (100-byte header):** `char name[32]; u32 width, height; i32 mipOffset[4]; char next[32]; u32 flags, contents, value`. No magic and no palette (it comes from `pics/colormap.pcx`: last 768 bytes, preceded by `0x0C`; also check the PCX header).

**Detect only:** Quake 3 `IBSP` 46 (17 lumps), Source `VBSP`, `RBSP`. Report "unsupported BSP version".

**Tracker extracts:** version, model/face/vertex counts (where the record size is known), world bounds from model 0, entity counts and classnames, worldspawn keys, texture names with embedded/external, has lightmaps, has vis, BSPX lump names.

### 1.4 `.pak`

`PACK`, u32 directory offset, u32 directory length. Entries are 64 bytes: `char name[56]` (may be unterminated), u32 offset, u32 length. No compression. Require `length % 64 == 0`. Daikatana also uses `PACK` with 72-byte compressed entries: test both strides, and if both or neither validate, report "unsupported". `.pk3` is a ZIP and is **not opened in v1**.

**Extract:** entry count, total size, extension histogram, map and WAD names. Never write entries to disk.

### 1.5 `.mdl` and `.spr` (headers only in v1)

**Quake `.mdl`:** `IDPO`, version 6, 84-byte header: ident, i32 version, f32 scale[3], f32 origin[3], f32 radius, f32 eye[3], i32 skins, i32 skinW, i32 skinH, i32 verts, i32 tris, i32 frames, i32 synctype, i32 flags, f32 size. Body: skins, texcoords (12 B each), triangles (16 B), frames (4 B packed vertices). Frame groups carry a count that some specs omit [UNVERIFIED]. A later model preview must not copy the engine's 162-entry normal table; compute normals from geometry [design].

**`.spr`:** `IDSP`. Version 1 (Quake), 36 bytes: ident, i32 version, i32 type, f32 radius, i32 maxW, i32 maxH, i32 frames, f32 beamLength, i32 synctype; frames use the external palette. Version 2 (Half-Life): 40 fixed bytes (adds a texture format after type), then i16 palette size and RGB palette. The type of its beam-length field is disputed (int32 or f32): treat it as 4 opaque bytes. Group frames are [UNVERIFIED] in places.

**Extract:** version, skin and frame counts, vertex and triangle counts, sizes. The sprite player could show `.spr` later.

### 1.6 `.lmp` and palettes

- **Palette** (`gfx/palette.lmp`): headerless 256 × RGB = **768 bytes**. Indices 224–255 are fullbright in Quake; 255 is transparent for sprites and 2D art.
- **`colormap.lmp`:** 16384 bytes (shipped file 16385), 64 shade rows × 256. We do not need it.
- **Picture:** `u32 width, u32 height, u8 pixels[w*h]`; only when `size == 8 + w*h`.

Not every `.lmp` is a picture. Classify by name and exact size [design].

### 1.7 `.lit` and `.ent`

- **`.lit`:** `QLIT`, i32 version 1, then RGB, exactly 3 × the BSP lighting lump length; a face's offset is multiplied by 3. Require size `8 + 3N`, otherwise ignore it. HDR and `.lux` variants are not supported.
- **External `.ent` (BSP side):** entity text that replaces the BSP's entity lump (`maps/<name>.ent`; engines differ). The preview does **not** apply it by default [design]; show that it exists.
- **XML `.ent`:** entity definitions (Radiant style, also read by TrenchBroom). Count classes. Parse with no DTDs and no external entities.

### 1.8 `.fgd`

Text, `//` comments, no formal spec. `@PointClass` / `@SolidClass` / `@BaseClass` + helpers (`base()`, `size()`, `color()`, `studio()`, `model()`) `= classname : "description" [ properties ]`; also `@include "file"`. Properties look like `key(type) : "label" : default : "help"`, with `choices` and `flags` lists. TrenchBroom's `model()` can be an **expression**: never evaluate it.

**v1:** list classnames by kind; skip helpers by balanced parentheses; **record but do not follow** `@include` [design]. The preview does not need definitions: the map itself says whether an entity has brushes.

### 1.9 `.def`

C-style `/*QUAKED name (r g b) (mins) (maxs) FLAGS... ` blocks (`?` replaces both bounds for brush entities), free text until `*/`; `-` appears as a placeholder flag. TrenchBroom adds `model(...);`. Ignore everything outside QUAKED blocks. **v1:** count classes. These blocks historically live inside QuakeC source files, which we never read (§9).

### 1.10 TrenchBroom configuration

- User data: `%AppData%\TrenchBroom` on Windows, `~/Library/Application Support/TrenchBroom` on macOS, `~/.TrenchBroom` on Linux; built-in games ship beside the application. Each game folder has `GameConfig.cfg`; a user folder overrides a built-in one.
- `GameConfig.cfg` is a map literal in TrenchBroom's expression language: JSON-like with `//` comments, **trailing commas** and unquoted expressions, so JSON parsers fail. Current version 9. Keys include `name`, `version`, `fileformats`, `filesystem`, `materials` (formerly `textures`), `entities`, `tags`, `faceattribs`, `softMapBounds`.
- `CompilationProfiles.cfg` (per game) holds tasks that **run external tools, copy, rename and delete files**. Engine profiles hold executable paths. File names and schema for engine profiles and preferences are [UNVERIFIED].

**v1 parses none of these** [design]. They sit outside the user's source folders, hold absolute paths and commands, and viewing does not need them. If ever read, treat them as inert data: never execute, expand or follow anything.

### 1.11 What TrenchBroom and compilers leave next to maps

- `autosave/` beside the map: up to 50 numbered backups, one per 10 minutes of changes. The exact name pattern (probably `name.N.map`) is [UNVERIFIED].
- `<map>-crash.map` and `<map>-crash.txt`.
- Compiler output: `.bsp`, `.lit`, `.pts` (leak path), `.prt` (portals), and often an exported copy such as `<name>-compile.map`.

**[repo]** `DEFAULT_IGNORE` (`src/storage/ignore.ts`) deliberately avoids generic folder names, so autosaves would be indexed as up to 50 near-duplicate maps. **Proposal:** do not ignore by default; let a saved view hide them with the existing path filter (§9). Do **not** store a path-derived `quake-autosave` tag yet: a move or rename keeps the checksum, so analysis does not re-run and the tag would go stale [repo]. It needs invalidation on move events first.

---

## 2. Previewing a `.map`

### 2.1 Pipeline

```
raw bytes ─► parseMap ─► buildBrushGeometry ─► resolve textures ─► batch by texture ─► three.js
            (pure)       (pure, budgeted)       (WAD, palette)       + entity markers
```

**[repo] The packaged-app spike passed** (2026-11-26): a worker created with `new Worker(new URL('./x.worker.ts', import.meta.url))` from a client-only component, importing from `src/engine/**`, loaded, exchanged transferred buffers, threw `EngineParseError` intact, was terminated on a page-side timeout and closed on navigation. Next rewrites `typeof window` even inside workers, so use `isWorkerScope()` (`src/engine/workerScope.ts`). `import()` inside the worker and large payloads are still untested. The viewer draws only when something changes (`frameloop="demand"`), including while flying.

**[design]** Parsing and geometry are pure modules in `src/engine/quake/` with no DOM, no Node and no `fs`. The analyzer runs them server-side. The viewer runs the same modules **in a browser Web Worker** on bytes from `/files/:id/raw`, matching how FBX is parsed client-side. The repo has no browser worker yet [repo]; confirm Next's worker bundling works in the packaged standalone build before relying on it. Rendering rates **this the main risk: spike a `new Worker(new URL(…, import.meta.url))` bundle in the packaged build first.** The viewer needs a timeout, `terminate()` on unmount or source change, transferable buffers, and an error path ending in "Could not preview this file". A lint or boundary check must keep `src/engine/quake` free of Node imports. No derived GLB in v1.

### 2.2 Brush planes to convex polygons (our own method, plain geometry)

For each brush:
1. For each face, compute unit `n` and `d = n·p1` in float64 (§1.1). Test collinearity relative to edge length, `|u × v| ≤ 1e-9·|u|·|v|` (also reject zero-length edges). A collinear, non-finite or over-cap plane **drops the whole brush** and counts it as invalid: dropping one face can leave a closed but wrong shape.
2. Drop duplicate planes (same `n` and `d` within tolerance), keeping the first.
3. For each remaining face, build a large square on its plane: take the world axis `h` least aligned with `n`; `a = normalize(h × n)`; `b = n × a`; centre `c = n·d`; corners `c + R(−a−b)`, `c + R(a−b)`, `c + R(a+b)`, `c + R(−a+b)`. Since `a × b = n` [calc], this winds counterclockwise seen from outside. `R` = 2 × the coordinate cap.
4. Clip that polygon against **every other** plane of the brush (Sutherland–Hodgman), with `s = n'·x − d'` and a **three-way** test (ε = 0.01): `s < −ε` inside, `s > ε` outside, otherwise on the plane. Keep inside and on-plane vertices; interpolate, at `t = sa/(sa − sb)`, only on edges whose ends are strictly inside and strictly outside, so `t` is always in [0, 1] and new vertices lie on the true plane. (Interpolating at the ε threshold instead moves geometry outward: on the owner's test map it grew the bounds by about the tolerance, §11.) Add a near-coplanar fixture.
5. Merge vertices closer than 0.01; drop polygons with fewer than 3 vertices or near-zero area.
6. If any vertex exceeds the coordinate cap, the brush is open: drop the whole brush. If fewer than 4 faces survive, drop it.
7. Fan-triangulate each polygon.

Cost grows roughly with the cube of faces per brush, so the work is **budgeted** (§6). Dropped brushes are counted and reported, never fatal.

**Coordinates.** Quake is Z-up. Use `three = s · (x, z, −y)`. This is a −90° turn about X with determinant +1, so nothing is mirrored and winding is preserved [calc]. The naive `(x, z, y)` swap mirrors the level. One spec calls Quake left-handed and others right-handed; **confirm with an asymmetric test map**.

**Precision.** Keep geometry in float64, subtract a robust centre (the spawn, or the median of brush box centres) before writing float32 buffers, and keep that offset for the camera and markers. One stray distant brush must not drag the centre: frame the camera and ceiling slider on percentile bounds, report full bounds separately and warn about outliers.

### 2.3 Batching and drawing

- One merged geometry per (texture, draw group). Draw groups: world, brush entity, liquid, sky, tool.
- Keep a table of triangle ranges `{start, count, entity, layer}`, because merged geometry otherwise loses identity. To toggle layers and groups, preallocate each index buffer at full size, rewrite the visible indices into it and change the draw range; don't allocate new GPU buffers. Crosshair picking runs about 10 times a second: per-brush boxes in a spatial grid are only the **broad phase**, then the ray is clipped against each candidate brush's planes (boxes alone are wrong for wedges, slanted and large diagonal brushes, which would hide visible things). World brushes are included so walls occlude; hidden layers and geometry removed by the ceiling cut are ignored. The range table and pick data come back from the worker as transferable typed arrays and are disposed on unmount. Cap the readout (32 keys, 200 characters per value).
- Nearest-neighbour magnification, mipmaps, repeat wrapping, sRGB. A "smooth textures" toggle is optional.
- The map has no lights we simulate. Shade by face normal (a fixed per-direction brightness baked into vertex colours) with unlit materials, so geometry reads clearly [design]. Do not reuse the model viewer's lighting rig, PBR presets, ground, grid, shadows or contact shadows (calibrated for PBR models), and hide their controls. Point-entity markers stay instanced.
- Hidden faces where brushes touch are drawn. Removing them is compiler work and out of scope.

### 2.4 Texture coordinates

`point` is in Quake units; the results are texels; divide by texture width and height. Subtract a per-face integer multiple of the size before writing float32 UVs.

**Valve 220** (explicit axes):
```
s = dot(point, U) / xscale + uoff
t = dot(point, V) / yscale + voff
```
`rot` is already baked into U and V: **do not apply it again.** Do not renormalise the axes. A zero scale is treated as 1 [design]; non-finite or zero-length axes give the face a flat fallback. Upload with `flipY = false`, so row 0 is `t = 0`; confirm orientation with a labelled test texture.

**Standard (paraxial).** What prose sources establish: the projection runs along the axis closest to the face normal; the coordinate pairs are (Y, Z) for ±X, (X, Z) for ±Y and (X, Y) for ±Z; sloped faces stretch (up to about 1.41×). A primer that marks the point as uncertain says offsets, rotation and scale act in that projected plane.

**What no permitted source establishes: the signs of the six axis pairs, the tie-break at 45°, the order of rotate, scale and offset, and the rotation direction.** This document deliberately gives no table from memory, because we can't show where such a memory came from.

**FuncGodot is not a source for this either (§7.2).** It implements Standard alignment, but we exclude that code on provenance grounds. Whoever derives these rules must not open its UV code or the related issue threads, and must derive **all** of them, including the order of operations, from the black-box pairs.

**Black-box route (no source code read).** We use only the output of tools run on the owner's own test files; no tool's code is read.
1. The owner (or any TrenchBroom user) makes a Standard map: a cube textured with a labelled asymmetric texture, one parameter changed per copy (offset, rotation 30°, uneven scale, negative scale), plus wedges with exact 45° normals such as (1,0,1), (1,1,0), (1,1,1) in both signs and some just off each tie.
2. Convert each to Valve 220 (TrenchBroom, or `qbsp -convert valve` run as a separate tool). The output lists U, V and offsets as numbers. Whether either conversion preserves alignment exactly must be checked by eye once.
3. Derive the rules from the input and output pairs. Commit the pairs, which the owner authored, as fixtures.
4. Cross-check: a compiled BSP's texinfo gives the same vectors directly.

### 2.5 Texture lookup (through `FileAccess` only)

Order [design]:
1. WADs named by worldspawn `wad`, in list order. First WAD containing the name wins [UNVERIFIED that this matches the compilers].
2. For each entry: turn `\` into `/` and discard any drive or absolute prefix. If it was relative, try it relative to the map's folder. Then try its **file name** in the map folder, `wads/` and `textures/`, then the same three in each parent folder, up to 4 levels, never leaving the source root.
3. Loose images (FuncGodot projects, Quake 3, Quake 2 `.wal`): the project's configured texture folder when known (§2.9), else `textures/<name>.{png,jpg,tga,wal}` in the map folder and parents. **This is the main path for the owner's test project**, which uses no WAD.
4. Otherwise the **missing texture**: a generated magenta-and-grey checker, 64×64 for UV purposes, with the name listed in the viewer.

All candidates go through `resolveSiblings`. **[repo] Percent-encode every path segment taken from a file** before passing it: `resolveRef` decodes once and refuses `?` and `#`, which are legal in texture names.

**Gaps that need contract changes [repo]:**
- **No sibling listing.** `FileAccess` can only resolve an exact reference. "Try other WADs in the folder" needs a new method such as `listSiblings(id, relDir, ext)` (File IO).
- **WADs often live outside the map folder.** `resolveSibling` cannot leave a source root. v1 answer: add a source root high enough to contain both. Later: a user-chosen "texture folders" setting plus a name lookup limited to those sources. Do not follow absolute paths from the file.

**Reading large WADs:** the raw route already serves a single `Range`. Fetch the header, then the directory, then only what the map uses, with these limits [design]: at most 8,192 miptex headers per WAD, adjacent reads coalesced, and caps on total bytes and requests per preview. **Never request a lump by its directory size:** read the 40-byte header, validate width and height, compute the length needed and require it to fit both lump and file. Require status 206 with a matching `Content-Range`, abort otherwise or if the ETag changes. Build one case-folded `Map` per WAD (first wins, duplicates flagged). How the browser gets URLs for loose images (a name-to-URL list or a batched resolve endpoint) is for Rendering and File IO to decide.

**Quake 3** shader scripts (`.shader`) are on the code-file list, so they are tracked and hashed, **never parsed or served** [repo]. Quake 3 maps will show only textures that exist as plain images; many surfaces will be checkers. Say so in the UI.

### 2.6 Palette

WAD3 and BSP30 textures carry their own. WAD2 and BSP29 need Quake's 256-colour palette, which is id's data and **is never bundled or generated to imitate it**.

Search order: a palette chosen **for the project** from files already indexed in one of its folder sources (built in 1b-4, below, with its picker in Settings: the project's settings store the record id with its folder source and checksum, never a path, and it is checked again at every use; a palette elsewhere means adding its folder as a source). The rest is [design]: `gfx/palette.lmp` or `palette.lmp` in the map folder or parents; a WAD2 `0x40` lump in the map's WADs; (phase 3) `gfx/palette.lmp` read in memory from the user's own indexed `pak0.pak`. Require exactly 768 bytes.

**Fallback:** no palette means each texture is drawn in a flat colour derived from a hash of its name, shaded by the index value, so walls stay distinct. It will not look like Quake, and a banner says "No palette found: colours are placeholders" with how to add one.

### As built (1b-1 and 1b-2)

**When this was built, nothing called it.** Step 1b-3 (below) does.

**1b-1: pixels and palettes** (`src/engine/quake/pixels.ts`, `palette.ts`; pure, browser-safe, exported by the index). Bad input throws only `EngineParseError` with format `quake`.
- **Exact reads.** `planMiptex(header, entry, fileSize, kind)` takes the lump's first 40 bytes (`MIPTEX_HEADER_BYTES`). It uses the existing `parseMiptexHeader` (all four mips must fit the lump, the lump the file) and returns file ranges: `mip0`, exactly width × height bytes, and for WAD3 `wad3Palette`, from the count after mip 3 (`offsets[3] + (w>>3) × (h>>3)`). That range is at most 770 bytes, so it takes one read; the directory size only shortens it, at the lump's end. Only entries the directory reader marked `miptex` are planned (no compressed lumps, no `CONCHARS`).
- **Decoding.** `decodeMiptex` takes a plan and exactly the mip 0 bytes, checks the size and palette again, then charges the budget, then allocates. `decodeMiptexLump` does both from a lump in memory. The result is straight (not premultiplied) RGBA, first row first.
- **Palettes.** `parsePaletteLmp` takes exactly 768 bytes. `parseWad3Palette` takes a count of 0 to 256 whose colours fit; trailing bytes are allowed. An index at or past a short count is **opaque black**. A WAD3 lump always uses its own palette. A WAD3 lump without room for one is an error, not a placeholder.
- **Cut-out:** a name starting `{` makes index 255 `(0, 0, 0, 0)`, in WAD2, WAD3 and placeholder colours alike, even past a short WAD3 count. The name is the caller's lookup name: by default the directory name, else the header name (`textureName`, as the WAD analyzer lists them). No colour is spread into see-through pixels, so **linear or mipmap filtering of straight alpha would darken cut-out edges**; 1b-3 has to premultiply, dilate or alpha-test with that in mind.
- **Placeholders:** `placeholderPalette(name)` is one tint per texture, from an FNV-1a hash of the first 256 characters (ASCII case folded), times a straight ramp over the index from 35 % to 100 %. Only the name and the index go in. Whether neighbouring walls look distinct enough on real textures has not been looked at.
- **Budget:** `TextureBudget` is 256 MiB of RGBA (`QUAKE_LIMITS.textureDecodedBytes`; a caller can only lower it). One is shared by a preview, and overlapping lumps are charged each time. A texture that does not fit answers `{ ok: false, reason: 'over-budget' }` and is not charged: draw the checker. Side (4,096) and pixel (4 M) caps are errors. It does not count loose images, which the viewer caps with a total of its own: 1b-3 must decide how the two share the 256 MiB.

**1b-2: where the files are** (`findQuakeTextureFiles(access, map, rowData, limits)` in `src/preview/quakeWads.ts`). It asks only `access.resolveSiblings`; no file is opened, and sizes are the file records'.
- **Result:** `wads` (found, in list order, each with its `position` in the stored list), `missing` (looked for everywhere), `unsearched` (a limit or failure came first), `refused` (not a plain file name ending in `.wad`; never looked up), `stoppedEarly` (WAD search only) and `palette` (`found`, `none` or `unsearched`). It never rejects. A WAD found after an `unsearched` position cannot be said to win a texture.
- **Order:** the map's folder, `wads/`, `textures/`, then the same three in up to 4 parents, never above the source root. One batch per level, for the names still open, so a found WAD is the best placed one. Names are encoded literally. Two spellings that reach one file give one entry, which lists the later spellings as its aliases.
- **What is lost against step 2 above:** the stored row keeps **file names only**, so a relative entry is **not** first tried at its own path. A WAD in any other folder (`../gfx/x.wad`) is reported missing, and a different file of the same name in a searched folder would be taken instead. Entries that differ only in folder or case were merged by the analyzer. It also cuts a name at 255 characters (such a name will not be found) and the list at 64; a list it cut cannot be told apart here (the row's one `truncated` flag covers many things), so `stoppedEarly` does not report it.
- **Palette:** `gfx/palette.lmp`, then `palette.lmp`, in the map's folder, then in each of 4 parents (**our choice**: step 2's depth; §2.6 gives none). The first of exactly 768 bytes by its record wins; another size is passed over. Nothing with a folder named `addons`, any case, at any depth **below the source root**, is taken. A source added from inside an `addons/` folder has no such folder in its paths and is **not** covered.
- **Bounds:** 64 row entries, 2,000 references (the palette's 10 first, then at most 64 × 15 for WADs), 3 s, with the clock looked at between queries and a timer for a query that never answers. A query already started is not cancelled.
- **Case** follows the root: on a case-sensitive one `wads/`, `textures/`, `gfx/` and `palette.lmp` must be lower case, and WAD names must match exactly.

**Tested** (`quake-pixels`, `quake-wad-lookup`): lumps and palettes we generate (the palettes are computed from the index), our broken-lump corpus, 400 seeded fuzz cases for each of `planMiptex`, `decodeMiptex`, `decodeMiptexLump`, `parsePaletteLmp`, `parseWad3Palette`, whole broken WADs and hostile rows; the lookup also end to end with the real indexer and analyzer, on this machine's case-insensitive file system.
**Not tested:** no real WAD's pixels have been decoded or compared by eye with an editor's (§12 checked WAD2 headers only; there is no WAD3 sample, so the palette's position is from §1.2 alone). The `{` rule in ports stays [UNVERIFIED]. No case-sensitive root, network folder, packaged app or real project's WAD layout. Memory near the 256 MiB budget.

**1b-3 had still to do** (done as below, except the last line):
- fetch header, directory, miptex headers and the planned ranges from the raw route, requiring **206 with a matching `Content-Range`**, and abort on any other answer or a changed ETag; coalesce reads and cap their count and bytes, and headers at 8,192 per WAD (§2.5);
- read each WAD's directory into one case-folded `Map` (first entry wins, duplicates flagged), and let the **first WAD** in list order that holds a name win, saying so when an earlier one was `unsearched`;
- order WAD textures before loose images (§2.5), check the palette's bytes (exactly 768 read), and give it to WAD2 only;
- call the lookup from the preview source within that request's time, pass app routes (a contract change for `PreviewSource`), and add the notices and the placeholder banner;
- later still: the WAD2 `0x40` palette lump and the palette chosen in Settings.

### As built (1b-3)

The map preview draws textures from WAD2 and WAD3 files, and a `.wad` file's page has a texture sheet. Still not built: the WAD2 `0x40` palette lump, palettes from a PAK (a project's chosen palette and its picker are 1b-4, below), and WADs named only in Godot settings.

**Preview source** (a contract; `src/preview/types.ts`). All URLs are app routes.
```ts
| { kind: 'quake-map'; name; url; fileRecordId;
    textures: { name; url }[];                                  // loose images, as before
    wads: { name; url; afterUnsearched?: boolean }[];           // found, in the map's list order
    paletteUrl?: string; paletteUnsearched?: boolean;
    missingWads: string[]; unsearchedWads: string[];            // unsearched includes refused names
    wadSearchStopped?: boolean; texturesIncomplete?: boolean }
| { kind: 'quake-wad'; name; url; fileRecordId; paletteUrl?: string; paletteUnsearched?: boolean }
```
- The WAD search runs first, inside the request's time: at most 3 s and never more than half of the whole, so loose images keep theirs. A map that lists no WAD is not searched for WADs or a palette, so such a map is previewed as before. A search that fails or hangs reports its WADs as unsearched; the preview goes on.
- `quake-wad` needs an error-free `quake-wad` row and a `FileAccess`. Without a row it says "not analyzed yet, or not a Quake or Half-Life WAD" (the analyzer stores no row for another magic). The palette is looked for from the WAD's own folder, by the rules of 1b-2. There is **no cap on the WAD's own size**: it is never read whole, and the caps below bound what is read. Compare says it is not available there. Neither kind is a model source.

**Reading** (`src/engine/quake/wadFetch.ts`, `wadTextures.ts`; browser-safe, run in the viewer's worker).
- Header, directory, then for the wanted names each 40-byte miptex header, then exactly the bytes its checked header gives (`planMiptex`). A directory size never sizes a request.
- Every WAD read is a `Range` request past the browser's cache (`cache: 'no-store'`). Required: status 206, a `Content-Range` equal to the range asked for, exactly that many bytes, and the same ETag (or none, throughout) and total size as the first answer. Anything else gives the WAD up. All reads of a WAD finish before any of it is decoded, so nothing from a changed file is shown.
- **Caps** (`WAD_READ_LIMITS`, reasons beside each): 8,192 miptex headers per WAD; per preview 4,096 requests and 128 MiB asked for (the palette included), charged before the request; reads up to 32 KiB apart are joined, up to 4 MiB a request; 4 requests at once; 30 s for all WAD reading. Bytes that have arrived are not asked for again. A cap or the time leaves the rest unread and says so; textures already read are shown.
- **Names:** the directory name, ASCII case folded; one `Map` per WAD, first entry wins, duplicates counted and listed. Across WADs the first in list order that holds a name wins, even if that texture then cannot be decoded (a loose image may still stand in; a later WAD does not). A WAD that fails or changes claims nothing, so a later one may give its names. A notice says when a texture came from a WAD that follows one not fully searched or read. **A map does not find a texture whose directory name is empty**; the `.wad` sheet lists it under its header name.
- Tool, trigger and sky names and `__TB_empty` are not looked for: they are never drawn with a picture.

**Order and budget.** WAD textures, then loose images for the names no WAD gave, then the checker (§2.5). The 256 MiB of decoded RGBA is one total: loose images get what the WAD textures leave. **FuncGodot projects:** a map that lists no WAD is unaffected. A FuncGodot map that does list one (for example left over from TrenchBroom) and whose WAD is found now shows the WAD's texture **instead of** the same-named image in the configured folder, although FuncGodot itself ignores the map's `wad` key (§2.9).

**Worker.** For a map with WADs there are two steps: the worker parses the map, reads and decodes the WAD textures and moves their pixels to the page; the page loads loose images for the rest and sends every size; the worker builds the geometry from the map it already parsed. The 90 s watchdog applies to each step and stands still while loose images load (their own limit is 60 s). WAD time does not count against the geometry's 60 s. The `.wad` sheet is one step of the same worker.

**Colours.** WAD3 textures use their own palette. WAD2 textures use the palette file only when it answers 200 with exactly 768 bytes. Otherwise they get placeholder colours, and a banner says why and what to do (since 1b-4: choose a palette for the project in Settings, or put one where the search looks; the states are under "As built (1b-4)"). On a map it says "some colours", since a WAD3 keeps its own.

**Cut-out edges** (`bleed.ts`). The GPU makes mip levels by averaging straight alpha, so the black of see-through texels darkened edges. Every see-through texel of a WAD cut-out now takes the colour of its nearest solid neighbours (edges wrap), alpha still 0, before upload; pictures are uploaded as `DataTexture`s with straight alpha, never through an `ImageBitmap` or a canvas. All see-through texels are filled, because small levels average texels far apart. **Loose `{` images do not go through this**: the browser decodes them to bitmaps, so their edges are as they were. Fading is also unchanged: at small levels the averaged alpha still crosses the 0.5 alpha test, so thin cut-out detail can thin or vanish at a distance.

**Sheets.** The map's sheet marks each WAD picture "From <file>" and, with the notices under the view, lists WADs that are missing, not searched, unreadable, changed or cut short, duplicate names, undecodable textures and the memory limit. The `.wad` sheet shares its tiles, filter and pages (`SheetParts.tsx`); its tiles are not buttons, have no face counts, and keep a slot with the reason for a texture without a picture. All WAD data is read when the page opens, not page by page. Names are React text.

**Tested** (all in Node or jsdom, on WADs and palettes we generate; the palettes are computed from the index): `quake-wad-read` answers through the app's real `serveFileDoc` (200 for 206, 416, wrong or missing `Content-Range`, short, long and broken bodies, changed, vanished and new ETag, changed size, lying directory sizes, overlapping lumps, huge and negative counts, both caps, the header cap, the time limit with a fetch that never answers, duplicates and case, 600 seeded broken WADs); `quake-bleed` computes box-filtered mip levels with and without the bleed; `quake-wad-viewer` runs the real worker session in-process behind the page's runner (order, shared budget, release, watchdog, the DataTextures); `quake-preview-source` covers the source and runs the packaged spec's WAD rooms from source to pixels; `quake-ui` the sheets in jsdom.
**Not tested:**
- **The packaged-app tests added for this step have not been run** (`quake-viewer`: WAD colours in the 3D view, the banner, the `.wad` sheet, Compare; `render-idle`: a WAD map). So nothing here has run in a real browser: not the bundled worker's fetches (it is given absolute URLs because it may be a blob worker), not the upload of the pixels, not the GPU's own mip filter (which for sRGB textures may average in linear light; the bleed does not depend on which).
- **No real WAD** has been read. Request counts, time and memory on a large real WAD are unmeasured, as is the server's cost of thousands of ranged requests (each is a database look-up and a file open on the Next main thread).
- Colours and the look of placeholders and cut-outs have not been checked by eye against an editor.
- **A WAD changed on disk but not yet rescanned is not detected** (see "Known (security review)" below).
- **After review:** one three.js texture for each picture, however many spellings use it (a copy for each would have uploaded one picture thousands of times past the decoded budget). Headers and pixels are read 256 textures at a time, so a request cap leaves the first textures their pictures. A texture that turns out missing or broken gives its room in the budget back, and those held back are tried again. The WAD search gets no more than is left of the page request's time. Not tested in a browser or on a GPU: the cut-out edge colour is shown by a box filter in node, and no app test draws a WAD cut-out.
- **FuncGodot (lead's decision):** on a map that FuncGodot builds, the preview shows what Godot will show. An image found in the configured texture folder comes before a WAD texture of the same name, and no WAD is read for that name; the WADs serve the names the folder does not hold. A plain `textures/` image still comes after the WADs. If such an image cannot be drawn, the checker is shown rather than the WAD texture. When the configured folder could not be searched in time, WAD textures win and the preview says its search stopped early.
- **Known (security review):** a change during a read is detected from the ETag and size that the raw route takes from the file record, not from the bytes on disk. A WAD saved in place before the watcher has hashed it again can mix two versions, and a record with no checksum sends no ETag, so only a change of recorded size is seen. Every length and offset is still checked, so the effect is wrong pictures, not a read out of bounds. Comparing the live size or modification time needs the raw route (`src/runtime`) to send it.
- **Known (UX review; answered in 1b-4):** a `palette.lmp` of the wrong size was passed over like a missing one, so the banner said only "No palette found".
- **Known:** loose `{` images do not get the colour bleed (they are decoded straight to bitmaps; bleeding them would mean reading their pixels back), so their cut-out edges can look slightly dark at a distance.

### As built (1b-4)

A palette chosen for a project: the stored choice, two routes, what the previews do with it, and the picker in Settings. The preview fields and the routes are in docs/contracts/step-7-preview.md (Amendment, Quake 1b-4).

**Stored** (no migration): `projects.settings.quakePalette = { fileRecordId, sourceId, checksum }`: no path and no copy of the file. Payload's REST can write any JSON there, so it is parsed strictly at every use; anything else is "unusable" and never breaks a preview. One function writes it (`writeQuakePalette`, `src/preview/quakePaletteChoice.ts`), through `updateProjectSetting` (`src/storage`): the settings are read and written in one transaction, settings that are not an object count as empty, every other key is kept, and clearing removes the key.

**One predicate** for the routes and the previews: the record exists, its folder source belongs to the project, it is a present file, not code, extension `lmp`, exactly 768 bytes by its record. A stored choice must also match `sourceId` and `checksum`, so changed bytes, a reused folder-source id or a reused record id cannot swap palettes unnoticed. The PUT also reads the bytes through `FileAccess` (at most 768; exactly 768 required) and takes `sourceId` and `checksum` from the record, never from the request.

**Previews.** The project is the one that owns the folder of the `.map` or `.wad`. A usable choice is used instead of the automatic search; for an unusable one the search runs, and the banner says so where an outside palette was needed (below). A chosen palette that the browser then cannot read is not replaced by another, and the banner says so. A palette under `addons` can be chosen on purpose (the list marks it); the automatic search still ignores those. When the search met a `palette.lmp` of the wrong size, the banner adds that one was found and is not 768 bytes (this answers the 1b-3 UX note above). The check gets at most 750 ms, and in a map's request at most a quarter of the whole; a failure or a hang leaves the automatic search to run.

**On the preview** (`wadNotes.ts`; the texts are the UX design's). Something is said only when a WAD2 texture was read, so nothing over a WAD3 alone. A banner says why colours are placeholders and what to do. With an unusable choice and the automatic palette in use, a banner says so although nothing is a placeholder. A chosen palette that works is a quiet line above the view that names it (its path inside its folder source, and that source's name). The links are plain anchors to `/settings?palette=<id>#h-quake-palette` and `/sources`, so the other page is loaded afresh; the id is checked to be digits. A folder of no project gets no choose link; when the project could not be told, nothing is said of one. A choice that only could not be checked (`unknown`) is not called unusable; with it the banner says to reload and links to the setting, and does not ask for a new choice. The unusable choice is no longer a line in the list of notes.

**The picker** is the Settings section "Quake palette" (`QuakePaletteSettings.tsx`; texts and rules in `quakePaletteView.ts`). It shows the current project, or the one in `?palette=` (only this section follows it; a bad or unknown id means the current one; a change of the current project drops it, with `history.replaceState`, which Next's router follows). It has radios for Automatic and for each usable file, and one Save button: nothing is saved by moving through the radios. A reply is applied only while the section still shows the project that was asked about, and only if nothing was asked after it. Save does nothing while the list is being looked up. After a load or a save the radio list is scrolled (the list alone, not the page) so that the filled radio is in sight. A save that was left behind, for a project that is shown again by the time it ends, makes the list load once more. After a save that the server took, the section refreshes Next's router, which forgets the pages it keeps, so that browser Back does not bring a preview back in its old colours. This is expected from Next's code and covered by two packaged-app steps (by the banner's link and by the sidebar); until those have run it is not shown. A save that answers after the Settings page was left does not refresh. Coming from a link, it scrolls to its heading and focuses it once the heading has not moved for 800 ms (at most 6 s), unless a key, pointer, wheel or touch came first.

**The list** is one SQL statement over the project's folder sources, using the `(source, status)` index; `files` has no index on extension or name. On a synthetic table with the same two indexes (in memory, 200,000 present rows in the project's folders) it took about 100 ms, during which the server answers nothing else. It was not measured in the app.

**Limits:**
- The raw route takes the size from the index. A chosen or found palette that **grew** on disk before a rescan is served as its first 768 bytes, and the browser's check of 768 bytes cannot see it. One that shrank fails to load. The checksum check sees a change only once the index has it.
- A file **moved to another folder source** loses the choice.
- A save at the same time as another key's keeps both only through that helper (with the single database writer on, as in the app). A write through Payload's REST or admin replaces the whole of the settings and can still drop the choice.
- A folder shared by two projects has to be added once for each, and each project has its own choice.
- The `quake-map` page looks at the choice only for a map that lists a WAD.
- The picker's arrival waits for a still page, not for the sections above to say they have loaded: one that loads after the scroll can push the heading down again. Dragging the page's scroll bar may not count as scrolling.
- The unchecked folders are the running indexers' word at the time of the load. The list does not update by itself; Reload asks again. A folder whose first scan never ends (a share that does not answer) is called "still being indexed".
- The picker gives the "choose it again" advice when a usable file with the same path and source name is listed: two sources of one name cannot be told apart there.

**Tested:** `quake-palette-choice` (the stored value, the predicate, both routes and both preview kinds, with the real indexer, database and `FileAccess`; the runtime's word on folders is a stand-in there), the banner's texts in `quake-wad-viewer` and `quake-ui`, the picker in `quake-palette-settings` (jsdom, with made-up replies and no Next router). The packaged-app spec `quake-palette`, which now also goes from the banner's link through the picker and checks that browser Back shows no old colours, **has not been run**. Not checked by anyone: the section's looks (light and dark, 1024 and 1440 wide), the keyboard in a real browser, what a screen reader says, the arrival's scroll in the app, a sidebar project change on a linked page in the app, and the map preview's banner and quiet line in the app.

### 2.7 Entities and special surfaces

| Content | Default drawing |
|---|---|
| World, `func_group` with `_tb_type`, `func_detail*` | normal |
| Other brush entities | **drawn normally.** In some projects nearly all level geometry is brush entities and worldspawn is empty (§11), so tinting them by default would tint the whole level |
| Moving brush entities (`func_door`, `func_plat`, `func_button`, `func_train`, …), and all brush entities when **Highlight brush entities** is on | textured with a distinct blue tint |
| `trigger_*` and tool textures | hidden; toggle shows them translucent orange |
| Liquids (`*`, `!`) | translucent, no animation |
| Sky | flat sky colour; toggle to hide, so orbit can see in |
| `{` textures | alpha cut-out (index 255) |
| `+` animation frames | first frame only |
| Point entities | instanced markers, coloured by class family (`light`, `monster_`, `item_`/`weapon_`/`ammo_`, `info_`, other); player starts also show a facing arrow |
| Layers marked hidden (`_tb_layer_hidden` = 1) | hidden, because the author hid them; listed in the layers panel with a notice |
| Omit-from-export layers | shown, listed in the layers panel, can be hidden |
| `__TB_empty` (TrenchBroom's no-texture placeholder) | flat neutral grey; **not** counted as a missing texture |
| Tool texture names | hidden by **name**, even when an image of that name resolves. Compare ignoring case, on the bare name **and** the last path segment (`special/clip`) |
| `_phong`, `_phong_angle` | ignored in v1: shading is flat |
| Any `_tb_type` entity (group or layer) | never a point entity and never a marker, with or without brushes |
| Patches, brush primitives | not drawn; banner with the count |

Models for point entities are not drawn in v1.

**A sealed level looks like a closed box from outside.** So [design]: with a player start, the preview opens at the spawn viewpoint; orbit mode offers a **ceiling cut** (a horizontal clipping plane with a height slider) for a dollhouse view. The cut uses a renderer or material clipping plane and is reset on unmount. Thumbnails are made separately (§2.10).

**For people who don't build levels (producers, artists, writers).** Ideas confirmed as gaps or prompted by the linked viewers (§7.2), to be written fresh:
- **Top-down overview:** equal scale on both axes, north (+Y) up, drawn once and cached; an arrow showing where the camera is; **click to go there**; a height slider so one floor can be seen at a time. It works for a map with no player start, like the test map.
- **Level facts card:** title (`message`) or file name, format, counts of brushes, entities by class, groups and layers, size in units, textures found and missing, and the linked Godot scene.
- **Texture contact sheet:** thumbnails with name, size and face count; clicking one highlights its faces. Failed images keep their slot with an error tile. Later the same view serves `.wad` files.
- **View modes:** textured, flat shaded and wireframe, each fully reversible, plus a brightness slider.

Everyone who looks has GameGrid installed (§0), so no export or sharing feature is planned.

**Navigation aids (read-only):** an entity list filtered by classname with **Go to** (from orbit it switches to paused fly at the target); **next player start**; **reset to spawn**; layer and group visibility toggles; and, while flying, the name and key/values of the entity under the crosshair. Values are rendered as plain text. The list also gives keyboard and screen-reader users everything the 3D markers show. A `.pts` leak line is a cheap later addition.

### 2.8 Preview source

Add to `PreviewSource` (Rendering owns it):
```ts
| { kind: 'quake-map'; url; fileRecordId; wads: { name: string; url: string }[]; paletteUrl?: string; missingWads: string[] }
| { kind: 'quake-bsp'; url; fileRecordId; wads: ...; paletteUrl?: string; litUrl?: string }
```
`getPreviewSource` returns a Quake kind **only** when the file has an error-free metadata row from the matching analyzer with a positive marker (for example `format`); otherwise `none`. It resolves the stored WAD **names** at request time, so the viewer stays correct when a WAD is added after analysis. That reads no file bytes, but it needs a `FileAccess`, which `getPreviewSource` does not have today [repo]: `getPreviewSource(payload, id)` has three callers (file, poster and compare pages) [repo]; in the first slice Compare says maps are not available there yet. Add an optional third argument `deps?: { access?: FileAccess }`. Without it, or with an unavailable root, return `none` with "preview unavailable". Resolving mounts the root inside the page request, so cap the number of WAD lookups and bound their time.

Rules from Rendering's review:
- Keep the Quake kinds **out of `ModelSource`** (so `isPosterable` stays false: their thumbnails don't use the poster window, §2.10) and give them their own viewer component.
- Every URL is an app route built by `getPreviewSource`.
- The same two gates as FBX: a size cap checked on the file record (`.map` 64 MiB, `.bsp` 128 MiB; otherwise "too large to preview"), and an analysis row with an error shows its message instead of loading.
- Before analysis has run, WAD names are unknown: return `none` with "not analyzed yet".

**As built (phase 1, step 6): the read-only preview of a `.map`. Orbit only: no fly camera, picking, entity list, overview map, facts card, contact sheet or view modes. No WAD textures, palette or material files.**
- **Source** (`src/preview/quake.ts`; **changed by 1b-3**, see above): `{ kind: 'quake-map', url, fileRecordId, textures: [{ name, url }], wads: string[], texturesIncomplete? }`. It is not a `ModelSource`. `wads` (file names) only feeds the "not shown yet" notice. `none` reasons: "not a Quake map" (the map of a script file only; any other unanalyzed `.map` says "not analyzed yet"), the analyzer's error (200 characters), "this map is too complex to preview", "too large to preview (over 64 MB)", "maps are not available in Compare yet", "preview unavailable". Only the file page passes `access`.
- **Loose images** (`png`, `jpg`, `jpeg`, `webp`, `bmp`, first of these wins), for at most 2,048 stored names: the configured FuncGodot folder, then `textures/` in the map's folder and 4 parents. Not looked up: `__TB_empty`, tool and sky names, and names with `..`, `.` or empty segments, a leading `/` or drive letter, a backslash or a control character. Each folder is one batch for the names still missing, at most 61,440 references in all. Name case follows the folder: ignored on a case-insensitive root; exact on a case-sensitive one, where extensions must also be lower case.
- **The configured folder** needs a `.map.import` of FuncGodot. Linked scenes must name one settings file (any unresolved one, or two different ones: no configured folder). If no node names settings, the only project-owned `FuncGodotMapSettings` is used; with more than 200 such rows in the whole database "only" cannot be told, and none is used. `rejected` or unset `base_texture_dir`: no folder, no default. `project.godot`'s `default_map_settings` is not read.
- **Time:** 2.5 s to find the folder (then `textures/` only), 6 s in all. Either limit, or a failed folder search, sets `texturesIncomplete`. The clock is looked at between queries, because a chain of database queries can run without any timer firing; the same checks let the server do other work about every 15 ms. The scene search asks for every `project.godot` in one query, so its queries grow with the scenes (about 2 per 50), not with their folders. A slow machine or a very large project can still lose its configured folder. Not measured in the packaged app.
- **Viewer** (`src/components/preview/quake/`, data from `src/engine/quake/viewerScene.ts`): map bytes capped at 64 MiB on the response; textures 6 at a time, at most 16 MiB a file, size read from the header before decoding, 4,096 a side, 4 M pixels, 256 MiB decoded, 60 s for all. The worker has a 60 s deadline (partial geometry; parsing itself cannot be stopped) and a 90 s watchdog, and is terminated after its answer, on unmount and on a new source. One geometry with a group per batch; toggles rewrite the index, colour and instance buffers. Unlit, no tone mapping. The ceiling cut starts at 75 % of the framed height; its slider covers the framed height only. The first view is from the south and above, north up; the player start is not used yet.
- **File access:** the file page uses a FileAccess of its own for one request (src/preview/filePage.ts), never the process-wide one. In the built app, pages and download routes can hold different copies of the storage error classes; a shared instance created by a page made a refused code file answer 500 instead of 403 (the e2e preview spec caught it).
- **On the view:** Reset view, a display settings panel and the ceiling cut sit on the picture with the model viewer's overlay styles. Moving the ceiling moves only the clipping plane. With no geometry the cut starts off.
- **Limits of the lists:** 500 layers and groups get a checkbox (the rest still hide what the file hides), 500 missing names are listed, 20,000 markers are drawn. Point entities without an `origin` have no marker. Camera keys: arrows turn, plus and minus zoom; moving sideways needs the mouse.
- **Measured in the packaged app** (2026-11-26, one machine): a generated 63.0 MiB map of 123,504 box brushes (one missing texture, one entity) was indexed and analyzed in 7 s with a full result, and was on screen in 5.3 s. A display toggle took about 0.2 s and 20 ceiling slider steps about 0.1 s. Peak working set: the page 639 MiB, the GPU process 522 MiB, the larger utility process 728 MiB. A worker with a 1 GiB heap limit, run out of memory in an Electron utility process (a test script), reported ERR_WORKER_OUT_OF_MEMORY and the process lived.
- **Frame rate and memory, measured in the packaged app** (2026-11-27, one machine: an NVIDIA RTX 3060 Ti, a 144 Hz screen). Two generated maps just under the 64 MiB preview cap: A, 118,491 box brushes with one missing texture; B, 114,640 brushes using 1,900 textures from a WAD2 with its palette, and 20,000 point entities. Both were on screen in 3.2 s. The canvas was 577 x 558 (1,007 x 640 in the large window). No frame-rate or memory budget was written down before this; the pass used 60 frames a second while the view moves, no task over 200 ms on the page for a panel or a view mode, and 1 GiB each for the page and the GPU process. All were met, so nothing was tuned.
  - **Frames:** flying, and dragging in textured, flat and wireframe, ran at about the screen's rate, 141 to 144 a second, on A. On B, flat and wireframe did too; a textured drag, with its many draw batches, ran at 72 to 114 a second in two runs (slowest frame 17 ms). With every panel open, B ran at 138 dragging, 144 flying and 125 in the large window. The page had no task over 50 ms while the view moved or a panel was used (loading was not timed this way).
  - **Panels:** the overview opened in about 140 ms; the facts, the texture sheet, its filter, the entity filter, choosing a texture and switching the view mode each took 20 to 76 ms, as seen from the test driver.
  - **Peak working set:** the page 613 MiB on A and 684 MiB on B; the GPU process 558 and 670 MiB; the app's server process 735 and 778 MiB.
- **Not verified:** frame rate or memory on an integrated or older GPU, on a larger canvas than the above (the 144 Hz screen also hides how much room there is), maps near the 6 million vertex cap, a real map's textures and overdraw, a leak over many opened maps, real context loss, and case-sensitive roots.

### 2.9 FuncGodot projects

FuncGodot is a Godot plugin that builds Godot scenes from TrenchBroom maps. The owner's test project uses it. What follows was **observed in that project** (§11) unless tagged.

**Recognise one:** a `project.godot` above the map, an `addons/func_godot/` folder, and a `<map>.map.import` file naming the `func_godot.map` importer.

**Map to textures.** A resource saved with `script_class="FuncGodotMapSettings"` holds `base_texture_dir` and `base_material_dir` as `res://` folders. In the test project, a face's texture name matched `<base_texture_dir>/<name>.png` with exact case (every name but `__TB_empty`). Some names also have a same-named material `.tres` in the material folder. There is no WAD (`wad` is empty) and no palette is needed.

**How FuncGodot itself looks textures up** (from the study of its current code and docs, §7.2): a prebuilt material first, then a loose image (`png`, `jpg`, `jpeg`, `bmp`, `tga`, `webp`, `wal`), then WADs listed **in the Godot settings**, then a default texture. In the code read, the map's `wad` key was not used. Our order below differs on purpose: we show the image and interpret as little of a material as possible. Released versions may lag the current code.

Resolution order [design]:
1. The settings resource named by the scene that builds this map; else the only project-owned `FuncGodotMapSettings` (ignore the plugin's own default under `addons/`); else step 3.
2. `<base_texture_dir>/<name>.{png,jpg,...}`, resolving `res://` against the `project.godot` folder, as the Godot analyzer does. If a same-named material exists, it may point to a different image: follow its albedo texture when it is a standard material. **Shader materials are never interpreted, and shader files are never read.**
3. Zero-configuration fallback: `textures/<name>` in a parent folder. With `maps/` and `textures/` as siblings, this alone finds every real texture in the test project.

Tile size comes from the image. Whether FuncGodot sizes UVs from a material's texture, and its default folders when a setting is absent, are **still [UNVERIFIED]**; WAD textures named only in Godot settings would also need that list read. The plugin's default scale is 32 map units per metre, the same as §4.4.

**Map to generated scene.** The `.map.import` file holds the map's `uid://`. The generated scene does not list the map as an external resource: its FuncGodot node has a `local_map_file` property holding that uid (a `global_map_file` or `res://` form may also occur [UNVERIFIED]), and names the settings resource in `map_settings`. So:
- read the uid from the `.map.import` sibling;
- the Godot analyzer records `local_map_file`, `global_map_file` and `map_settings` for such nodes (version 2, see "As built" below). It still does not resolve `uid://`;
- show "Built into scene …" on the map page and "Built from map …" on the scene page;
- generated nodes are named `entity_<n>_<classname>`, numbered **after** TrenchBroom group and layer entities are removed (51 numbers for 67 map entities minus 16 `func_group`). Don't assume `n` is the map's entity index;
- the scene is a build product that can be stale. A mismatch between its entity count and the map's is only a hint ("scene may be out of date").

The `.map` is the source to preview. The generated scene embeds its meshes and may also contain hand-added nodes (this one has lights that the map doesn't), and full Godot scene composition stays out of scope.

The plugin ships a 768-byte `palette.lmp` for WAD import. Its origin was not checked: GameGrid must not copy it or pick it up automatically (the palette search never looks in `addons/`).

**As built (phase 1, step 5): the map to scene links. Nothing shows them in the UI yet, and no textures are looked up.** (Step 9, at the end of §4, shows them and adds the other direction.)
- **Stored by the `godot` analyzer (version 2),** as in `docs/contracts/step-6-engine.md` §2: `scriptClass`, `mapNodes` and `funcGodot`. Any node with these properties counts, whatever its type or script. A node is listed only if it has a kept map path, `globalOverride` or `unusable`; the list is filtered first, then cut to 100 (`truncated`). Version-1 rows are analysed again; user tag overrides stay. There are no new tags. The `quake-map` analyzer is unchanged (version 2).
- **One validator** (`src/engine/quake/funcgodot.ts`) decides what may be stored. `uid://` is 1 to 32 letters and digits. `res://` has no control character, backslash or further `:`, does not start with `/` after the prefix and has no `..` segment; `%` is allowed; the bare `res://` is allowed for folders only. A value over 1,024 characters as written is never decoded. Anything else is dropped whole, so no absolute path (which would hold a user name) is stored.
- **`unusable` is not "unset".** It marks a node with a dropped value, a dropped settings path included. An empty string is unset. A non-empty `global_map_file` that is dropped also sets `globalOverride`. `null` is a value of the wrong type.
- **Settings** are looked up from any `ext_resource` of the file, by literal name (`%`, `?` and `#` included), at most 100 paths. A `map_settings` that is not an `ExtResource`, or names an unknown or twice-used id, sets `settingsUnresolved`. So does a dropped path. A well-formed path with no file record keeps `settingsPath` without an id.
- **`.map.import`** (`parseMapImport`): read live, at most 64 KiB; only `importer` and `uid` of the first `[remap]` section count, the last of each. No such file, a longer one or another importer: not a FuncGodot map. A file the last scan could not read gives `import-unreadable`, which is not a "no".
- **The join** (`findFuncGodotScenes` in `src/analysis/quakeFuncGodot.ts`) returns every `.tscn` that builds the map, among those of the same folder source whose nearest `project.godot` is the map's. A kept `globalMapFile` alone counts; else, with `globalOverride` or `unusable`, nothing of the node is trusted; else `localMapFile`. Both the map's uid and its `res://` path match; paths are compared as written (never percent-decoded; Unicode-normalised, empty and `.` segments ignored, case exact). Node names never count. Scenes are read from the index 50 at a time.
- **`incomplete`** means there may be more links: a scene of the project has no current, error-free version-2 row (counted in `unknownScenes`), has an untrusted node, or has a full `mapNodes` list in a truncated row. It also covers a node that refers by uid when the map's uid is not known, and a map whose only `project.godot` above it could not be read.
- **Settings ids are snapshots.** The join checks each again (record exists, present, same source); otherwise the node's settings are `unresolved`. A node that names no settings is `not-named`.
- **Left for the preview step:** the choice of settings when a scene gives none (the only project-owned `FuncGodotMapSettings`, `project.godot`'s `default_map_settings`), default folders, and texture lookup.
- **Not covered:** binary `.scn` scenes are not read, and `incomplete` does not count them. The `addons/func_godot/` folder is not required.
- **Real projects:** `tests/int/real-quake-funcgodot.int.spec.ts` (set `GG_REAL_QUAKE`; read-only, prints counts only).

### 2.10 Thumbnails

**As built (phase 1, step 4).** The map analyzer draws the thumbnail itself and returns it as `AnalysisResult.thumbnail`. **[repo]** That is the route images already use: the runner caches a 256 px WebP and `/files/:id/thumbnail` serves it. No GPU, no hidden render window, no new dependency and no change to the 3D poster pipeline. The rasterizer is our own (`src/engine/quake/thumbnail.ts`, pure and browser-safe). It runs in the geometry worker, or in-thread when `GG_WORKER_DIR` is unset, with byte-identical raw pixels, and returns 512 × 512 RGBA. Only the main side encodes it (`src/analysis/quakeThumbnail.ts`, `sharp`: 256 px WebP); the worker bundle holds no `sharp`.

**Style (chosen by the owner, 2026-11-24, from a trial of three on their test map):** an angled, orthographic view from the south-west, about 29° above the horizon, with:
- faces pointing away from the viewer removed;
- tool textures, triggers (every brush of a `trigger_*` entity, whatever its textures), sky and hidden layers left out, along with `__TB_empty` faces only if they prove to be hidden surfaces [UNVERIFIED; the test drew them, and so does step 4]. Omit-from-export layers are drawn (§2.7). Liquids, cut-outs and movers are drawn solid, like walls;
- flat shading by face direction, coloured by height, on a plain dark background;
- framing on percentile bounds, so one stray brush doesn't shrink the level to a dot;
- drawn at 512 px and scaled down to 256 px to smooth edges.

**No textures in the thumbnail, on purpose.** Textures are other files, and **[repo]** analysis is keyed on the map's own checksum, so a textured thumbnail would go stale when a texture changed (§5). This one depends only on the map.

**Tried on the owner's test map** (throwaway script, tool faces hidden): the angled view showed the rooms, arches and walkways clearly. A top-down view read well as a floor plan, so it is the base for the overview map (§2.7). A view of only the lowest floors lost too much. The trial coloured by height as above and ran at 384 px per view; its Python timing says nothing about the TypeScript cost.

**Drawing details [design].** The colour runs from blue (lowest) through grey-green to sand (highest) over the framed height, per pixel. Each facing direction has a fixed brightness (top brightest, then west, then south); a slanted face blends them. A depth buffer decides what is in front. The framing box comes **only from the brushes that are drawn** (per axis, 2nd percentile of their minimums to 98th of their maximums), projected onto the screen with its aspect kept and a 4 % margin, so hidden, tool, trigger and sky brushes cannot shrink the level. On a small level those percentiles are the extremes, so from 8 drawn brushes on, an extreme whose gap to the next brush is wider than all the others are across is left out too. Two or more strays together can still shrink a small level. Two triangles that share an edge compute it from the same end, so rounding leaves no crack between them.

**Known weakness:** the angled view works on this map because most unseen surfaces carry a tool texture, so hiding those opens the level up. **A sealed map textured on the outside would look like a box.** Proposed fallback, **untested and not built**: if the drawing is nearly one solid silhouette, redraw with everything above a cut height removed. This needs a sealed example map to tune.

**Limits:** the rasterizer's cost is triangles × covered pixels, so a hostile map of thousands of screen-filling faces is bounded by a budget of **50 million pixel tests** (`QUAKE_THUMBNAIL.pixelTests`; tests may lower it, nothing raises it; checked on real maps on 2026-11-26, from a test script, not the app: the owner's test map stayed far below it, five community maps at most 2.8 million and nine private reference maps at most 7.1 million, all drawn, the slowest in 85 ms). Each triangle's pixel box is cut to the picture and paid for before it is filled; when the next one does not fit there is no thumbnail at all, not a half-drawn one. Triangle setup is constant per triangle and each index is read once, so off-screen and zero-area triangles cost linear time, within the geometry's vertex cap. The rasterizer reads no clock, so whether a map has a thumbnail depends on the file alone (the analysis clock of §6 can still discard a whole slow run, which is tried again). No drawable face, a spent budget, or a drawing or encoding error means **no thumbnail**, never a failed analysis. After a drawing or encoding error the row keeps the thumbnail it already had. Thumbnails live in the app's cache, never in a user folder. An analyzer version bump redraws them.

**Cache clean-up [repo].** A cache key comes from the file checksum, so byte-identical files share it. The runner (for every analyzer) deletes a cached thumbnail only when that analyzer's row for that file held the key, the newly stored result has no thumbnail (or the row was removed as not applicable), and no other `file-metadata` row refers to the key. Never after an error, a cancel or a run cut by the clock. A failed lookup or delete leaves the file in place and does not fail the analysis. Storing and releasing take turns per key. Not covered: when a changed file gets a thumbnail under a new key, the old file stays in the cache. The 3D poster upload writes the same kind of key without a metadata row; a map and a posterable model would need identical bytes to share one.

**Later:** `.bsp` uses the same rasterizer; a `.wad` thumbnail would be a small texture sheet, which depends on a palette for WAD2 and so needs the dependency re-analysis in §5.

---

## 3. Previewing a `.bsp`

**Steps:** validate header and lumps; read vertices, edges, surfedges, planes, texinfo, faces, models, textures, entities. For each face of each model, walk its surfedges to get the polygon. The face normal is the plane normal, flipped when `side ≠ 0`. The spec says vertices run clockwise without saying from where; **compare the polygon's Newell normal with the face normal once per file and reverse winding to suit** [design]. UVs: `s = dot(v, sAxis) + sOffset`, likewise `t`; divide by texture width and height (division of `t` by height is the standard rule but [UNVERIFIED] in the pages read). Skip degenerate faces.

- **Textures:** embedded miptex first; external ones from WADs by name (§2.5); otherwise a checker. External textures with unknown size use 64×64.
- **Models:** 0 is the world. Others are brush entities: match through `"model" "*N"` and tint or hide by classname as for maps.
- **Special faces:** same rules as §2.7.
- **Markers, spawn, navigation:** same as maps, from the entity lump.
- **No visibility culling or tree walking.** Draw everything, batched by texture.
- **Texture indices are stable:** a missing, unnamed or bad miptex entry keeps its slot as a placeholder and the table is never compacted (fixture: a bad middle entry, then check later faces). For an external miptex that has a header, take width and height for UVs from the **BSP's** validated header, even if the WAD is missing or differs (warn).
- A missing `wad` key is valid. The entity-text parser accepts CRLF and braces inside quoted values.
- **Lightmap wiring in three.js:** the atlas needs its own UV attribute **and** the lightmap texture set to that channel, with `flipY` and colour space set explicitly; test rendered pixels. Faces without a lightmap (special, offset −1, atlas full) use a reserved neutral texel or a separate material; no lighting lump means full-bright with a notice; copy edge texels into the padding.

**Lightmaps (phase 2, second step).** 16-unit luxels: with `smin/smax` and `tmin/tmax` over the face in texels, `w = ceil(smax/16) − floor(smin/16) + 1`, same for `h` (sourced for Quake 2; [UNVERIFIED] but standard for Quake 1). Luxel coordinate `s/16 − floor(smin/16)`, plus 0.5 for texel centres. Quake 1 samples are 8-bit grey; sample order, one block per light style and 255 ending the style list are [UNVERIFIED]. v1 of lightmaps uses **style 0 only**, packed into atlas pages with padding, as a second UV set. With `.lit`: RGB at `3 × lightOffset`. Validate on the **stored** offsets: sorted unique values are spaced by `w × h × styles` bytes in BSP29, and by 3 × that where stored offsets already address RGB bytes (Quake 2; BSP30 [UNVERIFIED]). BSP29 offsets stay in grey-byte units even with a `.lit`: multiply a face's offset by 3 only when reading the `.lit`. Never rescale offsets that already address RGB. Tolerate gaps and sharing; if a file fails, show it full-bright and say so. Toggle: lit, full-bright, textures off. Fullbright pixels need a shader tweak and can wait.

**Which versions are realistic:**

| Version | Analyse | Preview | Why |
|---|---|---|---|
| BSP29 | v1 | **yes, phase 2** | best documented; widths, winding and lightmap rules to confirm (§10) |
| BSP2, 2PSB | v1 (unchanged lumps) | after black-box | record layouts undocumented in prose |
| BSP30 | v1 | phase 2b | primary wiki pages could not be read; embedded palettes make it look right with no user palette |
| IBSP38 | v1 (entities, texture names) | later | documented, but needs `.wal` + PCX palette |
| IBSP46, VBSP, RBSP | detect | no | different formats (shaders, patches) |

---

## 4. Fly-around controls

**Rendering owns `src/components/preview/**`.** Rendering reviewed this section on 2026-11-24 and agrees with the approach (own controller, focus-scoped keys, pause driven by `pointerlockchange`, no Ctrl, no collision). Its comments are included; pointer-lock behaviour is untested by both of us.

**Clashes with the current viewer** (reported by Rendering):
- Mount drei `OrbitControls` **only in orbit mode**, or it fights the fly camera. On returning to orbit, set its target ahead of the camera so the view doesn't jump.
- `MeshViewer` calls `fitCamera` (which also sets near and far) on load and Reset view. A map with a spawn must skip it and set its own near and far (§4.4).
- `applyRenderSettings` writes `camera.fov = prefs.fov` on every preference change and would overwrite the fly FOV: choose the FOV by mode.
- On `webglcontextlost` and on unmount, call `exitPointerLock` and clear held keys.

### 4.1 Modes

| State | How to get there | Behaviour |
|---|---|---|
| **Orbit** (default for models) | **Orbit** button, or Esc while paused | existing OrbitControls |
| **Fly, locked** | **Fly** button, Enter on the focused viewport, or click while paused | pointer lock, mouse-look, movement keys |
| **Fly, paused** | Esc, focus loss, or lock refused | overlay "Click or press Enter to look around"; keyboard look and movement still work while the viewport has focus |

**Initial mode [design]:** a map or BSP with a spawn opens in paused fly mode at the spawn, without taking focus or lock; without one it opens in orbit with the ceiling cut on, and Fly starts at the centre of the bounds.

Moving focus does not release pointer lock by itself. On viewport focus out, window blur, hidden tab, dialog open or mode change, call `document.exitPointerLock()` and let `pointerlockchange` set the paused state. If an Esc keydown does arrive while still locked, its handler **only** calls `exitPointerLock()`: `pointerlockchange` still sets the state, and that press does not also switch to orbit (consistent with §4.3).

### 4.2 Keys (matched on `KeyboardEvent.code`, so physical positions)

| Action | Keys |
|---|---|
| Move | W A S D |
| Up / down | Space or E / C or Q |
| Faster | Shift (×2.5) |
| Look without a mouse | arrow keys |
| Speed | `-` / `=`, and mouse wheel (×0.25–×4) |
| Back to spawn / next spawn | R / N |
| Release pointer | Esc |
| Back to orbit | Esc again while paused, or the Orbit button |

- **Ctrl is not bound.** [repo] The packaged app has no application menu (`electron/main.ts`), so Ctrl+W does not close it. Dev builds keep Electron's default menu, where it does. Manual check 5 below confirms it with a real keyboard.
- On AZERTY these are ZQSD positions. Build on-screen labels from the layout map where available, otherwise say "WASD positions".
- Keys act **only while the viewport has focus** (WCAG 2.1.4; pointer lock alone is not focus, so focus the viewport when locking). The app's global `[` `]` shortcuts don't clash [repo]. When the viewport itself is the event target, call `preventDefault()` on handled keys (movement, Space, arrows, `-`, `=`), never on Tab, so the page does not scroll and overlay buttons keep Space. Ignore keydown when Ctrl, Meta or Alt is held or `defaultPrevented` is set.
- The **wheel** changes speed only while locked, or in fly mode with viewport focus; otherwise the page scrolls. Use a native `passive: false` listener and ignore Ctrl+wheel.
- [repo] Input while flying counts as user activity, so background jobs and posters pause during flight.
- Tab always leaves the viewport (WCAG 2.1.2).
- Clear held keys on window blur, focus out, hidden tab, lock change, mode change, context menu, dialog open, unmount and `webglcontextlost` (the last two also release the lock). Ignore key repeat. Clamp frame time to 50 ms.

### 4.3 Pointer lock

- Request only from a user gesture. Try `unadjustedMovement: true`; on `NotSupportedError` fall back to a plain request. Always catch the rejection, handle `pointerlockerror`, and never match error message text.
- **Assume the page cannot intercept the Esc that releases the lock** [UNVERIFIED: one third-party write-up]. Set the paused state only from `pointerlockchange`. An Esc keydown that arrives while still locked may only release the lock (§4.1); no Esc handler, on keydown or keyup, may set the paused state itself or also switch to orbit on that press. "Esc again → orbit" acts only on a later keydown received while already unlocked.
- Chromium refuses an immediate re-lock after the user's Esc (about 1.25 s per one write-up [UNVERIFIED]). Never auto-retry; show "try again in a moment".
- Drop the first mouse delta after locking and isolated huge deltas (reported on Windows [UNVERIFIED]); thresholds are named constants.
- Electron approves permissions when no handler is set, and `electron/main.ts` sets none [repo], so lock should work. Test in the packaged app. If a deny-by-default handler is ever added it must allow `pointerLock` for the app's origin. The hidden poster window must never request it.
- Write a small controller [design]. three.js `FlyControls` keeps keys stuck on blur and has no pointer lock; `PointerLockControls` doesn't handle the lock promise (behaviour read from 0.187 through a fetch tool; recheck the installed copy).

### 4.4 Units, camera and spawn

- Speeds are in Quake units per second: base **320** (Quake run speed), Shift 800, then the speed multiplier.
- Display scale `s = 1/32 m` per unit, one constant. There is no official scale; 32 units = 1 m is reportedly a fan convention [UNVERIFIED: snippet] and 1 unit ≈ 1 inch a rough alternative. We pick 1/32 [design]. It only affects depth range and grid size, since speeds are in units.
- Player reference: hull 32×32×56, origin 24 above the feet, eye 22 above the origin.
- **Spawn:** first `info_player_start`; else `info_player_coop`, `info_player_deathmatch`; else the centre of the world bounds. Eye = origin + 22 units up. Yaw from `angle`, else the yaw of `angles` (precedence is [UNVERIFIED]; one importer prefers `angles`, then `mangle`, then `angle`, so test a map that has both); `rotation.order = 'YXZ'`, `rotation.y = (angle − 90)°` [calc]; pitch 0; treat −1 and −2 as yaw 0 for a camera [design].
- Yaw and pitch only, no roll; pitch clamped to ±89°.
- Vertical FOV, default **70°**, range 50–100, labelled "vertical" (Quake's 90° horizontal at 4:3 is about 73.7° vertical [calc]). The model viewer's 45° is too narrow indoors, so fly mode needs its own preference.
- Near plane about 4 units, far about 2 × the map diagonal.
- **No collision**; fly through walls. Out of scope.
- New preferences, nested as `viewport.fly { speed, sensitivity, invertY, fov }` with per-field fallback in `parseViewport` (adding fields is safe; tell UX/UI). Wheel speed changes must not save on every tick.

### 4.5 Accessibility and tests

- A **visible** controls list beside the viewport (not only a tooltip), linked with `aria-describedby`; mode changes announced in a live region; real buttons for Fly, Orbit, Reset to spawn.
- No head bob, inertia, FOV kick or animated teleport. Anything like that added later must respect the app's motion preference (`PrefsProvider`) [repo].
- Mouse-free use is complete: arrows look, keys move, the entity list teleports.
- Test hooks: keep `data-testid="preview"`, `data-kind`, `data-rendered` (`true` / `empty` / `false`) and the canvas `data-frames`. Add `data-camera-mode` and the camera's Quake position and yaw on the preview root, updated at a throttled rate, not through React state each frame. Automated key events reportedly skip Chromium's real Esc path [UNVERIFIED], so **Esc, re-lock and Ctrl+W need a manual check** with a real keyboard.
- The same controller could later serve any large 3D scene; that is Rendering's call.

**As built (phase 1, step 7): the fly camera of the `.map` preview. No collision, picking, entity list or overview map.**
- **Code** (`src/components/preview/quake/`): `flyController.ts` (states, keys, mouse, wheel, clock; no React or DOM, clock and lock passed in), `pointerLock.ts`, `flyBindings.ts` (which page events do what; tested with stand-in targets), `browserFlyDom.ts`, `useFly.ts`, `FlyUi.tsx`, `cameraHooks.ts`, `deferredSave.ts`, `flyLabels.ts`. The numbers are named in `FLY`.
- **Data** (`viewerScene.ts`): `origin` (to give positions back in map units) and `spawns`: every player start with a usable origin, `info_player_start` first, then coop, then deathmatch, each in file order, at most 256. `spawn` is the first. A player start in a hidden layer counts. §4.4's yaw rule is the analyzer's (`angle`, else `angles`; `mangle` is not read).
- **Start:** with a spawn, paused fly at it, without focus or lock. Without one, orbit with the cut on; Fly goes to the centre of the **framing** bounds (stray brushes left out, so not strictly the world bounds), looking north. **Fly after orbit returns to where the flight was left**, not to where the orbit camera is. **R** goes to the first spawn, **N** to the next; from orbit, the Reset to spawn and Next spawn buttons switch to paused fly and ask for no lock.
- **Ceiling cut: orbit only.** In fly mode nothing is cut and the cut's controls are not shown, so the room the camera is in keeps its roof. The setting is kept and applies again in orbit.
- **Back to orbit:** same place and direction, with the target straight ahead (an eighth of the framed diagonal, 2 to 16 viewer units). The field of view changes to the model viewer's, so the picture's width of view changes. Orbit's near and far come from the framing; after flying very far from the level, **Reset view** (orbit only) may be needed. `OrbitControls` is mounted in orbit mode only; its constructor turns the camera toward (0, 0, 0), so the pose is applied again after it mounts.
- **Camera:** near 4 units; far twice the map diagonal, at least 1,024 units and at most a million near planes.
- **Keys** act only when the viewport itself is the event target. Speed is 320 units a second, ×2.5 with Shift, times the multiplier; two directions are no faster than one. Forward follows the pitch. `-` and `=` step through 0.25, 0.35, 0.5, 0.7, 1, 1.4, 2, 2.8, 4. Arrow look is 90°/s. A key held for less than a frame moves for as long as it was held. A Meta keydown lets go of all keys.
- **Mouse:** 0.1° a pixel at sensitivity 1. The first movement after locking is dropped; a single one over 500 pixels on either axis is ignored, the next in a row is not. Both numbers are guesses.
- **Lock:** the element is the viewport. A lock granted after orbit, an interruption or unmounting is given back at once. **An Esc keydown within 250 ms after the lock ended is ignored**, in case the browser delivers the releasing press after `pointerlockchange`. A dialog is the app's own count, or any `[aria-modal="true"]` or `dialog[open]`, watched with a `MutationObserver`; a hidden preview is a viewport 0 wide (`ResizeObserver`). One frame already requested may still be drawn as the preview becomes hidden.
- **Preferences:** `viewport.fly` (`speed` 0.25 to 4, `sensitivity` 0.1 to 5, `invertY`, `fov` 50 to 100, default 70), each field with its own fallback. A panel beside the viewport edits all four, saved when a slider's native `change` fires; wheel and `-`/`=` changes are saved 1 s after the last one, or when the viewer closes. The viewer saves through `useViewportPrefs` itself. The Settings page has no fly controls.
- **Labels:** from `navigator.keyboard.getLayoutMap` when it names W, A, S and D, else "WASD positions" with a note that other keys are named as on a US keyboard. A layout change is picked up at the next load.
- **Hooks:** `data-camera-mode` (`orbit`, `fly-locked`, `fly-paused`), `data-camera-position` (map units) and `data-camera-yaw` (map degrees) on the `quake-viewer` element, written to the DOM at most every 100 ms, the last value always. Position and yaw describe the last **drawn** frame. The canvas keeps `data-frames` and `data-camera`.
- **Tests:** `tests/int/quake-fly.int.spec.ts` (node), and cases in the `quake-viewer` and `render-idle` app specs. The viewer was also run once as a bare bundle in a browser pane, with scripted events: spawn view, keys, the switch to orbit and back, a hidden parent, the wheel. That pane was hidden and drew about 1.5 frames a second.
- **Not tested:** a real pointer lock, real mouse movement, Chromium's own Esc handling, the re-lock refusal, `unadjustedMovement`, a real AZERTY layout, a real context loss or dialog while flying, trackpad wheels, and frame rate on a large map. No app spec takes a lock on purpose (the last step of the no-spawn test clicks Fly and accepts either result).
- **Ctrl+W:** decided after step 7. The app's default menu, whose Close item has that shortcut, is being removed in packaged builds by another team. The viewer binds nothing to Ctrl and ignores Ctrl keydowns. [UNVERIFIED in the app until manual check 5.]

**Manual checks, with a real keyboard and mouse in the packaged app:**
1. Click the picture (and, separately, press Enter on the focused viewport and use the Fly button): the pointer is captured, the mouse looks around, WASD flies. Note whether Windows mouse acceleration applies.
2. **Esc while locked:** the pointer is released and the view stays in **paused fly**, not orbit.
3. **Esc again** (after a moment): orbit, with the view where it was. Also try two very quick presses.
4. **Immediate re-lock:** right after Esc, click the picture. If refused, "Try again in a moment" shows, nothing retries by itself, and a later click works. Check that no refusal message stays after a successful lock.
5. **Ctrl+W does nothing** (and Cmd+W on macOS), while locked and while paused: the window stays open and the camera does not move. This needs the packaged build without the default menu.
6. **Alt+Tab with W held**, locked and paused: on return the camera is still and the pointer is free. Same with minimise, the Windows key and Win+L.
7. **Mouse spikes:** turn fast and slowly for a minute, also right after locking and with the pointer near a screen edge or a second display: no sudden jumps, and quick flicks still turn.
8. **AZERTY** (switch the Windows layout, reload): the list says ZQSD, C or A, and the keys in those places move.
9. While locked: right-click, the mouse wheel (speed changes, the page does not scroll), Tab, and the History tab by keyboard. Each interruption frees the pointer and stops the movement.
10. Ctrl+wheel over the view does not change the speed.
11. **Screen reader** (NVDA, and Narrator): while flying with the keys, nothing is spoken by itself. **I** speaks what is under the crosshair, and speaks it again when pressed again. **R** twice speaks the player start twice. "Go to" speaks where it went.
12. **Screen reader, the entity list:** filter, open an entity and read its keys, change page, and "Go to", by keyboard only. The count under the filter is spoken without flooding while typing.
13. **Crosshair while locked:** the name under it follows the mouse, and the picture stays smooth on a large map.

**As built (phase 1, step 8): crosshair picking and the entity list. Read and display only. No overview map, facts card, contact sheet or view modes.**
- **Picking** (`src/engine/quake/pick.ts`, pure, node-tested). The rule is "what is drawn there". The ray is cut to what the camera draws (near, far and the ceiling cut). A brush is hit only where the cut ray **enters it through a drawn face**. Faces are drawn from outside only, so a brush around the eye is looked through, as is one the cut has opened (the viewer draws no cap) and one entered through a hidden trigger, tool or sky face. Hidden layers and groups are ignored. World brushes occlude. Markers are balls of the drawn radius (0.3 viewer units, 9.6 map units), a little larger than the octahedron at its slants; a player start's arrow is not pickable. The holes of a `{` cut-out are not seen, so the crosshair stops at the surface. Translucent surfaces (liquids, shown tool brushes) are picked.
- **Broad phase:** a tree of boxes over brushes and markers instead of a grid. Each node splits at the middle item (by rank, not by size) of its longest axis, so a map-sized brush or a brush at the coordinate limit cannot crowd the rest into one cell. Built without recursion, from three lists sorted once; fewer than two nodes per item. **Bound:** one pick looks at each node, brush, plane and marker at most once, so at most 262,144 brushes, 1,500,000 planes and 20,000 markers (§6). Stacked identical or many overlapping brushes cost linear time, never more. The data is typed arrays made in the worker and transferred; at the caps it is about 40 MB [calc]. It is dropped with the viewer's state when the viewer closes (the readout lets go of it at once; the memory is the garbage collector's).
- **Measured** (2026-11-26, Node 24 on one machine, generated Standard-format box maps; **not in the app**): 123,504 boxes spread in three dimensions: pick data about 0.34 s of a 1.5 s scene build, 17.3 MiB; 20,000 random picks, median 0.005 ms, 99th percentile 0.03 ms, most 1.9 ms. 122,500 floor tiles with level rays: pick data about 0.57 s, 17.1 MiB; median 0.005 ms, 99th percentile 0.03 ms, most 1.6 ms. The worst case, 120,000 identical wedges with the ray in every box and hitting none: median **20 ms**, most 60 ms a pick. At the caps that case would cost a few times more [calc, not measured], on the page's main thread, at most ten times a second and only while the view changes.
- **When it picks** (`readout.ts`): for a drawn frame, at most every 100 ms, with one more timer for the last frame of a movement. A still view draws nothing, picks nothing and runs no readout timer. The readout draws no frame, and React state changes only when what is under the crosshair changes. The I key and its button pick at once.
- **Readout:** in fly mode only, with a crosshair in the middle of the picture, the classname under it, and a panel beside the picture with the marker family and the keys. A brush of the world, a layer or a group reads **"The world"** with no keys: worldspawn's values are never shown.
- **Screen readers:** the readout is **not** a live region, so flying announces nothing by itself. The panel can be read, and **I** on the 3D view (or the button under the panel) announces once what is under the crosshair, through the camera status. That status now gets a new node for every announcement, so the same words twice are a change. After a lost graphics context it is emptied and never says to press Enter, until Reload preview; the 3D view's label then says it is paused.
- **What an entity shows** (`entities.ts`, made in the worker): at most 32 keys (the first in file order), 200 characters of each classname, key and value, saying when cut. **Paths are hidden as in the stored row (§5):** a value holding an absolute path reads "(hidden: holds a file path)"; `wad` and `_tb_textures` show file names only; a classname or key that is a path keeps its last part. The same patterns as for stored text, with the same gap: a **relative** path is shown as written, even if a folder in it names a person.
- **Cap on all entity text:** 8,000,000 characters of classnames, keys and values, counting 8 more for each distinct classname and each pair (so at most 1,000,000 pairs). Classnames are taken first. The list says how many entities lack keys, and each of them says so.
- **Entity list:** below the picture: point and brush entities, never worldspawn, layers or groups. Classname filter (each distinct name is lowered once and matched once, then the rows; the rows follow typing through `useDeferredValue`), **50 rows a page** with Previous and Next and a line saying how many are on other pages and how many the filter leaves out. Each row says its marker family in words, "Brush entity", or "Point entity, without a marker", and where a player start's arrow faces. An entity of a switched-off layer or group stays listed and is marked hidden. Hidden classes (a trigger) are not marked. Beyond the 20,000 drawn markers, a row still names a family though no marker is drawn.
- **Go to** (`goTo.ts`): paused fly, no lock, focus stays in the list, and the picture is scrolled into view. The target is the box of a brush entity's drawn brushes, else the entity's `origin`; with neither there is no button and the row says why. The camera looks 20° down from far enough to see the whole target at the vertical field of view, at least 96 units outside its surrounding ball. It tries the target's widest side first (equal sides: looking north first) and takes the first of four sides from which nothing else is drawn before the target's middle; if all are blocked, the first of them. It does not check that the viewpoint is inside the level: it may stand in or beyond a wall.
- **Also changed:** the map's canvas no longer measures page scroll. react-three-fiber counts the canvas's place as part of its size, so every pause in scrolling (down to the list, for one) drew the whole map again.
- **Worker bundle check** (`tests/int/quake-worker-bundle.int.spec.ts`): esbuild's metafile names no computed `require` or `import()`. It passes them through without a warning, makes a `__glob` helper of a partly computed relative one, and rewrites a direct `module.require(x)` to `require(x)`. The check now parses each bundle's output and its sources with the TypeScript compiler API and refuses all of these for every worker. `eval` and `new Function` are not looked for.
- **Tests:** `quake-pick` and `quake-entities` int specs, new cases in `quake-fly` and the worker bundle spec, and new cases in the `quake-viewer` and `render-idle` app specs on a gallery map of our own (`galleryMap`), whose expected places are computed in node. The viewer was also run once as a bare bundle in a browser pane, with scripted events: the readout while turning, the list, Go to from orbit, no draw calls for I, the list or scrolling, a second reset, and a context lost by the WebGL test extension.
- **Not tested:** the new app specs have **not been run** (no packaged build in this step). No screen reader. No real pointer lock or mouse with the crosshair. Picking cost and memory in the packaged app, on a real large map, or near the caps. The ceiling cut in picking is tested in node only: the readout exists in fly mode, where nothing is cut. A real (not forced) context loss.

**As built (phase 1, step 9, the last step of phase 1): the views for people who do not build levels (§2.7) and the map and scene links (§2.9). Read and display only. No WAD textures.**

- **Overview** (`src/engine/quake/overview.ts`, pure; `OverviewPanel.tsx`). Straight from above, one scale for both axes, north (+Y) up, in a 384 × 384 **2D** canvas beside the 3D view. It has its own small rasterizer over the viewer's arrays; the thumbnail's code is untouched, so the `quake-map` analyzer version stays. Faces that look up are filled, the highest on top, coloured by height. A **floor slider** (64 steps; the top one cuts nothing) leaves out what is above a height, and draws a white line where that cut goes through a face, which gives the walls. It starts exactly 48 units above the player start's origin (between two steps, until the slider is moved), else three quarters up. Hidden layers and groups are left out; tool and trigger brushes follow their switch; **sky is never drawn**, whatever its switch, because from above it is a lid. Point entities are not on it. It starts closed, and works with no player start.
- **Cost:** drawn in slices of about 8 ms with a turn for the page between them, at most 20 million pixel tests in all; beyond that the picture stays partial and says so. A picture is made once per floor, set of hidden entities and tool switch, and the last 12 are kept (about 1.2 MB each with its heights). Measured in node on one machine, **not in a browser**: 100,000 box brushes (2.4 million vertices) in 50 to 90 ms; 4 million synthetic screen-filling or tiny triangles in 65 to 110 ms; worst single step 12 ms.
- **Arrow and click:** the arrow is where the fly camera is (hidden in orbit; held to the edge and faded when outside), moved by writing to its element at the rate of the camera test hooks (every 100 ms, the last place included), with no React state. A click flies there, **paused, without pointer lock**, level, with the heading kept (north for someone who has not flown). The eye is 46 units above the highest surface **seen** at that pixel under the cut (on a floor that is where a player start's eye is); where nothing is seen, at the cut, or with no cut at the middle height. It does not check for a ceiling or a wall there. Focus stays on the overview and the page does not scroll. **By keyboard:** focus the plan (`role="application"`), move a pointer with the arrows (4 pixels, 32 with Shift) and press Enter or Space; the pointer's map X and Y are announced, after the line about a partial or empty picture when there is one. A mouse click forgets that pointer. After either, the camera status says "At the place picked on the overview." (the camera is there, looking level), after the line about flying when it was orbiting. With no cut, an empty plan says that switched-off layers, hidden tool brushes and sky are left out, not that nothing is below a height. "Drawing the overview…" is shown over the plan and is **not** announced; the status keeps its words until the new picture has others. The slider is named "Floor". The panel is above the crosshair readout, so that the readout appearing does not move the plan.
- **Level facts** ("About this level"): the title (`message`, hidden as stored free text is, §5; else the file name), entities by class (point and brush entities, most first, 100 classes listed and the rest counted), layers (not the default one) and groups, the size of all drawn geometry in map units (of the point entities when no brush is drawn; stray brushes count), and how many textures show a picture and how many are missing. Nothing that the stored analysis already says is repeated. Like the entity list, it removes control characters from text but not format characters such as bidirectional marks.
- **Texture sheet** ("Textures"): every texture name of the map, by name, with a filter, **48 tiles a page**. A tile draws the already decoded picture into its own 64-pixel canvas: nothing is fetched or decoded again and no object URL is made. Closing the panel removes the tiles. It shows pixel size and the faces the file gives the texture (drawn or not). A missing or unreadable picture keeps its tile, marked; tool, sky and trigger-only textures and the `__TB_empty` placeholder say why they have none. Choosing a tile draws that texture's batches with one bright material; choosing it again, or "Stop highlighting", puts theirs back. No buffer is written or made. It says when the faces are hidden by a switch. A tile says "highlighted" only when its faces are painted; otherwise it says "chosen" and the button "Clear choice". The chosen name and that explanation are in a status region that is always mounted, with the button outside it. One match reads "1 texture shown."; the line about WAD textures is there only for a map that lists WAD files, outside the live count. The page buttons that cannot be used look as the entity list's do. **Not possible:** a texture with no draw batch of its own (none of its faces drawn, or past the 2,048 batch cap, where textures share one).
- **View modes** (display settings): textured, flat shaded, wireframe. Only which material each batch uses changes; the other materials are made once with the level and disposed with it. For wireframe, three.js itself makes one line index buffer of twice the index buffer's size (about 29 MB for 100,000 boxes [calc]; several times that near the vertex cap), keeps it until the level is disposed, and rebuilds it after a layer or surface toggle while wireframe is on. Not measured. **Brightness** (50 to 250 %) is a CSS filter on the canvas's element: it changes no pixel of the render, draws no frame and is not saved. The view mode, the chosen texture and the brightness are not saved either.
- **Links** (`src/preview/quakeLinks.ts`): above the file's tabs, **"Built into scene"** on a map's page and **"Built from map"** on a `.tscn` page, with links to their file pages (50 listed, the rest counted). A map that is not a FuncGodot map and a scene with no map node show nothing. A section with no link in it is headed **"Godot scenes"** or **"Godot maps"**. "No scene names this map" is said only when every text scene of the project could answer; otherwise the answer says **Unknown** or that there may be more, and why (scenes that "could not be checked"). When several paths, ids, settings or maps are not linked, the line says how many. A scene without a current analysis says Unknown only if its folder source has a `.map.import` at all. A scene's page also says why a named map is not linked: no file of that path, no map with that uid, no FuncGodot import, unreadable, not checked, or a value that was not kept.
- **From a scene to its maps** (`src/analysis/quakeFuncGodotReverse.ts`): the scene's stored row says what it names; **`matchSceneRow` decides, as in the other direction**, and the same project rules apply; a test compares both directions over every map and scene of a project with nested projects, duplicate uids and a missing import. By `res://` path only the named maps' `.map.import` files are read; by uid, those of every map of the project. A map named by its path is asked for by that path, so no number of other files can hide it. Bounds: 500 import files, 64 KiB each, and, for a uid, 5,000 maps and 5,000 imports **that could be the one** (other projects' and web source maps do not count). Beyond them the answer says it may be incomplete.
- **The page does not wait for links.** On a map's page the preview's own scene search (for the texture folder, §2.8) is also the links, when it ran to its end: it is handed out for that request only (`onSceneJoin`; nothing is cached between requests) and the page is sent with them, after **one** search (a test counts the scene scans on a real database). When the preview ran no search (a scene; a map without texture names or one that gets no preview) or its search failed or stopped at its limit, the page is sent with "Finding linked scenes…" ("Finding linked maps…") and the browser asks the read-only `GET /files/:id/quake-links` after it mounts (`QuakeLinksLoader`, which gives up when it goes away, and says in a sentence when it gets no answer). Only then can a map be searched twice. **Not a Suspense boundary:** adding a tag is a server action that renders the page again in a transition, and React then keeps what is on screen and waits for a suspended child, so the tag would wait for the links (reasoned from React's transition rules; not tried in the app).
- **No placeholder where there cannot be links,** as far as one query tells: a scene whose current `godot` row has no node that names a map, and a map with no `.map.import` record beside it (names compared without case, so a folder that tells case apart may show the placeholder and then nothing).
- **Time:** a lookup has 3 s, with a clock looked at between queries and a timer for a wait that never ends. What was found before is kept and said to be partial; a failure of any kind becomes a sentence and never breaks the page. The route answers errors with fixed words and no path. It uses a FileAccess of its own, and neither it nor the preview waits for it to close, because closing waits for a folder that may never open. A lookup goes on, within its limit, when the browser stops asking. Links on a page that fetched them are not asked for again until the page is opened again, even when the app renders it again.
- **No "scene may be out of date" hint.** §2.9 names an entity count mismatch as one. The stored `godot` row does not count the nodes FuncGodot generated (only node types and a few properties), and file times prove nothing after a copy or a checkout, so nothing stored would justify it.
- **Queries** (generated project, node, one machine, **not in the app**): scene with no map node, 2; scene naming a map by path, 11 with 700 maps (96 ms); by uid, about one per import: 510 queries and 1.1 s with 700 maps, where the 500 import limit makes the answer "may be incomplete". The map's direction: 49 queries and about 0.1 s with 1,000 scenes (99 of them linked).
- **Tests:** `quake-overview`, `quake-views`, `quake-links`, `quake-views-fixture` and `quake-ui` (the loader, the overview panel and the texture sheet in jsdom, which lays nothing out) int specs; new cases in the `quake-viewer` and `render-idle` app specs, with a tiny Godot project of our own in the viewer fixture.
- **Not tested:** the new app specs have **not been run** (no packaged build in this step), so the panels have never been seen in a browser: the overview's canvas, its click and keyboard, the tiles, the highlight, the view modes, the brightness, the two link sections, that a held link request delays neither the page nor a tag, that the plan does not move on the first click, that no slider sticks out of its column, and that none of the panels draws a 3D frame. No screen reader. No real project's links were looked at. Memory and speed of the panels and of wireframe in the app, on a real large map, or near the caps. Case-sensitive roots for the scene-to-map direction.

---

## 5. Tags and metadata

**Tags** (derived, user-overridable):

| Group | Tags |
|---|---|
| All | `quake` (Quake family, including Half-Life files) |
| Map | `quake-map`; `quake-standard` or `valve220`; `quake2-map`, `quake3-map`, `hexen2-map` when detected; `has-player-start`; `has-brush-entities`; `has-patches`; `has-linked-groups`; `uses-wad`; `missing-textures` (see below) |
| BSP | `quake-bsp`; `bsp29`, `bsp2`, `bsp30`, `quake2-bsp`; `has-lightmaps`; `has-vis`; `embedded-textures`; `external-textures` |
| Other | `quake-wad`, `wad2`, `wad3`; `quake-pak`; `quake-mdl`; `quake-spr` (+ `animated` for several frames); `quake-palette`; `quake-entity-defs` |

`has-player-start` means any `info_player_*` spawn class used by §4.4. `uses-wad` means a non-empty `wad` key (it depends only on the map file).

**`missing-textures` goes stale [repo].** The runner skips a file whose checksum and analyzer version are unchanged (`src/analysis/runner.ts`), so adding a WAD later never re-runs the map. The same applies to any stored sibling record id. **Proposal:** (1) store texture and WAD **names**, which depend only on the file; (2) resolve ids and missing textures live in the preview; (3) ship the `missing-textures` tag only together with re-analysis of maps when a WAD in the same source appears, changes or disappears (lead and File IO to design). Until then, leave the tag out.

**Metadata** (`quake-map`, analyzer version 3, as built in phase 1 steps 3, 4 and 8; version 2 added the thumbnail, and version 3 also hides a path that stands behind a control or format character, so older rows are analysed again):
```
kind: 'quake-map' (always; the positive marker)
format ('standard' | 'valve220' | 'mixed' | 'none'), variant ('quake' | 'quake2' | 'quake3' | 'hexen2'),
gameHint, formatHint, entities, pointEntities, brushEntities, brushes, faces, patches,
invalidBrushes, droppedBrushes [{reason, count}], classnames [{name, count}], classnamesTruncated,
textures [{name, faces}], texturesTruncated, wads [fileName],
message, sky, worldtype, mapversion, playerStarts,
spawn {origin, yaw} | null, bounds {min, max} | null (Quake units), boundsPartial,
approximateUvFaces, warnings [{kind, count, lines}], truncated,
thumbnail ('drawn' | 'nothing-to-draw' | 'budget' | 'error'), ranIn ('worker' | 'inline')
```
- `thumbnail` says whether the row has a picture (`drawn`) and if not, why (§2.10). `error` covers drawing and encoding; such a row is a success and is not tried again until the file or the analyzer version changes.
- Two special rows hold nothing else, and have no thumbnail: `{kind, tooComplex: true}` and `{kind, tooLarge: true}`. Both are tagged `quake` and `quake-map` only. Neither is run again until the file or the analyzer version changes.
- `brushes` and `faces` count what the reader kept; `droppedBrushes` adds the geometry reasons (`non-finite`, `collinear`, `out-of-bounds`, `open`, `too-few-faces`) and the reader's (`too-many-faces`, `empty`). With `boundsPartial`, geometry stopped early and later brushes were not judged.
- `playerStarts` counts the three spawn classes of §4.4. `spawn` is null without a start that has a usable origin. `origin` is the entity's, without the eye height.
- `variant`: the `Format` or `Game` header hint, else patches or brush primitives (`quake3`), else three (`quake2`) or one (`hexen2`) extra numbers on **every** face.
- Classnames are capped at `LIMITS.storedKeys`, textures at 2,048; both keep the most used.
- A read that fails before the file is identified stores nothing (the extension may belong to another format); errors stored later never carry a file system message, which would hold a path.
- Paths: free text (`message`, `sky`, `worldtype`, `mapversion`, the hints) that holds an absolute path is stored as null; a texture name or classname that is one keeps its last part.
- `brushDef` blocks appear as the warning `brush-primitives-skipped`; unusable texturing numbers as `bad-texturing-faces`.
- `mixed` gets both `quake-standard` and `valve220`; `none` gets neither.

**`quake-wad`** (version 2, the same path rule): `kind: 'quake-wad'`, `flavour` ('WAD2' | 'WAD3'), `entries`, `textures [{name, width, height}]` (directory names, at most 2,048), `texturesTruncated`, `byType [{type, count}]`, `unsupported [{reason, count}]`, `truncated`. Tags `quake`, `quake-wad`, `wad2` or `wad3`. Up to 64 MiB the file is read whole; above that, by exact ranges with at most 512 miptex headers, always flagged `truncated`.

**Not applicable:** a `.map` that fails the sniff (or is named after a code file, which is never opened) and a `.wad` with another magic get no row, tag or error; an earlier row of that analyzer and its tags are removed. Such files are judged again on each full analysis pass.

`quake-bsp`: version, counts, bounds, entities, classnames, textures `[{name, width, height, embedded}]`, wads, worldspawn keys, hasLightmaps, hasVis, bspxLumps. Others: the fields listed in §1.

**Rules:** cap strings with `capText` and lists with `LIMITS.storedKeys` [repo]; store histograms as arrays and look things up with `Map`, never plain objects keyed by file content; **store WAD and mod file names only, never the raw `wad` or `_tb_def` values** (absolute paths reveal user names, and [repo] metadata and analyzer errors are shown on the file page and readable through the REST API). The same applies to `warnings` and thrown error text: never interpolate a raw reference, catch `OffLimitsRefError`, and cover this with a fixture. Bounds come from built geometry; if the work budget runs out, mark them partial (the thumbnail then shows the brushes that were built). The map analyzer also returns a thumbnail (§2.10).

---

## 6. Security and limits (every file is untrusted)

**Parser rules** (as step 6): pure, synchronous, deterministic; any bad input throws only `EngineParseError` (add `'quake'` to `EngineFormat`); **no recursion anywhere** (iterative state machines; the grammar has fixed depth); every offset, length and count checked against the real size **before** allocating, as `offset ≤ size && length ≤ size − offset` and `count ≤ (size − offset) / stride`; negative values rejected.

**[repo] Read limits:** `readBytes` refuses more than 64 MiB unless the caller passes its own cap, and there is no ranged `readBytes`. Server-side partial reads (WAD, PAK, sniff) use `openRead` with an **exact** range, drained to its end. Do not cancel a file stream mid-read: a comment in `analysis/gamemaker.ts` records that doing so crashed Node on Windows [repo]. Do not reuse `assertTextWithinLimits` (32 MiB). The step-6 linear-time rule covers the parsers; geometry clipping is budgeted instead.

**Memory [design]:** parsed faces go into compact typed arrays, not one object each; geometry workers have a memory limit; maps over a size threshold are analysed one at a time (today only files over 64 MiB are serialised [repo]). Aggregate parser warnings by kind with a count and a few examples, never one per brush.

**Proposed caps [design].** Real community maps can be large; tune on the owner's files.

| Item | Cap | On exceed |
|---|---|---|
| `.map` read | 64 MiB | "too large" |
| Token; value string | 4 KiB; 64 KiB | reject file |
| Keys per entity | 1,024 | reject file |
| Key/value pairs in the whole file, repeats included | 1,048,576 | reject file |
| `_tb_id`, `_tb_layer`, `_tb_group` used for linking | 256 characters | longer is ignored; a reference counts as dangling |
| Entities; brushes; faces | 65,536; 262,144; 1,500,000 | reject file |
| Faces per brush | 256 | skip brush |
| Absolute coordinate | 1,048,576 units | skip brush |
| Numbers | must be finite; also check scales, axes and derived UVs | bad plane: skip brush; bad texture values: flat fallback |
| **Geometry work** | one unit per dedup comparison, plane iteration, vertex visit and merge comparison; start at 40 million and **set from a benchmark**, plus a wall-clock deadline | stop; partial result, flagged |
| Output vertices; draw batches | 6 million (confirm with a GPU memory estimate); 2,048 | vertices: flagged partial result; batches: extra textures share a fallback |
| Markers drawn; listed | 20,000; 100,000 | truncate with notice |
| `wad` entries; WAD candidate refs; loose-image refs | 64; 2,000; separate budget of at least names × extensions × searched folders | report truncation separately from "missing" |
| BSP models; miptex directory; surfedges walked | 4,096; 8,192 (checked before iterating); 8 million, charged before the degeneracy test | reject file |
| BSP file | 256 MiB analyse, 128 MiB preview (`MODEL_PREVIEW_MAX_BYTES`) | "too large" |
| Entity text lump; FGD/DEF/ENT file | 8 MiB; 4 MiB | skip |
| WAD or PAK directory | 65,536 entries | reject file |
| Texture side; pixels each; decoded total | 4,096; 4 M; 256 MiB | checker |
| Lightmap side per face; atlas | 128 luxels; 4 pages of 4096² | full-bright |
| Distinct texture names per file | 8,192 | truncate |

The face cap allows at most 5,859 brushes of 256 faces; the work budget stops such a file much earlier, by design. Tune the face, vertex and budget caps together.

**Specific hazards:**
- **Degenerate geometry:** collinear points, duplicate or opposing planes, slivers, open brushes (§2.2). None may loop or emit NaN.
- **Lump lies:** length not a multiple of the record size; overlapping lumps (legal, but charge decoded output against the budget so aliasing cannot amplify it); miptex offsets outside the texture lump; `w × h` overflow; mip data past the end; palette count over 256.
- **Index lies:** every surfedge, edge, vertex, plane, texinfo, texture and face index range-checked; face edge counts capped (1,024).
- **Cycles and chains:** build one id-to-entity `Map` (first `_tb_id` wins, duplicates warned); resolve `_tb_group` parents and FGD `base()` iteratively with three-colour memoisation, so each node is resolved once (a fresh visited set per chain is still quadratic). Duplicate entity keys: last wins. All name lookups use a `Map`. Fuzz a 65,000-long chain and a cycle. Don't follow `@include`. BSP trees are never walked.
- **Long strings as keys:** never use untrusted strings longer than about 16 K characters as `Map` or `Set` keys; equal-length ones appeared to collide in V8's string hash (measured on Node 24.20).
- **Prototype keys:** anything keyed by file text uses `Map` or `Object.hasOwn`; fuzz `__proto__` and `constructor` as classname, key, texture and group id.
- **Decompression:** nothing is inflated in v1. WAD compression, Daikatana PAK compression, PK3/ZIP and BSPX `ZIP_PAKFILE` are all skipped, so there is no zip bomb path. If PK3 is added, it needs per-entry and total output caps and no nesting.
- **Containers:** PAK and WAD names are labels only: never join them to a disk path, never extract to disk, never recurse into a PAK inside a PAK. Reject `..`, absolute names and control bytes for lookup.
- **Paths from files:** only through `resolveSibling(s)`; no absolute path is ever opened (§2.5).
- **Text:** for display, decode as Windows-1252 [design], replace control bytes, and render with React text nodes only. Quake reportedly uses high-bit and control bytes for coloured or special glyphs [UNVERIFIED]. **Strings used as file references** (`wad` entries, texture names used for loose images) differ: keep the raw bytes, try strict UTF-8 first and fall back to Windows-1252, or non-ASCII names never match the index. On case-sensitive roots an exact-case miss is reported as missing.
- **Commands:** nothing from any config, profile or entity is executed.
- **Threads:** analyzers run on the Next server's main thread (the job queue only schedules) [repo]. Quake geometry therefore **must** run in a terminable worker thread (`src/jobs/workers/quakeMap.worker.ts` plus an offload function like the FBX one) with a wall-clock timeout and memory limits. The browser Worker gets a watchdog too. **As built (step 3):** the analyzer passes the runner's cancel signal on; Quake has its own pool of one worker (V8 old space capped at 1 GiB). Limits act in this order: the work budget (a stored partial result); a 45 s clock checked inside the run, counted from when the worker gets the task (a result cut only by the clock is an error row, tried again later); a 90 s hard kill. One hard kill proves nothing (a computer that slept also runs timers out): it is stored as an error naming the file checksum and analyzer version, and tried again later. Running out of memory (`ERR_WORKER_OUT_OF_MEMORY`) is treated the same way. Only a second stop of the same kind on the same bytes, in a later run, stores `tooComplex`. With `GG_WORKER_DIR` unset the same function runs in-thread with the same budget and clock and gives the same result (`ranIn: 'inline'`); set but broken is an error, with no fallback.
- **GPU:** keep context-loss handling and dispose geometry and textures on unmount.

**BSP model ranges:** require `0 ≤ first ≤ first + num ≤ faceCount` and emit each face at most once (visited bitmap), so overlapping models cannot multiply work. Range-check light data and require finite extents with `1 ≤ w, h ≤ 128`, written as positive tests so NaN fails.

**Gate (Bug Fixing):** byte-built and hand-written fixtures; at least 200 seeded fuzz cases per format (truncation, byte flips, huge counts, bad offsets, NaN and huge numbers, 10,000-face brush, unbounded brush, `_tb_group` cycle, deeply repeated braces, a JS source map named `x.map`, a Doom WAD, an Unreal pak). Each returns or throws `EngineParseError` within 2 s with bounded memory. Add: markup-like strings in classnames, keys, values and texture names (they must render as inert text); a BSP with no `wad` key; CRLF entity text; empty values; a WAD with bytes after its directory; non-miptex lumps; a 16-byte unterminated name; miptex offset −1; opening many files in a row must leave one render loop with listeners and GPU resources released. Add self-authored cases for: nearly coplanar faces that leave an empty polygon far from the origin (handle it before any vertex access); curved brushwork seams; a solid of about 80 faces, and copies rotated off-grid; world brushes inside an omitted layer and a group nested under it; a miptex whose first mip does not follow its header; a directory name that differs from the miptex header name (pick one deliberately). Keep float64 and no grid snapping; hairline seams between brushes that share no vertices may remain. Copy no maps posted by other people. One more fuzz case, many valid 256-face brushes, must end within the time limit as a flagged partial result. Spies prove no code or `.shader` file is opened through `openRead` or `readBytes` (hashing by the indexer is expected).

---

## 7. Licensing

*Engineering notes, not legal advice. Have a lawyer check before relying on any of it for a commercial release.*

### 7.1 Decision: MIT-only

An internal GPL build with TrenchBroom as its base was **rejected by the owner on 2026-11-24**. GameGrid, including this feature, is MIT-only. No part of this design depends on GPL code.

**[repo]** Note for the release gate: `check:licenses` inspects only npm packages in `.next/standalone`, so copied third-party code inside the app's own source folders is not checked. Review has to catch it.

### 7.2 Clean-room rule and other projects

- Build from public format documentation, our own geometry, and black-box tests on files the owner makes.
- **Never read or port code** from TrenchBroom, id Software's tools or engine source, or ericw-tools. Their end-user manuals were used for facts only. Developers should not rely on memory of that code either.
- Using TrenchBroom to make and save test files is ordinary use of an application; its code is not read.

**No-code alternative:** GameGrid's Open button allows `.map` (`electron/openable.ts`) [repo], so it opens the map in whatever application the system associates with the extension, with no licence effect. The extension is shared with source maps and linker maps.

**Viewers the owner linked** (studied 2026-11-24 at the owner's request). Research subagents read their source online to **describe** it in prose; nothing was cloned or run, no code or tables were copied, and the author of this document did not read their source. All behaviour below comes from reading, not running.

| Project | Licence | What it really does | Reuse |
|---|---|---|---|
| [corindonders/BSP-Viewer](https://github.com/corindonders/BSP-Viewer) | **MIT** (© 2026 corindonders) | `.bsp` only: BSP29 and BSP2. No `.map` or WAD | Permitted with the notice; **we recommend adapting none** |
| [QWT](https://q1tools.github.io/qwt/) | **none found**, nor upstream | BSP29, BSP2, 2PSB and a "23" variant, plus several asset types. **Advertises `.map` but has no code for it.** No WAD3 or BSP30; no entities or lightmaps | **No** |
| [sbuggay/bspview](https://github.com/sbuggay/bspview) | ISC in `package.json`, no licence file | BSP only (29/30 paths, version not validated); WAD3 only; no working lightmaps | **Not until it has a licence file** |

- **None of these three displays `.map` files.** They are not precedent or comparison tools for the first slice.
- **BSP-Viewer, by static reading:** it mirrors every level (a y/z swap), faces the spawn camera backwards, very likely never applies its lightmaps, and inserts file strings into the page as HTML (script injection from a crafted BSP). So its rendering rules are no evidence that ours are right. It embeds two palettes, probably game data: never copy them or vendor the script. A fact-check confirmed what it **assumes**: 32-bit surfedges, BSP2 edge 8 bytes and BSP2 face 28 bytes. That is not proof about real files. **Nothing in this design relies on it**; our BSP2 and surfedge entries stay [UNVERIFIED] until tested on real files. §9 Q11 recommends "no".
- **QWT and bspview** also embed or ship a palette, bspview includes maps that by name look retail, the QWT repository holds many maps and packs of unchecked rights, and some other tools there are GPL. **Use no data from any of them.**
- **Hosted pages** (QWT; [bspview demo](https://sbuggay.github.io/bspview/)): the research saw no upload code in the source it searched, but CDN scripts, injection bugs or unchecked bundles mean **don't load confidential files**.
- **Ideas taken, written fresh:** the producer views in §2.7, stable texture indices, and the extra fixtures in §6.

**[func-godot/func_godot_plugin](https://github.com/func-godot/func_godot_plugin)** (MIT, © 2023 func-godot) is the one linked project that reads `.map` files, and the owner's test project uses it. Two research subagents read it online; the author of this document did not read its source.

**Ruling [design]: a reference for behaviour and failure cases only. Port no code, tables or order of operations.**
- **Standard UVs, provenance unclear:** older routine lineage runs back through Qodot (the 2025 rewrite did not cut it), and a 2026 change describes its axis selection as "TrenchBroom-style" to match TrenchBroom, with no derivation shown. Do not use it as an oracle.
- Contributors **linked TrenchBroom source** in pull requests about brush-geometry constants. No copied code was found; nothing was compared against GPL source.
- Lineage touches `libmap`, which has **no licence** found; which code came from which is unresolved.
- One unmerged branch says it follows Valve SDK code: don't use it.
- It ships two 768-byte palettes with no stated origin. **Never copy them**, its tool images, or its test files. An MIT label does not clear bundled data.
- Unsuitable as a hardened reader in any case: trusted-input importer, no limits found.
- **Corroboration, not proof:** per-face Valve detection, not re-applying Valve rotation or linked-group transforms, a non-mirroring axis conversion, the WAD3 palette position, and quoted texture names. Where it merges layer brushes into the world, omitted layers appear to be built anyway, so it is not a guide there.

### 7.3 Dependencies
No new npm dependencies [design].

### 7.4 Never bundle or commit
- `pak0.pak`, `pak1.pak` or anything from a commercial game: maps, WADs, textures, sprites, models, sounds.
- **id palettes and colormaps**, `gfx.wad`, Half-Life WADs, or a palette or normal table typed in from an engine or from memory.
- TrenchBroom's game configs, FGD/DEF files, icons, textures or fonts (not in this repo).
- Binaries of TrenchBroom, ericw-tools or any engine or compiler.
- Palettes or tool images shipped by third-party projects, including FuncGodot's.
- Third-party community maps or texture packs without a checked licence.
- The owner's project files, unless the owner says so for specific files they made themselves.

**Test fixtures** are written by us: maps by hand, binaries byte by byte, textures and palettes generated.

### 7.5 Sources

Read 2026-11-24 by research subagents, through a summarising fetch tool; for the five format and camera areas a second subagent tried to refute the notes. The licence pages were read by one subagent with **no second-pass check**. Facts are restated in our own words.

Also used: [.ent override setup](https://quake.nexus/setup/) (the override behaviour is snippet-level), [Radiant XML .ent thread](https://quakeone.com/forum/quake-help/servers-and-coding/5474-setting-up-and-using-radiant), [QUAKED in QuakeC sources](http://lunaran.com/copper/modding/), [Level Design Book: TrenchBroom](https://book.leveldesignbook.com/appendix/tools/trenchbroom) (shipped games).

**`.map` and TrenchBroom:** [TrenchBroom manual](https://trenchbroom.github.io/manual/latest/) (end-user manual of a GPL project, facts only); [Quake Wiki: map format](https://quakewiki.org/wiki/Quake_Map_Format), [worldspawn](https://quakewiki.org/wiki/worldspawn), [info_player_start](https://quakewiki.org/wiki/info_player_start), [info_intermission](https://quakewiki.org/wiki/info_intermission), [Entity](https://quakewiki.org/wiki/Entity); [Quake map specs](https://www.gamers.org/dEngine/quake/QDP/qmapspec.html), [Quake spec 3.3 §2](https://www.gamers.org/dEngine/quake/spec/quake-spec33/qkspec_2.htm), [Quake Editing Primer](https://www.gamers.org/dEngine/quake/QDP/QPrimer.html), [Quake 2 map doc](https://www.gamers.org/dEngine/quake2/Q2DP/Q2DP_Map/Q2DP_Map-2.html), [spec copy on discmaster](https://discmaster.textfiles.com/file/28345/QUAKEEM.BIN/quake/docs/qmapspec/qmapspec.htm?html=true); [QuakeForge map format page](https://quake.sourceforge.io/doxygen/mapformat.html) (prose page on a GPL project's site); QuArK docs ([faces](https://quark.sourceforge.io/infobase/src.topics.face.html), [formats](https://quark.sourceforge.io/infobase/maped.formats.html), [curves](https://quark.sourceforge.io/infobase/maped.curves.html)); [Level Design Book](https://book.leveldesignbook.com/appendix/resources/formats/map); [ericw-tools qbsp manual](https://ericw-tools.readthedocs.io/en/latest/qbsp.html) and [light manual](https://ericw-tools.readthedocs.io/en/latest/light.html) (user manuals, facts only); [Ogier MapConv](https://www.ogier-editor.com/mapconv/); [MESS docs](https://pwitvoet.github.io/mess/file-conversion.html); [func_godot docs](https://func-godot.github.io/func_godot_docs/FuncGodot%20Manual/pages/ref_data.html); forum posts ([Dark Mod patchDef](https://forums.thedarkmod.com/index.php?/topic/15668-plugin-request-save-map-in-quake-3-format/), [Dark Mod brushDef3](https://forums.thedarkmod.com/index.php?/topic/14375-dr-and-its-shifting-planes/), [Splash Damage](https://forums.splashdamage.com/t/map-format-question-fields-added-to-brush-lines-post-q1/117559)); [TrenchBroom issue 1351](https://github.com/TrenchBroom/TrenchBroom/issues/1351) (issue text with a map snippet); [2020.2 release notes](https://newreleases.io/project/github/TrenchBroom/TrenchBroom/release/v2020.2); [Flathub listing](https://flathub.org/apps/com.kristianduske.TrenchBroom).

**FuncGodot documentation** (read as text, keyword-filtered): the [func_godot_docs](https://github.com/func-godot/func_godot_docs) pages on textures, data, parser, geometry generator, utilities, building maps, FAQ, TrenchBroom resources and key-value pairs. They describe a project whose code §7.2 excludes as a source; use them for how FuncGodot projects are laid out, not for map maths. Lineage was checked against the READMEs, licence files and discussion text of Qodot, qodot-plugin, libqodot and libmap.

**BSP, WAD, textures, containers:** Unofficial Quake Specs 3.4 ([§3](https://www.gamers.org/dEngine/quake/spec/quake-spec34/qkspec_3.htm), [§4](https://www.gamers.org/dEngine/quake/spec/quake-spec34/qkspec_4.htm), [§7](https://www.gamers.org/dEngine/quake/spec/quake-spec34/qkspec_7.htm)) and [3.2](https://www.gamers.org/dEngine/quake/spec/quake-spec32.html); Quake Wiki ([BSP](https://quakewiki.org/wiki/Quake%20BSP%20Format), [BSP2](https://quakewiki.org/wiki/BSP2), [.wad](https://quakewiki.org/wiki/.wad), [Texture Wad](https://quakewiki.org/wiki/Texture_Wad) (the .wad type list says it is adapted from a Quake source header), [Textures](https://quakewiki.org/wiki/Textures), [palette](https://quakewiki.org/wiki/Quake_palette), [palette.lmp](https://quakewiki.org/wiki/palette.lmp), [colormap.lmp](https://quakewiki.org/wiki/colormap.lmp), [.lmp](https://quakewiki.org/wiki/.lmp), [.pak](https://quakewiki.org/wiki/.pak), [LIT](https://quakewiki.org/wiki/DP_LITSUPPORT), [lightstyle](https://quakewiki.org/wiki/lightstyle), [BSPX lump names](https://quakewiki.org/wiki/FTEQW_File_Formats)); [BSPX layout post](https://www.quakeworld.nu/forum/topic/4721); [version post](https://quakeone.com/forum/quake-help/general-help/12694-bsp-version-control); [texture FAQ](https://www.celephais.net/stuff/texturefaq.htm); [flipcode Quake 2 BSP](https://www.flipcode.com/archives/Quake_2_BSP_File_Format.shtml); [Kingpin BSP notes](https://mail.kingpin.info/?p=bsp); [lightmap forum post](https://community.khronos.org/t/quake2-lightmap-size-coordinates/41381); [Quake 3 BSP](http://www.mralligator.com/q3/); GoldSrc [BSP](http://abit.g6.cz/game_coding/formats/gold_source/bsp.html) and [WAD3](http://abit.g6.cz/game_coding/formats/gold_source/wad3.html) pages; [Docs-Map2Prop WAD spec](https://erty-gamedev.github.io/Docs-Map2Prop/format_specs/wad.html); [the303 textures](https://the303.org/tutorials/gold_texture.htm) ([part 2](https://the303.org/tutorials/gold_texture_p2.htm)); [pakka format docs](https://ajbonner.github.io/pakka/formats/) (PAK, SiN, Daikatana); WAL docs ([R manual](https://ftp.fau.de/cran/web/packages/wal/refman/wal.html), [vgio](https://vgio.readthedocs.io/en/stable/reference/quake2/wal.html)); [Q2 palette tutorial](https://maps.rcmd.org/tutorials/q2_palette_textures/); [PCX](https://en.wikipedia.org/wiki/PCX); [Doom WAD spec](https://www.gamers.org/dhs/helpdocs/dmsp1666.html); [PKWARE APPNOTE](https://pkwaredownloads.blob.core.windows.net/pkware-general/Documentation/APPNOTE-6.3.9.TXT); [Unreal pak blog](https://en.imzlp.com/posts/12188/) (shows an Unreal engine struct; used only to reject such files).

**Models, sprites, definitions, config:** [Quake spec §5](https://www.gamers.org/dEngine/quake/spec/quake-spec34/qkspec_5.htm), [§6](https://www.gamers.org/dEngine/quake/spec/quake-spec34/qkspec_6.htm); [Kaitai MDL](https://formats.kaitai.io/quake_mdl/index.html) (CC0); [Level Design Book MDL](https://book.leveldesignbook.com/appendix/resources/formats/mdl) and [FGD](https://book.leveldesignbook.com/appendix/resources/formats/fgd); [quake.zone MDL](https://quake.zone/tutorials/?id=64); MIT-library **API documentation** for Half-Life files ([goldutil](https://pkg.go.dev/github.com/L-P/goldutil/goldsrc/sprite), goldsrc-rs [sprite header](https://docs.rs/goldsrc-rs/latest/goldsrc_rs/texture/struct.SpriteHeader.html) and [model header](https://docs.rs/goldsrc-rs/latest/goldsrc_rs/mdl/struct.MdlHeader.html), [source-mdl](https://docs.rs/source-mdl/latest/source_mdl/)), which shows type declarations, with unknown upstream provenance; [valvedev FGD guide](https://valvedev.info/guides/anatomy-of-an-fgd-and-how-to-write-your-own/) and [advanced](https://valvedev.info/guides/advanced-fgd-editing-made-easy/); [Worldcraft FGD article](https://dukeworld.com/planetquake/worldcraft/wcu041397.shtm); [QUAKED lesson](https://www.bspquakeeditor.com/bsptutor/bsplesson11.html); [ETF .def](https://en.wikibooks.org/wiki/ETF_Mapping/Entity_Definition_File); [Compilation profile gist](https://gist.github.com/neogeographica/c92539f2365fd3f59526248124b9aa69).

**Fly camera:** [Pointer Lock spec](https://w3c.github.io/pointerlock/); MDN ([requestPointerLock](https://developer.mozilla.org/en-US/docs/Web/API/Element/requestPointerLock), [KeyboardEvent.code](https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/code)); [unadjustedMovement](https://web.dev/articles/disable-mouse-acceleration); [Esc cooldown write-up](https://csarko.sh/research/pointer-lock-escape-cooldown); three.js docs and MIT source ([PointerLockControls](https://threejs.org/docs/pages/PointerLockControls.html), [FlyControls](https://threejs.org/docs/pages/FlyControls.html)); Electron docs ([security](https://www.electronjs.org/docs/latest/tutorial/security), [session](https://www.electronjs.org/docs/latest/api/session), [menu](https://www.electronjs.org/docs/latest/tutorial/application-menu)); [Ctrl+W report](https://github.com/ballest-editor/ballest-editor/issues/138); WCAG 2.2 ([spec](https://www.w3.org/TR/WCAG22/), [2.1.2](https://www.w3.org/WAI/WCAG22/Understanding/no-keyboard-trap.html), [2.1.4](https://www.w3.org/WAI/WCAG22/Understanding/character-key-shortcuts.html)); [Xbox accessibility 117](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/117); [Level Design Book Quake metrics](https://book.leveldesignbook.com/process/blockout/metrics/quake); [hull sizes](https://erysdren.me/docs/bsp-hulls/); [Quake fov](https://quakewiki.org/wiki/fov).

**Licence check** (made while the rejected GPL option was open): [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.txt), [GPL FAQ](https://www.gnu.org/licenses/gpl-faq.en.html), [licence list](https://www.gnu.org/licenses/license-list.html), [TrenchBroom website](https://trenchbroom.github.io/), the TrenchBroom repository landing page and [README](https://raw.githubusercontent.com/TrenchBroom/TrenchBroom/master/README.md) (no source files), [17 USC §101](https://www.law.cornell.edu/uscode/text/17/101), [§102](https://www.law.cornell.edu/uscode/text/17/102), [Directive 2009/24](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32009L0024), [SAS v WPL](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62010CJ0406).

**Provenance disclosure.** No GPL source file was opened. Some **search-result summaries** repeated material derived from engine or tool source; links to such files were not opened. Facts marked [UNVERIFIED], including a few resting on snippets (Quake 2 flag order, layer keys, WAD3 type 0x46), must be confirmed from the owner's own files, not from code. Several pages (Valve and TWHL wikis among others) refused access and were not worked around. Developers should also not rely on their memory of engine code.

---

## 8. Size estimate

Rough lines of TypeScript, judged against this repo (FBX scanner about 400 lines; its three test files about 980) [repo]. **Not measured**; one session-day means one focused agent session including its own tests and fixes.

| Part | Files (proposed) | Code lines | Session-days |
|---|---|---|---|
| `.map` parser + sniff + limits | `src/engine/quake/{detect,map,limits}.ts` | 450–600 | 1–1.5 |
| Analyzer (map) | `src/analysis/quake-map.ts` | 200–300 | 0.5–1 |
| Map to mesh: clipping, UVs, batching | `src/engine/quake/{geometry,uv}.ts` | 400–550 | 1.5–2 |
| Standard alignment (black-box, needs the owner) | `uv.ts` + fixtures | 80–150 | 0.5–1 |
| WAD, miptex, palette, texture resolution | `{wad,palette,textures}.ts`, `quake-wad.ts` | 450–600 | 1–1.5 |
| Preview plumbing + viewer: worker, materials, markers, panels | `src/preview/*`, `src/components/preview/*` | 600–900 | 2–3 |
| **Fly camera** + controls UI + preferences | `src/components/preview/*`, prefs | 450–650 | 1.5–2 |
| **Phase 1 code total** | | **2,600–3,750** | **8–12** |
| Phase 1 tests: fixtures, unit, fuzz, e2e | `tests/**` | 1,500–2,200 | 3–4 |
| BSP29 parser, analyzer, mesh | `bsp.ts`, `quake-bsp.ts` | 600–850 | 2–3 |
| BSP lightmaps + `.lit` | | 250–400 | 1–1.5 |
| BSP30, BSP2 preview (after black-box) | | 200–350 | 1–2 |
| PAK, MDL, SPR, LMP, FGD, DEF analyzers | | 500–800 | 1.5–2 |
| Phase 2–3 tests | | 1,000–1,600 | 2–3 |

**Revised first slice, based on the owner's test map (§11): Valve 220 `.map` preview with PNG textures and the fly camera.** The map is entirely Valve 220 and uses no WAD or palette, so **WAD, palettes and Standard alignment move out of the first slice**. FuncGodot texture and scene linking come in.

| Part | Code lines | Session-days |
|---|---|---|
| Parser, sniff, limits (Valve 220; Standard parsed and flagged) | 400–550 | 1–1.5 |
| Analyzer, with its geometry worker | 280–450 | 1–1.5 |
| Brush geometry, Valve UVs, batching | 350–500 | 1–1.5 |
| FuncGodot textures and map–scene links (includes Godot parser changes) | 200–350 | 1–1.5 |
| Preview plumbing, browser worker and spike, viewer, layer toggles | 650–950 | 2.5–3.5 |
| Crosshair picking and entity list | 150–250 | 0.5–1 |
| Fly camera, controls, preferences | 450–650 | 1.5–2 |
| Producer views (§2.7): top-down overview, facts card, texture sheet, view modes | 350–550 | 1.5–2 |
| Thumbnails (§2.10): software rasterizer, framing, budget, sealed-map fallback | 200–350 | 0.5–1 |
| **Code** | **about 3,050–4,600** | **10.5–15.5** |
| **Tests** (unit, fuzz, fixtures we write, e2e) | **about 1,600–2,400** | **3–4.5** |
| **Total** | | **about 13.5–20** |

Without the producer views (thumbnails kept): about 2,700–4,050 code lines and 11.5–17.5 session-days in total.

Not measured: these are judgements against this repo's sizes. The test map lowers risk in one place (geometry and Valve parsing) but is small and has one style, so it does not justify cutting the limits or fuzzing. Start with the browser-worker spike in the packaged app (§2.1).

**Later:** WAD2 and palettes (about 400–550 lines, 1–1.5 days), Standard alignment (80–150 lines, about 1 day plus the owner's black-box test), WAD3, other games, BSP.


Contract changes for other owners: `EngineFormat` (Engine); analyzer registration and the scope and licence records (lead); `listSiblings` and dependency re-analysis (File IO); `PreviewSource`, viewer and preferences (Rendering, UX/UI); close-shortcut handling (lead, Electron); fixtures, fuzz and e2e (Bug Fixing). `.map`, `.bsp`, `.wad` and friends currently classify as `other` [repo]. File IO should add `bsp`, `wad` and the like to `classify-table.ts`; the next scan reclassifies existing records [repo]. Do **not** map `.map` to a Quake asset type by name: the sniffed analyzer tags identify Quake maps.

Also needed: updates to the step-5, step-6 and step-7 contracts (`EngineFormat`, the exception to linear time for budgeted geometry, the new preview kinds, `getPreviewSource` needing a `FileAccess`); the geometry worker entry, offload function, `signal` forwarding through the runner and job queue, and behaviour when `GG_WORKER_DIR` is unset; new preference fields through `viewportSchema`, `defaultViewport`, the field-by-field `parseViewport` (unknown keys are dropped), `prefsSchema` and the settings UI; the Open allowlist for `.wad` and `.bsp` if Open should work for them; icon groups in `TypeIcon.tsx`; and a check that file lists show an analyzer thumbnail for these file types. Thumbnails need no poster-pipeline change (§2.10).

---

## 9. Open questions for the owner

1. **Producer access: answered.** Each person installs GameGrid and points it at the folders; GameGrid creates thumbnails (§0, §2.10). Still open: is there a **sealed** level we can use to test the thumbnail fallback?
2. **Which games?** Quake only, or also Half-Life, Quake 2, Quake 3 (limited by never reading shader scripts), Hexen 2? This sets the formats and phases.
3. **Which map format do you save:** Valve 220 or Standard? The test map is all Valve 220 (§11); do any other projects use Standard?
4. **Test project: answered** (§11). Is it typical? In particular, do any of your projects use WADs, point entities or player starts? None appear in it.
5. **Would you run a short black-box test** in your TrenchBroom (§2.4): save a few test maps, convert them to Valve 220, and also save one map with hidden and omit-from-export layers, groups, quotes and backslashes in a value, and a patch if you use Quake 3?
6. **Is `.bsp` preview needed in the first release**, or are `.map` files enough to start?
7. **Palette:** is "point GameGrid at your own `palette.lmp`, otherwise placeholder colours" acceptable?
8. **Autosaves and crash maps:** index them and hide them with a saved view's path filter (proposed, §1.11), or ignore them completely?
9. **`.def`:** is reading `/*QUAKED` blocks from `.def` files acceptable under the "never parse code" rule? (`.qc` and `.qh` are on the code-file list [repo].)
10. **Large maps:** roughly how big are your largest maps and WADs? The caps in §6 are guesses.
11. **Linked viewers as a source (§7.2): answered.** Q11 answered no. BSP-Viewer is MIT, but its code is unverified and buggy, with a very short history, so it's description only. bspview (ISC declared, no licence file) and QWT (no licence) are description only too.

---

## 10. Verify before building (black-box, with the owner's own files)

| Check | How |
|---|---|
| Standard axes, ties, rotation order and sign | §2.4 |
| No mirroring; texture orientation; spawn height and yaw | asymmetric room with a labelled texture |
| Escaping, quoted texture names, layer and group keys, autosave names | save from TrenchBroom and read the files |
| Quake 2 trailing-value order; Hexen 2 field | one face with known flags |
| BSP29 surfedge width | `max(firstSurfedge + numSurfedges)` should be about `length / 4`, not `/ 2`; consecutive edges must close each face |
| BSP winding, `t / height`, lightmap extents and order | compare with the source map; check offset spacing |
| BSP2, 2PSB, BSP30 record sizes | divisibility, index ranges, closed faces, vertices inside bounds |
| WAD3 font and spray types, name case, compression flags | list type and compression bytes in the user's WADs |
| Pointer lock first click and Enter, Esc, re-lock, Ctrl+W/Cmd+W, stuck keys after Alt+Tab, mouse spikes | packaged app, real keyboard and mouse |
| Browser Web Worker in the packaged build | small spike before committing to §2.1 |

**Review status:** three adversarial reviews ran (source fidelity, repository claims, security and maths) and their findings are applied. Nothing here has been tried in running code.

(The BSP visibility lump's bit numbering is also disputed in the 1996 spec. We don't read it; check it if culling is ever added.)

---

## 11. Grounding: the owner's test project (measured 2026-11-24)

The owner cleared one Godot + FuncGodot project for testing. It was **read only**, with no git commands; nothing from it is copied here. **It is an active project, updated from its development branch, so its counts change: none is recorded here, and no test may depend on one.** A check against it asserts structure: its maps parse, nothing in the folder changes, no code file is read, and the links between maps and scenes agree both ways. The first look was a throwaway script outside the repo that reads the map and runs §2.2; it is not GameGrid code. **Tests written later must use `tests/helpers/readOnlyGuard.ts`** and must not commit the project's files.

What it showed about how such a project is built (as first measured; any of it may change):

| Subject | What was seen |
|---|---|
| Map file | LF, ASCII, no BOM |
| Header and format | `// Game:` (a custom game config name), `// Format: Valve`; `mapversion` 220; every face in the Valve 220 form, with 3 numbers after the axes |
| Entities | worldspawn holds **no brushes**; the level is made of brush entities of a few classes and `func_group` |
| Point entities | none; no `info_player_*`; no `origin` keys |
| TrenchBroom structure | nested groups, and a hidden layer; several linked-group entries can share an id; no dangling parents |
| `_tb_` keys seen | `_tb_type` (`_tb_group`, `_tb_layer`), `_tb_id`, `_tb_name`, `_tb_group`, `_tb_layer_hidden`, `_tb_layer_sort_index`, `_tb_linked_group_id`, `_tb_transformation`. A `_tb_layer` **member** reference did not occur. Also `_phong` |
| Brushes | mostly six faces, a few with more or fewer |
| Numbers | non-integer point coordinates and exponent notation are common; some faces have a rotation or a scale other than 1, none negative |
| Strings | `wad` present but empty; no quotes or backslashes inside values |
| Textures | a few names, no folders; each resolves to a PNG with the exact case, but for `__TB_empty`; a tool texture with a PNG of its own covers a large share of the faces |
| Geometry (§2.2) | every brush valid and every face a polygon |
| FuncGodot | settings resource with texture and material folders; `.map.import` with the map's uid; a generated scene |
| Other files | the `autosave/` folder held no backups; the plugin's 768-byte palette; a JavaScript source map elsewhere in the repo, which the name rule in §1.0 skips |

**What it changes:** brush-entity tinting (§2.7), what counts as a point entity (§1.1), hidden layers, `__TB_empty`, exponent numbers, loose PNG textures as the first texture path, the clipping tolerance (§2.2), and the first slice (§8). **Re-run with the three-way clipping now in §2.2:** the same brushes were valid, with the same geometry counts, and the bounds came out exact (the earlier growth by the tolerance was gone). The work budget in §6 is far more than this map needs, so it says nothing about large maps. With no player start, the map would open in orbit with the ceiling cut.

**What it can't tell us:** Standard alignment, WAD or palette behaviour, escaping, patches, point-entity markers, or large-map performance.

---

## 12. Community sample check (2026-11-26)

At the owner's request, six releases from the [Quaddicted database](https://www.quaddicted.com/db/v2/) were downloaded (checksums matched the database's) **only to look at how real files are formatted**. They are other people's work (and one the owner worked on): kept in a temporary folder outside every repository, **never committed, copied into fixtures or shipped**, and nothing in them was run. No QuakeC or other code in them was extracted or read. Only counts and format facts are recorded here.

**`.map` (5 sources, three Valve 220 and two Standard):** the step 1 reader parsed all five with no failures or warnings: 3,962 entities, 9,252 brushes, 55,773 faces.
- All use CRLF and TrenchBroom's `// Game:`, `// Format:`, `// entity N`, `// brush N` comments.
- Exponent notation and non-integer coordinates are common.
- `wad` lists use forward slashes; most hold **absolute** paths, so the file-name-only rule matters.
- Faces of a Quake (Standard) map can carry extra numbers on **some** faces only (a few faces in one map had 1 to 3 more than usual): the trailing triple really is optional per face.
- `_tb_` keys seen, adding to §11: `_tb_layer` (as a member reference), `_tb_layer_omit_from_export`, `_tb_layer_sort_index`, `_tb_def`, `_tb_mod`, `_tb_soft_map_bounds`, `_tb_linked_group_id`, `_tb_transformation`.
- Names with `*`, `+`, `{` and `sky` prefixes occur, as do `skip`, `clip`, `trigger` and `__TB_empty`; some names have upper-case letters.

**WAD2 (5 texture WADs and one `gfx.wad`):** all 228 textures in the texture WADs (type 0x44) passed the miptex header checks, with header and directory names equal. In the `gfx.wad`, `CONCHARS` has **type 0x45** and size 16,384 (answers §1.2 for that file). No WAD3 sample.

**BSP, checked black-box (no code read):**

| Claim | Result |
|---|---|
| BSP29 surfedges are int32 (§1.3, was [UNVERIFIED]) | **confirmed on 5 files:** `max(first+num)` equals length/4 and all 62,235 faces close |
| BSP2 edge = 8 bytes (two u32), surfedge = int32 | **confirmed on 6 files** |
| BSP2 face = 28 bytes: i32 plane, side, firstSurfedge, numSurfedges, texinfo; u8 styles[4]; i32 lightOffset | **confirmed on 6 files:** all 180,592 faces have fields in range and form closed loops (styles and lightOffset positions are fixed by the size, not tested by value) |
| BSP2 marksurface 4, clipnode 12, node 44, leaf 44 | every lump length divides; field layout **not** tested (we do not read these) |
| `.lit` = 8 + 3 × lighting length | **confirmed** for every sample that has a `.lit` |

Not tested: winding side, `t / height`, lightmap extents and order, BSP30, 2PSB, Standard texture alignment.

**For tests:** point `GG_REAL_QUAKE` at a folder of such samples to re-run the reader over them. Never add them to the repository.

**Nine private reference maps** supplied by the owner (read in place; counts only, no names): all Valve 220, 0.4 to 24.6 MB, parsed with no failures or warnings. Together they hold about 46,000 brushes and 303,000 faces; the largest has 21,931 brushes, 131,556 faces, about 5,000 entities, 1,279 groups and 7 layers, one omitted from export. Up to 74 faces per brush; coordinates up to about 23,000. Most have a player start and many point entities.

### Step 2 geometry on real maps

`buildGeometry` on the owner's test project, the five community maps and the nine reference maps: **every brush built, none dropped, no partial result.** Largest case: 262,068 triangles, 20 MB of vertex buffers, 146 ms to build; most work used 4.7 million of the 40 million budget (Node on one machine; in-app timing is untested). A few faces per map produce no polygon (redundant planes). The two Standard community maps gave 10,309 faces with placeholder texture coordinates.

**Rules settled while building (§2.2):** after clipping, a polygon that faces the same way as another and lies within epsilon of its plane **and inside its outline** is dropped (a plane-only test would punch holes); brush boxes are rounded outward when stored as float32; collinearity is computed so very small edges cannot underflow; with a batch cap below the number of surface classes, one fallback batch per class remains (test override only). Surface classnames match ignoring case.

