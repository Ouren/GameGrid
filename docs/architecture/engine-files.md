# Engine files (hidden, not dropped)

Files a game engine writes by itself, such as Godot's `.import` and `.uid` or Unity's `.meta`, are left out of the Files list, its counts and search, the Overview numbers, Recent changes and audits. They stay in the index with their history, links, tags, tasks and versions. One switch brings them back. Checked against the code at commit 4c6cdd3 (2026-12-05).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/lib/engineFiles.ts` | The rules, in one table (`ENGINE_FILE_RULES`, each with a `why`), the marker finder `engineMarker()` and `createEngineClassifier()`. Pure: names and locations only, no file is opened or parsed | `src/model/engineFiles.ts`, `browserActions.tsx`, `src/audits/run.ts` |
| `src/model/engineFiles.ts` | `engineHiddenIds()`, `engineHiddenCounts()`, `loadEngineClassifier()`, `loadProtectedFileIds()`: the rules applied to the index, minus files with user work | the same, plus `src/runtime/history.ts` and the Overview page |
| `src/prefs/schema.ts` | `fileBrowser.showEngineFiles`, a boolean, default `false`, kept on the profile | `FileBrowser.tsx`, `SettingsForm.tsx`, `RecentChanges.tsx`, the Overview page |

## The rules

A rule applies only to files inside an engine's project folder, which is the folder of that engine's marker file in the index: `project.godot` for Godot, `ProjectSettings/ProjectVersion.txt` for Unity, any `*.yyp` file for GameMaker, and any `*.uproject` file for Unreal (its folder is the project folder). A `.meta`, `.uexp` or `Library/` folder anywhere else is an ordinary file. Matching ignores case and works at any depth, so a project nested in a folder, or two projects in one source, both work.

| Rule | Where | Why |
|---|---|---|
| `godot-import` | any `*.import` in a Godot project | Godot writes an import record beside every imported file |
| `godot-uid` | any `*.uid` in a Godot project | Godot writes a resource id sidecar |
| `godot-gdignore` | any `.gdignore` in a Godot project | Godot uses `.gdignore` markers to skip scanning a folder |
| `godot-dotfile` | any dotfile (`.editorconfig`, `.gitignore`, `.gitattributes`, `.PLACEHOLDER_REMOVE`, etc.) in a Godot project | dotfiles in Godot project trees are tooling/placeholder files, not game assets |
| `godot-guid-resource` | any `{GUID}.tres` in a Godot project | Godot middleware integrations (such as Wwise) generate `{GUID}.tres` proxy resources |
| `unity-meta` | `*.meta` under `Assets/` or `Packages/` of a Unity project | Unity writes guid and import settings beside every asset |
| `unity-library`, `unity-temp`, `unity-obj` | the first folder level of a Unity project: `Library/`, `Temp/`, `obj/` | import cache, scratch folder, C# build output |
| `gm-leftover` | in a GameMaker project (a folder with a `.yyp`): `*.resource_order`, `*.swp`, `*.old.yy`, `*.gms1.yy` | the IDE's order files, editor swap files and old copies of a resource |
| `gm-sprite-image` | in a GameMaker project: `sprites/<name>/<guid>.png` and `sprites/<name>/layers/<guid>/<guid>.png` | folded into the sprite, which shows its frames itself |
| `ue-ofpa` | in an Unreal project (a folder with a `.uproject`): `Content/__ExternalActors__/**`, `Content/__ExternalObjects__/**` (and under `Plugins/<P>/Content/...`) | Unreal Engine 5 World Partition One File Per Actor (OFPA) split packages |
| `ue-cooked-companion` | any `*.uexp`, `*.ubulk`, `*.uptnl`, `*.upayload` in an Unreal project | cooked split-storage export and bulk payload companions beside `.uasset`/`.umap` headers |

Not listed on purpose:

- Godot's `.godot/` and Unreal's `Intermediate/`, `Saved/`, `DerivedDataCache/`, `Binaries/` are already kept out of the index by `DEFAULT_IGNORE` (`src/storage/ignore.ts`), so they never need hiding.
- GameMaker writes no generated folder inside its project folder (the IDE builds in its own cache). Its rules (project folder = the folder holding a `.yyp`) are leftovers: `.resource_order` files (including the BACKUP/LOCAL/REMOTE/BASE merge copies), `.swp` editor files, and `.old.yy` / `.gms1.yy` copies (`gm-leftover`). And folding: a sprite's frame images (`sprites/<name>/<guid>.png`) and layer images (`sprites/<name>/layers/<guid>/<guid>.png`) are hidden so the sprite is one item (`gm-sprite-image`). The sprite's `.yy`, every other resource and every other PNG stay visible **(measured on one project made with 2026.0; older versions unverified)**.
- Content files (`.tscn`, `.tres`, `.asset`, `.prefab`, `.unity`, `.mat`, `.uasset`, `.umap`, `.uproject`, `.uplugin`) are never matched (except `.uasset` files inside UE5 `__ExternalActors__/` or `__ExternalObjects__/`, and `{GUID}.tres` middleware proxy resources inside Godot projects).

## What stays visible

A matching file is **not** hidden when something of the user's is attached to it: a task, an asset or a version holds it, a version uses it as a thumbnail, or a manual tag was added to it (`loadProtectedFileIds()`). Derived tags do not count.

## How data flows

1. **Files list.** `browserActions.tsx` `loadRows()` builds the classifier from the rows it already holds (markers are among them, so no extra query) and keeps a set of hidden ids beside the cached rows. `browserQuery()` runs search, folder and stacked filters over all rows, then removes hidden ones and returns `engineHidden`, the number it left out. `browserTree()` leaves them out of the folder counts. `showEngine: true` skips the removal.
2. **Overview.** For each source it subtracts `engineHiddenCounts()` from the class counts and shows how many it left out. It reads the profile's switch on the server.
3. **Recent changes.** `GET /runtime/history?engine=hide` leaves out events of engine files, except sprite images (`gm-sprite-image`): the Files list folds them into the sprite, but a change to one still is a change (`withoutFolding`). The page sends it unless the switch is on. Without the parameter every event is returned, so other clients see no change. A page that would come back short is filled from older events, up to 20 pages.
4. **Audits.** `loadFiles()` in `src/audits/run.ts` drops engine files before any audit sees the list. Audits run for the project, not for a profile, so the profile's switch does not apply to them **(decision to confirm)**.

## Invariants and limits

- Nothing here writes: no record, tag or link is changed, and the indexer is untouched.
- Hidden is not skipped: Godot's `.import` and `.uid` files are still analyzed (analyzer `godot-sidecar`, [analysis](analysis.md)). The uid they hold is the key that finds a moved file again ([references](references.md)); a `.uid` beside a script names a script that is itself never read (while `.gdshader`/`.gdshaderinc` shader assets are read by `godot-shader`).
- The result is computed at query time, so adding a `project.godot` hides its `.import` files at once and removing it shows them again. There is no stored class and no migration.
- The Files list reads the rows once per two seconds; a task attached to an engine file shows within that time.
- Pickers that attach files (version files, asset files) still list everything, so an engine file can be attached.

## How it is tested

- `tests/int/engine-files.int.spec.ts`: the rules, the exceptions, the list, search, tree, history paging and the guarantee that the records stay.
- E2E (written, run by the lead's batch gate): `tests/e2e/engine-files.e2e.spec.ts`.

## Known gaps

- Per project is not supported; the switch is per profile.
- Saved views do not store the switch.
