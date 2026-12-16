# Frontend: pages, shell and client state

The product UI: Next.js App Router pages under `src/app/(frontend)/`, the shared shell, and the components in `src/components/app/`, `src/components/setup/`, and `src/components/tasks/`. This page is a map of where things live, not a list of every component. Checked against the code at v1.4.2 (2026-12-15).

## Main files and entry points

| File | What it does | Who calls it |
|---|---|---|
| `src/app/(frontend)/layout.tsx` | Root layout. Reads the current profile's preferences on every request (`dynamic = 'force-dynamic'`), so the first paint has the right theme, density and motion. Sets the debug switch (`setDebugLogging()`). Wraps everything in `PrefsProvider` and `AppFrame` | Next.js, for every page in the group |
| `src/app/(frontend)/styles.css` | App CSS: design tokens, Classic 2000s desktop styles, Unreal Tournament ’99 **Tournament** styles (**Gold (Olive)** & **Ice (Blue)**), Modern flat styles, `data-density` and `data-motion` rules, shared classes (`gg-link`, `gg-skip`, `gg-debug`, ...) | imported by the layout |
| `src/prefs/theme.ts` | **The Mantine themes**: `createTheme()` for Modern (`theme`), Classic (`classicTheme`), and Tournament (`tournamentTheme`), fonts, sizes, `focusRing: 'always'`, `respectReducedMotion`, component defaults | `src/prefs/PrefsProvider.tsx` |
| `src/prefs/PrefsProvider.tsx` | Client context `usePrefs()`. Owns `MantineProvider`, applies light/dark/system, UI style, Tournament color set (`gold`/`ice`), splash persistence (`rememberAppearance`), and saves changes through a save queue | the layout |
| `src/components/app/AppFrame.tsx` | The shell: sidebar nav (`NAV`), lazy-loaded `CommandPalette` (`Ctrl+K`, `@mantine/spotlight`), `ProjectSelector`, `ProfileFoot`, `ClassicStatusBar` (24 px status bar for Classic/Tournament), debug indicator, skip link, `SplitPane` around `<main>`, `ProfileGate` around the page | the layout |
| `src/components/app/SplitPane.tsx` | Resizable, collapsible side panel (`react-resizable-panels`). Below `DRAWER_BREAKPOINT` (1280 px) the panel becomes a drawer. Sizes saved per profile. `useLayoutShortcuts()`: `[` toggles the sidebar, `]` the page's right panel | `AppFrame` and detail pages |
| `src/components/app/EmptyState.tsx`, `FileThumb.tsx`, `ShortPath.tsx` | Shared look pieces from the 1.1 redesign: the empty-state block (`EmptyState`), a file's thumbnail by id (`FileThumb`, `firstFileId()`), and a shortened path with the full one on hover (`ShortPath`). `src/app/(frontend)/not-found.tsx` is the app's own Not found page | pages and browsers |
| `src/components/app/ColumnResizer.tsx` | Column resizing for every table in `main` and for the Files list header. A DOM pass adds a separator (`role="separator"`, arrow keys, Home or double-click to reset) to each heading but the last; `useGridColumns` and `GridColumnHandle` do the same for the CSS-grid Files list. Widths are the profile's `columns` pref, written as a `<style>` rule during render so the first paint has them (`columnsCss`). A press without movement, or with another mouse button, saves nothing; saving is on pointer-up. Each heading gets an `aria-label` of its own words so the separator inside it does not change its name | the layout (`<ColumnResizer />`), `FileBrowser` |
| `src/components/app/ProfileGate.tsx` | "Who is using GameGrid?" picker at launch when there are two or more profiles; `ProfileBar` to switch or create | `AppFrame` |
| `src/components/app/runtimeActivity.tsx` | Tells the job queue what the user is doing: `POST /runtime/activity` (modal open, input bursts) and `POST /runtime/focus` (`FocusReporter`, `useVisibleFiles()`) | `AppFrame`, file page, file browser |
| `src/components/app/useRuntimeEvents.tsx` | One shared `EventSource('/runtime/events')` per page; handlers get a `reconnected` event and refetch | `FileBrowser`, `RuntimeStatus`, `OverviewRefresh`, `GitRepos`, `SourceLinked` |
| `src/components/app/SourceLinked.tsx`, `sourceLinks.ts` | The "linked" badge beside a source's status on `/sources` (passed to `RuntimeStatus` as `beside`). `summariseLinks()` turns the source's `git-repos` rows (`linksUrl()`: only those with a confirmed `githubRepo`) into the word, the label naming service and repository, and the anchor: the repository's card (`repoCardId()`) or the Git repositories heading (`GIT_SECTION_ID`). Reloads on this source's `sourceStatus` event, `reconnected`, and `LINKS_CHANGED`, which `GitRepos` sends after a link or unlink. An origin suggestion is not a link. `LINK_SERVICES` is where another service goes | `sources/page.tsx` |
| `src/components/app/serverHelpers.tsx` | Server-side helpers for pages: `currentProjectId()`, `currentProject()`, `currentProfileId()`, `currentPrefs()`, `loadTaskData()`, `loadProjectTrackerInfo()`, `loadNotes()`, `fieldDefsFor()`, `explain()` | most pages and server actions |

## Screens

All pages are server components with `dynamic = 'force-dynamic'`. Nav order comes from `AppFrame.tsx` `NAV`.

| Route | Page file | Main pieces |
|---|---|---|
| `/` Overview | `page.tsx` | Per-source counts by class (Payload `count`), `RuntimeStatus`, `OverviewActionPanels` (`Action Needed`, `Ready to Approve`, `My Assigned Tasks`), `HealthSummary`, `OverviewRefresh` |
| `/sources` | `sources/page.tsx` | Folder list, `AddSourceForm` (POST `/api/folder-sources`), `SourceProject` (with `Unassigned` option and badge), `RemoveSourceButton` (inline-confirmed dry-run counts + safe DB removal via `/runtime/folder-sources/:id`), `RuntimeStatus` with Rescan and the `SourceLinked` badge, `GitRepos`, `GithubSignInState` |
| `/files` | `files/page.tsx` | `FileBrowser`: virtualized list (`@tanstack/react-virtual`) in a flex layout, header-sorted columns including Modified, view-level `groupSpriteSets` (`src/lib/spriteSets.ts` + `SpriteSetFlipbook.tsx`), `FilterBar`, `FolderTree` (with honest retry), `SavedViews` (carries Refresh), `SelectionBar` (Create asset, Add version, Link to task, Compare); data from `browserActions.tsx` |
| `/files/[id]` | `files/[id]/page.tsx` | `FileTabs` (preview and change history), `PreviewWithPrefs`, `TaskList` & `FileTaskLink` (`TaskPicker`) at top of side pane, `TagEditor`, `NamingSection`, `LinkedFiles`, `OpenReveal`, `QuakeFactsCard`, `GodotFactsCard`, `GameMakerCard`, `UnrealFactsCard` (raw analyzer JSON folded under Technical details), `UsesPanel` and `UsedByPanel` (`ReferencePanels`), Quake links, `FocusReporter` |
| `/files/[id]/used-by` | `files/[id]/used-by/route.ts` (GET `?after=&limit=`, handler in `src/preview/usedBy.ts`) | `UsedByMore`: the next page of the Used by list |
| `/assets`, `/assets/[id]` | `assets/...` | Asset table & pipeline step matrix (`?view=matrix`, `AssetMatrix` with roving keyboard focus and 1-click **"Generate steps"**); asset detail with `AssetForm`, `NewVersionForm`, `NoteThread`, `TaskList` |
| `/versions`, `/versions/[id]` | `versions/...` | Unified Filter Harness `VersionsView` (`FilterBar`); detail with `VersionPreview` (inline `PreviewWithPrefs`, multi-file switcher and 1-click inline `CompareWithPrefs` toggle against `v(n-1)`), `BudgetStrip`, `ReviewPanel`, `PublishPanel`, `VersionFiles`, `NoteThread` |
| `/review`, `/review/[id]` | `review/...` | Screening-room Review Queues (`ReviewQueueList`, `ReviewQueuePlayer` with `A`/`N`/`C`/`J`/`K` shortcuts, `perfect-freehand` SVG draw-over `AnnotationOverlay`, 3D camera pose bookmarks & media timecode pins) |
| `/readiness` | `readiness/page.tsx` | `ReadinessView`: level/scene dependency approval %, budget violation flags, UE World Partition OFPA counts, stale/missing ref checks, and 1-click **"Send unapproved to Review Queue"** |
| `/compare` | `compare/page.tsx` | Two previews (`CompareWithPrefs`) and a metadata diff (`metadataDiff.ts`) |
| `/tasks`, `/tasks/mine`, `/tasks/[id]` | `tasks/...` | `TasksWorkspace` (`NewTask` online-first create default + `RepoLabelPicker` + `TaskBrowser` list/board with `SyncBadge` Tracker column and quick filters, inline status/assignee edits, state in the URL), `TaskDetail` with `TrackerCard` (PR state/review/checks, `waitingUntil`, `queuedResend`), `BlockedByControl`, `RepoLabelPicker`, `LocalOnlyMilestoneNotice` (`Send milestone to <tracker> first`), `NoteThread` (with per-note `Comment on <tracker>` opt-in, sync badges, conflict/delete choices and mention-safe `Quote` via `commentSyncView.ts`), `SendDock` (`SendButton` and `TaskSync` counting field and comment sends/conflicts/holds), `TaskChangeLog` (including read-only `Issue history from <Tracker>`), and `ReplacedDescription` |
| `/milestones`, `/milestones/[id]` | `milestones/...` | Grouped milestone list (`MilestonesView`) and detail with `MilestoneProgress`, `MilestoneTimeline` (SVG schedule bars), `TaskMiniList`, and `MilestoneSyncActions` (`milestoneWriteView.ts`) |
| `/audits` | `audits/page.tsx` | `AuditsView` (`naming`, `portability`, `duplicates`, `large-files`, `budgets`, `missing-references`, `possibly-unused`, `stale-exports`), `AuditResults`, `WaiversPanel` |
| `/history` | `history/page.tsx` | `RecentChanges` and `HistoryList` (`/runtime/history`) |
| `/settings` | `settings/page.tsx` | `SettingsForm`: profiles, appearance (theme, style, Tournament color set), density, motion, units, file browser, 3D viewport, local projects (`LocalProjects` with `"Really Delete?"` recreating empty `"My project"`), tasks/pipeline templates, naming, game budgets (`BudgetSettings`), Quake palette, field definitions, highlights, GitHub (`GithubConnect`), diagnostics, credits and notices |
| `/setup` | `setup/page.tsx` | `SetupWizard`, `ProfileStep` (profile name, theme, style, Tournament color set, density), `ProjectStep`, `EngineStep`, `SummaryStep` |
| `/posters/[id]` | `posters/[id]/page.tsx` | `PosterHost` only. For the hidden poster window: `AppFrame` renders it bare, with no shell, profile gate or nav |

The Payload admin (`/admin`) is in the `(payload)` group, not in the nav.

## How data flows

1. **Reads on the server.** Pages call Payload's Local API via `getAppPayload()` (`src/lib/getAppPayload.ts`) and React `cache()` request helpers (`src/lib/workspaceContext.ts`: `getRequestProject`, `getRequestProfile`) plus helpers in `src/model`, `src/tasks/query.ts` and `src/preview`. The current project comes from the profile's preferences (`serverHelpers.tsx` `currentProjectId()`), not from the URL. The file page uses `src/preview/filePage.ts`, which mounts its own `FileAccess` per request instead of the shared one (comment in that file explains the `instanceof` problem it avoids).
2. **Writes from pages** go three ways:
   - **Server actions**: `'use server'` files in `src/components/app/`: `assetActions.tsx`, `auditActions.ts`, `browserActions.tsx`, `debugActions.ts`, `definitionActions.tsx`, `entityActions.tsx`, `noteActions.tsx`, `projectActions.tsx`, `reviewActions.tsx`, `tagActions.tsx`, `taskSettingsActions.ts`.
   - **GameGrid routes** with `fetch`, for example `taskApi.ts` `apiSend()` and `moveTask()` (`/runtime/tasks/:id/move`), naming and palette settings (PUT), audits, task connections, GitHub sign-in, rescan.
   - **Payload REST** with `fetch`: `/api/folder-sources`, `/api/profiles`, `/api/projects`, and `src/prefs/storage.ts` `savePrefs()` (PATCH `/api/profiles/:id` with the whole preferences object, `keepalive: true`).
   All of these must pass the same-origin checks in [http-routes.md](http-routes.md).
3. **Live updates.** `useRuntimeEvents()` turns SSE events into callbacks. `OverviewRefresh` and `ProjectSelector` call `router.refresh()` so server components re-render; `FileBrowser` refetches its rows.
4. **Client state.**
   - Preferences (theme, density, motion, panel sizes, viewport options, current project, saved views): `usePrefs()`, stored on the profile document. `PrefsProvider` queues saves (`saveQueue.ts`), flushes pending ones on `window.ggFlushPrefs()` before the desktop window closes, and shows `saveError` when a save fails.
   - Filters and views: in the URL query (`src/prefs/filterState.ts` `readFilter()`, `writeFilter()` for files; `TaskBrowser.tsx` `readTaskState()`, `writeTaskState()` for tasks, including `?q=` for `TaskSearch`).
   - The profile choice: a cookie (`PROFILE_COOKIE`), set by `/profiles/current`.
   - Everything else is React component state. There is no global store library.
5. **Desktop-only actions.** `OpenReveal` calls `window.gamegrid.openFile()` / `revealFile()` from `electron/preload.ts`. The page passes a file id only; it never sees a path. The buttons are hidden in a plain browser.

## Invariants and limits

- **No paths in the UI.** Pages work with ids and root-relative paths. OS paths stay in Electron main (see [runtime.md](runtime.md), `/files/:id/os-path`).
- **Code files are never listed or previewed.** The file browser server action skips them (`browserActions.tsx` header); the byte routes refuse them.
- **Engine files are hidden by default, not dropped.** `browserQuery()` and `browserTree()` leave out files an engine writes by itself unless the profile's `fileBrowser.showEngineFiles` is on (the "Show engine files" checkbox under the filters, also in Settings). The page says how many it left out. See [engine-files.md](engine-files.md).
- **No file system access here.** No page or component imports `fs`; file bytes come from the routes in [runtime.md](runtime.md). Enforced by `npm run check:fs-boundary`.
- **One event stream per page**, because the server allows `MAX_SUBSCRIBERS` = 16 streams (comment in `useRuntimeEvents.tsx`).
- **Preferences never block start-up**: if reading the profile fails, the layout falls back to defaults (`layout.tsx`).
- Layout: `DRAWER_BREAKPOINT` = 1280 px. The poster page gets no shell and does not resume paused work (`useShellPauseGuard` is off on `/posters/`).

## How it is tested

- E2E suites (`tests/e2e/areas.json` `suites`): `shell` (`layout`, `shell-keys`, `ux`, `theme-readability` across Classic/Tournament Gold & Ice/Modern light & dark), `files` (`back-to-files`, `browse-extras`, `engine-files`, `godot-links`, `naming-audits`, `overview-counts`, `samples`), `viewer` (`audio`, `godot-material-shader`, `preview`, `quake-*`, `render-idle*`, `viewport`, `viewport-reset`), `tasks` (`git`, `git-root`, `github-signin`, `github-write`, `github-hybrid`, `review`, `tasks-github`, `tasks-t1`), `settings` (`quake-palette`, `third-party-notices`), `smoke` (`top5`, `v1-complete`).
- Unit and integration: `tests/int/ui-*.int.spec.ts` (forms, GitHub, GitHub comments, task sync, naming, new version, Quake facts, review fixes including the 1280 px breakpoint and modal pause, source actions, tasks, task panel, tracker card, version preview, notices, top-5, app version), `tests/int/classic-theme.int.spec.ts`, `tests/int/splash-assets.int.spec.ts`, `tests/int/github-confirm-theme.int.spec.ts`, `tests/int/prefs.int.spec.ts`, `tests/int/prefs-save-queue.int.spec.ts`, `tests/int/prefs-flush-registry.int.spec.ts`, `tests/int/filter-state.int.spec.ts`, `tests/int/saved-views-menu.int.spec.ts`, `tests/int/overview-signature.int.spec.ts`, `tests/int/profiles.int.spec.ts`.

## Known gaps

`docs/areas/ux-ui.md` was written before the code. Where the code differs:
- Routes are flat (`/files`, `/assets`, `/tasks`, ...), not `/p/[project]/...`. The project is chosen in the sidebar and kept in the profile's preferences.
- The nav includes Overview, Sources, Files, Assets (with Pipeline Matrix view), Versions, Review, Readiness, Tasks, My tasks, Milestones, Audits, Recent changes, Settings. There is no Dashboard widget grid or Notes inbox: `react-grid-layout`, `recharts`, and `@tanstack/react-table` are not dependencies (whereas `@mantine/spotlight` powers the lazy `Ctrl+K` Command Palette in v1.3.0, and review playlists live under `/review`).
- The shell is not Mantine `AppShell`; it is `AppFrame` with `SplitPane`. There is no jobs drawer; source status shows in `RuntimeStatus`.
- No first-run `Stepper`; folders are added with `AddSourceForm` (a typed path, no native picker).
- A task board exists (`TaskBoard.tsx`); §5.8 called it post-v1.
- Notes use Tiptap (`RichTextEditor.tsx`), as proposed.

`docs/areas/ux-ui-theme.md` proposed the theme at `src/theme/theme.ts`, passed to `MantineProvider` in `layout.tsx`. It is at `src/prefs/theme.ts` and the provider is in `PrefsProvider.tsx`. The `theme.ts` header still says "the server layout can pass it", but the client provider imports it directly.

Per-component behaviour (sorting, grouping, drag on the board) was not traced for this map **(unverified beyond the files named)**.

## Related docs

- [../areas/ux-ui.md](../areas/ux-ui.md), [../areas/ux-ui-theme.md](../areas/ux-ui-theme.md), [../areas/ux-ui-settings.md](../areas/ux-ui-settings.md)
- [http-routes.md](http-routes.md), [runtime.md](runtime.md), [prefs-and-profiles.md](prefs-and-profiles.md), [tasks.md](tasks.md), [naming-and-audits.md](naming-and-audits.md), [desktop.md](desktop.md)
- [../integrations/github-tasks.md](../integrations/github-tasks.md), [../contracts/step-7-preview.md](../contracts/step-7-preview.md) (§4 app shell)
