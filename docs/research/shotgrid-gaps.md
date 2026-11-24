# ShotGrid / Flow Production Tracking: feature gap list (Part 1)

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
