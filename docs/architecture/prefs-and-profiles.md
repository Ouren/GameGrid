# Preferences and profiles

Per-profile preferences (theme, style, Tournament palette, density, motion, file browser, saved views, highlights, panel layout and more): one JSON document on the profile row, parsed by one schema, loaded on the server before first paint and saved from the client. Checked against the code at v1.4.2 (2026-12-15).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/prefs/appearance.ts` | Zero-import shared appearance vocabulary (`THEMES`, `UI_STYLES`, `TOURNAMENT_PALETTES`, `parseAppearance()`, `parseConfirmAppearance()`, `appearanceInitScript()`, `skinBackgroundColor()`) | `schema.ts`, `constants.ts`, `CommandPalette.tsx`, `splashAppearance.ts`, `electron/writeWindows.ts` |
| `src/prefs/skin-tokens.css` | Shared CSS colour tokens (`--gg-skin-*`, colours only) linked by Web `layout.tsx`, Electron Splash, and Electron Confirm windows (`scripts/build-electron.mjs`) | `layout.tsx`, `splash.html`, `confirm.html` |
| `src/prefs/schema.ts` | `prefsSchema`, re-exported `THEMES`, `UI_STYLES`, `TOURNAMENT_PALETTES`, `parsePrefs()` (never throws), `validatePreferences()` (for the collection hook), `setPref()`, `resetSection()` | `PrefsProvider.tsx`, `src/collections/Profiles.ts` |
| `src/prefs/constants.ts` | `DEFAULT_PREFS`, `PREFS_VERSION`, `mergeInitialPrefs()` (preserves defaults across older/partial profiles without importing zod on the client) | `PrefsProvider.tsx`, `layout.tsx` |
| `src/prefs/PrefsProvider.tsx` | Client context: `usePrefs()` gives `prefs`, `set`, `reset`, `replaceAll`, `saveError`. Owns the `MantineProvider`, syncs `data-gg-theme`/`data-gg-palette` + splash persistence (`rememberAppearance`). Defines `window.ggFlushPrefs` | `layout.tsx`; `usePrefs()` in many `src/components/app/*` |
| `src/prefs/storage.ts` | `savePrefs()`: `PATCH /api/profiles/:id` with the full document, `keepalive: true`; returns false on failure | `PrefsProvider.tsx` |
| `src/prefs/saveQueue.ts` | `createSaveQueue()`: one save at a time, latest wins, `drain()` retries a last failed save once | `PrefsProvider.tsx` |
| `src/prefs/flushRegistry.ts` | `registerFlush()`, `runFlushHooks()`: delayed writers that must save on quit | `src/components/app/SplitPane.tsx`, `src/components/preview/quake/useFly.ts`; run by `ggFlushPrefs` |
| `src/prefs/filterState.ts` | The stacked filter in the URL (`readFilter()`, `writeFilter()`, `readTaskFilter()`), group-by keys, saved-view schemas (`savedViewSchema`, `taskViewSchema`), `cleanViews()` | Browser and task UI; `schema.ts` |
| `src/components/app/SettingsForm.tsx` | The settings page sections, including export, import and reset all through `replaceAll()` | `src/app/(frontend)/settings/page.tsx` |
| `src/prefs/theme.ts` | The Mantine theme objects (`theme` for Modern, `classicTheme` for Classic, `tournamentTheme` for Tournament) | `PrefsProvider.tsx` |
| `src/profiles/index.ts` | `getCurrentProfile()`, `readProfileCookie()`, `profileCookie()`, `listProfiles()` | `layout.tsx`, `src/app/(frontend)/profiles/current/route.ts`, review and publish routes, `src/tasks/http.ts`, `src/model/notes.ts` |
| `src/collections/Profiles.ts` | The `profiles` collection and its hooks | Payload |

## The profiles collection

`profiles` has `name` (unique, trimmed, 1 to 60), `color` (`#rrggbb`, default `#4c6ef5`), `preferences` (JSON) and `recentItems` (JSON, cut to `MAX_RECENT_ITEMS` = 50). Access is open; there are no passwords, because a profile is a convenience, not a security boundary. `beforeValidate` runs `assertViewLimits()` on the raw preferences first, then `validatePreferences()`. `beforeDelete` refuses to delete the last profile. The collection pattern is described in [data-model.md](data-model.md).

## How data flows

1. **Which profile.** `getCurrentProfile()` reads the `gg_profile` cookie (digits only, up to 15). A missing or stale cookie falls back to the first profile by id. With none, it creates "Default" once, even under parallel first requests (`ensureFirstProfile()`). `POST /profiles/current` switches and `profileCookie()` sets the cookie: one year, `SameSite=Lax`, `HttpOnly`.
2. **First paint.** `src/app/(frontend)/layout.tsx` loads the profile, runs `parsePrefs()`, and writes `data-gg-theme` (`classic` default, `tournament`, `modern`), `data-gg-palette` (`gold` / `ice` when `tournament`), `data-mantine-color-scheme`, `data-density` and `data-motion` on `<html>` on the server. Any error falls back to defaults, so preferences never stop the app from starting.
3. **In the client.** `PrefsProvider` keeps the parsed document in state. `set(section, value)` calls `setPref()`, which shallow-merges into an object section and re-parses the whole document. The provider syncs `data-gg-theme`, `data-gg-palette`, `data-density`, and `data-motion`, calls `window.gamegrid?.rememberAppearance({ style, theme, palette })` so the next launch's boot splash matches, and pushes to the save queue.
4. **Saving.** The queue sends the full document through `savePrefs()`. A change during a save is sent right after. A failed save sets `saveError`; the value stays in memory and goes out with the next change.
5. **On the server.** The `profiles` hook refuses over-limit views, then normalises: bad fields reset to their default, unknown keys dropped.
6. **Quitting.** `electron/main.ts` `saveBeforeClose()` calls `window.ggFlushPrefs()`, waiting at most `SAVE_ON_CLOSE_MS` = 5000. That runs the flush hooks (panel sizes, fly speed), then `drain()`s the queue.

## Schema contents

`prefsSchema` sections: `version` (`PREFS_VERSION` = 1), `appearance` (`theme`: `light`/`dark`/`system`; `style`: `classic` default / `tournament` / `modern`; `tournamentPalette`: `gold` default / `ice`), `density` (`compact`, `comfortable`, `spacious`), `motion` (`system`, `reduce`, `allow`), `currentProject` (positive integer or null), `units` (length `m`/`cm`/`mm`/`in`/`ft`, file size `iec`/`si`), `diagnostics.debugLogging`, `audio.volume` (0 to 1, default `0.25`), `paletteRecents`, `pinnedWork`, `naming.presets`, `fileBrowser` (layout, `thumbSize` clamped 96 to 320, `sortKey` including `mtimeMs`, `sortDir`, `showTree`, `showEngineFiles` (default off: engine-written files stay hidden, see [engine-files.md](engine-files.md)), `gmIdeFolders` (default on: GameMaker resources and their files are listed in the IDE's own folders; off lists them where they are on disk; a saved view with a folder stores which tree the folder is in, `gmIde`, and views saved before it are on disk), `groupSpriteSets` (default on: loose numbered image sequences such as `hero_run_01..08.png` and named strips/sheets are folded or badged as expandable sprite sets in the Files view via `src/lib/spriteSets.ts`, never modifying files on disk), `savedViews`), `columns` (widths the user dragged: a page-and-table name of at most 200 characters, or `files-list` for the Files list header, mapped to 2 to 20 positive numbers; at most `MAX_COLUMN_KEYS` = 100 names, the newest kept, invalid entries dropped; read by `ColumnResizer.tsx`, saved with `setColumns()`, which replaces the whole record so a reset sticks), `layout` (four regions with bounds in `LAYOUT_BOUNDS`), `highlights`, and `viewport` (parsed by `src/preview/viewport.ts`). Every field has a default and a `.catch`, so one bad value never resets the rest.

## Invariants and limits

- The profile row on the server is the only source of truth. There is no `localStorage` copy: the local server gets a new port, so a new origin, at every launch (`storage.ts`).
- Column widths are in the profile, not in `localStorage`, for the reason above; 100 names of 200 characters with 20 numbers each stay under 40 KB, inside `MAX_PREFS_BYTES`.
- `MAX_PREFS_BYTES` = 64 * 1024, measured as `JSON.stringify(input).length`. A non-object or larger document is refused.
- Saved views: `MAX_SAVED_VIEWS` = 50 refused on the server (`src/model/limits.ts`); `cleanViews()` also caps at `MAX_VIEWS` = 50, drops invalid views and duplicate ids, and keeps names unique within a kind (files or tasks, ignoring case). File and task views share the one list of 50.
- Filters: at most `MAX_FILTER_CLAUSES` = 20 per view (refused on the server); URL reading drops invalid clauses and stops at 20.
- Highlights: at most `MAX_HIGHLIGHT_RULES` = 20 kept, unique ids. Naming presets: `MAX_NAMING_PRESETS` = 50, names 1 to 60, unique ignoring case.
- Nothing in the schema may hold a path, token or secret (comment in `schema.ts`). `filterState.ts` saved views may hold a `folder` (up to 500 characters), which is a root-relative folder **(unverified that it is always relative)**.
- Writes to `/api/profiles` need a same-origin request (`src/proxy.ts`).

## How it is tested

- `tests/int/prefs.int.spec.ts` (schema & `mergeInitialPrefs`), `classic-theme.int.spec.ts` (`SettingsForm` + WCAG AA token contrast across Classic/Modern/Tournament/Splash/Confirm), `splash-assets.int.spec.ts`, `github-confirm-theme.int.spec.ts`, `prefs-save-queue.int.spec.ts`, `prefs-flush-registry.int.spec.ts`, `filter-state.int.spec.ts`, `saved-views-menu.int.spec.ts`, `filters-limits.int.spec.ts`.
- `tests/int/profiles.int.spec.ts`: first "Default" profile, cookie pinning, switching, hostile cookies, other-origin POST, preference and recent-item limits.
- E2E: `tests/e2e/theme-readability.e2e.spec.ts` (WCAG 2.2 AA contrast + layout/spacing across all 8 style/palette/theme combinations), `tests/e2e/layout.e2e.spec.ts` (panel sizes saved on the profile and kept across a restart), `tests/e2e/viewport.e2e.spec.ts`.

## Built versus the design in ux-ui-settings.md

[../areas/ux-ui-settings.md](../areas/ux-ui-settings.md) was written before the code. Where the code differs:

- **Storage.** Proposed: a per-machine `settings.json` through a `SettingsStore` in `src/storage`, with a `localStorage` first-paint cache and a `project-settings` collection. Built: one JSON document per profile in `profiles.preferences`, read on the server for first paint, no `localStorage`, no settings file. Per-project values live in `projects.settings` (`src/storage/projectSettings.ts`), not a separate collection.
- **Modules.** Proposed `src/settings/*` and `src/keys/*` do not exist. The schema is `src/prefs/schema.ts`; the provider is `PrefsProvider` with `usePrefs()`, not `SettingsProvider`/`useSetting`.
- **Sections.** No keyboard bindings, notifications, language, font scale or scan and thumbnail settings in the schema. Built extras the design lacks: units, diagnostics, naming presets, panel layout, highlights, viewport, current project.
- **Motion.** Values are `system`/`reduce`/`allow` and the attribute is `data-motion`, not `reduce: system|on|off` and `data-reduce-motion`.
- **Saving.** No 250 ms debounce: each change is sent at once through the save queue. Only panel sizes (400 ms in `SplitPane.tsx`) and fly speed delay their own save.
- **Versioning.** `PREFS_VERSION` is 1 and there are no migrations, backups or `.corrupt` files; bad values silently fall back to defaults with no load report.
- **Export and import.** Proposed: a file through a save dialog, a 256 KB limit, a preview with Replace or Merge, and a backup first. Built (`src/components/app/SettingsForm.tsx`, section "Export and import"): the current document shown as JSON text to copy, and a text box to paste one; Import reads the text with `readSettingsImport()` (`src/prefs/importSettings.ts`). It refuses text over 200,000 characters, text that is not a settings document and a result over the 64 KB profile limit, and then changes nothing. Otherwise `replaceAll()` replaces everything and resets invalid values to their defaults. "Reset everything" asks for confirmation before it calls `replaceAll({})`.
- Section 13 of that doc (profile switch can drop a delayed change) still matches the code: `ggFlushPrefs` runs only on window close.

## Known gaps

- A switch or new profile reloads the page without flushing delayed writers (see above).
- An OS sign-out or shutdown may lose a change made just before (ux-ui-settings.md §13).
- `PATCH` replaces the whole document, so if two windows save at once, the last one wins **(unverified whether more than one window can exist)**.

## Related docs

- [../areas/ux-ui-settings.md](../areas/ux-ui-settings.md), [../areas/ux-ui-theme.md](../areas/ux-ui-theme.md), [../areas/ux-ui.md](../areas/ux-ui.md)
- [../contracts/review-filters-views-publishes.md](../contracts/review-filters-views-publishes.md) (§2 filters, §3 saved views), [../contracts/group-reveal-export-highlights.md](../contracts/group-reveal-export-highlights.md)
- [../agents/concepts.md](../agents/concepts.md) (profiles, saved views and highlights)
- [data-model.md](data-model.md), [database.md](database.md)

## Deleting a profile

`src/profiles/remove.ts` `removeProfile()` (and `POST /profiles/:id/delete`) marks a profile in one transaction: `deletedAt` set, preferences and recent items cleared, taken off its tasks, its GitHub match removed, and the login taken out of what each link last agreed on (`src/tasks/sync/forget.ts`), so nothing waits to be sent. The row and its name stay. The last profile in use can't be deleted, REST can't delete one or set the mark, and a deleted one can't be changed. Lists use `IN_USE` (`src/profiles/index.ts`); `/api/profiles` itself returns deleted ones too, so a caller adds the filter. `profileUsage()` counts what a profile is used by. Names are unique among the profiles in use: the collection's check, and the partial index `profiles_name_in_use_idx`, which the schema snapshots don't know.
