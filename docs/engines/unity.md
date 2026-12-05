# Unity engine support: what it would look like and what it costs

> **Status (2026-12-05): proposal only (not built), except engine-file hiding.** Query-time hiding of Unity-generated `.meta`, `Library/`, `Temp/` and `obj/` inside folders containing `ProjectSettings/ProjectVersion.txt` shipped in 1.1.3 ([../architecture/engine-files.md](../architecture/engine-files.md)). Unity YAML scene/prefab/material parsing below is not built.

Status: proposal for the owner. Unity content parsing is **not** in v1/1.2 scope (context §2 lists Godot, GameMaker, Unreal). Nothing below is planned work.

Source basis: written from general knowledge of Unity's file formats. No web lookups or Unity installs were used, so anything not obvious from the repo docs is marked **(unverified)** and should be checked against a real project before building.

Hard rules that still apply: MIT core; never parse or preview code (C#, shaders); no Unity-licensed or proprietary code.

## 1. Project layout GameGrid would see

| Path | What it is | GameGrid treatment |
|---|---|---|
| `Assets/` | All user content. The only folder with tracked work. | Index. |
| `Packages/` | `manifest.json` and `packages-lock.json`, plus any embedded local packages. | Index `Packages/<embedded>/`; the manifest is plain JSON and safe to read. |
| `ProjectSettings/` | Editor settings. `ProjectVersion.txt` holds the editor version. | Use `ProjectVersion.txt` for project detection and an "engine version" field. Skip the rest. |
| `*.meta` | One sidecar per asset **and per folder**, next to the asset. | See below. |
| `Library/`, `Temp/`, `Obj/` | Import cache, scratch, build output. Large, regenerable. | **Ignore** (already in `file-io.md` ignore rules). Also ignore `Logs/`, `UserSettings/`, `Builds/` and `*.csproj`/`*.sln` (unverified list; the first three are standard Unity `.gitignore` entries). |

**Detection:** a folder is a Unity project when it contains both `Assets/` and `ProjectSettings/ProjectVersion.txt`. This also fixes the `.mat` ambiguity (section 4).

**`.meta` files and GUIDs.** Each `.meta` is a small YAML file: `fileFormatVersion`, a 32-hex-character `guid`, and importer settings (texture import options, model import options, and so on). The GUID is the asset's stable identity. Renaming or moving an asset together with its `.meta` keeps the GUID, which is what keeps references alive. Consequences for GameGrid:
- Do not list `.meta` files as assets. Attach each one to its sibling as metadata.
- A `.meta` with no sibling is an orphan. Surface it as a broken-link badge (cf. `shader-files.md` Q6), not as an asset.
- A moved asset whose `.meta` GUID is unchanged is the same asset. This is a better identity than path or checksum and lets version history survive renames.
- Folders also have `.meta` files with GUIDs.

## 2. Visual assets versus code

| Class | Extensions | Notes |
|---|---|---|
| Visual / data assets | `.prefab`, `.unity` (scene), `.mat`, `.asset` (ScriptableObject, terrain data, lighting data), `.anim`, `.controller` (Animator), `.overrideController`, `.playable`, `.physicMaterial`, `.flare`, `.cubemap`, `.renderTexture`, `.spriteatlas`, `.guiskin`, `.mask` | Mostly YAML text when serialization is Force Text. |
| Textures, audio, video | `.png`, `.jpg`, `.psd`, `.tga`, `.exr`, `.wav`, `.mp3`, `.ogg`, `.mp4` | Existing analysis pipelines cover these. Unity-specific part is only the `.meta`. |
| Models | `.fbx`, `.obj`, `.dae`, `.blend` | FBX/OBJ are Tier 1. `.blend` is Tier 3 (track only); Unity imports it through a local Blender, which GameGrid must not require. |
| **Code (never parsed)** | `.cs`, `.asmdef`, `.asmref`, `.dll` (plugins) | `.cs` is already in the `code` class in `file-io.md`. `.asmdef` is JSON, but it is build config for code; track by metadata only. Never decode `.dll`. |
| **Shader code (never parsed)** | `.shader`, `.cginc`, `.hlsl`, `.hlsli`, `.compute`, `.glslinc` (unverified), `.shadergraph`, `.shadersubgraph`, `.vfx` (VFX Graph) | `.shader`, `.hlsl`, `.cginc`, `.shadergraph`, `.shadersubgraph` are already in the `code` list. `.compute` and `.vfx` are not; add if Unity is adopted. |

Judgement call: `.shadergraph` and `.vfx` are visual node graphs, but they are shader/effect **source** (JSON text in current versions, unverified). Treat them as code: record path, size, mtime, checksum and refuse to return bytes. That stays consistent with `file-io.md` and avoids any "parse a shader" precedent.

## 3. Serialization: Force Text versus binary

Unity has an Asset Serialization Mode setting (Project Settings > Editor): Mixed, Force Binary, Force Text. Force Text has been the default for new projects for many Unity versions (exact version unverified). Projects under version control nearly always use Force Text, but a Mixed or Binary project is possible.

**Force Text.** Scenes, prefabs, materials, anims, controllers and `.asset` files are YAML with Unity quirks:
- Header `%YAML 1.1` and `%TAG !u! tag:unity3d.com,2011:`.
- Multi-document: each object starts with `--- !u!<classID> &<fileID>` (an optional ` stripped` suffix on prefab-instance stubs). Class IDs are small integers that identify the object type (for example 1 GameObject, 21 Material, 114 MonoBehaviour; table unverified, but it is public in Unity's docs).
- Cross-references look like `{fileID: 123456, guid: <32hex>, type: 3}`. `fileID` is 64-bit and can be negative. **It exceeds JavaScript's safe integer range**, so any reader must keep it as a string or BigInt.
- Stock YAML parsers (`yaml`, `js-yaml`, both MIT/ISC, unverified) need custom-tag handling and the `--- !u!` document header. A tolerant line scanner for `guid:` values is simpler and safer than a full parse for the read-only use below.

**Binary / Mixed.** `.unity`, `.prefab`, `.asset` become binary SerializedFiles. No MIT JS reader that I know of exists (unverified). The Python library UnityPy is MIT (unverified) but is Python and would have to live in an optional worker image. **Recommendation: treat binary-serialized assets as track-only** (path, size, checksum, type from extension) with a "binary serialization, not inspectable" badge. This mirrors the `.umap` decision in context §2.

**Compiled build output** (`.assets`, `.bundle`, `globalgamemanagers`, `.resS`) is not project source. Ignore it when found under `Builds/`; if a user points at one, track by metadata only.

### What a v1.x metadata reader could safely extract

All of it is read-only, from text that is data (not code):
1. `.meta`: `guid`, `fileFormatVersion`, importer type (the top-level `*Importer:` key, for example `TextureImporter`, `ModelImporter`, `NativeFormatImporter`), and a few non-sensitive importer values (texture type, sprite mode, mesh compression), the stable keys are unverified.
2. `ProjectSettings/ProjectVersion.txt`: editor version string.
3. `Packages/manifest.json`: package names and versions (dependency list, useful as a badge).
4. Text-serialized prefab/scene/material/anim/controller: the set of **referenced GUIDs** (every `guid:` in a `{fileID, guid, type}` object). Resolve each against the `.meta` GUID index to produce a reference graph ("this prefab uses these materials, textures and scripts"). Script references resolve to `.cs` files **by GUID only**; the `.cs` content is never opened.
5. Materials: the shader reference is a GUID, resolved to a path. Do not read the shader.
6. Type of each object from the class ID in the `--- !u!` headers (counts of GameObjects, whether a prefab contains an Animator, and so on).
7. Animation clips: duration and frame rate fields exist as plain YAML scalars (field names unverified).

Unsafe or out of bounds: reading `.cs`, `.shader`, `.hlsl`, `.shadergraph` bodies; evaluating anything; following Unity's built-in "extra resources" references beyond labelling them "built-in" (the special all-zero GUIDs with `f000…` or `e000…` suffixes are Unity-internal, unverified).

Size guard: large scenes can be tens of MB of YAML. Stream line by line, cap file size, and run it in the same limited worker pool the other analyzers use.

## 4. Should `.mat` and `.shadergraph` be tracked in v1? (answers `shader-files.md` Q2)

**Recommendation: yes for both, as metadata-only file records, with no Unity parsing in v1.**

- `shader-files.md` already tracks by extension and says Unity content is not parsed (line 34). The cost of tracking is near zero; the cost of ignoring them is that a Unity folder dropped into v1 would show textures and models but silently omit materials and shader graphs, which looks like a bug.
- `.shadergraph` (and `.shadersubgraph`) is already in the `code` extension list in `file-io.md`: record path, size, mtime, checksum; never opened. No change.
- `.mat` is **not code**; it is a data asset. Track it with `kind: material`, `engine: unity`. It is the one wrinkle: `.mat` is also the MATLAB data extension. Only classify `.mat` as a Unity material when the file sits under a detected Unity project root (section 1) or when its first bytes are the text `%YAML` (a cheap safe probe of the file header; it is not parsing). Otherwise leave it as `unknown`.
- Do not display material contents in v1. Material previews are out of v1 anyway (context §2: material graphs not previewed).

If the owner prefers the narrower reading ("Unity is not a v1 engine, so track nothing Unity-specific"), the fallback is: `.shadergraph` stays tracked (already in the code list, engine-agnostic), `.mat` becomes `unknown`. Cost of that choice is small and fully reversible.

## 5. Licensing

Never bundle, copy or vendor:
- **Unity Editor, runtime, engine DLLs (`UnityEngine.dll`, `UnityEditor.dll`), Mono/IL2CPP builds.** Proprietary EULA/ToS (unverified in detail).
- **`UnityCsReference`** (the public GitHub source of the C# side of the engine). It is "reference only": readable, but its licence prohibits copying or derivative use (unverified; check the repo's LICENSE before even reading it for design hints).
- **Unity packages under the Unity Companion License (UCL)** (URP, HDRP, Shader Graph, ProBuilder and others, unverified per package). Not MIT-compatible for redistribution. Do not copy their shaders or code into GameGrid. Note that GameGrid never needs them; it reads files.
- **Asset Store content and user project code**: belongs to its authors; never include sample assets in the repo or test fixtures except ones we generate ourselves.
- Unity trademarks and logos: use the word "Unity" descriptively only; no Unity logo in the UI without checking Unity's brand rules (unverified).

MIT-compatible references and options:
- The Unity manual's description of the text-serialization format and class ID reference (documentation, not code; read it, then write our own reader, which is clean-room for the same reasons as the Shotgun toolkit rule). Whether the docs licence allows copying tables verbatim is unverified, so write our own table.
- **UnityPy** (Python, MIT per my memory, unverified) for binary SerializedFiles, only as a possible optional worker image, never in the MIT core process. Verify the licence of every transitive dependency before adopting.
- Generic YAML parsers (`yaml` ISC, `js-yaml` MIT, both unverified) if a real parse is wanted. A hand-written scanner needs no dependency.
- Unity community `.gitignore` templates are CC0/MIT in most collections (unverified); our ignore list is short enough to write ourselves.

Because GameGrid only reads file bytes the user already owns and never links Unity code, the practical licence risk is low. The risk is in copying, so keep fixtures synthetic.

## 6. Rough size estimate if added after v1

Assumes the v1 indexer, analysis worker pool, tag derivation and the `code`/`never-parse` guard already exist. These are order-of-magnitude figures, not commitments (unverified against actual velocity).

| Piece | Estimate |
|---|---|
| Project detection, ignore rules, engine badge, `ProjectVersion.txt`, `manifest.json` | 0.5 to 1 day |
| `.meta` pairing: attach sidecars to assets, GUID index, orphan badge, rename tracking by GUID | 2 to 3 days |
| Text-YAML GUID extractor and reference graph ("uses / used by") | 3 to 5 days |
| Class-ID and importer-type derived tags (for example "has animator", "skinned mesh") | 1 to 2 days |
| Binary-serialization detection and "not inspectable" handling | 0.5 day |
| Fixtures (synthetic mini Unity project, fuzz and malformed-YAML tests, 64-bit fileID cases) and the no-code-parsing guard tests | 2 to 3 days |
| UI: engine filter, reference panel, badges | 2 to 3 days |
| **Total** | **about 11 to 18 working days, one developer** |

Preview of prefabs and scenes (composed rendering) is **not** included; it is a large separate effort (several weeks) and has the same "composition is out of scope" stance as Godot scenes and GameMaker rooms. Textures, FBX/OBJ and audio previews come free from the existing pipelines.

## 7. Open questions for the owner

1. **Add Unity to scope after v1?** Yes means a v1.x engine step along the lines of section 6; no means Unity folders are just a generic folder with the `.mat`/`.shadergraph` decision from section 4.
2. If yes: should the first release be **metadata and references only** (about 11 to 18 days) or include a prefab or scene preview (several more weeks)?
3. Is the `.mat` and `.shadergraph` answer in section 4 accepted for **v1** (track by metadata only, `.mat` only under a detected Unity root or a `%YAML` header)?
4. Should a `.meta` file be hidden from the asset list (my recommendation), or shown as its own asset kind?
5. Should binary-serialization projects (Mixed/Binary mode) be supported through an optional Python worker (UnityPy), or stay track-only forever?
6. Should `.asmdef`, `.compute` and `.vfx` join the `code` extension list now, even without Unity support, so they are never previewed by accident?
7. Do users expect Unity Package Manager dependencies (`Packages/manifest.json`) to appear as project metadata, or is that noise?
8. Do we want rename tracking by GUID as a general feature (also useful for Godot UIDs and Unreal asset paths), which would be a cross-engine design decision rather than a Unity one?
