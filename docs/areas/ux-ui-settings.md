# Area: UX/UI, preferences and settings

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/prefs-and-profiles.md](../architecture/prefs-and-profiles.md), [docs/architecture/frontend.md](../architecture/frontend.md). Where they differ, the code and the architecture page win.

Design spec only: no code, nothing installed. Anything marked **proposed** is a recommendation, not an owner decision. Parent doc: [ux-ui.md](ux-ui.md) (sections 5.10 Settings and 8 Accessibility). Colors, palettes, tokens and theme internals live in [ux-ui-theme.md](ux-ui-theme.md) (written by a sibling session). This doc says *which* theme the user picked, never what it looks like.

## 1. Goals and non-goals

- One settings screen, one settings model, one place every preference is read from.
- Changes apply immediately, with no Save button. A broken stored value never stops the app from starting.
- Preferences are plain data the user can export, import and reset.
- Out of scope: accounts, sync, cloud profiles, per-person preferences (one user per machine, no login).
- Project configuration (task statuses, asset types, custom field definitions, folder sources, path mappings, ignore rules) stays in the project's collections. The settings screen only links to it.

## 2. Settings screen

Route `/settings` (ux-ui.md section 3), reached from the sidebar and from the command palette ("Settings", "Open settings: Keyboard"). Layout: a left list of sections (Mantine `NavLink`s that also set `?section=keyboard`, so a section can be linked and bookmarked) and the section on the right. Each section has a heading, its controls, a one-line "what this does", and **Reset this section** (confirm dialog listing what changes). A footer row has **Export settings**, **Import settings** and **Reset all**.

Every control is a labelled form control. The section heading receives focus when the section changes. The screen works at 200% zoom and at the 1024 px minimum. A "Saved" status text (`role="status"`, polite) replaces a Save button.

| Section | Controls | Scope |
|---|---|---|
| **Appearance** | Theme: System / Light / Dark, plus any named themes registered in ux-ui-theme.md (listed from that registry, not hardcoded here). Font scale 90 / 100 / 115 / 130 %. Live preview strip (card, chip, button). | machine |
| **Density** | Compact / Comfortable / Spacious. Affects table row height, grid gap and sidebar item height. Compact never drops below 24x24 px targets (WCAG 2.5.8). No separate per-table override. | machine |
| **Motion** | Reduce motion: Follow system (default) / On / Off. Sprite hover animation and animated thumbnails run only when the effective value is off. | machine |
| **Keyboard** | Master switch "Single-key shortcuts" (default on). Action list with search, current binding, default, Rebind, Clear, Reset. Link to the `?` overlay. See section 7. | machine |
| **Notifications** | Job toasts: Off / Errors only / Errors and completions (default). Duration 3 / 6 / 10 s / until dismissed. Position (default bottom right). Screen-reader announcements of job progress: off / milestones (default). "Show a sample toast" button. Progress never toasts per file, only per job. | machine |
| **Browsing defaults** | Default view (grid / table), default sort field and direction, grid thumbnail size, default visible table columns, open asset in page / side panel, remember last project (default on). Each project may store its own last view and sort; the screen says "This project uses its own" with a clear button. | machine default, project override |
| **Scanning and thumbnails** | Scan on startup: never / changed sources only (default) / all. Watch folders for changes (SMB/NFS caveat from ux-ui.md 5.2). Scan concurrency: Auto (default) or 1 to N, capped at CPU count. Thumbnail size 256 (default) / 512. Thumbnail format WebP (default) / PNG, plus quality. Generate thumbnails on scan or on demand. Max file size to analyze (MB). Thumbnail cache cap and "Clear thumbnail cache" (goes through the cache store). | machine |
| **Language** | Placeholder: one select, "English", other entries shown disabled as "More languages later". Stores `locale` so strings can be keyed later. Date format: system (default) or ISO 8601. | machine |
| **Integrations** (links only) | Worker image status and GitHub connection, as in ux-ui.md 5.10. These show status and link out. Secrets are never in the settings document. | n/a |
| **Advanced** | "Open data admin" (opens `/admin` with the ux-ui.md section 4 warning). "Show developer tools" (Electron). "Open app data folder" (main-process IPC; the renderer never uses `fs`). Log level info / debug. "Copy diagnostic info". Settings-file health: "N values were reset to defaults" with details (section 5). Export, Import, Reset all. | machine |

Project configuration (statuses, asset types, custom fields) appears under a "Project settings" heading in the same navigation. It is owned by the project, so it is not part of the settings export (section 8).

## 3. Where settings live

### Decision (proposed): two stores, one facade

| Store | What | Why |
|---|---|---|
| **Per-machine file** `settings.json` in the app user-data folder, read and written through a new `SettingsStore` interface in `src/storage` (sibling of `CacheStore`; the only code that touches `fs`) | Everything about this person on this computer: theme, density, motion, keybindings, notification prefs, scan and thumbnail options, language, default view | Needed before any project or database is open (theme must paint on first frame). Survives a database reset. Belongs to the machine, not the project. Electron main can read it at boot for the window background. |
| **Payload collection** `project-settings`, one row per project, validated by the same Zod schema in a collection hook | Per-project things that should travel with the project: last-used view and sort, dashboard layout, saved views, task statuses, asset types, custom field definitions, default include/ignore rules | A project moved to another machine keeps its conventions. The data admin sees it. Rules are enforced in hooks like every other collection (ux-ui.md section 4). |

Rule of thumb: if two people opening the same project on different machines should see the same thing, it is project scope. If the same person would want it on every project, it is machine scope. Where both exist (default view and sort), effective value = project override, then machine default, then built-in default. The UI shows which one is in effect.

Rejected: everything in Payload (theme would depend on the DB being up, a flash of the wrong theme, and a corrupt DB would lose preferences too). Everything in a file (project config would not travel with the project and would bypass collection hooks). `localStorage` as the source of truth (cleared with the browser profile, invisible to main-process code). `localStorage` is used only as a **read-through cache** of the machine file for first paint (theme and density). It is refreshed on every change and never trusted over the file.

### Access path

- Renderer calls a settings server action or route handler (whichever the shell uses for the Local API) -> `SettingsService` (pure TypeScript, no `fs`) -> `SettingsStore` interface (`read(): Promise<string | undefined>`, `write(json: string): Promise<void>`, `backup(): Promise<void>`) -> local implementation in `src/storage` that writes atomically (temp file, fsync, rename) and keeps one rolling `settings.json.bak`. A test double implements the same interface in memory.
- The user-data folder path is supplied by Electron main, not discovered in UI code. Plain `next dev` falls back to a folder under the repo's data directory so tests and dev work.
- One in-process `SettingsService` owns the cache, so reads do not hit disk. Writes are debounced (250 ms), coalesced and flushed on window close.

## 4. Schema (Zod sketch)

One module (proposed `src/settings/schema.ts`) exports the schemas, defaults and `SETTINGS_VERSION`. Outline:

```
MachineSettings {
  version: integer, starts at 1
  appearance: { theme: 'system' | 'light' | 'dark' | <registered theme id>, fontScale: 90|100|115|130 }
  density: 'compact' | 'comfortable' | 'spacious'
  motion: { reduce: 'system' | 'on' | 'off' }
  keyboard: { singleKey: boolean, bindings: Record<ActionId, string[] | null> }
            // only overrides are stored; null = explicitly unbound
  notifications: { jobToasts: 'off'|'errors'|'all', durationMs: 3000|6000|10000|0,
                   position: 'br'|'bl'|'tr'|'tl', announce: 'off'|'milestones' }
  browsing: { view: 'grid'|'table', sort: { field: string, dir: 'asc'|'desc' },
              thumbSize: number (96..512), openIn: 'page'|'panel', rememberProject: boolean }
  scanning: { onStartup: 'never'|'changed'|'all', watch: boolean,
              concurrency: 'auto' | number (1..64), thumbPx: 256|512,
              thumbFormat: 'webp'|'png', thumbQuality: number (40..100),
              maxAnalyzeMb: number, cacheCapMb: number }
  language: { locale: string, dateFormat: 'system'|'iso' }
  advanced: { logLevel: 'info'|'debug' }
}

ProjectSettings { version, defaultView?, defaultSort?, dashboardLayout?, savedViews?, ... }
```

Rules:

- **Every field has a default.** The defaults object is typed `MachineSettings` and built once from the schema. Examples: `motion.reduce` = `system`, `keyboard.singleKey` = true, `notifications.jobToasts` = `all`, `density` = `comfortable`.
- Enums are strict. Numbers have min and max, and sliders clamp rather than reject.
- Unknown keys are stripped on read, so a downgrade or hand edit cannot inject data. Exception: `keyboard.bindings` keys are checked against the live action registry, and unknown action ids are dropped.
- No secrets, tokens or file paths anywhere in the schema. A guard test checks this. Folder sources are not settings.

## 5. Versioning, migration, invalid values

- `version` is an integer bumped only when a field is renamed, removed or changes meaning. Adding an optional field with a default needs no bump.
- Migrations are an ordered array of pure functions `v(n) -> v(n+1)` on `unknown` data. Each is tested against a frozen sample document. Load = parse JSON -> run migrations from the stored version -> per-field Zod parse.
- **Newer-version file** (from a later build): read what this build understands, default the rest, and **do not rewrite** the file until the user changes a setting. Then copy the old file to `settings.v<N>.bak` and write the current version.
- **Invalid values never crash.** Parsing is per field. Each failing field falls back to its default and the rest of the document survives. A `SettingsLoadReport` records the field path, the reason and the value used. Settings > Advanced shows "N values were reset to defaults" with details and a link to the backup.
- **Unreadable file** (not JSON, truncated, wrong top-level type): rename it to `settings.corrupt-<timestamp>.json`, use defaults, and show one non-modal notice on the next launch. The file is never silently deleted.
- Migration failures are handled like parse failures: log, keep the backup, default that section.
- Writes happen only after a successful read, or when the file is absent. A read failure can therefore never overwrite good data with defaults.
- Project settings run the same schema and migrations in the collection hook (`beforeValidate`), so neither the admin nor the UI can store an invalid document. The UI read path still tolerates an invalid legacy row by using defaults.

## 6. Applying changes immediately

- A `SettingsProvider` (client) holds parsed settings in state and exposes `useSetting(path)` and `setSetting(path, value)`. A set does three things in order: update state (the UI changes in the same frame), update the `localStorage` first-paint cache, then queue the debounced write. If the write fails, show a toast and keep the value in memory for the session ("Could not save, will retry").
- **Appearance and density** map to Mantine's color-scheme manager and CSS variables or `data-` attributes on `<html>` (details in ux-ui-theme.md). A small inline script in the layout applies them from the first-paint cache before hydration, so there is no flash.
- **Motion** is `data-reduce-motion` on `<html>`, set from `prefers-reduced-motion` when the choice is `system`. All animation code reads that one flag.
- **Keybindings** re-register through one `ShortcutProvider` (section 7). No reload.
- **Notifications** options are read when a toast is shown.
- **Scan and thumbnail options** apply to the *next* job. The screen says so ("Applies to the next scan"). A running job is never changed mid-flight. Concurrency is read when the worker pool next takes work.
- **Multiple windows:** the main process broadcasts `settings:changed` so every window updates.
- Screen readers: changes made on the settings screen are announced politely ("Density: compact"). Nothing is announced on boot.

## 7. Keybindings

### 7.1 Model

- A static **action registry** (proposed `src/keys/actions.ts`). Each action has: `id` (stable, dotted, lower case, e.g. `nav.assets`), `label`, `group`, `scope`, `defaults: { mac, win, linux }` (arrays of key strings), `allowInTextFields` (default false; true only for combos using Mod, Alt or Esc), `repeatable` (default false) and `rebindable` (default true). Ids are part of the stored format. They are never reused or renamed without a migration.
- **Scopes:** `global`, `grid`, `table`, `detail`, `preview`, `playlist-review`, `dialog`. A binding fires only when its scope is active. The focused region declares its scope with a context attribute. Two actions may share a combo only if their scopes can never be active together. The conflict checker (7.4) enforces this.
- **Key strings** use layout-aware notation: `Mod+K` (Mod = Ctrl on Windows and Linux, Cmd on macOS), `Shift+/`, chords as space-separated steps (`g a`), `ArrowDown`, `Alt+ArrowLeft`. Stored values are normalised. Display is per OS (macOS symbols for Cmd, Option and Shift; words elsewhere). Matching uses `event.key` for printable keys, so non-QWERTY layouts behave as labelled. `event.code` is used only for non-printable keys.
- **Overrides:** `bindings[actionId]` is a list of alternatives, or `null` for unbound. An absent entry means "use the OS default". Defaults are never copied into the file, so an app update that improves a default reaches users who did not change it.

### 7.2 Default bindings (proposed; `Mod` = Ctrl or Cmd)

| Action id | Windows / Linux | macOS | Notes |
|---|---|---|---|
| `palette.open` | Ctrl+K | Cmd+K | works in text fields |
| `search.focus` | `/` | `/` | single-key |
| `help.overlay` | `?` | `?` | single-key |
| `settings.open` | Ctrl+, | Cmd+, | works in text fields |
| `nav.dashboard`, `nav.assets`, `nav.tasks`, `nav.playlists`, `nav.notes`, `nav.sources` | `g d`, `g a`, `g t`, `g p`, `g n`, `g s` | same | chords |
| `nav.back`, `nav.forward` | Alt+Left, Alt+Right | Cmd+[, Cmd+] | |
| `task.quickAdd` | Ctrl+Shift+T | Cmd+Shift+T | works in text fields |
| `jobs.toggle` | `j` | `j` | single-key |
| `view.toggleGridTable` | `v` | `v` | single-key, browser scope |
| `grid.move` | Arrow keys | same | roving tabindex, fixed |
| `grid.open`, `grid.select` | Enter, Space | same | fixed |
| `grid.selectAll` | Ctrl+A | Cmd+A | |
| `asset.next`, `asset.prev` | `]`, `[` | same | detail scope |
| `preview.playPause` | `k`, Space | same | preview scope |
| `preview.stepBack`, `preview.stepForward` | `,`, `.` | same | repeatable |
| `preview.fullscreen` | `f` | `f` | |
| `preview.resetCamera` | `0` | `0` | 3D preview |
| `review.next`, `review.prev` | ArrowRight, ArrowLeft | same | playlist review, repeatable |
| `note.submit` | Ctrl+Enter | Cmd+Enter | text field |
| `dialog.close` | Escape | Escape | fixed |

Exact defaults are a proposal for owner review.

### 7.3 Dispatch and WCAG 2.1.4

- **One document-level listener** inside `ShortcutProvider`, built on `@mantine/hooks` (`useHotkeys` for simple combos, `useEventListener` for the dispatcher). `useHotkeys` has no chord support, so chords are a small state machine over the same hook. The first step arms a 1.5 s timeout, and a visible hint ("g ...") shows while armed. No new dependency.
- **Single-key shortcuts** (no Ctrl, Cmd or Alt; printable key alone or with Shift) fire only when focus is **not** in an editable element (`input`, `textarea`, `select`, `[contenteditable]`, the Tiptap editor, `role` textbox, combobox, searchbox or spinbutton, or an open menu or listbox with type-ahead). They also do not fire during IME composition. They are all disabled when `keyboard.singleKey` is off. The first control on the Keyboard section says so plainly, and the `?` overlay shows a banner when it is off.
- Combos with Mod or Alt keep working when single-key is off.
- Browser and OS reserved combos (Ctrl+W, Ctrl+T, Alt+F4, Cmd+Q, Cmd+H, and similar) are a deny list and cannot be bound.
- Repeat (`event.repeat`) fires only for `repeatable` actions.
- A key is ignored when the focused control handles it natively (Space on a button, Enter on a link, arrows in a slider). The exception is Mod combos.

### 7.4 Rebinding UI

- A real `<table>` grouped by area, with columns Action, Binding(s), Default and Actions. Search filters by label or key. A "Show only changed" toggle. Single-key rows carry a text and icon warning.
- **Rebind** opens a Mantine `Modal` titled "Press the new shortcut for *Open assets*". In record mode the dialog captures keys. Escape cancels. Tab is **not** captured, so keyboard users can always leave. A polite live region announces the capture ("Captured: Control plus Shift plus T. Press Enter to save, Escape to cancel"). Chords are recorded step by step, and Enter ends the sequence.
- **Typed alternative:** a text field accepts the notation (`Mod+Shift+T`, `g a`), with inline validation. This serves users whose assistive technology or keyboard layout makes capture awkward.
- **Conflict detection** runs on every candidate. An action conflicts if its scope overlaps and its effective binding equals the candidate or is a prefix of it (so `g` conflicts with `g a`, and a single key conflicts with a chord starting with it). The result shows inline before saving: "Already used by *Open tasks*". Choices: **Swap** (assign mine, unbind theirs, shown as unbound), **Replace** (unbind theirs), **Cancel**. Non-overlapping scopes may share a combo, with a note. Reserved combos are rejected with the reason. So are single keys bound to an `allowInTextFields` action.
- **Clear** sets `null`. **Reset** removes the override. **Reset all shortcuts** is the section reset. Unbound actions stay reachable from the command palette.
- Everything is keyboard operable with visible focus. The recorder never traps focus. Focus returns to the Rebind button when the dialog closes.

### 7.5 `?` help overlay

A Mantine `Modal` opened by `help.overlay`. It lists shortcuts for the **current scope first**, then global ones, using the user's effective bindings and OS notation. It has a search field and a "Customise in Settings" link. Escape closes it and returns focus. The settings table, the overlay and command palette hints all read one registry-backed data source, so they cannot drift apart.

## 8. Export, import, reset

- **Export:** the user picks a file name (Electron save dialog via main-process IPC; a download in browser dev). Content:
  `{ "format": "gamegrid-settings", "version": N, "exportedAt": "<ISO time>", "machine": { ...only values differing from defaults... } }`.
  It never includes paths, folder sources, project data, tokens or other secrets. Project settings are not in the machine export. The schema supports a separate project export later.
- **Import:** pick a JSON file (256 KB limit). It goes through the **same** parse, migrate and per-field validate pipeline as a load. A preview dialog then shows "Will change N settings", the changed fields, and "M fields ignored (invalid)". Choices: **Replace all** or **Merge** (only fields present in the file), plus Cancel. Before applying, the current file is backed up. No restart needed. Keybindings are OS-neutral where they use `Mod`. An OS-specific key string is rejected per binding, with the reason shown.
- **Hostile input:** oversized files, `__proto__` and `constructor` keys, and wrong types change nothing outside the schema. Keys are dropped, not merged into prototypes.
- **Reset:** each section has Reset, which restores that section's defaults and lists the changes. An Undo toast (10 s) restores previous values. Reset all does the same for the whole document. Reset on Keyboard clears overrides only. No reset touches project data, sources or the cache (except the explicit "Clear thumbnail cache" action).
- Import and export are file operations through the adapter or IPC. The renderer never touches `fs`.

## 9. Files and boundaries (proposed)

```
src/settings/schema.ts        Zod schemas, defaults, SETTINGS_VERSION
src/settings/migrations.ts    ordered pure migrations
src/settings/service.ts       load, merge, validate, load report, debounce (no fs)
src/settings/provider.tsx     client context, useSetting
src/keys/actions.ts           action registry and defaults
src/keys/dispatch.ts          parse, match, chords, scopes, conflicts (pure)
src/keys/ShortcutProvider.tsx
src/storage/settingsStore.ts  the ONLY fs access (atomic write, backup)
src/components/settings/*     section components, KeyRecorder, HelpOverlay
src/app/(frontend)/settings/  route
```

`dispatch.ts` and `schema.ts` are pure, so they can be unit-tested without a DOM. Guard: no `fs`, `path` or OS paths outside `src/storage`. Settings code imports only the `SettingsStore` interface.

## 10. Dependencies and licenses

**No new dependency proposed.** Uses `@mantine/core`, `@mantine/hooks` and `@mantine/notifications` (all MIT, already in or planned by ux-ui.md), and Zod (MIT, already in the stack). Chords, conflict detection and recording are small custom code.

Considered and not chosen:
- `react-hotkeys-hook` (MIT): duplicates what `@mantine/hooks` covers.
- `tinykeys` (MIT): small and good at chords. Worth revisiting if chord code grows; owner decision.
- `mousetrap` (Apache-2.0): unmaintained.

`@mantine/spotlight` (MIT, proposed for the palette) reads the same action registry. Any addition gets a license check (runbook rule).

## 11. Tests and gates

1. **Unit (Vitest):** schema defaults parse; per-field fallback (bad enum, out-of-range number, wrong type, unknown key stripped); newer-version file read without rewrite; each migration against a frozen sample; corrupt JSON gives defaults and keeps a `.corrupt` file; key-string parser and normaliser; `Mod` resolves per OS; chord state machine (timeout, cancel, prefix); conflict detector (equal, prefix, scope overlap, reserved, swap and replace); single-key gating (text field, contenteditable, IME, toggle off).
2. **Integration:** the local `SettingsStore` survives a simulated crash between temp write and rename; backup rotation; read after partial write. A Local API round trip of project settings is rejected by the collection hook when invalid, and the UI read path tolerates a legacy invalid row. Export then import is identity. A hostile import (huge file, `__proto__` keys, wrong types) changes nothing outside the schema.
3. **Component (Testing Library):** each section changes a value; per-section Reset with Undo; `KeyRecorder` captures, Escape cancels, Tab leaves, the typed path works; conflict dialog; `?` overlay shows effective bindings and the single-key-off banner.
4. **E2E (Playwright):** change theme and density, relaunch, still applied with no flash. Rebind `nav.assets`, use it, restart, still bound. Turn single-key off and press `/` outside and inside a field. Rebind by keyboard only. Import a bad file and confirm the app still starts.
5. **Accessibility:** axe with zero serious or critical violations on `/settings` and the overlay in both themes. Keyboard-only rebinding. Announcements checked via `role="status"` assertions. Reduce motion respected.
6. **Guard checks:** no `fs` or `path` outside `src/storage`; schema has no path or secret fields; no dependency added without a license record; every action id used in the UI exists in the registry with defaults for all three OSes.

## 12. Open questions for the owner

1. Two stores (machine file plus per-project Payload collection), or one file for v1 with project settings deferred?
2. Default shortcuts: are the proposed defaults acceptable, especially the `g` chords and single keys `j`, `v`, `f`? Should `keyboard.singleKey` default to off for a safer first impression?
3. Chords in v1, or only Mod combos and single keys?
4. Settings sync across machines: confirmed out of scope? Export and import is the only portability.
5. Export scope: machine settings only (proposed), or also project settings and saved views?
6. Theme list: System, Light and Dark only, or named themes (to decide with ux-ui-theme.md)? Is a high-contrast theme required in v1?
7. Job toast default: every completion, or errors only?
8. Scan on startup default: changed sources only (proposed), or never?
9. Language: placeholder only in v1, with all strings kept in one module? Any second language targeted?
10. Where does the user-data folder live for the portable build versus the installed build? This decides where `settings.json` sits.
11. Telemetry and crash reporting: none in v1, so no setting is provided. Confirm.
12. Should "Reset all" also clear the thumbnail cache? Proposed: no, it stays a separate action.

## 13. Known issues in the app

Unlike the design above, these describe the app as built.

- **Switching or creating a profile can drop a change made a moment before.** A panel's size is saved 400 ms after a resize, and the fly camera's speed 1 s after it is changed with the keys or the mouse wheel. Both profile actions reload the page (`ProfileGate.tsx`), which runs no cleanup, so a change still waiting then is lost. Closing the window or quitting does save it. A possible fix: wait for `window.ggFlushPrefs()` before the switch and the reload.
- **Signing out of Windows or shutting down can lose a preference changed just before.** Electron gives the app no chance to wait for the save then.
