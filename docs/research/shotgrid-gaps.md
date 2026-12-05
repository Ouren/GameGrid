# ShotGrid / Flow Production Tracking: feature gap list (Part 1)

> **Status (2026-12-05): historical pre-1.0 research (written 2026-11-24).** Do **not** read the `GameGrid status` column below as current: proposals 1–8 in Part 4 (version review status, stacked filters, saved views, published outputs, group-by, open/reveal, Markdown review summary export, conditional highlights), plus tasks, milestones, naming/audits, engine viewers and two-way GitHub issue & comment sync, shipped across 1.0–1.2. For what GameGrid currently ships, see [../status.md](../status.md) and [../architecture/README.md](../architecture/README.md).

Clean-room research for GameGrid v1. Public sources only (Autodesk help pages, tutorials, release notes, and product pages). Everything is paraphrased in our own words. No ShotGrid or Toolkit code, UI layout, icons, names or images are reused. "ShotGrid" is named only as the reference point.

GameGrid v1 baseline assumed: single user, local folders, no cloud, no login, no code-file parsing, notes threaded only.

Status key: **none** = GameGrid v1 cannot do it at all; **partial** = a limited version is planned or possible.
Priority key (for a single-user, local-first games tracker): **high / med / low**.

## Part 1: Projects, assets, shots, versions, publishes, tasks, notes, playlists and review

| # | Feature (our wording) | Why a games user cares | GameGrid status | Source | Priority |
|---|---|---|---|---|---|
| 1 | Version history per asset, with a "latest version" pointer and older versions kept | A character or level model changes many times; the user needs to see what changed and roll back | partial (v1 has versions in the asset detail and version compare) | https://help.autodesk.com/cloudhelp/ENU/SG-Supervisor-Artist/files/sa-review-approval/SG_Supervisor_Artist_sa_review_approval_sa_review_workflow_html.html | high |
| 2 | Publish record: a file on disk registered as a named output with its path, version number and author, that others can load later | Games ship exported files (textures, meshes, caches); knowing which export a build used is critical | partial (files and checksums are tracked; no explicit "published output" concept) | https://help.autodesk.com/cloudhelp/ENU/SG-Tutorials/files/SG_Tutorials_tu_client_side_html.html | high |
| 3 | Per-version review status (pending, needs changes, approved, no action needed) | Lets a solo developer mark which builds are ready and which need rework | none | https://help.autodesk.com/cloudhelp/ENU/SG-Supervisor-Artist/files/sa-review-approval/SG_Supervisor_Artist_sa_review_approval_sa_review_workflow_html.html | high |
| 4 | Playlist: an ordered list of versions grouped for one review session (for example, "this week's build") | Lets a user step through a set of assets or a build in order before sign-off | partial (planned as playlists with a review mode in ux-ui.md; not in the shell yet) | https://knowledge.autodesk.com/support/shotgrid/learn-explore/caas/CloudHelp/cloudhelp/ENU/SG-Supervisor-Artist/files/sa-review-approval/SG-Supervisor-Artist-sa-review-approval-sa-media-app-playlists-html-html.html | high |
| 5 | Review notes attached to a specific version, with a short written note per version inside a playlist run | Keeps feedback tied to the exact build it refers to | partial (threaded notes exist; no per-version-in-playlist binding yet) | https://knowledge.autodesk.com/support/shotgrid/getting-started/caas/CloudHelp/cloudhelp/ENU/SG-Tutorials/files/SG-Tutorials-tu-review-process-html-html.html | high |
| 6 | Notes jump to a timecode or frame, with a reference to the place in the media | Games animation and VFX bugs are frame-specific; "frame 12 of 40" saves time | partial (ux-ui.md allows frame and animation context on notes; not built) | https://knowledge.autodesk.com/support/shotgrid/learn-explore/caas/CloudHelp/cloudhelp/ENU/SG-RV/files/rv-manuals/SG-RV-rv-manuals-rv-live-review-html-html.html | med |
| 7 | Drawing annotations over a frame (markup) that stays with the note | Lets a user point at the exact pixel or mesh area; very useful for textures and UI | none (ux-ui.md lists it as after v1) | https://knowledge.autodesk.com/support/shotgrid/learn-explore/caas/CloudHelp/cloudhelp/ENU/SG-RV/files/rv-manuals/SG-RV-rv-manuals-rv-live-review-html-html.html | med |
| 8 | Side-by-side or wipe compare of two versions, with synced playback | Checks a re-export against the previous one at a glance | partial (version compare is in ux-ui.md scope; not built) | https://help.autodesk.com/cloudhelp/ENU/SG-Tutorials/files/SG_Tutorials_tu_collaborative_review_html.html | med |
| 9 | Ghost or onion-skin view of neighbouring frames while annotating | Shows motion changes across frames in sprite and animation work | none | https://community.shotgridsoftware.com/t/rv-2025-0-0-release-is-available/20297 | low |
| 10 | Export a review summary (notes and status per version) for a person without the app | A solo user sends a sign-off summary to a publisher or contractor | none | https://knowledge.autodesk.com/support/shotgrid/getting-started/caas/CloudHelp/cloudhelp/ENU/SG-Tutorials/files/SG-Tutorials-tu-review-process-html-html.html | med |
| 11 | Tasks linked to assets or versions, with status and due date | Ties a "fix this rig" task to the exact asset that needs it | partial (tasks are in v1 scope as a list and table; linking to versions is planned) | https://help.autodesk.com/cloudhelp/ENU/SG-GetStarted/files/gs-automotive/SG_GetStarted_gs_automotive_gs_interface_html.html | high |
| 12 | Shot or sequence grouping of assets and versions | Maps to game levels, scenes or cutscenes; useful for grouping by milestone | none (out of v1 scope: "shot or sequence breakdown screens") | https://blogs.autodesk.com/design-studio/2023/03/21/making-it-simple-flow-production-tracking-101/ | low |
| 13 | Notes mention other people and notify them | Only useful with more than one user | none (single-user, out of scope) | https://help.autodesk.com/cloudhelp/ENU/SG-Tutorials/files/SG_Tutorials_tu_collaborative_review_html.html | low |
| 14 | Client or external review site with login-free access | Only useful when sharing with outside people; GameGrid v1 has no cloud or sharing | none (out of scope) | https://knowledge.autodesk.com/support/shotgrid/learn-explore/caas/CloudHelp/cloudhelp/ENU/SG-Producer/files/pr-reviews/SG-Producer-pr-reviews-pr-client-review-shotgun-html-html.html | low |
| 15 | Live shared review sessions with several people in one player | Multi-user; out of scope for v1 | none | https://knowledge.autodesk.com/support/shotgrid/learn-explore/caas/CloudHelp/cloudhelp/ENU/SG-RV/files/rv-manuals/SG-RV-rv-manuals-rv-live-review-html-html.html | low |

### Notes on sources

- URLs are the ones the search returned. Some help pages are about four years old, so menu names may have changed. Re-check before writing user-facing copy.
- A 2026 Autodesk blog post on the new review experience appeared only as a search title. It was not read, so none of its features are claimed here.
- RV 2025.1.0 release notes mention a known issue with EXR frame-mode annotations. Not relevant to v1; recorded only as context for row 7.

## Part 2: Pages and fields, reports, schedules, time, permissions, automation, integrations, media

Written in our own words from public Autodesk help pages and blogs only. No code, UI layout, icons or images were copied. Status is GameGrid's current spec (docs/areas/ux-ui.md, ux-ui-settings.md), not shipped code. Priority is for a single-user, local-first games tracker.

| # | Feature (own words) | Why a games user cares | GameGrid status | Source | Priority |
|---|---|---|---|---|---|
| 1 | Custom fields defined per project, shown as columns | Games need their own metadata (platform, build, engine, milestone) | partial (custom JSONB fields in table, basic editor planned) | https://help.autodesk.com/cloudhelp/ENU/SG-Administrator/files/ar-get-started/SG_Administrator_ar_get_started_ar_fields_html.html | high |
| 2 | Stacked filters with any/all logic and "not" toggles | Find "all unfinished textures for PS5" quickly | partial (filter chips planned; no and/or or not logic in spec) | https://help.autodesk.com/cloudhelp/ENU/SG-Producer/files/pr-project-tracking/SG_Producer_pr_project_tracking_pr_advanced_filtering_html.html | high |
| 3 | Saved views that store columns, filters and sort together | Return to the same working view each session | partial (saved views and saved-filter list in spec; column state not explicit) | https://help.autodesk.com/cloudhelp/ENU/SG-GetStarted/files/gs-games/SG_GetStarted_gs_games_gs_games_customize_html.html | high |
| 4 | Group rows by a field | Browse assets by type, status or engine | none | https://help.autodesk.com/cloudhelp/ENU/SG-GetStarted/files/gs-games/SG_GetStarted_gs_games_gs_games_customize_html.html | med |
| 5 | Conditional formatting rules on columns or rows (e.g. highlight overdue) | Spot late tasks and broken assets at a glance | none | https://help.autodesk.com/cloudhelp/ENU/SG-Administrator/files/ar-get-started/SG_Administrator_ar_get_started_ar_best_practices_html.html | med |
| 6 | Dashboard built from widgets and charts | Overview of status, scan health, recent work | partial (React Grid Layout + Recharts in step 9) | https://help.autodesk.com/cloudhelp/ENU/SG-GetStarted/files/gs-games/SG_GetStarted_gs_games_gs_games_customize_html.html | med |
| 7 | Resource or capacity view for planning | Less useful for one person; useful if the user has several projects | none | https://help.autodesk.com/cloudhelp/ENU/SG-GetStarted/files/gs-games/SG_GetStarted_gs_games_gs_games_customize_html.html | low |
| 8 | Schedules and Gantt-style timeline for tasks | Plan milestones (alpha, beta, gold) against dates | none (tasks have due dates only) | https://help.autodesk.com/cloudhelp/ENU/SG-Tutorials/files/SG_Tutorials_tu_schedule_tips_html.html | med |
| 9 | Time logs against tasks, with edit rights limited to own entries | Track effort on a solo project for estimates | none (out of v1 scope) | https://help.autodesk.com/cloudhelp/ENU/SG-Producer/files/pr-project-tracking/SG_Producer_pr_project_tracking_pr_time_logs_html.html | low |
| 10 | Role-based permissions (admin, manager, artist, vendor) | Not needed: one user, no login | none (by design) | https://help.autodesk.com/cloudhelp/ENU/SG-Administrator/files/ar-site-configuration/SG_Administrator_ar_site_configuration_ar_permissions_html.html | low |
| 11 | Event hooks: act on create, update, delete, and workflow changes | Auto-tag or notify when a version is approved | none | https://aps.autodesk.com/en/docs/webhooks/v1/reference/events/ | med |
| 12 | Outbound webhooks with retry and redelivery | Let scripts or local tools react to changes | none (a local event log would cover this) | https://help.autodesk.com/view/SGDEV/ENU/?guid=SGD_we_webook_guides_html | low |
| 13 | Public REST API for read and write | Scripts and a CLI for a local tracker | none (Local API only; not public) | https://aps.autodesk.com/en/docs/webhooks/v1/reference/events/ | med |
| 14 | Publish and load versions of files across apps (desktop launcher hub) | Track which build of a file each tool produced | none (out of v1 scope; engine parsers cover metadata) | https://help.autodesk.com/cloudhelp/ENU/SGD-Pipeline-Integration-Components/files/pc-toolkit-apps/SGD_pc_app_launch_html.html | low |
| 15 | Launch an app with project context from the tracker | Open a file in the engine from the asset page | none (could be a later "Show in folder / open with" action) | https://help.autodesk.com/cloudhelp/ENU/SGD-Pipeline-Integration-Components/files/pc-toolkit-apps/SGD_pc_app_launch_html.html | med |
| 16 | Thumbnails for records, with placeholder while generating and a manual refresh | Visual browsing of sprites and models | partial (thumbnail pipeline in step 5; placeholder state in spec) | https://help.autodesk.com/cloudhelp/ENU/SG-Supervisor-Artist/files/sa-review-approval/SG_Supervisor_Artist_sa_review_approval_sa_overlay_player_html.html | high |
| 17 | Playlists for review, optionally tied to a milestone | Build a review set for a build or a playtest | partial (playlists and review mode in spec; milestone link not) | https://help.autodesk.com/cloudhelp/ENU/SG-Supervisor-Artist/files/sa-review-approval/SG_Supervisor_Artist_sa_review_approval_sa_review_workflow_html.html | med |
| 18 | Side-by-side and overlay compare of two versions | Compare two builds of a sprite or model | partial (compare view in step 7) | https://blogs.autodesk.com/media-and-entertainment/2026/06/29/new-review-and-collaboration-tools-in-flow-production-tracking/ | med |
| 19 | Notes and annotations attached to a version | Keep feedback next to the thing it describes | partial (threaded notes; drawing out of v1) | https://help.autodesk.com/cloudhelp/ENU/SG-Supervisor-Artist/files/sa-review-approval/SG_Supervisor_Artist_sa_review_approval_sa_overlay_player_html.html | med |
| 20 | Simple ordering, sorting by many columns at once | Sort by type then name | partial (multi-sort in spec) | https://help.autodesk.com/cloudhelp/ENU/SG-Producer/files/pr-project-tracking/SG_Producer_pr_project_tracking_pr_advanced_filtering_html.html | low |

### Notes on part 2
- Items 3, 5, 8 and 15 are not in GameGrid's spec at all, so they are the real gaps. Items 9, 10, 13 and 14 are deliberately out of v1 scope.
- Source quality is mixed. Some sources are dated (a desktop launch article about 277 days old; a webhook IP date already in the past). Autodesk's 2026 review post describes newer features that were not verified against the live product.
- Not found: details on Gantt charts specifically, and how custom fields interact with grouping and saved views. Left as unverified.

## UX proposals (not built; for the lead to decide)

Ranked by value for a single-user, local-first games tracker. Each is our own design.

1. **Review status per version** (gap P1-3, high): a small status on every version (pending, needs changes, approved) with a filter in the file browser. Uses the same icon-plus-word pattern as tag states, so colour is never the only signal.
2. **Stacked filters with all/any and "not"** (P2-2, high): extend the browser toolbar into removable filter chips with an all/any switch. The in-memory index in `browserActions.tsx` already filters server-side, so this is a query-shape change, not a rewrite.
3. **Saved views** (P2-3, high): store layout, sort, filters and folder under a name in the profile preferences (`fileBrowser` section gains `savedViews`). Cheap, because preferences are already per profile.
4. **Published-output record** (P1-2, high): let the user mark a version's file as "published" with a note, shown as a badge; needs a data-model decision from the lead.
5. **Group by field** (P2-4, med): group the list by type, status or source with collapsible headers (virtualised list needs group rows).
6. **Open with / show in folder** (P2-15, med): a detail-page action using an Electron IPC; the app never runs engine tools itself.
7. **Review summary export** (P1-10, med): a Markdown export of notes and statuses per playlist.
8. **Conditional highlights** (P2-5, med): optional rules such as "missing on disk" or "overdue", using the existing status triple (icon, word, colour).
9. **Gantt, time logs, roles, webhooks, live sessions, client sites** (low): out of v1 by design; revisit after v1.

## Part 2: Integrations

> Superseded by Part 2b below, which re-checks every row against sources and code and adds new rows. Kept for history.

Public sources only, described in our own words. Feature names here are ours, not Autodesk's. Status was checked against GameGrid's **code** (not its specs) while other sessions were still editing it; the app was not run. **done** would mean a user can do it today; no row is done. Priority is for a single-user, local-first, MIT games tracker. An earlier section in this file is also numbered "Part 2"; this one is the integrations audit. In the source column, `DEV` means https://developers.shotgridsoftware.com.

| # | Feature (our wording) | Why a games user cares | GameGrid status | Source | Priority |
|---|---|---|---|---|---|
| 1 | Keep a list of your own tools: which program opens which work, with a path for each OS, auto-detected or typed in, and a switch to turn each off | Engines and DCC tools often live in portable or custom folders | none (a file can only be opened with the OS default app or shown in its folder, in the desktop window only) | DEV/8085533c/ | high |
| 2 | Pick which installed version of a tool starts | Game projects are tied to an engine or DCC version; a wrong one can upgrade project files | none | DEV/d587be80/ | high |
| 3 | Different tool sets and launch arguments per project (the source also limits tools by user, which a single user doesn't need) | Each game may need its own engine and flags | none | DEV/8085533c/ | med |
| 4 | Jump between projects (recent first, type to filter) and start tools set up for the chosen one | Helps someone working on several games | none (the project picker is a plain list; there are no tools to start) | DEV/d587be80/ | med |
| 5 | Start a tool from the command line, naming the asset or folder to work on | Scripted shortcuts | none | DEV/425b1da4/ | low |
| 6 | Set up the environment, or use your own wrapper, before a tool starts. **Reference only:** it runs user code, which v1 rules out | A game may need plugin or asset-root variables | none | DEV/624f2593/ | low |
| 7 | Your own actions on selected records | Fits the tracker to a personal workflow. Sending data to a web address should not be required | none (only built-in selection actions) | DEV/67695b40/ | low |
| 8 | A link in a note or page opens a particular item or media in a desktop app. A link handler lets outside content trigger the app, so it must validate input strictly | Jumps from a note straight to the thing it describes | none | DEV/af0c94ce/ (also https://aswf-openrv.readthedocs.io/en/latest/rv-manuals/rv-user-manual/rv-user-manual-chapter-c.html) | med |
| 9 | A web page drives local tools through a desktop helper. **Reference only:** it needs a signed-in site and a local certificate | A desktop app can open things directly, with no bridge | none (open and reveal work only inside GameGrid's own window) | DEV/d587be80/, DEV/95518180/, DEV/1b9c259a/ | low |
| 10 | Report which references in a scene have a newer published version (the source can also update them). Ours should stay read-only and leave edits to the engine | Shows scenes still using old assets | none (some references are extracted; nothing compares them with newer versions) | DEV/tk-multi-breakdown2/tk-nuke.html, DEV/3c0c0ab6/ | high |
| 11 | See what a published file depends on | Helps prevent missing textures and broken links | partial (some Godot, OBJ, GameMaker and Unreal references are extracted; the file page shows raw metadata; no "used by" view; some Unreal paths stay unresolved) | DEV/d587be80/ | high |
| 12 | Publish history, newest by default, with older versions still loadable | Rolls back a bad export | partial (history and current/superseded shown within one version; only a checksum is kept, so overwritten content can't be recovered) | DEV/d587be80/ | high |
| 13 | Browse published items by asset and task, with thumbnails, type filters with counts and back/forward navigation | Finds the right asset in a large library | partial (the file browser has thumbnails, name search, a folder tree and a published filter) | DEV/d587be80/ | med |
| 14 | Load actions that depend on file type (such as import or link), with a default and multi-select | Different assets need different handling | none (only open and show in folder) | DEV/d587be80/ | med |
| 15 | Bring outputs in to publish: drop or browse for files, or collect them from a creation app; choose steps, check first, keep a log | Means fewer manual steps | partial (one indexed file of a version can be marked published, with presence and checksum checks; no drop, collector or log) | DEV/d587be80/ | med |
| 16 | Rule-based asset checks that list the failing items, with rules that can depend on others (the source can also auto-fix; ours would not) | Catches bad assets before they are published | none (analysis adds some tags, such as missing textures; there is no rule engine) | DEV/tk-multi-data-validation/using_the_app.html | high |
| 17 | Thumbnail and description on published items, including a screen-area capture | Makes an export recognisable at a glance | partial (version thumbnail field and description, publish note; no capture) | DEV/d587be80/ | med |
| 18 | One review entry linking several published files, with review media (the media handling relies on a server) | Reviews a character's exports together | partial (a version can hold several published files; review status is separate) | DEV/b867b4b0/, DEV/d587be80/ | med |
| 19 | A sidebar inside the creation app showing the current item. Set the active task so later publishes attach to it, and switch it without opening a file | Gives context without leaving the tool | none (no plugins, no active-task idea, and publishes have no task link) | DEV/d587be80/, DEV/9a736ee3/ | med |
| 20 | One page per item with an activity feed (notes, reviews, publishes), related-item tabs and fields | Shows the whole story of an asset in one place | partial (asset and version pages have fields, threaded notes, tasks and links; no combined feed) | DEV/d587be80/ | high |
| 21 | A "my current work" page: open tasks, recent publishes, note threads | Gives a daily starting point | none (the task list filters by status only) | DEV/d587be80/ | med |
| 22 | Sort, filter and saved presets for side lists such as tasks and notes | Keeps long lists usable | partial (task status and version filters; saved views only in the file browser) | https://community.shotgridsoftware.com/t/a-new-version-of-tk-multi-shotgunpanel-has-been-released/14147 | low |
| 23 | Open work by task or asset, listing working and published files and earlier versions | Opens the right file without hunting through folders | none (browsing is by folder; no working-file concept) | DEV/9a736ee3/ | med |
| 24 | Guided "save as next version". **It writes into user folders**, which GameGrid v1 does not do | Avoids overwriting earlier work | none | DEV/9a736ee3/ | low |
| 25 | Your own naming and folder patterns, with number padding, optional parts and allowed characters. The pattern syntax must be our own design | Consistent names make exports findable and checkable | none | DEV/82ff76f7/ | high |
| 26 | Private checkpoints of work in progress that can be restored. Our restore should write a new copy | Gives a safety net between publishes | none (recent git commits are listed read-only) | DEV/233f8961/ (history view: https://github.com/shotgunsoftware/tk-multi-snapshot/wiki/Release-Notes, marked outdated) | med |
| 27 | Plugins inside creation apps and engines. Example from Epic's docs, labelled beta: publish from the asset menu, FBX loading, a sidebar | Puts publishing and loading where the work happens | none (engine support only reads files) | https://dev.epicgames.com/documentation/unreal-engine/using-unreal-engine-with-autodesk-shotgrid | med |
| 28 | Send a review set to a separate desktop player, using local media when present | Allows review in a better player | none (no review sets yet) | https://help.autodesk.com/cloudhelp/ENU/SG-Tutorials/files/SG_Tutorials_tu_collaborative_review_html.html | low |

### Top 5 to build next

Sizes are rough: M is about one session's wave of work.

| Rank | Build | One-line reason | Size | Owner |
|---|---|---|---|---|
| 1 | "My tools": choose which program and version opens an asset (rows 1, 2) | Most of the launcher value on top of the existing open-by-file-id bridge, with no DCC plugin | M | Connections/Online, with UX/UI |
| 2 | Read-only reference report with "uses" and "used by" (rows 10, 11) | Builds on reference data the analyzers already partly extract; unresolved paths are shown as unresolved | M | Engine-specific File Types, with UX/UI |
| 3 | Opt-in local copy of each published file, restored to a new file (rows 12, 26) | A publish keeps only a checksum, so overwritten content is lost; needs disk-use and cleanup rules | M | File IO |
| 4 | Current-work home page with an "I'm working on this" pin and recent activity (rows 19-21) | Gives much of the sidebar's value with no host plugin | M | UX/UI |
| 5 | Read-only checks: our own naming patterns plus asset hygiene rules with a failing-file list (rows 16, 25) | Catches misnamed files and missing textures before publishing, with no user scripts or auto-fix | M | File IO, with Building/Mastering |

### Guard rails for anything built from this list

- Tool launching uses a program the user chose, an argument array and no shell, and keeps the existing refusal to open code files. Opening an engine project can run that project's own tool scripts, so the UI should say so.
- No user hook scripts or per-app override code in v1. No feature may follow references into script, shader or other code files.
- Nothing proposed here needs cloud or sign-in. The user limits in row 3, rows 9 and 28, and the media handling in row 18 describe server-based behaviour for reference only.
- Plugins are a separate licensing decision for the owner and would sit outside the MIT core. A Blender add-on using Blender's Python API is generally expected to be GPL-compatible, an Unreal plugin falls under Epic's EULA and needs per-version builds, and other vendors' SDK terms have not been reviewed.

### Coverage and source limits

- **The guide URL the owner gave could not be read.** It returns Autodesk's "Page Not Found" page, and guessed static-help paths returned 404. The user guide at DEV/d587be80/ was used instead; we could not confirm it is the same page.
- Pages were read through a fetch tool that returns a model's rendering, not the raw text. A second pass checked rows against that rendering. Some Autodesk developer pages say they are moving to a new help centre, so these links may stop working.
- Other pages not read: a guessed data-validation usage page (404), an Alias scene-reference page (503), a guessed scene-reference app help page (404), and the panel project's wiki subpages. A Flame help page loaded with only headings.
- **Thin or not researched:** per-app detail for Maya, Houdini, Nuke, Photoshop, 3ds Max, After Effects, MotionBuilder, Flame, Unity, Godot and GameMaker (the only per-app row is Unreal's); pipeline configuration beyond naming and folder patterns (per-project setup, versioning, updates and rollback); integration logs, cache and troubleshooting; first-run setup and updates. No claim is made about these.
- Rows 1-5 overlap the launcher rows in the earlier Part 2, rows 12 and 15 overlap Part 1 rows 1-2, and row 28 overlaps its playlist rows. Some statuses in those earlier sections are older than the code now (for example review status and publish records); they were not edited here.

## Part 2b: Integrations (verified)

Each row comes from public vendor and community pages, and every feature is described in our own words. GameGrid status was checked by reading the code (paths in the Evidence column), not by running the app.

Shorthand: `DEV/` = https://developers.shotgridsoftware.com. `IUG` = https://help.autodesk.com/view/SGDEV/ENU/?contextId=SA_INTEGRATIONS_USER_GUIDE (the integrations user guide). `WN/` = https://help.autodesk.com/cloudhelp/ENU/SG-Whats-New/files/WN-product-update/. `UNITY/` = https://docs.unity3d.com/Packages/com.unity.integrations.shotgrid@1.1/manual/. `EPIC` = https://dev.epicgames.com/documentation/unreal-engine/using-unreal-engine-with-autodesk-shotgrid.

| # | Feature (our wording) | Why a games user cares | GameGrid status | Evidence (short file paths) | Source | Priority |
|---|---|---|---|---|---|---|
| | **Launching tools** | | | | | |
| 1 | Own list of external tools with per-OS paths, auto-detect, disable | Opens the right editor, DCC or image tool from an asset | none | electron/main.ts:301-334 (OS default app only); no tools key in prefs/schema.ts or SettingsForm.tsx | DEV/8085533c/ | med |
| 2 | Pick which installed version of a tool to launch | Projects pin engine or Blender versions | none | electron/main.ts:330 shell.openPath only | IUG | low |
| 3 | Per-project tool sets and per-OS launch arguments | Each project shows only its own tools | none | ProjectSelector.tsx, projectActions.tsx (no tool fields); no spawn with args | DEV/8085533c/ | low |
| 4 | Project switcher: recent first, type to filter, launch tools for the project | Faster with many projects | partial | ProjectSelector.tsx:60-61 plain select; projectActions.tsx:20-30; prefs/schema.ts:108 | IUG | med |
| 5 | Start a tool from the command line, naming an asset or folder | Lets scripts and terminal users jump in | none | electron/main.ts:291 single-instance lock, argv ignored | DEV/425b1da4/ | low |
| 6 | **Reference only:** set up the environment before a tool starts | Design note; GameGrid runs no user code | none | electron/main.ts:326-331 | DEV/624f2593/ | low |
| | **Actions and links** | | | | | |
| 7 | Custom actions on selected records | User-defined batch reports or exports | none | SelectionBar.tsx:62-115 fixed actions only | DEV/67695b40/ | low |
| 8 | Link in a note or page opens an item in the desktop app (OS link handler) | A clicked link goes straight to the item | none | electron/main.ts: no protocol client or open-url; :278-291 | DEV/af0c94ce/ | low |
| 9 | **Reference only:** web page drives local tools through a desktop helper | Context only; GameGrid is already local | none | electron/main.ts:301-334 IPC checks serverBase | DEV/95518180/, DEV/1b9c259a/, IUG | low |
| | **References and loading** | | | | | |
| 10 | Report scene references with a newer publish (read-only is our scope) | Shows what is out of date | none | analysis/godot.ts, obj.ts, gamemaker.ts, unreal.ts:72; model/publish.ts | DEV/tk-multi-breakdown2/tk-nuke.html | med |
| 11 | See what a published file depends on | See links before a change | partial | analysis/*.ts extract refs; files/[id]/page.tsx:112-125 raw blocks; no "used by" | IUG | med |
| 12 | Publish history, with older publishes loadable | Go back to an earlier output | partial | model/publish.ts:146 (history), :89 checksum only; versions/[id]/page.tsx:162-183 no load | IUG | med |
| 13 | Browse published items by asset/task with thumbnails, type counts, back/forward | Fast visual browsing | partial | FileBrowser.tsx:50-67, 473-505, 91, 110; FolderTree.tsx:63; prefs/filterState.ts:15 | IUG | med |
| 14 | Load actions by file type, with a default action and multi-select | Right action per type, one step | none | electron/openable.ts:23; main.ts:301-334; SelectionBar.tsx | IUG | low |
| | **Publishing and checks** | | | | | |
| 15 | Intake to publish: drop or browse, auto-collect, per-item steps, checks, log | Guided, checked hand-off of outputs | partial | model/publish.ts; versions/[id]/publish/route.ts; VersionPanels.tsx:65 | IUG | high |
| 16 | Rule-based asset checks: failures per rule, fixes, dependent rules | Catch broken assets before review | partial | model/highlights.ts, highlightSchema.ts; model/filters.ts; analysis tags | DEV/tk-multi-data-validation/using_the_app.html | med |
| 17 | Thumbnail and description per published item, incl. screen capture | Recognise items at a glance | partial | collections/Model.ts:125-126; EntityForms.tsx:75-108; no desktopCapturer | IUG | med |
| 18 | One review entry linking several published files | One review item per iteration | partial | collections/Model.ts:124; collections/Review.ts:35-39, 57-58 | DEV/b867b4b0/ | low |
| | **In-app panel and work** | | | | | |
| 19 | Panel inside a creation app showing the current item, plus a current task | Track work without leaving the tool | none | no current-task concept; collections/Model.ts:150-151 | IUG | low |
| 20 | One page per item: merged activity feed, related tabs, info fields | Everything about an asset in one place | partial | assets/[id]/page.tsx:50-57; versions/[id]/page.tsx:59-168; NoteThread.tsx | IUG | med |
| 21 | My work page: open tasks, recent publishes and reviews, notes | A start page for what to do next | partial | tasks/page.tsx:18-43; TaskList.tsx:89; home page.tsx | IUG | med |
| 22 | Sort, filter and presets on side lists (tasks, notes, versions) | Narrow long lists in place | partial | tasks/page.tsx:16-43; versions/page.tsx:19-42; SavedViews.tsx (browser only) | community.shotgridsoftware.com/t/14147 | med |
| 23 | Open work from a task or asset: working, published and older files | Find the right file for the job | partial | assets/[id]/page.tsx:30-104; VersionFiles.tsx; OpenReveal.tsx | DEV/9a736ee3/ | med |
| | **Files, naming and checkpoints** | | | | | |
| 24 | Guided save as next version into the user's work folder | No version-number clashes | none | storage/gitFs.ts:113-115 refuses writes; cacheStore.ts app cache only | DEV/9a736ee3/ | low |
| 25 | Own naming and folder patterns: padding, optional parts, allowed characters | Enforce conventions, read fields from paths | none | only storage/ignore.ts and model/customFields.ts:14 | DEV/82ff76f7/ | low |
| 26 | Private restorable checkpoints of WIP with note and thumbnail | Safety net before risky edits | none | git/scan.ts read-only; storage/gitFs.ts:113-115 | DEV/233f8961/ | low |
| | **Plugins and playback** | | | | | |
| 27 | Plugins inside creation tools or engines (Unreal example, Beta) | Tracking where the work happens | none | engine/* read files from outside only | EPIC | low |
| 28 | Send a review set of versions to a separate desktop player | Full-quality review from local media | none | no playlist collection; OpenReveal.tsx one file | help.autodesk.com SG_Tutorials collaborative_review | low |
| | **Intake and browsing details** | | | | | |
| 29 | Fix-it button on a failed check (e.g. save first) | Faster from warning to fix; needs row 16 | none | no check framework yet | IUG | low |
| 30 | Attachments on notes, shown inline with a large preview | Art feedback needs a reference image | none | noteEditor.tsx:8 (no images); NoteThread.tsx | IUG | med |
| 31 | Batch summary on intake: one description and target for many items, override per item | No retyping the same note | none | assetActions.tsx, FileBrowser.tsx | IUG | low |
| 32 | Re-target staged items by dragging; task picker (assigned, related, recent) | File outputs under the right task | none | no staged intake in components/app | IUG | low |
| 33 | Fallback typing by MIME for unknown extensions; review step on image/video | Odd formats get a sensible type | none | storage/classify.ts:8 falls back to "other" | IUG | low |
| 34 | Thumbnails on folder icons; double-click enters a folder | Spot asset or level folders visually | none | FileBrowser.tsx:50-67 files only; FolderTree.tsx | IUG | low |
| 35 | Clear cue when a tree filter is on; matching branches auto-expand | Files do not seem missing | partial | FileBrowser.tsx:522 chips, :454 clear; FolderTree.tsx no cue | IUG | low |
| 36 | Compact tray window that hides on focus loss, can be undocked | Quick access without the full window | none | no Tray in electron/ | IUG | low |
| 37 | Jump to the new record when intake finishes | Confirm the result in one click | none | no intake progress view | IUG | low |
| | **Authoring files and exports** | | | | | |
| 38 | Link each export (FBX/glTF/PNG) to its likely authoring file by name or folder; flag exports older than source | Catches stale art and lost sources | none | no stem relation in src; classify-table.ts:10, 13 | IUG | high |
| 39 | Thumbnail and basic facts for PSD, .blend, Substance, Max/Maya files | Source art is not bare icons | partial | classify-table.ts:10, 13; TypeIcon.tsx:17-18; analysis/image.ts:6 | IUG | med |
| 40 | Group a material's texture maps into one item, with missing-map hint | Users think in materials | none | no stem grouping; FileBrowser.tsx groups by field | github.com/diegogarciahuerta/tk-substancedesigner | med |
| 41 | Collapse numbered frame files into one sequence: count, range, gaps, flipbook | Frame sets flood the file list | none | no frame detection; SpritePlayer.tsx engine sprites only | DEV/cb8926fc/, IUG | med |
| 42 | Classify 3D exports: camera-only, animation-only clip, Alembic cache | Find every clip or camera fast | none | analysis/fbx.ts:32-34, 50; gltf.ts:315-317; no abc type | DEV/cb8926fc/ | med |
| | **Engines and review media** | | | | | |
| 43 | In-app video player (mp4/webm/mov) with frame stepping, attached to reviews | Captures and cutscenes reviewed in app | partial | classify-table.ts:17 mp4 only; openable.ts; Review.ts:57-65; no player | UNITY/shotgridPublish.html | high |
| 44 | Review notes pinned to a frame or time, with jump-to-moment | Feedback at the right moment; needs row 43 | none | collections/Review.ts:35-39 no time field | UNITY/advancedWorkflows.html | med |
| 45 | Record source engine project and scene on an item; open it in the engine | Turns a note into a fix | partial | electron/openable.ts (tscn/umap/yyp); main.ts:301-334; no scene field | UNITY/advancedWorkflows.html | med |
| 46 | Automatic turntable clip of a 3D model as review media | Shows what one still hides | none | preview/poster.ts:8-16; lightingPresets.ts:100 | EPIC | low |
| 47 | Engine cinematic assets (Unreal Level Sequence) as a type, linked to renders | Group sequences with their movies | none | engine/unreal/summary.ts:315-327 maps to ue-other | EPIC | low |
| | **App setup and diagnostics** | | | | | |
| 48 | In-app logs view: per-part logs, latest lines, copy, clear, open log folder | See why a scan or preview failed | none | electron/main.ts:101-103 server.log only; RuntimeStatus.tsx pill only | DEV/38c5c024/, IUG | high |
| 49 | Settings backup before import or reset-all, with restore | Undo a bad import in one click | partial | SettingsForm.tsx:15-23, 254-277; prefs/schema.ts:19 | DEV/60762324/ | med |
| 50 | Per-project settings file beside the repo, layered over profile and defaults | Settings travel with the repo | partial | collections/Projects.ts:22 unused field; storage/ignore.ts:3, 62 | DEV/tk-core/bootstrap.html | med |
| 51 | Debug logging switch that persists, with indicator and env override | Capture detail, then turn it off | none | no level control; electron/main.ts:101-103 | DEV/143e0a94/ | med |
| 52 | Cache management: location, size, clear, rebuild for a folder | Fix stale thumbnails, free disk | partial | electron/main.ts:121; storage/cacheStore.ts:44; runtime/shared.ts:28-30 | DEV/8085533c/ | med |
| 53 | Diagnostics page: versions, watcher health, DB mode, cache, common fixes | No admin to ask | partial | app/(frontend)/health/route.ts; lib/dbPragmas.ts; indexer/index.ts:247-275 | DEV/8085533c/ | med |
| 54 | Settings validation report instead of silent defaults | Learn what was wrong after an import | partial | prefs/schema.ts:122-134; SettingsForm.tsx:263 | DEV/425b1da4/ | med |
| 55 | Safe updates: optional check, notes, stay on version, roll back, no login | Fixes without risking a deadline | none | no autoUpdater in electron/ or src | DEV/8085533c/ | low |
| 56 | Guided first run: profile, first folders, project name, detected engine | Working library on first launch | partial | ProfileGate.tsx; sources/page.tsx empty state | DEV/8085533c/ | med |
| 57 | Settings chosen by context (project, asset type, folder) with shared blocks | 3D and 2D folders get own defaults | none | prefs/schema.ts flat; storage/ignore.ts:3 | DEV/c73fcb84/ | low |
| 58 | Movable app-data folder (DB, cache, logs) from a setting | Big caches on a roomy drive | partial | electron/main.ts:19 GG_USER_DATA; storage/appData.ts:6-8; no UI | DEV/38c5c024/ | low |
| | **Background work and review tools** | | | | | |
| 59 | Background job monitor: state, log and retry per job | Failed jobs stop hiding | partial | jobs/queue.ts:298, workerPool.ts, offload.ts; RuntimeStatus.tsx | DEV/tk-multi-bg-publish/ | med |
| 60 | Compare two versions side by side, optional synced views | Core "what changed" review question | none | versions/[id]/page.tsx one version; PreviewPanel.tsx, MeshViewer.tsx single item | WN/SG_user_wn_creative_review_ga_html.html | high |
| 61 | Draw markup on a preview frame and keep it with a note | "This seam" is clearer drawn | none | NoteThread.tsx rich text only; no canvas | WN/SG_user_wn_shape_text_annotations_html.html | med |
| 62 | Hover-scrub thumbnails for multi-frame items, with an off switch | Tell similar clips apart in the list | none | FileBrowser.tsx:67 static img | WN/SG_user_wn_rv_session_manager_previews.html | low |
| 63 | Read-only plain-language question box over the library (local model only) | One-off questions without filters | none | no assistant code in src or electron | WN/SG_user_wn_autodesk_assistant.html | low |
| 64 | **Reference only:** synchronized group review session | Needs multi-user networking | none | no session code | WN/SG_user_wn_creative_review_ga_html.html | low |
| 65 | **Reference only:** push an edit's neighbouring shots into a creation app | Cloud push conflicts with local-first | none | no edit model or DCC link | WN/SG_user_wn_flow_share_cuts_existing_projects.html | low |
| | **Library records and automation** | | | | | |
| 66 | Per-OS folder roots, relative paths, re-point a moved root | Repos move; history stays attached | partial | Model.ts:34-63 mappings; Files.ts:18-19 relPath; sources/page.tsx:38-41; AddSourceForm.tsx:56 | DEV/9aaa493a/, DEV/9ea9dd4e/ | med |
| 67 | Change history view of recorded file events, per file and filtered | "What changed since yesterday" | partial | collections/FileEvents.ts:5-14; indexer/reconcile.ts:344; no reader in app UI | DEV/0d8a11d9/ | med |
| 68 | Built-in triggers from a fixed list (tag, notify, flag), no user code | Automation without scripts | none | no trigger engine; model/highlights.ts flags only | DEV/0d8a11d9/ | low |
| 69 | User-editable file type list (extension to type, icon, kind); code excluded | Niche formats without an app update | none | storage/classify-table.ts:8-25 hard-coded | community.shotgridsoftware.com/t/3213 | low |
| 70 | **Reference only:** create a standard folder layout for a new asset | GameGrid never writes into user folders | none | storage/gitFs.ts:113-115; Model.ts:65 | DEV/82ff76f7/ | low |

**Dropped:** No rows were marked keep=false. Two duplicates were merged away. "Image-sequence grouping" (owner guide) went into row 41, and "In-app log console" (owner guide) went into row 48.

### What changed from the first draft

- **Status none to partial:**
  - Row 4: a user can already switch projects.
  - Row 16: highlight rules and analysis tags already flag problem files. Still generous, since there is no per-rule report.
  - Row 21: the tasks page already lists open tasks.
  - Row 23: the asset page already lists tasks and earlier versions.
- **New rows already partial:** 35, 39, 43, 45, 49, 50, 52, 53, 54, 56, 58, 59, 66, 67.
- **Priorities re-rated:**
  - 1 high to med, 2 high to low, 3 med to low.
  - 10, 11 and 12 high to med.
  - 14 med to low, 15 med to high, 16 high to med.
  - 18 and 19 med to low, 22 low to med.
  - 25 high to low, 27 med to low.
- **Dead source replaced:** DEV/d587be80/ redirects to a Page Not Found page. Rows 2, 4, 11-13, 15, 17, 19-21, 38 and 39 now cite IUG.
- **Row 10:** the source tool can also update references. Read-only is GameGrid's own scope choice.
- **Row 12:** "newest first" was removed from the source claim. That ordering is GameGrid's own (publish.ts:146).
- **Row 18:** dropped review media (movie or frames), which the source does not describe.
- **Row 19:** the source moved from DEV/9a736ee3/ (the open/save app) to the panel section of IUG.
- **Row 22:** the source's filter presets are set up in config and switched in the UI. They are not presets users save.
- **Row 13:** evidence widened. Type grouping with counts and stacked filters already exist. Still missing: an asset/task tree and back/forward.
- **Row 48:** the merged log row is set to **none**. The only log is server.log, and no log text shows in the app.
- **Wording trims:**
  - Row 36 dropped "always on top".
  - Row 37 dropped "copy the run log", which overlaps rows 15 and 48.
  - Row 46 dropped "standard approval path".
  - Row 47 moved the Godot example out of the feature text.
  - Row 61 dropped stylus pressure.

### Top 5 to build next

| Rank | Build | One-line reason | Size | Owner session |
|---|---|---|---|---|
| 1 | Row 48 in-app logs view, with row 51 debug switch | High value, low risk; reuses server.log and existing reveal code | S | Bug Fixing |
| 2 | Row 43 in-app video player; classify webm/mov as video | High priority; publishes can already link videos, only playback is missing | M | 2D Files |
| 3 | Row 60 side-by-side version compare | Core review question; reuses PreviewPanel, MeshViewer, SpritePlayer | M | UX/UI |
| 4 | Row 38 link exports to authoring files, flag stale exports | High priority, read-only (names and modified times); reuses classify-table | M | File IO |
| 5 | Row 67 change history view | Data is already recorded in file-events; UI only | S | UX/UI |

### Guard rails

- **Tool launch:** uses a program the user picks, passes arguments as an array, and never goes through a shell. It keeps the existing refusal to open code files (scripts, shaders).
- **No user hook scripts:** automation (rows 6, 7, 68) uses fixed built-in rules only and never runs user code.
- **No cloud or sign-in:** nothing needs either one, including updates (row 55) and the question box (row 63, local model only).
- **Plugins:** DCC and engine plugins (rows 19, 27) are a separate licensing decision outside the MIT core. No GPL code.
- **Read-only:** every proposed row only reads user project folders. Rows 24, 26 and 70 stay blocked unless that rule changes.

### Coverage and source limits

- **Owner's guide:** served by IUG. It was read through a summarising fetch, so its details are paraphrase-grade.
  - The guid form of the link gives a Page Not Found shell.
  - DEV/d587be80/ redirects to that same dead page.
- **Failed pages:**
  - help.autodesk.com: guid SG_Supervisor_Artist…user_guide (not found); four cloudhelp variants of the user guide (404).
  - SGD-Pipeline-Integration-Components Unreal engine page (404).
  - Creative review September 2025 update (404).
  - help.moxion.io 610 and 78, and help.autodesk.com/view/FLWCAP (redirects, not followed).
  - The rebrand FAQ on autodesk.com (403).
- **Remaining gaps:**
  - Browser extension or drag-from-browser intake.
  - How the loader maps publish types to load actions.
  - How the publisher maps extensions to item types.
  - Update channels per integration.
  - Godot and GameMaker have no reference integration to compare against, so engine-specific publish types are uncovered.
  - Krita, Photoshop and Aseprite integrations: the community Krita one was seen only in search results.
  - Keyboard and accessibility in integration UIs.
  - Absolute review-media paths when a root moves, which is moot until row 43 lands.
- **Doubtful claims:**
  - All IUG-based rows rest on one summarised fetch. Fine details are not independently confirmed: MIME fallback (33), the review step (33), tray hide on focus loss (36), task picker lists (32), and searching after 3 characters.
  - Row 16 partial is generous.
  - Row 62 adapts a player's media list, not a tracker list.
  - Rows 52 and 55 have weak source support; most of their text is our own design.
  - "Projects.settings unused" (row 50) was found by grep only.
  - The Unreal and Unity rows (27, 43-47) rest on Beta or experimental pages that may be out of date.
