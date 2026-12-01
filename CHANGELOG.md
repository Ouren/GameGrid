# Changelog

All notable changes to GameGrid. Dates are release dates.

## 1.1 (unreleased)

### Edit GitHub issues from GameGrid
- Change a linked issue's title, description, open or closed state (done or won't do), labels and assignees from its task.
- Create a GitHub issue from a task: its title, description and matched assignees are sent, and the task is linked to the new issue.
- Every change is shown in full in GameGrid's own window first, and nothing is sent until you press **Send** there. **Cancel** is the default, and the window closes by itself after 10 minutes.
- Turn this on per project with **Allow edits to GitHub** in Settings. GameGrid asks once for the project's repositories, and marks public ones. Turning it off takes that permission back. Your GitHub App needs **Issues: Read and write**.
- If someone changed the issue on GitHub since you started editing, GameGrid shows both versions and lets you choose: send yours, or keep GitHub's. It never overwrites a change without asking.
- Changes are sent online only, one at a time. When you're offline nothing is queued: the change stays in the form for you to send later. If the answer from GitHub is lost, GameGrid shows what GitHub has now and never sends it again by itself.
- The task's change log keeps the value each change replaced, so you can see what was there before.
- A description is editable only when GameGrid can write it back without losing formatting. A very long one is edited on GitHub instead.
- A people picker shows who can be assigned in the repository, with your matched profiles first.

### A refreshed look
- New colours, surfaces and type in light and dark, plain icons, and a sidebar grouped by area.
- Bigger thumbnails, with a preview column on Assets and Versions and grid cards on their own surface. Transparent images sit on a checkerboard that suits dark mode.
- Clearer empty states and table headers, plain tag chips, shortened source paths, and due dates that stand out.
- Overview shows task counts as number tiles. Settings keeps its section list in view as you scroll, and no longer shows an internal profile number.
- A page that doesn't exist now shows GameGrid's own Not found page.

## 1.0.0 (unreleased)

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
