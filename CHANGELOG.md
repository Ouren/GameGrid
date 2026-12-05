# Changelog

All notable changes to GameGrid. Dates are release dates.

## Unreleased

### Sources, assets & version review
- **Unassign or remove tracked folders on Sources:** Unassign a folder source from its project (`Unassigned`) or stop watching and remove its indexed entries from GameGrid with an inline impact preview (`RemoveSourceButton`), keeping assets, versions and tasks intact and never touching files on disk.
- **Embedded version preview & 1-click `v(n-1)` compare:** Version pages (`/versions/[id]`) embed an interactive file preview (with a file switcher for multi-file versions) and a 1-click toggle to compare against the previous version `v(n-1)` inline during review.
- **`+ New version` on asset pages:** Create the next version directly from `/assets/[id]` by picking from the previous version's files, the asset's files, or an inline file search.

### Engine viewers & sprite sets
- **Godot 3D `.tscn` scenes, materials, shaders & `SpriteFrames`:** Compose and preview 3D `.tscn` scenes in Three.js (`SceneViewer`: nested `.tscn` sub-scene instances, external `.glb`/`.gltf`/`.fbx`/`.obj`/`.stl`/`.ply`/`.dae` models, primitive meshes, inline and external PBR materials, and a **Studio lights** / **Scene lights** toggle); preview `StandardMaterial3D`/`ORMMaterial3D` `.tres` materials on a lit 3D preview mesh; live-preview standalone `.gdshader` / `ShaderMaterial` shaders (with `#include` links and uniform controls); and play Godot `SpriteFrames` animations using their real frame order, fps, loop mode, and `AtlasTexture` regions.
- **GameMaker rooms, viewers & sprite sets:** Interactive 2D viewers for GameMaker `$GMR*` rooms, tilesets, fonts, paths and animation curves, with thumbnails; upgraded `SpritePlayer` with animation selector, live loop toggle, clickable frame strip, and missing-frame layer compositing; plus view-level **Group sprite sets** in Files that folds numbered image sequences (`hero_run_01..08.png`) and named strips/sheets into one expandable row with a flipbook modal (never modifying files on disk).
- **Unreal Engine 5.0–5.7:** Read UE 5.5–5.7 `.uasset`/`.umap` headers, extract embedded WebP thumbnails for Files, File Detail Preview and Compare, resolve `/Game/...` and plugin dependency links (`Uses`/`Used by`), list `.umap` `PersistentLevel` actors by class count, read `.uproject`/`.uplugin` metadata, hide UE5 OFPA and cooked companion files by default, and show a structured `UnrealFactsCard`.

### Quality, audits & startup
- **Windows startup splash:** GameGrid shows a themed loading window immediately at launch while the local server starts.
- **Unreadable folders on Sources:** Folders that cannot be read during a scan are reported clearly on **Sources** (`N folders couldn't be read`) while keeping existing indexed records intact.
- **New project audits:** Registered **Missing references** (A4), **Possibly unused** (A5, automatically skipping Godot, Unity, GameMaker and Unreal folders because scripts are never read), and **Stale or unpublished exports** (A9).
- **Release tagging helper:** Added `npm run release:tag -- vX.Y.Z` (`scripts/release-tag.mjs`) to verify clean `main` + release notes, push `main` alone, then push only the single tag ref.

### More file types
- **Older images:** TGA, BMP, DDS, PCX and TIFF files get size, alpha and power-of-two facts, a thumbnail and a preview. DDS files also show their compression (BC1-BC5 / DXT1-DXT5, uncompressed), mip count and cube maps, with `mipmaps` and `cubemap` tags; BC6H and BC7 textures are described but not previewed yet.
- **COLLADA (`.dae`)** models: triangle and vertex counts, bounds, materials, images (found beside the model even when the file names the artist's own `C:/...` path), skins, joints, morph targets, animation clips, unit and up axis, with the usual tags. The 3D viewer shows them with their textures and plays their animations, and they get 3D poster thumbnails.
- FBX and OBJ models now show their **TGA, DDS and PCX textures** in the 3D viewer instead of leaving them blank, and Godot materials preview TGA, DDS, BMP and TIFF textures.

### Deeper GitHub integration
- **Two-way issue comments:** Comments on linked GitHub issues sync into the task's note thread via the safe Markdown worker (mapping matched logins to profiles, keeping others' comments and unmappable HTML/table/image or >64 KB comments read-only locally, and offering mention-safe **Quote** replies). Local notes stay private until you opt a note in with **Comment on GitHub**; opted-in creates, edits and deletes go out with the task's **Send to GitHub** confirmation (up to 10 comments per Send), with side-by-side edit conflict resolution, a choice between **Delete here only** and **Delete here and on GitHub at next Send**, and `goneOnRemote` preservation when a comment is deleted on GitHub.
- **Read-only issue history:** Linked tasks show an **Issue history from GitHub (read-only)** timeline (up to the newest 200 issue events, deduplicating events GameGrid itself sent and clearing on unlink) without ever posting GameGrid's local change log to GitHub.
- **Pull request status on tasks:** Linked pull requests in `TrackerCard` show their state (**Open**, **Draft**, **Merged**, **Closed**), review state (**Approved**, **Changes requested**, **Review pending**), and CI checks (**Checks passing**, **Checks failing**, **Checks running**), cached conditionally by PR update time. Deleted or unreadable PRs show **Not available**, and exhausted rate budgets show a calm **Waiting for GitHub until &lt;time&gt;** note.
- **Repository label suggestions:** The Labels section on a task page and in **New task** suggests the connected repository's labels with their colours, and reloads automatically if a label was deleted on GitHub (`label-gone`).
- **Offline resend queue:** Changes you try to **Send** while offline are remembered across restarts (`Not sent · will ask to send when online`) and offered again through GameGrid's confirmation window once you are back online (skipped safely as **Needs a choice** if the issue changed remotely meanwhile).

### Online-first tasks and tidier Files & Tasks
- **Online by default when creating tasks:** When a project has a connected two-way tracker with a default repository (configurable in **Settings, Connections, GitHub**, or a single granted repository), **Create on &lt;tracker&gt;** is ticked by default on **New task**. Offline or signed-out sends keep the local task quietly and mark it **Will create on &lt;tracker&gt;**.
- **One Tracker badge everywhere:** Tasks show their tracker state in words and glyphs (`Local`, `#12`, `Not sent`, `Needs a choice`, `Gone on &lt;tracker&gt;`, `Will create on &lt;tracker&gt;`) in the Tasks table's **Tracker** column (plus **Not sent** and **Needs a choice** quick filters), on the task board, in `TaskList`, and in the task picker.
- **One tracker card on each task &amp; one place to edit:** The task status header and link/create panel are combined into a single `TrackerCard` under the task title with a fixed-height loading skeleton, side-by-side **Create** and **Link existing**, and one **Refresh** control. Clicking **Edit** on a task row now opens `/tasks/[id]`, while inline status and assignee selectors handle quick edits in the main list.
- **Link files and tasks from either side:** Select files in **Files** and click **Link to task…**, or use **Link to a task** inside a file page's **Tasks** panel. Pickers on both `/tasks/[id]` and `/files` distinguish loading, errors (with **Try again**), and empty results honestly.
- **Tidier Files &amp; Tasks:** Moved **Search** into the Tasks filter bar (`?q=`), added **Modified** and header-based sorting to **Files**, surfaced folder tree errors with retry, folded raw analyzer JSON behind **Technical details** on file pages, and kept plain wording on code files.

## 1.1.4 (2026-12-04)

- The **Assignees** column shows people when a tracker is connected: a linked task's GitHub assignees, by the name of the profile Settings matched or by login, and you, as your signed-in GitHub account instead of "Default". Each has a small avatar, fetched from GitHub's avatar host by the app without your token and kept in GameGrid's own data; offline or signed out, initials show.
- A **Search** box beside the new-task title on Tasks and My tasks filters the list by title and description. It sets the list's "text contains" filter, so it shows in the filter bar and saved views keep it.
- Fix: a task whose status already matches GitHub (such as Backlog) no longer waits as a change to send, and a Send with nothing left to send says so instead of "the value isn't allowed". A refused or empty send now notes why in the debug log (status code only).

## 1.1.3 (2026-12-04)

The first published build of 1.1. The `v1.1.0`, `v1.1.1` and `v1.1.2` tags were made, but their release builds stopped on failing or overloaded tests, so none has an installer. 1.1.3 has the features listed below, plus one fix found by those tests: turning **Ask who is using GameGrid at launch** back on in Settings no longer opens the profile picker over the page on a slow machine; it asks from the next launch.

### Godot links
- A Godot scene's page has a readable card: root node type (or inherited scene), node count, resource type, uid, and the most common node types. A `.import` file's facts show on the file it imports.
- File pages list what a file **uses** and what it is **used by** (instanced by, inherited by, used as a script by) when anything is indexed; Godot files always show Used by. The Uses list notes a link found by its Godot id after the file moved. Links survive moves and renames. Scripts are never read, so a file with nothing listed is never called unused.

### GameMaker
- A GameMaker object's or room's page lists its sprite, parent, collision mask, placed objects, backgrounds and tilesets once, in the Uses panel, with moved, renamed and missing links marked. The card above keeps the facts (size, events, "12 instances of 3 objects").

### Engine files out of the way
- Files an engine writes by itself, such as Godot's `.import` and `.uid` and Unity's `.meta`, `Library`, `Temp` and `obj`, are hidden by default from Files, its counts and search, the Overview numbers, Recent changes and audits. Files says how many it hid (“1,443 engine files hidden · Show”).
- **Show engine files**, in the Files toolbar and in Settings, brings them back. It is saved on your profile. Saved views don't store it, and audits always leave engine files out.
- They stay indexed and tracked: links, tags, tasks and versions on them still work. A file you attached a task, asset, version or tag to is never hidden. Content such as scenes, resources and prefabs is never touched, and only files inside a Godot or Unity project folder count.

### One task, one issue
- A task linked to a GitHub issue has one set of fields: title, description, status, assignees, labels, milestone, priority, start date, due date, effort and asset. Edit them on the task, as with any task. There is no separate GitHub copy to keep in step.
- Edits are saved at once, online or offline, and kept until you press **Send to GitHub**, the button that floats on the task. It sends every change in one confirmation in GameGrid's own window, and only when you press it, never by itself on reconnect.
- A task not linked yet has **Create on GitHub…**, which creates the issue with the task's fields.
- Changes made on GitHub come in by themselves, where you haven't changed the same field. If both sides changed a field, GameGrid shows both and you choose **Keep mine** or **Use GitHub’s**; the other changes can still be sent. Before you send, **Undo** puts GitHub's value back.
- A connected project's GitHub milestones come in by themselves: title, description, due date, open or closed, and issue counts. Changes you make to them stay in GameGrid in 1.1; where both sides changed a value, you choose.
- Two new task statuses, **Backlog** and **In review**. The step of open work goes into GitHub's built-in issue status (Backlog, Todo, In progress, In review); **Blocked** is In progress with the label “blocked”.
- Priority, start date, due date, effort and the linked asset's name go into GitHub Issue Fields, found by name (Priority, Start date, Due date, Effort, Asset). A field GitHub doesn't have stays in GameGrid, and says so. If GameGrid can't read your fields, Settings says why. Their values are sent with the task's own Send, like any other field.
- A new status, **Cancelled**: it closes the issue as not planned. **Done** closes it as completed.
- Turn edits on per project with **Allow edits to GitHub** in Settings. Your GitHub App needs **Issues: Read and write**, and **Issue fields: Read and write** for Issue Fields.
- If GitHub's answer is lost, GameGrid reads the issue again and shows what landed. It never sends again by itself.
- A version's tasks carry it to GitHub: each linked issue gets the version's name in a **Version** issue field and its review in **Art Review** (Pending, Needs changes, Approved), sent with each task's own Send. Changing a review marks its linked tasks as having changes to send; GitHub's Art Review is shown, never applied to the review. The version page lists its linked tasks with their issues and what's left to send, asks "Approve this version?" when they're all done, and a review's new task offers **Create on GitHub…**. Settings names any of these issue fields GitHub doesn't have.
- A repository you connect or add to a project is read at once. **Import N issues as tasks** then appears whenever issues read from GitHub aren't tasks yet; nothing is imported until you click it. Each repository shows when it last synced, or why it couldn't, and **Not read yet** with **Sync now** before its first read.
- All the GitHub settings are in one place: **Settings, Connections, GitHub**. The account, and under it the project's issues (repositories, **Allow edits to GitHub**, import), no longer sit in Settings, Tasks. Labels and milestones stay under Tasks.

### Audio
- WAV, Ogg Vorbis and Opus, MP3, FLAC and M4A (AAC) files play in the file page, in the app's own player. AIFF and AIFC, and ADPCM and ALAC audio, show their details with a note that the app can't play them.
- Each file lists its length, format, sample rate, channels, bit depth or bitrate, cue points, and the loop points it states (WAV `smpl`, `LOOPSTART`/`LOOPEND` comments, AIFF sustain loops). An MP3 also shows the silence its encoder added, which is why MP3 loops can click.
- The player never starts by itself. It has play and pause, a position slider, a time readout, Loop, **Loop region** for a file's own loop, Sound and Volume. Volume starts at 25% and is remembered on your profile. Every control works from the keyboard, with names a screen reader can say.
- Uncompressed files (WAV, AIFF) get a waveform, in the player and as their thumbnail.
- New tags: *audio*, *mono*, *stereo*, *multichannel*, *lossless*, *lossy*, *looping*, *has-cues*, *short* (under 2 seconds) and *long* (a minute or more). They work in filters, saved views and highlights.
- Compare two audio files to see which details differ. With **Synced views** they play together, and **Listen to A / B** chooses which one you hear.
- The large-files audit has an audio limit, 100 MB by default.
- `.opus`, `.wave`, `.aifc` and `.m4a` files are now indexed as audio and can be opened with your default app.
- GameGrid reads the files' headers with its own code and never decodes compressed audio itself; playing is left to the app's built-in player. Each file's check reads at most 40 MB, however large the file.

### Linked folders on Sources
- A folder whose Git repository you linked to GitHub now shows **linked** beside its status on Sources, with the repository's name on hover and for screen readers, and a link to its entry in Git repositories below. With several linked repositories it reads **linked (2)**. A folder with nothing linked shows nothing, and a suggestion taken from the Git remote doesn't count until you confirm it. The badge follows linking and unlinking at once.

### Deleting assets and versions

- You can delete an asset or a version from its page. GameGrid first counts what goes with it (versions, review changes, publish records, notes, tags) and what stays (tasks, unlinked; every file). It removes only GameGrid's own record: no file on your computer is deleted or changed.
- If something changes between the question and the answer, the delete refuses and asks you to check again.
- A version number is never used twice, so deleting the newest version does not free its name.
- Each file on an asset page has a Remove button that takes it out of the asset and leaves the file in your library.

### A refreshed look
- New colours, surfaces and type in light and dark, plain icons, and a sidebar grouped by area.
- Bigger thumbnails, with a preview column on Assets and Versions and grid cards on their own surface. Transparent images sit on a checkerboard that suits dark mode.
- Clearer empty states and table headers, plain tag chips, shortened source paths, and due dates that stand out.
- Overview shows task counts as number tiles. Settings keeps its section list in view as you scroll, and no longer shows an internal profile number.
- A page that doesn't exist now shows GameGrid's own Not found page.
- Drag the edge of any table heading, or of the Files list header, to resize a column (arrow keys work too; double-click resets). Widths are kept with your profile.
- The Files list shows a distinct icon for each kind of file: images, 3D models, audio, video, fonts, scenes, materials, animations, archives, documents, data, engine project files and code.
- Headings about GitHub show the GitHub mark beside their name.
- GitHub's confirmation window no longer leaves **Send** turned off after the window loses and regains focus.

## 1.0.0 (2026-11-30)

The first release. GameGrid is a local production tracker for game projects: it indexes the folders you already have, understands game file formats, and tracks versions, reviews and tasks, all on your own machine. It reads your project folders and never writes into them.

Windows only. It's tested on Windows 11; Windows 10 hasn't been tested. The installer is not code-signed yet, so Windows SmartScreen will warn the first time you run it: choose **More info → Run anyway**.

### Your folders
- Add local folders, git checkouts or shared drives. GameGrid indexes them and keeps watching for changes.
- Stays fast with 50,000+ files: a folder tree, grid and table views, search, stacked filters, group by, saved views and highlights.
- Renamed and moved files keep their history, tags and notes. A drive that goes offline keeps its records until it comes back.
- Every file has a change history, and *Recent changes* lists what changed across your folders.

### Game formats
- 3D: glTF/GLB, FBX, OBJ, STL and PLY, with triangle counts, bounds, materials, textures, skeletons, blend shapes, animations, and FBX unit scale and up axis.
- Images and textures, sprites and flipbooks, and video (MP4, M4V, WebM, MOV).
- Godot `.tscn`/`.tres`, GameMaker `.yy`/`.yyp` and Unreal `.uasset`/`.umap` structure.
- **Quake and TrenchBroom maps:**
  - previews of Valve 220 `.map` files, with WAD textures and angled thumbnails;
  - a fly camera, crosshair picking and an entity list;
  - a top-down overview, level facts and a texture sheet;
  - a viewer for `.wad` texture files, and a palette you can choose per project;
  - links between maps and the Godot scenes FuncGodot builds from them.
  - Maps saved in the older Standard format show "approximate texture alignment".
- Code and shader files are fingerprinted, never read or previewed.

### Seeing assets
- A 3D viewer with orbit, pan, zoom, wireframe, auto-framing and five lighting presets. It draws only when something changes.
- Video review with frame stepping, and side-by-side compare of two files or two versions, with synced views.
- Rendered thumbnails in the file browser.

### Versions, reviews and tasks
- Assets and versions, published outputs with "changed since publish", and stale exports flagged against their source files.
- Review status (pending, needs changes, approved) with full history, and Markdown review summaries.
- Threaded notes, custom fields, and tags you set by hand that re-analysis never overwrites.
- Tasks with assignees, priority, due dates, labels, milestones, linked files, comments and a change log; a list and a keyboard-friendly board; *My tasks*; and saved task views. Marking a version *needs changes* offers to create a task.

### Keeping the project tidy
- Naming rules as patterns, with a live preview and suggested fixes. Failures are warnings by default. Rules can live in your repo as `.gamegrid/naming.json`.
- Audits for naming, portability, duplicates and oversized files, with waivers and Markdown or CSV export. Project health shows on the home page.

### Git and GitHub
- Branches, tags and commits for each repo found in your folders, including a folder whose top level is a repo, and which commits touched which assets. `GG-123`-style references link commits to tasks.
- **GitHub, read-only:**
  - sign in with your own GitHub App (device flow); your token stays in the desktop app and is encrypted by Windows;
  - *Check now* checks linked repositories for new commits and reports what it found; *Sync now* refreshes linked issues;
  - link tasks to GitHub issues, with issue text shown safely.
- GameGrid never writes to GitHub in this release.

### Built to be trusted
- The app's server listens only on your machine, and refuses changes requested by web pages or by other hosts.
- Game file formats are read by GameGrid's own code, with hard limits and time limits; images, photo metadata, git history and Markdown use well-known open-source libraries. Readers are tested against deliberately broken files.
- Saving is protected against silent data loss:
  - a failed database commit is reported, never treated as saved;
  - a busy database no longer loses later saves;
  - two settings saved at once both survive;
  - quitting finishes pending saves first.
- Database writes run on a background thread, so even the first naming pass over 50,000 files keeps the app responsive.
- GameGrid's own code is MIT licensed. Some bundled libraries use other open-source licences (including LGPL and MPL parts of the image library). Their notices ship with the app and are shown in **Settings → Credits**, and the matching source code is attached to each major release on GitHub.
- In the installed app, Ctrl+W, reload and the developer tools are switched off.

### Known limits
- Windows only; macOS and Linux are planned.
- For a git repo with more than 2,000 branches or 2,000 tags, GameGrid reads the first 2,000 of each and marks the repo "Too many refs".
- Two-way GitHub sync (editing issues, comments, assignees and organisation-owned Projects) is planned for 1.1.
- The fly camera's keyboard and mouse behaviour has automated tests but hasn't yet been checked by hand on every keyboard layout.
