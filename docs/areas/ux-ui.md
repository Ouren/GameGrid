# Area: UX/UI

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/frontend.md](../architecture/frontend.md). Where they differ, the code and the architecture page win.

Owner area: UX/UI. Source of truth: `gamegrid-context-package.md` (2026-11-23) and `.claude/plans/v1-loop-runbook.md`. This is a design doc: no code, nothing installed. Anything marked **proposed** is this area's recommendation, not an owner decision.

## 1. Principles

- **Local-first desktop app, not a website.** One user, one machine, no login screen. The window opens straight on the last-used project.
- **Files are the truth.** The UI shows what the scanner found on disk. It never pretends a file exists, and it says plainly when a file has gone missing or a folder is offline.
- **Derived and manual data look different.** Users can always see whether a value came from analysis or from them, and an override is never lost to re-analysis.
- **Fast with big projects.** Grids and tables are virtualized. Target: 50,000 assets in a project without the grid stalling.
- **Keyboard-first and accessible.** WCAG 2.2 AA is the bar (section 8).
- **Code files are not content.** Scripts and shaders (GDScript, GML, C++, shader source) never get a preview, a thumbnail, a text viewer or a syntax highlighter. At most they show as ignored in the scan report.

## 2. Scope

### In v1
- App shell: project switcher, sidebar navigation, global search, command palette, toasts, settings.
- First-run flow and **folder-source setup** (pick a folder, per-OS path mapping, include and ignore rules, first scan with progress).
- **Asset browser** with three views: grid (thumbnails), table (TanStack Table) and a saved-filter list.
- **Asset detail** with a preview panel, versions, files, tags, tasks and notes.
- **Version detail and compare** (side by side, two versions of one asset).
- **Tasks**: a lightweight list and table with status, owner (free text, since there is one user) and links to assets or versions.
- **Threaded notes** on assets and versions (Tiptap core).
- **Playlists**: an ordered list of versions, with a simple play-through review mode (next, previous, add a note).
- **Tags UI**: derived tags, overrides, manual tags, bulk tagging.
- **Project dashboard** with React Grid Layout widgets and Recharts charts (assets by status, by type, tag counts, recent activity, scan health).
- **Git panel** on an asset or version: linked commits from local repos and the GitHub adapter (read-only display).
- **Scan and job status**: a background-work indicator plus a jobs drawer (scans, thumbnails, tag derivation, exports) with errors per file.
- Light and dark themes, follow the OS by default.

### Out of v1
- Login, user management, permissions, presence, assignment to other people.
- Realtime collaborative note editing (Hocuspocus, Yjs), and Tiptap's paid extensions (comments, history, DOCX, AI).
- Drawing on frames or annotation overlays in review (proposed: after v1).
- Gantt, schedules, timelogs, and shot or sequence breakdown screens.
- Any cloud, sync or sharing UI.
- FPTR importer UI.
- Previews of GameMaker rooms, Godot full scene composition, particles and material graphs (show "Not previewed in v1" with metadata instead).
- Code file viewers of any kind.
- Custom-field **editor** beyond a basic form (proposed; see open questions).
- Mobile or narrow-window layouts below 768 px wide (the window has a 768 px minimum size instead).

## 3. Information architecture

```
Project
├── Folder sources (roots, path mappings, rules)
├── Assets ─── Versions ─── Files
│     │           ├── Notes (threads)
│     │           ├── Tasks (links)
│     │           └── Commits (git links)
│     ├── Tags (derived · override · manual)
│     ├── Notes (threads)
│     └── Tasks (links)
├── Tasks (project-wide list)
├── Playlists ─── ordered Versions
└── Dashboard
```

Navigation (left sidebar, per project): **Dashboard, Assets, Tasks, Playlists, Notes inbox, Sources, Settings.** Project switcher at the top of the sidebar. The Notes inbox lists recent threads across the project so the user can find their own notes again.

Routes (Next.js App Router, **proposed**):

| Route | Screen |
|---|---|
| `/` | Redirect to last project, or the first-run flow |
| `/p/[project]` | Dashboard |
| `/p/[project]/assets` | Asset browser (`?view=grid|table`, filters in the query string so views can be bookmarked) |
| `/p/[project]/assets/[asset]` | Asset detail (`?v=` selects the version) |
| `/p/[project]/assets/[asset]/compare?a=&b=` | Version compare |
| `/p/[project]/tasks` | Tasks |
| `/p/[project]/playlists` and `/[playlist]` | Playlists and review mode |
| `/p/[project]/notes` | Notes inbox |
| `/p/[project]/sources` | Folder sources and scan report |
| `/settings` | App settings (theme, density, shortcuts, worker images) |

Filters in the URL hold only ids and filter values, never file paths (paths stay behind the storage adapter).

## 4. Relationship to the Payload admin (decision, proposed)

- **The custom UI is the product.** It is built as Next.js App Router pages in the same app, under its own route group, and reads data through Payload's Local API in server components and server actions. It does not reimplement Payload's data layer.
- **The Payload admin (`/admin`) is a maintenance tool, not a user screen.** It stays enabled but hidden: no link in the main navigation, reachable from Settings → Advanced → "Open data admin", with a warning that edits there skip the app's checks. Proposed: off by default in packaged builds, on in dev.
- **Rules live in Payload hooks, not in the UI.** Override protection, Zod validation of JSONB fields, and "derived values are read-only" must be enforced in collection hooks and access functions, so that the admin and the custom UI can't drift apart.
- **No mixing of UI kits.** Payload's admin uses its own components; the product UI uses Mantine only. No Payload admin components are embedded in product screens, and no Mantine is injected into the admin.
- Derived fields are marked read-only in the admin schema config so the admin can't edit them by mistake.

## 5. Screens and components

### 5.1 App shell
- Mantine `AppShell` with the sidebar, a header (breadcrumbs, global search, jobs indicator, theme toggle) and the main area.
- **Command palette** (Ctrl/Cmd+K): jump to an asset, a screen or an action. Proposed: `@mantine/spotlight`.
- **Jobs indicator**: a small spinner with a count; opens a drawer listing running and failed jobs. Failed files link to the scan report.
- Window title: `Project — Screen — GameGrid`.

### 5.2 First run and folder-source setup
A Mantine `Stepper`, five steps:
1. **Create project**: name, and optional type (games).
2. **Add folder**: a native folder picker through Electron IPC (the renderer never reads paths directly; the main process hands the choice to the storage adapter). Shows the resolved path and whether it is readable.
3. **Path mapping**: one row per OS (Windows, macOS, Linux). The current OS is filled in and checked live; the other rows are optional and explain why they matter (moving the project to another machine). Validation shows a clear error for a path that doesn't exist or can't be read.
4. **Rules**: include and ignore patterns with sensible defaults (ignore `.git`, `node_modules`, engine cache folders such as `.godot/` and `Intermediate/`, and code files). A live "dry run" count: files that will be indexed, ignored, and tracked-only.
5. **Scan**: progress (files found, indexed, thumbnails queued), with Cancel. The user can leave this screen; the scan keeps going and shows in the jobs indicator.

Ends with a summary: counts by type, warnings (unreadable files, network-drive warning since watching is unreliable on SMB and NFS), and a "Go to assets" button. The same flow, minus step 1, adds more sources from `/sources`.

**Sources screen**: list of sources with status (watching, offline, error), last scan time, Rescan, Edit mappings, Remove (removing a source never deletes files on disk; the confirm dialog says so). The scan report tab lists per-file errors: parse failures from untrusted input show "Could not read this file" plus the parser's short reason, never a crash or a stack trace.

### 5.3 Asset browser
- **Toolbar**: view toggle (grid, table), search box, filter chips (type, status, tag, source, file format, has-preview, missing file), sort, density, saved views.
- **Grid view**: virtualized thumbnail cards (proposed: `@tanstack/react-virtual` over a CSS grid). Card: thumbnail or a format icon, name, type badge, status, up to three tags, version count. Thumbnail size slider. Hover on a sprite card plays the animation only if "reduce motion" is off.
- **Table view**: TanStack Table with column picker, resize, reorder, multi-sort, row selection, sticky header, virtualized rows. Columns include custom JSONB fields, rendered by their Zod-validated type. Inline edit for status and manual tags only; derived columns are read-only and marked.
- **Selection and bulk actions**: add tag, remove tag, set status, add to playlist, create task. Bulk tag on a derived tag creates overrides and the confirm says how many.
- **Empty and error states**: no sources yet (link to setup), scan running, no results for these filters (clear filters), source offline.
- Missing files stay in the list with a "Missing on disk" badge until the user removes them.

### 5.4 Asset detail
Two-column layout (resizable split): preview panel left, info right. Header: name, type, status (editable), breadcrumbs, "Show in folder" (via the storage adapter and Electron `shell`), prev/next asset.

**Preview panel** (rendering itself belongs to the preview area, step 7; this area owns the frame around it):
- 3D (GLB/glTF, FBX, OBJ, STL, PLY, via the derived preview GLB): orbit, reset camera, wireframe, show skeleton, light/dark backdrop, animation picker with play, pause, scrub, speed, loop.
- Sprites (GameMaker, Godot sprites): frame strip, play, pause, step frame, fps, zoom with nearest-neighbour, onion skin (proposed, nice to have), background checker.
- Images: zoom, fit, 1:1, channel view (proposed, nice to have).
- Unreal `.uasset`: poster from the user's own export step if present, otherwise "Preview needs an export from your Unreal install" with how-to text. `.umap`: metadata only.
- Not previewed in v1 (rooms, scene composition, particles, material graphs, Tier 3 formats): a clear card saying so, plus the file's metadata. Never a blank or broken canvas.
- Loading, failed-to-load and too-large states. A failed preview never blocks the rest of the page.
- Fullscreen toggle and a keyboard-operable control bar (section 8).

**Info tabs** (Mantine `Tabs`):
- **Overview**: custom fields form, description, derived metadata (tris, bones, morphs, materials, textures, bounds with "local space" noted).
- **Versions**: list newest first, thumbnail, date, linked commit, "Compare" (pick two).
- **Files**: path (shown relative to the source root), size, checksum, type, modified time, tracked-only or parsed.
- **Tags**: section 5.7.
- **Notes**: section 5.6.
- **Tasks**: linked tasks, add or link.
- **Git**: commits linked to this asset or version (message, short hash, branch, date, author); GitHub link when the adapter has one. Read-only.

### 5.5 Version compare and playlists
- **Compare**: two preview panels side by side with synced camera and synced playback (toggleable), and a metadata diff table (tri count, bones, materials, size) highlighting changes.
- **Playlists**: create, rename, reorder versions by drag (with keyboard alternative: move up/down buttons), remove. **Review mode**: one version at a time, large preview, note box next to it, next and previous with arrow keys, a progress strip. Notes written here attach to the version and also show on the playlist.

### 5.6 Threaded notes
- Tiptap **core** editor with StarterKit-level features only: paragraphs, bold, italic, lists, inline code (text only, not a code viewer), links; headings off. Proposed: asset mentions, only if the mention extension is MIT; check before use.
- Thread layout: top-level note, replies indented one level only (flatter is easier to read and to navigate with a screen reader). Each note: body, created and edited time, "edited" marker, Reply, Edit, Delete (with confirm), Resolve thread.
- Optional context on a note: the version, and for sprites a frame number, for 3D an animation and time. Clicking the context jumps the preview there.
- Pasted HTML is reduced to Tiptap's schema; stored as Tiptap JSON. No images in notes in v1 (proposed; open question).
- Drafts autosave locally so a closed window doesn't lose a half-written note.

### 5.7 Derived tags and overrides
Every tag chip shows where its value comes from:

| State | Look | Meaning |
|---|---|---|
| Derived | Outline chip with a small "auto" (sparkle) icon | Set by analysis, not touched by the user |
| Derived, overridden | Solid chip with a pin icon; tooltip "You changed this. Analysis said: X" | User override wins; the derived value is kept and shown |
| Derived, hidden by user | Struck-through chip in a collapsed "Hidden by you" row | User said this tag doesn't apply; re-analysis keeps it hidden |
| Manual | Solid chip, no icon | Added by the user |
| Derived value changed since override | Pin icon with a dot; tooltip "Analysis now says Y" | Override kept; user is told the new derived value, with "Keep mine" or "Use analysis" |

Rules: colour is never the only signal (icons and text carry it too). Actions on a derived tag: Override value, Hide, Reset to analysis. Reset is the only action that removes an override, and it asks first. The tags tab has a "Re-analyze" button whose result toast says "N tags updated, M overrides kept". The same states show as icons in the table view and as filters ("has overrides").

### 5.8 Tasks
Table (TanStack Table) with status, title, linked asset or version, due date (optional), created. Status values come from project settings. Quick add from anywhere with a shortcut. Grouping by status as a simple list; a board view is proposed as after v1.

### 5.9 Dashboard
React Grid Layout with draggable, resizable widgets; layout saved per project. Widgets: assets by status (Recharts bar), assets by type (bar), tag counts (bar, top 20), versions over time (line), recent notes, scan health (errors, missing files, offline sources). "Reset layout" button. Every chart has a data-table toggle, and layout editing has a keyboard mode (section 8).

### 5.10 Settings
Theme (system, light, dark), density, reduce motion (defaults to the OS setting), keyboard shortcuts list, task statuses and asset types per project, custom field definitions (basic form, validated by Zod with errors inline), worker image status (Blender, FFmpeg, OpenUSD, Unreal export: installed or not, with a note that they are optional and separately licensed), GitHub connection, Advanced → open data admin.

### 5.11 Shared components (proposed names)
`AppShellLayout`, `CommandPalette`, `JobsDrawer`, `FolderSourceWizard`, `PathMappingRows`, `AssetGrid`, `AssetCard`, `AssetTable`, `FilterBar`, `PreviewFrame` (wraps preview-area renderers, owns states and controls), `PlaybackControls`, `TagChip`, `TagEditor`, `NoteThread`, `NoteEditor`, `VersionList`, `CompareView`, `PlaylistReview`, `DashboardGrid`, `ChartWidget` (chart + table toggle), `EmptyState`, `ErrorState`, `ConfirmDialog`.

## 6. Dependencies and licenses

Licenses below are what each project publishes; each must be checked again with `license-checker` when it's actually added (runbook rule).

| Package | Use | License | Notes |
|---|---|---|---|
| `@mantine/core`, `@mantine/hooks` | Components, layout, theming | MIT | |
| `@mantine/form` | Forms | MIT | Or Zod-driven forms; Zod is already in the stack |
| `@mantine/notifications` | Toasts | MIT | |
| `@mantine/spotlight` | Command palette | MIT | Optional |
| `@mantine/dates` | Due dates | MIT | Pulls in `dayjs` (MIT) |
| `@tanstack/react-table` | Asset and task tables | MIT | Headless; Mantine provides the markup |
| `@tanstack/react-virtual` | Virtualized grid and rows | MIT | Not in the brief; needed for 50k assets |
| `react-grid-layout` | Dashboard | MIT | Weak keyboard support; see section 8 |
| `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit` | Notes editor | MIT | Core only. **No Tiptap Pro/Platform packages** (comments, history, DOCX, AI): paid, separate licence, private registry |
| `@tiptap/extension-link`, `@tiptap/extension-placeholder` | Links, placeholder | MIT | Open-source extensions |
| `recharts` | Dashboard charts | MIT | |
| `@tabler/icons-react` | Icons | MIT | Proposed |
| `@dnd-kit/core`, `@dnd-kit/sortable` | Playlist reorder | MIT | Proposed; has keyboard sensors |

Avoid: `mantine-react-table` (MIT, but lags Mantine major versions; plain TanStack Table is enough), any Tiptap Pro package, `react-beautiful-dnd` (deprecated), icon sets with non-MIT terms.

Test-only (dev dependencies, not shipped): `vitest` (MIT), `@testing-library/react` and `@testing-library/user-event` (MIT), `@playwright/test` (Apache-2.0, drives Electron), `axe-core` / `@axe-core/playwright` (**MPL-2.0**: file-level copyleft; fine as an unmodified, unshipped dev tool, but flagged to the owner per the license rule).

## 7. Mapping to runbook steps

The runbook has no "UI" step. UI rides on each step's data, so each step ships the thin UI that proves it. **Proposed**: add a step 9 for UI polish and the accessibility gate.

| Step | UI work in that step |
|---|---|
| 1 Scaffold | Mantine provider and theme, `AppShell`, route group for the product UI, admin hidden from navigation, empty project screen. Gate addition: the shell renders in Electron. |
| 2 Storage adapter | Path-mapping rows and validation messages; native folder picker over IPC. |
| 3 Scanning + indexing | Folder-source wizard, sources screen, scan progress, jobs drawer, scan report, missing-file badges. |
| 4 Data model + tags | Asset table, custom field rendering and basic editor, tag chips with all override states, tasks list, notes thread with Tiptap. |
| 5 Metadata + thumbnails + glTF tags | Asset grid with thumbnails, derived metadata on Overview, Re-analyze with "overrides kept" toast. |
| 6 Engine parsers | Engine type badges and filters, "Not previewed in v1" cards, tracked-only files, parse-error rows in the scan report. |
| 7 Preview | `PreviewFrame`, playback controls, compare view, playlist review mode. |
| 8 Git | Git tab and commit links on versions; GitHub connect in Settings (OAuth through the system browser; no token shown or held in the renderer). |
| 9 (proposed) | Dashboard (React Grid Layout + Recharts), command palette, full a11y audit, 50k-asset performance check. |

## 8. Accessibility

Target **WCAG 2.2 AA**.

- **Keyboard**: everything usable without a mouse. Visible focus on every control (2.4.7), not hidden under sticky headers (2.4.11). Skip link to main content.
- **Shortcuts**: listed in Settings and a `?` overlay; single-key shortcuts only outside text fields, and they can be turned off (2.1.4).
- **Grid view**: one tab stop, arrow keys move between cards (roving tabindex), Enter opens, Space selects; position exposed with `aria-rowindex`/`aria-colindex` under virtualization.
- **Table view**: real table semantics, sort state in `aria-sort`, labeled selection checkboxes.
- **Preview**: canvas has a text alternative (name, format, key metadata). Controls are labeled buttons; the scrubber is a labeled slider with value text ("frame 12 of 40"). Orbit works with buttons and keys, not only drag (2.5.7). Auto-play respects reduce motion and can be paused (2.2.2).
- **Tags**: state carried by icon and accessible name ("animated, derived"; "skinned, overridden by you"), never colour alone (1.4.1).
- **Notes**: thread as a list; editor labeled; toolbar buttons named; new replies announced politely.
- **Drag and drop** (dashboard, playlists): every drag has a non-drag alternative: move buttons, or a keyboard arrange mode for the dashboard (2.5.7).
- **Charts**: title, short summary, and a "Show as table" toggle per widget; colour-blind-safe palette.
- **Contrast**: text 4.5:1, UI parts 3:1 in both themes (1.4.3, 1.4.11). Targets at least 24×24 px (2.5.8).
- **Zoom**: works at 200% without loss of function, checked at the 768 px window minimum.
- **Live regions**: scan progress and job results announced politely, not per file.
- **Errors**: tied to fields with `aria-describedby`, and say how to fix.

## 9. Tests and gates

UI gate (proposed; runs with each step's gate once that step adds UI):

1. **Component** (Vitest + Testing Library): `TagChip` renders all five states with the right accessible name; "Reset to analysis" is the only path that removes an override; `PathMappingRows` validation; `FilterBar` ↔ URL round trip; `NoteThread` reply, edit, delete, resolve; `PreviewFrame` shows the right card for not-previewed and failed states.
2. **Rules live in hooks**: an integration test writes a derived field through the Payload Local API directly and confirms the override table is untouched, proving the admin can't bypass the rule.
3. **End-to-end** (Playwright driving Electron, on step 3's fixture tree): first-run wizard to a populated grid; override a tag, re-analyze, override still there; add a note thread; build a playlist and review it with keys only.
4. **Accessibility**: axe with zero serious or critical violations on every main screen in both themes; a keyboard-only run through wizard, grid, detail, notes and playlist.
5. **Screenshot check** (shared with step 7): GameMaker sprite and Godot mesh fixtures render inside `PreviewFrame`.
6. **Performance**: with a synthetic 50k-asset index, grid and table scroll with no long task over 100 ms; asset browser first paint under 1.5 s on the dev machine (numbers proposed).
7. **Guard checks** (grep or lint): no `fs` or path handling in UI code; no `@tiptap-pro` or other paid Tiptap import; no code viewer or syntax-highlighter dependency; license check passes for every UI dependency.

## 10. Open questions for the owner

1. **UI runbook step**: add step 9 (dashboard, palette, a11y and performance gate), or fold all UI into steps 1–8 as in section 7?
2. **Payload admin**: hidden but reachable from Settings → Advanced, off in packaged builds — agreed? Or drop it from packaged builds entirely?
3. **axe-core is MPL-2.0** (dev-only, unshipped). Acceptable, or prefer another checker?
4. **Extra MIT packages** not in the brief: `@tanstack/react-virtual`, `@dnd-kit`, `@tabler/icons-react`, `@mantine/spotlight`. OK to add?
5. **Notes**: images or attachments in v1? Asset mentions in v1? Frame- or time-linked notes in v1?
6. **Review annotation** (drawing on frames): confirm after v1.
7. **Task board** (kanban): v1 or later?
8. **Custom field editor**: basic Settings form enough for v1?
9. **Scale target**: is 50,000 assets per project right?
10. **Window minimum** 768 px, drawers below 1280 px — OK?
11. **Branding**: name, logo, colour, font — or Mantine defaults with a neutral palette for now?
12. **Localization**: English only in v1, with strings kept in one place for later?
