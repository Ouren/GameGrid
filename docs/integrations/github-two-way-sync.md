# GitHub two-way sync: design (T3 issue writes, T4 Projects)

> **Scope for 1.1 (owner, 2026-11-30): "skip projects for now, focus on issues".** 1.1 ships T3a (issue writes) and T3c (people), and T3b (comments) only if it carries no risk. Everything about Projects (§3, §6.4, §6.5 and the T4 and T4b rows) is kept as design for **later** and is not built: the write contract has no Projects ops, and no screen offers Projects.

> **Status: DESIGN, revision 5, for the lead's re-review.** Revision 4 (5b12b08) was reviewed a fourth time: the state model was confirmed, and gaps in the table were filled here, checked by a model checker (§8.2); Appendix D maps them.
>
> Earlier: Revision 1 (7f969a7, with UX fixes in 7d17b6d) was reviewed by the lead: 23 findings were confirmed, plus nits; Appendix A maps each one. Revision 2 (6f6b905) was re-reviewed: three must-fixes stayed open, with should-fixes and nits; Appendix B maps those. Revision 3 (e3e401c) was reviewed a third time: the remaining must-fixes shared one cause, "is this a local change?" inferred from times. Revision 4 replaces that inference with an explicit per-field sync state (§2.3); Appendix C maps the review. Nothing here writes to GitHub yet. Written by Task Tracking & Integrations, 2026-11-27, with the GitHub Czar (broker and Electron main) and UX/UI (screens).
>
> The owner's ask (verbatim, through the lead): "the github integrations should be able to work with GitHub Issues and "Github Projects" to allow users to interact with eachother via GameGrid and Github tickts/issues to talk about, manage and assign other GitHub users to various tickets, etc. Full intergration with GameGrid's offline tasking when the user sets up syncing."

**Related.**
- What exists today (read and link, T2): `docs/contracts/tasks-t2.md` and `docs/integrations/github-app-setup.md`.
- The area plan, its decisions D1–D6, and this design's ADR (**D8**): `.claude/plans/task-tracking-plan.md`. For anything outbound, this doc replaces that plan's §3.3, §4 and §5.1–§5.2. D7, the owner's App answer for T2, is in the T2 contract.
- **Screens:** UX/UI's `ux-github-two-way-screens.md` (shared notes), cited as **UX §n**. Where it asks the engine for something, this doc answers as **UX need n**.
- **Broker and main:** the Czar's `github-writes-broker-view.md` (shared notes), cited as **Czar**.
- **GitHub's documented behaviour:** §6, from primary docs only.

**Decided by the lead (2026-11-27).**
- A conflict is narrowly the same field changed on both sides since the last successful sync. It is never resolved automatically, and never overwritten on either side. It waits with an "Ask me" prompt.
- There are no "wins" settings. Everything else merges field by field.
- All eight recommendations of revision 1 §10 are accepted, now in §10.
- Native confirmation is accepted on UX/UI's terms, as main's own window showing the full text. It comes **in addition to** main's own approval check (§7.2), not instead of it.

---

## 1. Scope, and turning it on

### 1.1 What two-way sync is

One GameGrid project, connected to GitHub repos as in T2, can be switched from **read** to **two-way** on a chosen set of those repos. Then:
- Changes the person makes and approves to synced fields of a linked task are sent to its issue (§2).
- Comments on a linked task can be sent to the issue, and the issue's comments show on the task with their author (§2.5).
- Assignees can be any GitHub user who can be assigned in the repo, matched to GameGrid profiles where possible (§4).
- An organisation-owned GitHub Project (v2) can be chosen. Its Status, one priority single-select and one date map to the task, and tasks can be added to it (§3).
- Everything works offline. Approved changes wait in an **outbox** that survives restarts, and are sent when GitHub can be reached (§5).

### 1.2 Off by default, and an explicit owner step

- **Off by default.** A connection's `mode` stays `read` (today's behaviour, unchanged) until the person runs **Set up two-way sync** (UX §5). No setting, import or link turns it on as a side effect.
- **Setup writes nothing to GitHub.** Its steps (UX §5):
  1. What it can change, plus a permission check (§6.10).
  2. Repos, each marked Public, Internal or Private, as main reads it itself (§7.3).
  3. An optional Project.
  4. Field matches.
  5. What differs today.
  6. Review.
- **Main holds the write grant, not the database** (§7.3). Setup ends in **main's own grant window**. It names:
  - the account;
  - each repo, from main's own lookup by numeric id, with the owner type and the visibility;
  - the Project and its mapped fields, if any.

  Only a click there creates the grant. The server's `mode` is display state only.
- **Turning it on sends nothing.** Every target gets a base: GitHub's value (§2.3, T23).
  - A target where the task and GitHub match is `clean`.
  - A value on only one side is a proposed fill: `choice-pending` (`setup-fill`).
  - Values that differ are `choice-pending` (`setup-differs`), "Needs your choice".
  - Nothing is applied or sent for those until the person chooses (UX §5 step 5).
- **Turning it off** stops all sending at once and revokes main's grants. Waiting changes are kept, not sent, unless the person discards them.

### 1.3 What never happens

- **No destructive operations.** GameGrid never:
  - deletes, archives, transfers or locks an issue;
  - edits or deletes comments on GitHub;
  - creates labels, milestones or Projects;
  - removes Project items.

  Main has **no operation for any of these** (§7.1), so a bug can't do them either.
- **Nothing added by GameGrid itself.** No file paths, machine names, profile names, hidden markers, images or HTML go into a title, body or comment.
  - The person's own text is sent as written and approved.
  - **Main scans every outgoing text** (§7.2) and refuses what GameGrid would never produce: HTML, HTML comments, images, file URLs, and bidi or invisible format characters.
  - It warns about local paths and links to hosts other than GitHub, in every repo, private ones included.
- **Local data stays local:** asset, version and file links; custom fields; GameGrid-only labels and milestones; comments kept "GameGrid only".

### 1.4 Out of scope

- Webhooks, or any GameGrid server or relay.
- Editing or deleting comments already on GitHub (UX Q4).
- Pull request writes and reviews.
- User-owned Projects (§6.4).
- More than one GitHub account at a time. An account change holds the outbox (UX §6).

---

## 2. Issues

### 2.1 Fields and direction

| Task field | Issue field | Two-way | How it's sent |
|---|---|---|---|
| title | title | yes | `issue.setTitle` |
| description | body (Markdown) | yes, only when the body is complete and round-trips (§2.4) | `issue.setBody` |
| status | state + `state_reason` | yes, through the status match | `issue.setState` |
| labels | labels | yes: repo labels only, and only with push access (§2.6) | `issue.labels.add` / `.remove` |
| milestone | milestone | yes: repo milestones only, and only with push access (§2.6) | `issue.setMilestone` |
| assignees | assignees | yes: via the people map (§4), and only with push access (§2.6) | `issue.assignees.add` / `.remove` |
| comments | issue comments | added both ways | `issue.comment.create` (§2.5) |
| priority, due date | Project fields only | if matched (§3) | `project.item.setField` |
| asset/version/file links, custom fields, GameGrid-only labels and milestones | — | never | |

- **Sets go as adds and removes,** never as a replacement list (UX need 3, Czar). A whole-list replace would undo another person's change.
- **GameGrid-only labels and milestones, and assignees with no login,** have their own `localOnly` place in the model (UX need 3). They are never sent and never removed by sync.

### 2.2 Create an issue from a task

- **Create an issue from this task** (UX §1b): pick a two-way repo, then check the prefilled title, body (raw Markdown), labels, milestone and assignees.
- **Continue to confirm…** opens main's confirmation window (§7.2). The window shows everything to be sent, in full; GameGrid sends exactly that.
- **When it's sent,** the task is linked to the new issue. Its base is what GitHub **returned**, not what was sent (§2.6 explains why).
- **If what is sent differs from the task** (edited in the form), the person chooses in the preview, before anything is queued: update the task to match, or keep them different. The choice is written with the create row, in one transaction (§2.3, T24). So an offline create sent hours later never finds an undecided field. A kept difference is `kept` (`kept-different`) until **Sync this field again** (T5, T19).
- **Comments written before the issue exists** stay "GameGrid only" unless the person sends them.
  - A comment queued for a not-yet-created issue waits for it (`dependsOn`).
  - If the create fails or stops being tracked, dependants are Held with "The issue wasn't created". They offer to link (if "Look for it" found the issue) or to keep the comment in GameGrid only (§5.3).

### 2.3 Edits from GameGrid: approved, bound, and checked against what you saw

- **One editor.** Synced fields are edited in the task's own form (UX §1c). Saving always writes the task locally first.
- **Edit-began values (UX need 1).** When editing begins, the form records each synced field's value. The save sends those values with the change, and the server checks them in the same write against the stored task.
  - If a field changed underneath it (for example, a sync brought a GitHub change while the person was typing), that field isn't saved or sent. The form shows "GitHub changed this while you were editing", with **Keep my text** and **Use GitHub's**.
  - This replaces today's `rebase()` in `TaskDetail.tsx`, which keeps any field the person touched over a newer server value. The description editor's whole-document PATCH gets the same check.
- **Each field has an explicit sync state** (lead's decision in the third review). Nothing is inferred from timestamps, and nothing is reverted because it can't be explained. The state is stored on the link, per **target**:
  - a field (title, body, state, milestone, a Project field);
  - one **element** of labels or assignees (one label, one login), so a choice about one label never freezes the rest of the set;
  - for an issue not yet created, one **create** target holding the create row, so per-target order and supersession apply to it as to any row.

  Each target stores `{ state, reason?, editSeq, base, mirror, since }`:
  - `base`: the value both sides last agreed on;
  - `mirror`: GitHub's latest value as read;
  - `editSeq`: the outbox sequence of the newest local edit for that target. Ordering is by **outbox sequence**, never by time.

  The state is written **in the same transaction** as every save, send result, pass and choice that changes it (§5.1). The code is `src/tasks/sync/fieldSync.ts` (`transition()`, one case per row below). A model checker explores event sequences through it (§8.2).

| State | Meaning | Invariant (checked by the model checker after every step) |
|---|---|---|
| `clean` | in step | task = base = mirror |
| `local-pending` | a person's edit not yet confirmed by GitHub | a non-terminal row for the target exists (waiting, held, failed or unknown); **mirror = base** (a GitHub change is a conflict, never a silent mirror update) |
| `conflict` | changed on both sides, differently | no row is sent; nothing is applied until the person chooses |
| `choice-pending` | waiting for a person's choice; reason `setup-differs`, `setup-fill` or `not-applied` | no row is sent; nothing is applied |
| `kept` | the person chose to keep a difference; reason `kept-different` or `kept-local` | no row is sent; nothing is applied |

  Revision 4's `remote-pending` is gone. It was unreachable, and contradicted T13 and the edit-began check. The form's "changed while you were editing" is now T3, with no state of its own.

**Every transition** (a target is in exactly one state; "row s" is the outbox row with sequence s). **In a pass, the target's unknown rows are settled first (T10–T12, T26), and only then merged (T13–T17).**

| # | Event | From | To, and what happens |
|---|---|---|---|
| T1 | Person saves value v | `clean` | `local-pending`; a row is queued; `editSeq` = its sequence |
| T2 | Person saves value v | `local-pending` | `local-pending`; a new row (superseding or waiting, §5.2); `editSeq` = its sequence |
| T3 | A save of a field GitHub changed while the form was open (its edit-began value differs from the task) | any | Nothing is saved for that field. The form asks **Keep my text** (then T1 or T2, now that the person has seen GitHub's value) or **Use GitHub's** (nothing happens). |
| T4 | Person saves value v | `conflict` or `choice-pending` | unchanged; the task keeps v ("Yours" in the prompt); nothing is queued |
| T5 | Person saves value v | `kept` | Asks **Sync this field again?** No: `kept`, and v is saved here only. Yes: as Keep mine (T18). base := mirror (the GitHub value the screen showed); if v equals it, `clean`; otherwise `local-pending`, with a row and its review. |
| T6 | Row s applied with value a | `local-pending` | base := mirror := a; `editSeq` = s: `clean`. `editSeq` > s: stays `local-pending`, and the newer row goes next. **A newer edit is never treated as "before the base".** |
| T7 | Row s not applied; GitHub kept g | `local-pending` | `editSeq` = s: base := mirror := g, `choice-pending` (`not-applied`). `editSeq` > s (a newer edit waits): if g is the base, nothing moves and the newer row goes; **if g differs from the base, `conflict`** (mirror := g, rows held), never a silent base move that the newer row would then overwrite unseen (found by the checker's "shown" ghost). |
| T8 | Row s failed, signed out or moved; nothing reached GitHub | `local-pending` | unchanged; the row backs off, or is superseded if a newer row exists (§5.2). Outside `local-pending` (the target agreed with GitHub, or waits on the person) the row is `superseded`: nothing is left for it to send (T26). |
| T9 | Row s unknown | `local-pending` | unchanged; the row is `unknown`, settled by T10–T12 |
| T10 | Unknown row s found to have landed | `local-pending` | as T6 |
| T11 | Unknown row s didn't land, and a newer row exists | `local-pending` | row s `superseded`; stays `local-pending` |
| T12 | Unknown row s didn't land, and no newer row exists | `local-pending` | row s is Held, **"Not sent: review to send again"**; stays `local-pending`. Never superseded, never shown as Synced. |
| T13 | A pass reads g | `clean` | g = base: nothing. Otherwise the task takes g: task := base := mirror := g, with a recovery copy (§5.5); stays `clean`. |
| T14 | A pass reads g | `local-pending` | g = base: nothing. g = the task's value: `clean` (they agree; base := mirror := g; waiting rows superseded). Otherwise: `conflict`, mirror := g, and the target's waiting rows are Held. |
| T15 | A **read-mode** pass (two-way off) reads g | any | **The same merge as a pass (T13, T14, T16, T17).** An in-step target follows GitHub, as in read mode; a pending one meets a GitHub change as a conflict, shown when the person next looks. Nothing is sent: sending is stopped (T27). |
| T16 | A pass reads g | `conflict` | g = the task's value: `clean`, with **base := mirror := g** (they agree; held rows superseded). Otherwise stays `conflict`, mirror := g, and the prompt shows the new value. |
| T17 | A pass reads g | `choice-pending` or `kept` | mirror := g only; the screen shows it |
| T18 | Keep mine | `conflict`, or `choice-pending` (`setup-differs`) | **base := mirror, the GitHub value the prompt showed**, in the same transaction. So the check just before sending finds nothing new, and the row can go. If the task's value already equals it: `clean`. Otherwise `local-pending`, with a row through the send review. |
| T19 | Take GitHub's | `conflict`, `choice-pending` or `kept` | `clean`: task := base := mirror, with a recovery copy; held rows superseded |
| T20 | Decide later | `conflict` or `choice-pending` | unchanged (folded on screen) |
| T21 | Use GitHub's / Send mine on a fill | `choice-pending` (`setup-fill`) | as T19 / T18 (including base := mirror) |
| T22 | Keep it in GameGrid only | `choice-pending` (`not-applied`) | `kept` (`kept-local`) |
| T23 | Turn two-way on | `clean` | base := mirror := GitHub's value. Task = GitHub: `clean`. One side empty: `choice-pending` (`setup-fill`). Different: `choice-pending` (`setup-differs`). |
| T24 | Create queued from the preview | — | The create target holds the create row. Each field target sent as the task has it: `local-pending` at the create's sequence. Each one the person chose to keep different: `kept` (`kept-different`), with no base until the create lands (T26). All in the same transaction. The create's result settles each target as T6, T7 or T26. |
| T25 | Start-up check | any | Only half-done transitions are finished or rolled back. Today that is one thing: a `sending` row becomes `unknown` (T9). A target whose stored values break its state's invariant becomes `conflict`, and the person is asked. **A person's value is never reverted.** |
| T26 | A row settles (applied, not applied, or unknown and not landed) while its target is **not** `local-pending` (the target moved to `conflict`, `choice-pending` or `kept` while the row was in flight) | `clean`, `conflict`, `choice-pending`, `kept` | The row closes: `sent`, `not-applied` or `superseded`. For `conflict` and `choice-pending`, mirror := GitHub's value; a `kept` target also takes it as its base (this is how a kept-different target of a create gets its base). A **`clean`** target changes nothing: the next pass takes GitHub's new value as T13, so clean keeps task = base = mirror (found by the checker). A row that failed here is `superseded` (T8). **No unknown row is ever stuck.** |
| T27 | Turn two-way off | any | States and values stay as they are. The target's waiting and failed rows are Held, "Sending is paused". |
| T28 | Turn two-way on again | any | `clean`: as T23. Any other state: the pass rules (T14, T16, T17) against GitHub's current value, so a pending target never keeps a mirror that differs from its base. Held rows stay Held until the person reviews them. |
| T29 | Link or Import, in two-way mode | — | The task takes GitHub's values (Link replaces, after its preview; Import creates the task from the issue): `clean`, base := mirror := GitHub's value. **Relink** compares instead, as T23. |
| T30 | Person saves the base value back, with nothing in flight (the save cancels, §5.2) | `clean` or `local-pending` | The target's waiting rows are superseded. mirror = base: `clean`. mirror ≠ base can't arise while pending (the invariant); if it ever did, `conflict`, so GitHub's value is never taken over the person's. **A set element's add-then-remove that cancels returns it to where it was, so it is never left pending with no row.** |

- **Sets** use the same table per element, with values "present" and "absent". Against one base, an element can only be kept or changed one way on each side. So sets never reach `conflict` through T14 (the second review's finding), though T30's safety branch and T25 still can. An element can be `choice-pending` (`not-applied`) or `kept` on its own.
- **Sends and incoming values skip** `conflict`, `choice-pending` and `kept` until the person acts. A row for such a target is Held.
- **Rows that end signed-out or moved** follow the same rule as failed ones (`afterUnapplied`): with a newer row behind them they're `superseded`; otherwise Held. So a target never has two rows waiting.
- **What gets queued.** The engine queues outbox rows (§5.2) per operation, carrying only the changed fields. Sets carry their net adds and removes.
- **The send review (UX §1c; decided).**
  - **Always**, in main's confirmation window (§7.2): titles, descriptions, closing or reopening, comments, new issues, dates, and any write to a Public or Internal repo.
  - **Structured kinds only** (labels, milestone, assignees, a Project's single-select or iteration field, in a private repo): reviewed in the page, unless the person ticked "Don't ask again for this kind of change" on this connection. That tick is off by default.
    - Ticking it opens main's window once, to create a **standing approval** for that kind (§7.2).
    - Main caps how many writes a standing approval covers (§7.2), so even a hijacked page can't write in bulk through it.
  - **Save here only** keeps the change local, Held.
- **Every route to a write goes the same way (UX need 7).** That covers board drags, quick status changes, bulk edits, deleting a linked task (§2.7), moving a task to another project, unlinking and disconnecting. Any change touching several linked tasks always asks.
- **Bulk hold.** More than 10 rows ready at once (after being offline or paused) wait for one review that lists them all (UX §6), and that review is main's window. There is no blind "Send all".

### 2.4 Descriptions: send only a complete body that round-trips (UX need 2)

- **The base is the full raw body.** The safe document GameGrid shows for an issue body is lossy (images, tables, task lists, HTML, long bodies and plain fallbacks don't survive). So the base for the body is the **raw GitHub Markdown, stored complete, with its length and sha-256**.
- **Complete means complete.**
  - The mirror's `bodyMarkdown` cap is raised to GitHub's own limit, 65,536 characters (§6.1). Characters, not bytes: T2's 64 KB cap cut long multi-byte bodies.
  - The mirror row gets `bodyTruncated: boolean`.
  - A body that was ever cut, or that is longer than the cap, makes the description **read-only** in GameGrid: "This description is too long to edit here. Edit it on GitHub." So a sent edit can never cut off an issue.
  - **T2 rows can't be trusted.** T2 cut bodies at 64 KB of **bytes**, with no flag, so a multi-byte body under 65,536 characters can look complete. So:
    - the migration that adds `bodyTruncated` sets it to `true` on **every** existing mirror row;
    - turning two-way on re-reads the bodies through the repo-wide issues list (`GET /repos/{o}/{r}/issues?state=all&per_page=100`, which carries full bodies), paged and paced like any pass. One call covers 100 issues, and rows not linked to a task are skipped. Only an issue the list didn't return (a pull request, or a transferred issue) gets one `GET …/issues/{n}`. The body base is set from the result;
    - a row's flag clears only when its body was read in full after the migration, and is at most 65,536 characters.

    Until then, the description is read-only.
- **Round-trip check.** A description can be edited and sent only if Markdown → document → Markdown gives back the same text **after normalisation**:
  - line endings become `\n`;
  - trailing spaces are removed from blank lines;
  - nothing else changes, and two-space hard line breaks are kept.

  Otherwise the description is read-only ("This description has formatting GameGrid would lose. Edit it on GitHub."). The check runs in the Markdown worker, with its time limit; a timeout counts as not round-tripping.
- **Outbound.** The text comes from the serializer over the note allowlist, so it carries no HTML, no images and no hidden content.
  - It is written back with the **original body's line endings** (CRLF if the base used CRLF), so an unchanged line is byte-for-byte unchanged.
  - The review compares normalised texts, so only the person's real edits show as changed.

### 2.5 Comments: who said what

- **Inbound.** Comments come from the repo-wide comments feed (one call per repo, with `since` and an ETag; the cursor rules are in §5.1). Each comment is a mirror row holding:
  - the comment id and the issue;
  - the author's login, and whether the author is a user or a bot;
  - the created and updated times;
  - the raw Markdown, and its safe document made in the Markdown worker.

  They show in the task's one comment list (UX §1d), tagged **On GitHub**, with "@login (Profile)" when the login is matched.
- **Outbound.** The composer's primary button is **Keep in GameGrid only**. **Send to owner/repo…** leads to main's window.
  - A sent comment is posted **as the signed-in GitHub user**, through the App (§6.2).
  - The window says "Sends as @login" and the repo's visibility, and that GameGrid can't edit or delete the comment afterwards.
- **Deleted on GitHub.** The repo-wide feed doesn't report deletions (a deleted comment just stops appearing). So deletions are found by re-listing one issue's comments (`GET …/issues/{n}/comments`, paged by 100, ETag):
  - when the person opens the task, at most once every 5 minutes per task;
  - in the daily reconcile, for up to 50 linked issues whose comments changed in the last 30 days, taken in turn: the ones re-listed longest ago go first, so every issue gets its turn.

  A mirror comment is marked **Deleted on GitHub** only after a **complete** re-list: every page answered, with no error, timeout or rate-limit stop, and the last page reached. A partial re-list marks nothing, and that issue goes first next time.
  - **Cost:** one request per 100 comments per issue, mostly 304s.
  - Between re-lists, a deleted comment can still show for a while. The screens say "as of {time}".
- **Edited on GitHub** shows the new text, marked "edited on GitHub".
- **No conflicts.** Comments can't conflict: GameGrid only ever adds them.

### 2.6 What GitHub actually applied

- **Silent drops.** Without push access, GitHub **silently drops** labels, milestone and assignees on create and update, and answers success (§6.1).
- **Main reports what was applied.** Main returns the values GitHub applied (from the response, or from a read just after the write). For each field it sent, the engine compares them with what was sent.
  - **Applied:** the row is `sent`, and the base moves to the applied value.
  - **Not applied:** the row is `not-applied`. Base and mirror move to GitHub's value, and the target becomes `choice-pending` (`not-applied`) (§2.3, T7). It shows "GitHub didn't apply this. You may not have push access to this repo.", with **Keep it in GameGrid only** (T22) and **Take GitHub's** (T19).
  - A `not-applied` row is never resent by itself. `choice-pending` is skipped by sends and by incoming values, so the change can't loop, never shows Synced falsely, and the person's value is never lost. For a label or assignee, only that element waits.
- **Setup checks push access first.** It reads `permissions.push` for the signed-in user on each repo (from `GET /repos/{o}/{r}`, §6.1). Without push access, labels, milestone and assignees are read-only on that repo, with that reason, before anything is sent.

### 2.7 Deleting, moving or unlinking a linked task

- **The confirm comes first.** It lists the task's unsent rows ("3 changes will not be sent") and says that the GitHub issue stays as it is. Cancel is the default.
- **Delete here only:**
  - the task's non-terminal rows are `discarded`;
  - the link is removed, so no inbound edit, recovery row or outbox row is ever written for the task again;
  - the issue's mirror row stays.

  A later **Import** (always a person's previewed action) may offer that issue again as a new task. Nothing brings it back by itself.
- **Also close on GitHub…** queues `issue.setState` through main's window, then deletes as above once it's sent.
- **Unlink and disconnect** follow the same rules. They're unavailable while a row is `sending`. An unresolved "Check on GitHub" row must be resolved, or explicitly stopped being tracked, first.

### 2.8 Issues that move away

- **Transferred to another repo.** Reads of the issue get a redirect to the new location (§6.9), or GitHub's issue lookup by node id names a different repository.
  - The link becomes **Moved to owner/repo#n**: its rows are Held, the task is kept, and the person can **Relink**. Relinking to a repo with no grant needs main's grant window.
  - This is an issue-level state, separate from the repo-rename flow (§6.9).
- **Converted to a discussion.** The issue answers 404 or 410, while the repo is still readable. The link becomes **Moved to Discussions or deleted**: rows are Held, the task is kept, and **Unlink** keeps the person's values.
- **Locked conversation.** A comment to a locked issue is refused with that reason (§6.10), not as a permission problem.

---

## 3. Projects (v2, organisation-owned) — later, not in 1.1

### 3.1 Choosing a Project

- **Setup step 3** lists the organisation-owned Projects the account can reach. User-owned Projects can't be reached with the GitHub App (§6.4). Setup says: "Projects owned by a personal account can't be connected. To use one here, move it to an organisation." The person picks one, or "No project".
- **Reading the Project.** GameGrid reads its fields with a constant query: id, name and type; option ids and names for single-selects; iterations for iteration fields.
- **The `updatedAt` gate (unverified).**
  - Each pass first asks for the Project's `updatedAt`, and pages items only when it changed.
  - Whether `updatedAt` moves when only an item's field value changes isn't documented (§6.5), so the T4 spike checks it.
  - Until it's shown to be reliable, the gate is backed by a full item read **every hour** whatever `updatedAt` says.
- **If the Project's fields change** on GitHub (an option renamed or removed), Project writes for the connection are **Held**, with a banner to check the matches. Issue sync goes on.

### 3.2 What maps to what (decided, UX Q6)

| Project field | GameGrid field | Direction |
|---|---|---|
| Status (single-select) | status | two-way. Inbound: option → status, several options may map to one. Outbound: status → the one option to send, or "Send nothing". |
| one other single-select | priority | two-way, if matched |
| one date field | due date | two-way, if matched |
| iteration | shown on the task as text | read only |
| others | — | ignored (custom fields stay local) |

- **The mapping is part of main's grant** (§7.3). Main refuses a Project write to any field that isn't mapped, or with a value of another type: no text or number writes, ever. Values must be the mapped field's own option ids, or a date.
- An option with no match leaves the task's status as it is, and shows "GitHub: {option}".

### 3.3 Status: the issue's state and the Project's Status together

- **Which statuses close the issue.** The status match also says which GameGrid statuses close the issue (by default `done` closes it as completed, and "Won't do" is the other reason) and which reopen it.
- **Setting such a status** queues `issue.setState` and, if mapped, `project.item.setField` for Status, in that order, under one review.
- **Inbound:** a closed issue shows as a closing status; the Project's Status chooses between the open statuses.
- **T2's rule goes away** in two-way mode: a task can now become done while its issue is open.

### 3.4 Items and order

- **Add to Project.** `project.item.add` adds a linked task's issue, after a review. Adding an issue that's already on the Project returns the existing item (§6.5). So an add whose outcome is unknown is **retried by itself, once**, after the next read.
- **Removing items** is not offered (§1.3). It's done on GitHub, and the next pass shows the task as off the Project.
- **Board order** is read with a constant query (§6.5). GameGrid's board can use "the Project's columns and order" for that connection.
- **Moving a card** within a column queues `project.item.move` only if "Send board order" is on for the connection (decided: off by default). Main checks that `afterId` is an item of the same Project.
- **Draft items** show read-only.

---

## 4. People

- **The people map** exists since T2 (`loginMap`, GitHub login → GameGrid profile). Two-way mode uses it in both directions.
- **Assignable users** come from `GET /repos/{o}/{r}/assignees`, paged, with an ETag, cached per repo, and refreshed daily or with "Refresh list" (§6.3).
  - The picker (UX §2) shows matched profiles first, then the other people who can be assigned.
  - Offline, it shows the cached list with the time it was fetched.
- **Assigning** sends adds and removes (§2.1).
  - Unmatched GitHub assignees show as @login, and are kept unless the person removes them.
  - Profiles with no login stay as GameGrid-only assignees.
- **GitHub may skip an assignee.** That is the not-applied case of §2.6, shown on the field with Retry and Remove.
- **Logins only:** GameGrid never fetches or stores email addresses.

---

## 5. Offline, the outbox and conflicts

### 5.1 One transaction per change, and the order things commit

These rules hold for every pass and every send. They are what makes a crash safe.

**A pass, per issue,** commits in **one transaction**:
- the mirror row (and comment rows);
- every task field taken from GitHub;
- the base of those fields;
- the recovery copies of the values replaced (§5.5);
- any outbox row that settles (§5.3).

**A field's base is only ever written in the same transaction as the task value and the mirror value it agrees with.** The base, the task and the mirror never get out of step with each other.

**Cursors commit with their data.** A page's `since` cursor, its ETag, a Project's last `updatedAt`, and each comment re-list's ETag commit in the **same transaction as the data they cover**, never before it. If the app stops in between, the next pass reads the same page again.
- `since` values come from GitHub's own data: the largest `updated_at` seen, minus a 2-minute margin, with rows de-duplicated by id. They never come from the local clock (§5.6).

**A send** commits twice:
1. `sending`, plus main's intent line, before the request.
2. After the answer, one transaction: the outbox row's state, the applied values, the base, the mirror row, and the recovery copy of GitHub's previous value (§5.5).

**The start-up check (§2.3, T25)** never reverts a person's value. It only finishes or rolls back half-done transitions: a `sending` row becomes `unknown`. A target whose stored values break its state's invariant becomes `conflict`, and the person is asked. A crash therefore can't push an old value to GitHub (nothing is sent without a row in `local-pending`), and can't silently drop an edit.

**A local save commits in one transaction too:** the task's new values, their change-log entries, the targets' new states, and the outbox rows they create, supersede or cancel (§5.2). So there's never a state without its row, or a row without its state.

### 5.2 The outbox

A new collection, `task-outbox`. It's REST read-only and written only by `src/tasks`; File IO owns the migration.

| Field | Meaning |
|---|---|
| `connection`, `task`, `link` | what the row belongs to. `link` is empty for a create until it's sent. |
| `op` | one named operation (§7.1) |
| `target` | the ordering key: `field` for single-value fields (title, body, state, milestone, a Project field), or `field + element` for sets (one label, one login). Empty for creates and comments. |
| `args` | the arguments, validated with the same schema main uses |
| `approval` | main's approval id for this row (§7.2), plus the binding: payload hash, repo id, issue number, visibility as main read it, account user id |
| `base` | the target's base when the row was made, **for the review screen only**. The check just before sending compares GitHub with the target's own base in `task-sync-targets`, never with this (lead's decision after the checker review). |
| `key` | a random id made with the row. Main refuses a key it has seen before (§7.2). |
| `state` | `waiting`, `held`, `sending`, `sent`, `not-applied`, `failed`, `unknown`, `superseded`, `discarded`, `untracked` |
| `holdReason` | not-approved, changed-since-approval, needs-confirmation, confirmation-cancelled, paused, account-changed, signed-out, missing, moved, project-fields-changed, label-gone, bulk-review, waits-for-issue, issue-not-created |
| `attempts`, `nextAttemptAt` | back-off, only for failures known not to have reached GitHub: 30 s doubling to 1 h |
| `error` | a fixed kind: no-permission, not-approved-yet, locked, gone, rejected, rate-limited, network, moved, signed-out. Never GitHub's text. |
| `createdAt`, `sentAt` | for the screens |
| `result` | what GitHub applied: the issue number, comment id, item id, and the labels, milestone and assignees actually set |
| `dependsOn` | another row, such as a comment waiting for its new issue |

**Rules.**
- **Stored and kept.** The outbox lives in SQLite and survives restarts. Rows are never deleted. `sent`, `not-applied`, `superseded`, `discarded` and `untracked` rows stay for the activity view, pruned after 90 days.
- **Strict order per target.**
  - At most **one non-terminal row per target**. Non-terminal means `waiting`, `held`, `failed` (backing off) or `unknown`.
  - A new change to a target with an older `waiting`, `held` or `failed` row **supersedes** it.
  - A row with `dependsOn` waits until that row is `sent`, or `not-applied` (for a create, GitHub made the issue but dropped some values; the issue exists). The old row becomes `superseded`. The new row records the target's base as it is now; nothing is carried over from the old row, because Keep mine (T18) and a landed send (T6) move the target's base.
  - Behind a `sending` or `unknown` row, the new row waits. It isn't sent until the older row **settles**, which means reaching a terminal state (`sent`, `not-applied`, `superseded`, `discarded` or `untracked`), or Held for review (T12). An `unknown` row blocks its target until then.
  - **When a row leaves `sending` without being applied and a newer row exists for its target,** the older row becomes `superseded` (terminal, never retried), instead of `failed` or `unknown`. "Without being applied" means failed (any kind), or unknown and then settled as not landed. So an older value can never be sent over a newer one, whether by back-off, by Retry, or by Retry all.
  - So a backed-off or failed older row can never be sent after a newer one.
- **Sets coalesce to net intent.** The target is the element, so "add bug" then "add art" are two rows that both go. "Add bug" then "remove bug", with "bug" not in the base, cancels: both rows become `superseded`, and nothing is sent.
- **New rows need new approvals.** A superseding row's payload changed, so it needs its own approval (§7.2). A row that is `sending` or later is never changed.
- **One sender.** Rows go oldest first, **one write at a time**, in the same queue as sync passes. A pass and a write never overlap on one connection.
- **Sync on reconnect.** The sender runs after every successful pass, so it resumes on the first pass that reaches GitHub (the timer or Sync now). While GitHub can't be reached, rows stay `waiting` and the screens say "Working offline".

### 5.3 In flight, and never sending twice (UX need 4, Czar)

- **Before every request** the row is set to `sending` in its own committed write, and main writes an intent line (§7.4).
- **After it, one of four outcomes:**
  - **Sent:** GitHub answered with success. For GraphQL, success means `data.<mutation>` is not null **and** there's no `errors` array (§6.5). The applied values are compared (§2.6).
  - **Failed, nothing reached GitHub:** connection refused or DNS failure before sending; any 4xx (403, 404, 410, 422); or a GraphQL `errors` answer. The kind is classified as in §6.10. Only network failures before sending retry by themselves, with back-off.
  - **Signed out:** a 401 whose refresh failed, or an App authorisation revoked on github.com. Nothing was sent. The rows go back to Held (`signed-out`) and main revokes its grants. After the next sign-in, main must see the **same numeric user id** before the rows can be reviewed again. Another account means the account-change hold (UX §6).
  - **Unknown:** a timeout, reset or 5xx after the request left, or the app stopped while the row was `sending`. The row becomes `unknown` ("Check on GitHub"). **It is never sent again by itself**: not on reconnect, not by Retry all, not after a restart. The one exception is `project.item.add`, which GitHub de-duplicates (§3.4).
- **A 401 that refreshes is retried once.** Main refreshes and retries once, as reads do; a 401 means GitHub didn't carry the request out. It is the only other automatic retry (Czar).
- **Settling unknown updates: main's status first.** The pass asks main's `github.write.status(key)` (§7.6, B11), which knows whether the request reached GitHub. Only when main can't say does it read the issue and compare values. Comparing values alone is unsound: a create that landed looks "not landed" once a teammate changes the field, and would be offered for sending again, a duplicate issue (found by the checker). With the answer:
  - If it shows the row's sent values, the row is `sent`.
  - If it shows another value and a newer row for the same target exists, the row is `superseded` (T11).
  - If it shows another value and **no** newer row exists, the change **didn't land**. The row is Held, "Not sent: review to send again". The target stays `local-pending` (T12): never superseded, never shown as Synced.
  - An unknown row blocks its target until it reaches one of these.
- **Settling unknown creates and comments: automatic matching first** (UX §1b, §1d). Every pass compares each unknown create or comment with the inbound mirror rows. A candidate must have:
  - the signed-in account as author;
  - the same normalised text (§2.4);
  - a GitHub `created_at` no earlier than the send time **taken from GitHub's `Date` header**, minus 5 minutes (§5.6).

  Then:
  - Exactly **one** match settles the row as `sent` and links it. The local copy and the GitHub comment become one entry, so the person never sees the same comment twice.
  - **Several** matches ask the person to choose one.
  - **None:** **Look for it on GitHub**, **Send again** and **Stop tracking** are offered only after a full pass has run since the unknown outcome and found nothing. **Send again** warns that it can make a duplicate.
- **Dependants of a create** that ends `failed` or `untracked` are Held, with "The issue wasn't created" (§2.2).
- **No marker.** No invisible marker is added to sent text to make matching exact (§1.3; decided). GitHub has no idempotency key (§6.8).

### 5.4 Merging and conflicts (lead's decision)

- **The base.** Each link keeps, per field, the value both sides last agreed on, set by the last successful sync of that field (§5.1). Text is stored in full, the body as its complete raw Markdown (§2.4).
- **When it runs:** on every pass (T13–T17, after settling unknown rows), and again right before sending. Just before a send, a fresh read that shows GitHub changed the target turns it to `conflict` (T14), and nothing is sent. The state table in §2.3 is the merge. What was three-way "GameGrid changed?" is now the target's state, never an inference.

- **Sets never conflict.** Labels and assignees are compared per element against one base, so the same element can't be added on one side and removed on the other: an element in the base can only be kept or removed on each side; one outside it can only be kept or added. Each side's adds and removes merge by themselves. A removal on either side removes the element; an addition on either side adds it. The doc and the tests say so, and e2e step 4 tests this (§8.4).
- **A conflict is never resolved automatically, and never overwritten on either side.** It waits with the "Ask me" prompt (UX §4): before, yours and GitHub's. The choices are:
  - **Keep mine**, which goes through the send review;
  - **Take GitHub's**;
  - **Decide later**.

  If GitHub changes the field again before a "Keep mine" is sent, the person is asked again. A pending row for a field in conflict is Held.
- **Who changed GitHub's side, and when.** The issue itself gives only its overall `updated_at`. So the prompt reads them with named read operations (§7.1):
  - **Title:** the issue's events (`GET …/issues/{n}/events`), whose `renamed` event has the actor and the time.
  - **Body:** GraphQL `userContentEdits` on the issue (editor and `editedAt`).
  - **State, labels, milestone, assignees:** their events.

  If none is found, the prompt says "Changed on GitHub (who and when unknown)" rather than guessing. GameGrid's side shows the profile and time from its change log.
- **The window GitHub leaves open: the one accepted exception** (lead's decision). GitHub has no conditional write (§6.7). GameGrid reads just before sending, and main reads again right before the write (§7.6, B2).
  - **A change between GameGrid's read and main's read is caught.** Main's value differs from the one the person approved, so main refuses ("changed on GitHub since you approved") and the row ends **Held**, nothing written. The next pass shows the change (a conflict, or in step if it matches the person's value).
  - **Main compares values.** A change made and undone between the two reads (A→B→A) leaves A, the value the person saw; B was replaced by the teammate who made it, not by GameGrid.
  - **Only a change in the moment between main's read and the write can still be replaced.** That is the whole window.
  - **That replaced value is not in GameGrid's recovery store.** The store keeps the value main read (§5.5), not the one that slipped in after it. The replaced value can be found only in **GitHub's own history**: a title in the issue's events (`renamed`), a body in its edit history (`userContentEdits`), labels, assignees, milestone and state in the issue's events.
  - The screens and main's confirmation say so in plain words: "GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub's history keeps it." Never "can't overwrite".
  - The model checker counts how often it hits this exception (§8.2), so it stays the only path by which a value nobody saw is overwritten.

### 5.5 Restore: a recovery store for both sides (UX need 6)

- **GameGrid's side.** When GitHub's value replaces one on the task (an automatic merge, or Take GitHub's), the **full replaced value** is written in the same transaction. That is the full document for a description, the whole list for labels and assignees, and the plain value otherwise.
- **GitHub's side.** When GameGrid **sends**, GitHub's previous value, **as main read it just before the write**, is written in the same transaction that settles the send, before the base moves to the sent value (§5.1). Main returns that value with the write's result, and with `status(key)` after an unknown outcome, so a send settled after a restart still records it. That is the complete raw body, the whole lists, or the plain value. In code: the `applied` event carries `before`, and its outcome's `recoverGithub` is the copy to write.
- **Where it lives.** Both go to the task's change log, which already keeps full old values. Its rows gain `source: 'github' | 'sent'` and `restorable: true`.
- **Restore.** **Restore my value** puts a value back as a normal local change, which is reviewed and sent like any other. A replaced GitHub value can be copied back the same way. Where no full copy exists, the screen offers no Restore.
- **No body text in main's log.** Main's audit log keeps no body text (decided); the full values the person needs live in the change log, on their own machine.

### 5.6 Clocks

The local clock is never used against GitHub's.
- **`since` cursors** are GitHub's own timestamps, minus a margin (§5.1).
- **Send times**, for matching, are taken from the `Date` header of the response to the request just before the send, or of the send itself when it answered.
- **Rate-limit resets** (`x-ratelimit-reset`, an epoch on GitHub's clock) are converted with the offset between GitHub's `Date` header and the local clock, measured on every response.

### 5.7 Rate limits and back-off

- **Main's own pacing.** Writes go one at a time per account, at least 1 s apart, under caps of 30 a minute and 300 an hour. That is well under GitHub's content-creation limits of 80 and 500 (§6.6). Main keeps the counters, and they survive a restart.
- **The shared budget.** Reads and writes share the budget signal (`src/github/budget.ts`).
- **Rate-limit answers.** A 403 or 429 that GitHub marks as a rate limit stops sending for that account until `retry-after` or the converted `x-ratelimit-reset`, and for at least 60 s. The rows stay `waiting`, with "GitHub asked GameGrid to wait until {time}".

### 5.8 Sync state on screen

- **Per field,** from the outbox rows for that field and the link's conflicts: Synced, Waiting to send, Sending, Not sent (with the reason), Not applied by GitHub, Check on GitHub, Needs your choice, Held (with the reason), Moved, Missing on GitHub (UX §3).
- **Per task:** the worst state of its fields, in UX §1c's order. It's shown on the task (with a line under the heading), on list rows and board cards, and as a task filter.
- **Per connection:** connection-wide problems show once, as a banner with the fix:
  - signed out;
  - access removed;
  - the App not yet approved to write;
  - sending paused;
  - a grant missing.
- **Retry** is on failed rows. **Retry all not-sent** never includes Check on GitHub.

---

## 6. What GitHub's documentation says

Every claim here comes from docs.github.com, read on 2026-11-27, and was checked again in the lead's review. The full notes are `t3-github-permissions-research.md` in the shared notes. "Inference" marks what the docs don't say outright.

**The baseline.** A GitHub App user access token "only has permissions that both the user and the app have", and reaches only what both can reach ([user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)). So every write needs the App's permission **and** the signed-in person's own role in the repo.

### 6.1 Issues

- **Repository permission "Issues": Read and write** covers:
  - creating an issue;
  - editing title and body;
  - closing and reopening with `state_reason`;
  - setting a milestone;
  - adding and removing labels and assignees.
- **Which endpoints accept Pull requests (write) instead.** "Create an issue" needs Issues (write) only. Update, labels, assignees, milestones and comments also accept Pull requests (write) ([issues](https://docs.github.com/en/rest/issues/issues), [labels](https://docs.github.com/en/rest/issues/labels), [milestones](https://docs.github.com/en/rest/issues/milestones), [assignees](https://docs.github.com/en/rest/issues/assignees), [App permissions reference](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)).
- **Labels and milestones need no separate permission.** The same permission lets a user token **create** labels and milestones too. GameGrid has no operation for that (§7.1), so main refuses any label it hasn't just read from the repo itself (§7.2).
- **The person's role matters, and GitHub drops silently.**
  - "Only users with push access can set labels for new issues". Without push access, labels, milestone and assignees are "silently dropped", on create and on update.
  - Editing needs the issue's author, push access or the Triage role ([issues](https://docs.github.com/en/rest/issues/issues)).
  - Hence §2.6. Main reads the person's `permissions.push` from `GET /repos/{o}/{r}`, which returns the authenticated user's permissions on the repo. *Inference: this field is present for user tokens.* T3a checks it against the mock and in the smoke run.
- **`state_reason`** takes `completed`, `not_planned`, `duplicate`, `reopened` or null, and is "Ignored unless state is changed". GameGrid uses `completed` and `not_planned`.
- **Length caps in main:** 256 characters for a title, 65,536 for a body or comment. These are GitHub's long-standing limits, but the pages above don't restate them. **To confirm in the smoke run (§8.5).**

### 6.2 Comments

- **Permissions.** Listing needs Issues: read, which is granted today. Creating needs **Issues: read and write** ([comments](https://docs.github.com/en/rest/issues/comments)).
- **Authorship.** A comment made with a user token is made **as that user**, through the App.
- **Other people's comments.** Editing or deleting someone else's comment depends on the person's repo role ([managing disruptive comments](https://docs.github.com/en/communities/moderating-comments-and-conversations/managing-disruptive-comments)). GameGrid offers neither.
- **Deletions.** The repo-wide comments feed lists only existing comments, filtered by `since`. It has no record of deletions, hence the per-issue re-list in §2.5.

### 6.3 Assignees and people

- **Permissions.** `GET /repos/{o}/{r}/assignees`, and the one-user check (204 if assignable, 404 if not), need only **Issues: read** ([assignees](https://docs.github.com/en/rest/issues/assignees)). No organisation "Members" permission is needed: the reference lists these endpoints under Issues and Pull requests only.
- **Who can be assigned:** yourself, "anyone who has commented on the issue", anyone with write permission, and organisation members with read permission. At most 10 per issue ([assigning issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users)).
- **Skipped assignees.** Without push access, assignee changes are "silently ignored" (§2.6).

### 6.4 Projects v2: organisation-owned versus user-owned

- **Organisation-owned: yes.**
  - There's an **organisation permission "Projects"**, with read, write and admin levels. The org project endpoints accept GitHub App user tokens with it ([App permissions reference](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps), [projects](https://docs.github.com/en/rest/projects/projects), [items](https://docs.github.com/en/rest/projects/items), [fields](https://docs.github.com/en/rest/projects/fields)).
  - Repository project permission "will not be sufficient" ([automating projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/automating-projects-using-actions)).
- **User-owned: no.**
  - There's no user or account permission for Projects.
  - Every REST endpoint for user-owned projects says it "does not work with GitHub App user access tokens" (same pages).
  - Fine-grained tokens list "Projects owned by a user account" as a known gap ([personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)).
  - *Inference for GraphQL:* the same limit applies. The T4 spike confirms it with one query.
- **This is a gap against D2.** The options and their costs:
  1. **Move the Project into an organisation** (recommended). The App token keeps working.
  2. **A second sign-in, through an OAuth App with only the `project` scope** ([OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)). This is **T4b**, about M, built only if the owner asks. It covers all of the person's projects, and private-repo items may need `repo`, which the plan refuses.
  3. **A classic personal access token.** Not recommended: the docs call these "less secure", and the token is long-lived.
  4. **A fine-grained token:** not possible.

### 6.5 Projects v2 operations, order and limits

- **Mutations** ([GraphQL projects reference](https://docs.github.com/en/graphql/reference/projects)):
  - `addProjectV2ItemById` adds an item.
  - `updateProjectV2ItemFieldValue` sets one value at a time ("Only 1 value can be updated at a time").
  - `updateProjectV2ItemPosition` moves an item after `afterId`, or to the top when that is null.
  - `deleteProjectV2Item`, `archiveProjectV2Item` and `clearProjectV2ItemFieldValue` exist too; GameGrid has no operation for them.
- **Adding an item twice is safe.** "If you try to add an item that already exists, the existing item ID is returned instead" ([using the API](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects)). So a timed-out add can be retried (§3.4).
- **What the mutations can't do.** They can't set assignees, labels or milestone, and "You cannot add and update an item in the same call" (same page). So an add and its field settings are separate rows.
- **Errors.** Like any GraphQL call, a failed mutation can come back as HTTP 200 with an `errors` array and null `data` ([GraphQL limits and errors](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)). So outcomes are classified on `data` and `errors`, never on the status alone (§5.3).
- **Order.** `items(orderBy:)` defaults to `{field: POSITION, direction: ASC}`, and `POSITION` is the only order field. That is the board order GameGrid reads.
- **Limits.**
  - A project holds at most 50,000 items ([adding items](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-items-in-your-project/adding-items-to-your-project)) and 50 fields ([about projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects)).
  - `first`/`last` must be 1–100, and a call times out after 10 seconds.
- **No change feed.** Projects have none. Whether the Project's `updatedAt` moves on an item's field change isn't documented; the spike checks it, and an hourly full read backs it (§3.1).

### 6.6 Rate limits for writes

Sources: [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api), [GraphQL limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).

- **Primary limits.** A user token has the person's limit, **5,000 requests an hour**, shared with their other tokens and apps. It's 15,000 if the App belongs to an Enterprise Cloud organisation. GraphQL has 5,000 points an hour, or 10,000.
- **Secondary limits:**
  - 100 concurrent requests;
  - 900 points a minute **across all REST endpoints together**, and 2,000 for GraphQL. A write costs 5 points.
  - **content creation: at most 80 requests a minute and 500 an hour**, counting web, REST and GraphQL together.

  These are "subject to change without notice".
- **Guidance:**
  - Make requests serially, and "wait at least one second" between writes.
  - On a 403 or 429, wait `retry-after`, or until `x-ratelimit-reset`, or at least a minute, then back off exponentially.
- **So main's caps are 1 write a second, 30 a minute and 300 an hour.**

### 6.7 Conflict detection

- **No conditional writes.** REST: "Conditional requests for unsafe methods, such as POST, PUT, PATCH, and DELETE are not supported unless otherwise noted" ([best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)). GraphQL project mutations have no version argument either.
- **What can be compared:**
  - an issue's `updated_at`;
  - a conditional GET with the stored ETag (a 304 doesn't count against the limit);
  - the Project's and item's `updatedAt`.

### 6.8 Idempotency

- **No idempotency keys** are documented for creating issues or comments. `clientMutationId` isn't described as de-duplicating. The one documented exception is `addProjectV2ItemById` (§6.5).

### 6.9 Redirects

- **What the docs say.** "Assume that any request may result in a redirection" ([best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)). Renamed and transferred repos redirect until a new repo takes the old name ([renaming](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository), [transferring](https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository)).
- **GameGrid never follows a redirect on a write** (Czar). Main returns `moved`.
  - **Repo renamed:** the read path looks the repo up by its pinned numeric id (`/repositories/{id}`). If it's the same repo under a new name, the person confirms the new name in main's grant window, which re-grants it.
  - **Issue transferred or converted:** the repo is unchanged, so that's the issue-level flow of §2.8. The repo-rename flow is never used for it.

### 6.10 Changing the App's permissions, and telling failures apart

- **Approval.** New repository or organisation permissions need each installation's owner to approve them. Until then, "the GitHub App will still retain its current permissions" ([modifying an App](https://docs.github.com/en/apps/maintaining-github-apps/modifying-a-github-app-registration), [approving updated permissions](https://docs.github.com/en/apps/using-github-apps/approving-updated-permissions-for-a-github-app)).
- **The setup check** reads the installation's permissions from `GET /user/installations`. *Inference:* the list includes each installation's `permissions` object; T3a verifies it.
- **A refused write is classified by reading, never assumed to be an approval problem.** On a 403, 404 or 410, or a GraphQL `FORBIDDEN` or `NOT_FOUND`, main reads before naming a cause:
  1. **The installation lacks the permission** (installations list) → **not-approved-yet**: one banner, "The organisation owner may still need to approve the new permissions".
  2. **The repo is no longer readable** → **no-permission** ("You no longer have access to this repo").
  3. **The issue is `locked` and the person lacks push** → **locked** ("The conversation on this issue is locked").
  4. **The issue answers 404 or 410** while the repo reads fine → **gone or moved** (§2.8).
  5. **Otherwise** → **no-permission**, with the row's own failure shown on that row.

### 6.11 What the owner must change

On the GitHub App's settings page (organisation admin), then approved for each installation:

| Permission | Today | For T3 | For T4 |
|---|---|---|---|
| Repository → Metadata | Read | Read | Read |
| Repository → Contents | Read | Read | Read |
| Repository → Issues | Read | **Read and write** | Read and write |
| Repository → Pull requests | Read | Read (no change) | Read |
| Organisation → Projects | none | none | **Read and write** |
| Organisation → Members | none | not needed (§6.3) | not needed |

- **Then each person** signs out of GameGrid and in again, and runs setup.
- **User-owned Projects** need one of the options in §6.4.
- **The setup guide** (`docs/integrations/github-app-setup.md`) gets these rows when T3a ships.

---

## 7. Security

With the GitHub Czar, who owns the broker and Electron main.

### 7.0 What the boundary does, and what it doesn't

- **What the split stops.** The split between main and the server stops three things from reaching tokens or choosing their own GitHub calls:
  - bugs;
  - injected requests;
  - a hijacked page.

  With this revision, a hijacked page or a server bug also **can't write without the person's clicks in main's own window**, and can't write in bulk through a standing approval (§7.2).
- **What it doesn't stop: code running as the same OS user.** The server is a Node process running as that user, and no design here protects against such code.
  - It can read and write userData.
  - On **Windows**, `safeStorage` encrypts with DPAPI, scoped to the user, so any process running as that user can decrypt tokens and grants, or encrypt new ones.
  - On **Linux** without a keyring, `safeStorage` falls back to a fixed key.
  - Only macOS's Keychain limits access per app.

  So on Windows and Linux, tokens, grants, main's sent-keys record and its counters resist other users and copied files, **not other code running as the person**. The revocation counter lives in the same folder, so such code could roll it back together with the grants. This design claims nothing more.
- **The new risk is publishing.** Reads can't carry local data out; a write can, even to a **private** repo. An image or link in an issue makes GitHub's image proxy, or the reader's browser, fetch an outside URL. So main checks content itself (§7.2), and each person's consent in main limits what goes out.

### 7.1 Writes stay in main, as narrow named operations

- **A new module in main, owned by the Czar:** `src/desktop/githubWrites.ts`, with its own `GitHubWriter` interface and IPC ops `github.write.<name>`.
  - It shares one authorised exchange with the read broker (tokens, refresh, timeouts, size cap).
  - `request()` and its route list **don't change**: they stay GET only.
- **The operations.** The server can call only these. Each has a constant method and route template, or a constant GraphQL document with variables only:

| Operation | GitHub call |
|---|---|
| `issue.create` | `POST /repos/{o}/{r}/issues` |
| `issue.setTitle` | `PATCH /repos/{o}/{r}/issues/{n}` with `title` only |
| `issue.setBody` | `PATCH /repos/{o}/{r}/issues/{n}` with `body` only |
| `issue.setState` (state, state_reason) | `PATCH /repos/{o}/{r}/issues/{n}` |
| `issue.setMilestone` | `PATCH /repos/{o}/{r}/issues/{n}` |
| `issue.labels.add` / `.remove` | `POST /repos/{o}/{r}/issues/{n}/labels`, `DELETE …/labels/{name}` |
| `issue.assignees.add` / `.remove` | `POST /repos/{o}/{r}/issues/{n}/assignees`, `DELETE …/assignees` |

  A **404 on a remove** whose label or assignee is already gone from the issue counts as **success**: the intended state is reached. Main confirms it with its own read of the issue before reporting it.
| `issue.comment.create` | `POST /repos/{o}/{r}/issues/{n}/comments` |
| `project.item.add` | GraphQL `addProjectV2ItemById` |
| `project.item.setField` | GraphQL `updateProjectV2ItemFieldValue` (mapped fields and types only, §3.2) |
| `project.item.move` | GraphQL `updateProjectV2ItemPosition` |

- **New named read operations** (all GET, or constant GraphQL queries):
  - the Project reads (fields, items, order, `updatedAt`);
  - `issue.events` (who changed the title, state, labels and milestone, §5.4);
  - `issue.contentEdits` (GraphQL `userContentEdits`, who edited the body);
  - `issue.comments.list` (the per-issue re-list, §2.5);
  - `repo.byId` (visibility, `permissions.push`, the current name).

  There's no free-form REST path or GraphQL from the server.
- **No operations for removal.** There's no operation to delete, archive, transfer or lock anything, to edit or delete comments, or to create labels or milestones (§1.3). The two `DELETE` calls only take a label or an assignee off one issue.
- **Checks main does itself, never trusting the server (Czar):**
  - **Repos are pinned by numeric id.** Before a write, main checks with its own read that owner/name still resolves to the granted id.
  - **GraphQL ids are opaque,** so main checks them with its own constant query. The item must be in the granted Project, and the field must be a mapped field of that Project. The option must belong to that field, and `afterId` must be an item of the same Project. The content must be an issue in a granted repo.
  - **Visibility** (public, internal or private) is read by main itself, by repo id, before the grant window and before each write. A cheap ETag GET, it's never taken from the caller (§7.3).
  - **Labels:** main reads the repo's label list itself, just before sending a label add. A label that's no longer in the repo (renamed or deleted while offline) is refused, and the row is Held with "Label no longer exists on GitHub". So no add can ever create a label.
  - **Unknown argument keys** are refused. Every string and array is capped: title 256; body and comment 65,536; label 50 characters and 100 per issue; assignees 10.
- **Pacing:** serial, 1 s apart, 30 a minute and 300 an hour (§5.7).
- **Retries:** none after a timeout, reset or 5xx. Main returns `unknown_outcome`, except for `project.item.add` (§3.4). A 401 refreshes and retries once. A failed refresh returns `signed_out` (§5.3).
- **Redirects** are never followed: `moved` (§6.9).
- **Error bodies stay in main.** Main returns a closed set of codes, classified as in §6.10. For GraphQL, `data` and `errors` decide, not the status (§6.5). Tokens, including `temp_clone_token`, are stripped from replies.
- **Sign-out during a write.** A write that was sent has happened: it's logged and reported as sent. Main checks the account generation and the grant again right before sending.
- **Mock base, and e2e:**
  - With `GG_E2E=1`, if the mock isn't accepted, every write is refused.
  - Each grant records the API base it was made against, and main refuses a grant whose base isn't the current one. So a mock grant can never act against api.github.com.
  - The e2e hook that answers main's windows is **compiled out of user builds** (a build flag the packaging step sets). It's never switched on by an environment variable.
- **Client id.** The client-id rules stay as they are, and a client-id change also revokes every grant.
- **IPC.** The closed op table stays. The renderer gets no write or grant IPC, except requests that **open** main's windows. Those have exact-origin and main-frame checks, and are opened only as §7.3 allows.

### 7.2 Approvals in main: every write is approved where the server can't fake it

The lead's must-fix: main itself refuses any write that lacks an approval bound to that exact payload, repo, account and visibility.

- **Main's confirmation window.** It's a small window owned by main, not the page.
  - It shows the account, the repo, the visibility read by main (**PUBLIC** or **INTERNAL** clearly marked), and each change by field.
  - Full text shows in a scrolling, read-only view. Long text is never cut, and line counts and lengths are shown.
  - The buttons are **Send** and **Cancel**, and Cancel is the default.
  - Main **sends exactly the bytes it displayed.** It holds the payload from the moment the window opens. Nothing is read again from the server after the click.
- **When it opens (UX):**
  - Only directly after something the person did in the window. Main checks that real input (a key or a click) reached the window within the last 2 seconds. *To verify in T3a:* Electron's input events on `webContents` give main this signal.
  - **At most one window a minute.** The only exemption is a row on **main's own Held list**, and being refused for want of an approval does **not** earn a place on it (Czar B4). A row is on the list only if one of two things holds:
    - main held it **after the person had already seen it in one of main's windows**;
    - it hit the standing-approval cap.

    Each entry is exempt **once**. After any Cancel or close, all send windows are blocked for the full minute, exempt ones included, unless the person starts again from a control main owns (a native menu item). Held rows are grouped into one batch window, and the list's size and how fast it can grow are capped. A claim from the renderer or the server that a row is Held counts for nothing.
  - **An activation delay:** the window's **Send** button only works about 1 second after the window appears and has focus. So a key the person was already pressing, or typing that carries on, can't press it.
  - It never opens from the background sender, a reconnect or a timer.
  - A row that needs it at sending time is **Held**, with "Needs your confirmation" (`needs-confirmation`). It opens when the person presses **Review and send**.
  - Cancelling holds the row as `confirmation-cancelled`.
  - There's one window per action or batch. The in-page button that leads to it reads "Continue to confirm…".
- **What an approval is.** Clicking Send creates one **single-use approval** per row. Main holds it in memory and records it in its own encrypted store. It's bound to:
  - the payload's sha-256;
  - the repo id;
  - the issue number, or the item id;
  - the visibility main read;
  - the account's numeric user id;
  - the outbox key.

  If any of these differs when the row is sent, main refuses it, and the row is Held, `changed-since-approval`.

  An unused approval lasts **10 minutes** by main's monotonic clock (lead's decision), checked before any network call and again last before sending. Expired, main deletes only the approval and refuses with `approval-expired`: nothing is sent, and the key's claim, status and `before` are untouched. The row is Held, "Approval expired: confirm again"; it is never retried by itself, and a new approval goes under a new key, as any retry.
- **Standing approvals** let the person skip the in-page review for one kind, after ticking "Don't ask again".
  - **Structured fields only** (lead's decision): labels, milestone, assignees, and a Project's single-select or iteration field. **No free text**, so titles always go through main's window (`issue.setTitle` is its own operation, §7.1).
  - **Not Project Status** (Czar B3; changes the lead's decision 11, for the lead to confirm): an organisation Project's built-in workflow can close or reopen an issue when Status changes. So a Status write always goes through main's window, which says that Project workflows may close or reopen the issue. Other single-selects (priority) and iterations stay eligible. The T4 spike checks whether API field writes trigger those workflows.
  - They're created only through main's window ("Send label, milestone, assignee and board-field changes to owner/repo without asking each time?").
  - They never cover titles, descriptions, closing or reopening, comments, new issues, dates, any write to a public or internal repo, or **any removal** (a label or assignee taken off, a milestone cleared: lead's decision). So a standing approval can only add or set.
  - **Main checks every value against its own reads,** never the caller's:
    - each label against the repo's label list main just read;
    - each assignee against the assignable list main read;
    - each milestone against the repo's open milestones main read;
    - each option or iteration id against the mapped field main read;
    - the issue or item against **main's own record of linked issues** for the grant. Main adds an issue to that record only through its own windows:
      - an issue main created;
      - the issues listed in the grant window at setup, which shows the connection's existing T2 links by number and title;
      - the issues listed in a window for each later **Link**, **Import** or **Relink** in two-way mode ("Allow writes to these 3 issues?").

      The server can't add to the record.

    Content checks still apply.
  - **Main caps them: at most 10 writes a minute and 60 an hour per account.** Past the cap, the remaining rows are Held, `needs-confirmation`, until the person confirms them in one batch window. So a hijacked page or a server bug can't write in bulk.
  - They're revoked with the grant, and from Settings.
- **Repeated keys.** Main records every outbox key it has sent an intent for, and refuses any key it has seen. A row copied, reset or replayed by the server is refused, whatever its state in SQLite says.
- **Content checks** run in main, on the exact text to be sent, in every repo, private ones too. **They work on the parsed Markdown tree**, not the raw text. Main parses with the same GFM parser, in its own worker with a time limit; text that times out is refused. So a code span or code block containing `<x>` or `![` is just code, and is fine.
  - **Refused**, because GameGrid's serializer never produces them, so their presence means something else wrote the text:
    - HTML nodes, including HTML comments;
    - image nodes;
    - link reference definitions;
    - links and autolinks whose URL isn't `http:`, `https:` or `mailto:` (so no `file:`);
    - bidi controls (U+202A–U+202E, U+2066–U+2069, U+061C, U+200E, U+200F);
    - zero-width characters (U+200B–U+200D, U+2060, U+FEFF), anywhere in the text, code included.

    Other Unicode format characters are allowed: emoji sequences and some scripts need them.
  - **Warned about in the window,** each listed and highlighted, with Send still allowed:
    - text that looks like a local path (a drive letter and backslash, `\\host\`, `/Users/`, `/home/`, `~/`, or the person's own user folder);
    - links to any host other than github.com.
  - **Bodies brought from GitHub.** A body that round-trips (§2.4) can't contain the refused forms. If a GitHub body does, it isn't editable here, so the refusal can only fire on text GameGrid didn't produce.

### 7.6 Broker hardening (the Czar's review of revision 4, adopted)

The Czar owns this code. Each rule below is adopted as written in `github-two-way-broker-concerns-r4.md` (shared notes), with the Czar's numbering: A1–A6 are the Czar's own, B1–B11 come from two read-only reviewers.

- **Main's windows (A1).** They're separate from the main window:
  - a page bundled with the app, never served by the local server;
  - their own minimal preload, sandboxed, under a strict CSP;
  - all text set with `textContent`, and no navigation or new windows.

  Main accepts Send or Grant only from that window's own main frame. The main window and its preload get no handle on it.
- **Hidden text (A2).** Tag characters (U+E0000 block) and variation selectors are allowed only inside valid emoji sequences. Otherwise they're refused, or shown as code points. Titles too.
- **Paths (A3).** Label names `.` and `..` are refused. After filling a route template, main checks that the final `URL.pathname` equals the template filled with the encoded values, for the label, owner and repo alike.
- **Stores fail closed (A4).** If the grant, sent-keys, counter or audit store can't be read or written, every write is refused. An unreadable sent-keys store never loads as empty. The intent line and the key claim are durably written (flushed) before the fetch.
- **Revocation on a failed refresh (A5)** happens only when GitHub **rejected** the refresh, never on a network error, a 5xx or an unknown OAuth error. Grants are also revoked when an account is dropped because the client id changed in the file or the environment.
- **Deadlines (A6, B11).** A write never waits in main past a short deadline: it returns `rate_limited`, meaning not sent. A client IPC timeout counts as `unknown_outcome`, never as a retryable `network`. When the deadline passes, the server exits or quit begins, a queued job ends `not_sent` and is never sent later.
- **The canonical envelope (B1).** Main builds one envelope per write and renders the window only from it. It holds:
  - the op and the API base;
  - the account id and the repo id;
  - the issue number, or an explicit `new`;
  - the project, item, field and option ids, and `afterId` (an explicit null means "to the top");
  - every argument, including `state`, `state_reason` and `milestone`, with explicit nulls.

  The approval and the Held-list entry both store the envelope's hash, and at send time main recomputes it from the actual request. Standing-approval kinds are derived from the op and its arguments, never from a label the caller gives. So an approved comment can't run as `setBody`, and an approved add can't run as a remove.
- **The window names the target and shows what is replaced (B2).** Before showing the window, main reads the target itself and shows its number, current title and state. Pull requests are refused.
  - For every replace, remove or close, it shows **main's own current value** beside the new one, with a diff for the body.
  - The approval binds a hash of that current value. Main reads again just before sending, and any difference holds the row as changed-since-approval.
  - The window says plainly: "GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub's history keeps it." (§5.4)
  - Main returns its own pre-write value as the recovery copy (§5.5), so a hostile server can't skip or falsify it. That copy is kept encrypted in main until the engine acknowledges it: an explicit exception to "no body text", kept out of the audit log.
  - **The contract** (`src/github/writeOps.ts`, agreed with the GitHub Czar, revision 8):
    - Every request carries `expected`, the op's field as GameGrid read it just before sending; it is null only for an op that writes no existing field (a create). Main refuses when its own read differs (`changed-since-approval`, with its read as `current`); nothing is written and the row ends Held. `expected` is outside the envelope hash, so it can only make main stricter. For single-use approvals main also requires its read to match the value its window showed.
    - Title, body, state and milestone compare whole; the body as raw text. A label or assignee op compares **only its own element's presence** (labels case-folded, logins case-insensitively), and the single-use window binds the same: a teammate's change to another label never holds it.
    - `expected`, `before` and `current` are GitHub's own values: checked by type and a generous size only, never by the bans on text GameGrid sends, and never normalised, except that a null body is `''` and state is normalised (an open issue's reason is null, GitHub's `reopened` included; a closed issue with no reason is `completed`).
    - A sent outcome carries `before` (main's read; null for a create), and so does `status(key)` for `sent` and, when main had read the field, for `unknown`.
    - `ack(key)` tells main the engine has committed the result and its copy. Main keeps the copy **at least 7 days after an ack** and at most 30 days without one; after that `status(key)` has no `before` and the engine records GitHub's previous value as unknown. An ack never changes the key's claim or status. The 7 days are the limit on a hostile server: acking at once can't erase main's copy sooner.
  - Every row in a batch gets the same read and display. Single-use writes, not only standing ones, are limited to main's record of linked issues.
- **What GitHub does that the text doesn't show (B3).** Above the full text, main's window lists:
  - every mention, with teams marked, since mentions notify people and can't be recalled;
  - every issue or commit reference, including cross-repo ones and GitHub URLs, with its resolved destination, since these add cross-references on other issues;
  - every link whose visible text differs from its URL.

  Mentions and references are found with GitHub's autolink rules on text nodes, titles included. `mermaid`, `math`, `geojson`, `topojson` and `stl` blocks are marked "GitHub shows this differently".
- **Main's record of linked issues (B5).**
  - The Link, Import and Relink windows follow the send windows' input, rate and activation-delay rules.
  - Main shows each number and title from its own read, refuses pull requests, shows the full count, and flags issues the person didn't pick in that action.
  - Entries are removed on unlink, task delete, disconnect, and moved or gone. A removal request from the server is always honoured.
  - The person can view and remove entries in a window main owns. Turning two-way off or revoking the grant clears the record.
- **Duplicate creates and comments (B6).** Main keeps a durable index of create and comment intents: account, repo id, issue number or `new`, a hash of the normalised content, the outcome and the time. It's independent of audit-log rotation.
  - A new request that matches an entry that is sent, unknown or has no result line shows "GameGrid already sent, or may have sent, this at {time}", links the issue where known, and needs a separate explicit confirmation.
- **Writes have their own exchange (B7).** It reports an explicit phase.
  - Only connect-phase causes on an allowlist (DNS failure, connection refused, connect timeout) mean `not_sent`. Any unrecognised error is `unknown_outcome`.
  - Once headers arrive, the status decides. A 2xx is `sent` even if the body is too large, unreadable or corrupt, or the read after the write fails; its applied values are then `unverified`, never failed or retried.
  - Any exception after the fetch starts maps to `unknown_outcome` or `sent`, never to `network`.
- **One write queue per account in main (B8).** A queued job's first step, before any network await, atomically checks and claims the key, the approval and the cap slot, and persists the claim. The claim is released only on a proven `not_sent`, and reusing the approval then has its own defined path. A second call with a claimed key is refused.
- **One write attempt function (B9).** The read path's inline retry is not reused for writes. One attempt does three things in order:
  1. refreshes the token if needed;
  2. runs every check: the grant and its revocation counter, the account id and generation, the repo id, the visibility, the value lists, and the approval binding;
  3. sends, with no await between the checks and the fetch except local synchronous ones.

  After a 401, the whole function runs again from the top. **Stop all writing** sets a flag that is read immediately before the fetch.
- **The account is known (B10).**
  - Writes and both windows need a user id read by `GET /user` with a token of the current account generation. A missing id means refuse (`signed_out` or held), never a match. It must equal the ids in both the grant and the approval.
  - A sign-in that replaces an account suspends writes at once, and revokes grants unless the id is proven the same.
  - The window records the generation it was opened under.
- **Results survive (B11).**
  - The result line stores the created ids (issue number, comment id, item id) and the applied non-text values.
  - A read op, `github.write.status(key)`, returns `queued`, `in_flight`, `sent` (with ids), `not_sent` or `unknown` (an intent with no result). The server calls it for every sending or unknown row at start-up, after an IPC timeout, and before it offers Send again. Send again is refused while the key is queued or in flight. The settlement of unknown rows (§5.3, T10–T12) asks main first, and only then reads GitHub.
  - `will-quit` refuses new writes. It then waits, for a bounded time longer than the fetch timeout, for the write in flight and for its result line to be durably written. If time runs out, the lone intent line reads as unknown.
- **Tests (8.3) gain:**
  - comment swapped for `setBody`, add swapped for remove, and a changed `afterId`, each refused;
  - a 201 with a stalled, oversized or garbled body, which stays sent;
  - two simultaneous calls with the same key, and a parallel burst against the cap;
  - a 401 refresh during which Stop all writing is pressed, after which the write is refused;
  - a sign-in replacing the account while a row waits, after which writes are suspended;
  - a quit with a write in flight, after which the result line is written or reads as unknown;
  - `.` and `..` labels refused;
  - a store that can't be read, after which writes are refused.

### 7.3 Write grants in main (Czar)

- **What a grant is.** `{ apiBase, accountUserId, repoId, fullName, ownerType, visibility, projectId?, projectTitle?, mappedFields?, grantedAt, generation }`, stored by main in userData, encrypted with `safeStorage`. A revocation counter (`generation`) stops an old copy of the file from being replayed. What that does and doesn't protect against is in §7.0.
- **None by default.** A grant is created only through main's grant window.
  - The window names, **from main's own reads by numeric id:** the account; each repo's full name, owner type and visibility; and the Project's title, owner, visibility and mapped fields.
  - It opens only from a setup that main itself started on a person's action (§7.2's input rule). There's at most one grant window per setup, and at most one a minute.
  - It lists all of a setup's repos in one window, so a later look-alike name can't ride on a habit click.
  - The server can ask for a grant or revoke one, but never create one.
- **Revocation.** Grants are revoked on:
  - sign-out, or a failed refresh (§5.3);
  - a client-id change, or a different GitHub user id;
  - a repo id that no longer matches;
  - turning two-way off;
  - **Stop all writing** in Settings → GitHub.

  A repo whose visibility main reads as changed since its grant holds all writes until it's granted again.

### 7.4 The audit log (Czar)

- **Where:** JSON lines in main's userData, written only by main, capped in size and rotated.
- **What:** an `intent` line before sending and a `result` line after. Each holds the ISO time, the op, the repo id or Project id, the issue number, the account user id, the args hash, the approval id, the outbox key, the status and the outcome.
- **What never goes in:** tokens, and body text (decided).
- **Append-only is a convention** (§7.0). A hash chain shows only casual tampering.
- **Reading it.** The activity view reads it through one read-only IPC op.

### 7.5 Tokens and untrusted text

- **Tokens** never leave main (since T2), with the honest limits of §7.0.
- **Text from GitHub stays untrusted.** It's parsed only in the Markdown worker, under its time limit. Titles, labels and logins are plain text.
- **Outbound Markdown** comes from the allowlist serializer (§2.4), and main checks it again (§7.2).

---

## 8. Test plan

### 8.1 The mock GitHub, extended

The e2e loopback mock and the int `FakeGithubBroker` both gain:
- **REST writes** for each operation in §7.1, and the new reads: assignees, the repo-wide comments feed, the per-issue comments re-list, issue events, and repo by id with `visibility` and `permissions.push`.
- **Switches** for:
  - 403 not approved, 403 locked, and 403 no access;
  - 404 and 410;
  - 422;
  - a secondary rate limit with `retry-after`;
  - **received but no answer**;
  - 5xx;
  - 301 moved (repo) and a transferred issue;
  - a silently dropped label, milestone or assignee;
  - a label renamed while offline;
  - a skewed `Date` header.
- **GraphQL** on `POST /graphql`:
  - It answers only the constant documents main holds, and answers 400 to anything else.
  - It holds an in-memory Project: fields, options, iterations, items with positions, `updatedAt`, and `userContentEdits`.
  - It returns an existing item for a repeated add.
  - It returns **HTTP 200 with `errors`** for forbidden and not-found ids.
- **A request log,** so tests assert which writes were made, in which order, and that **no create or comment arrived twice**.
- **No network, no tokens, no real names.**

### 8.2 Int tests (`src/tasks`, against the fake broker)

- **The merge as a table:** every synced field × {neither, GitHub only, GameGrid only, both same, both different}. When both changed differently, neither side is written. **Sets never conflict**: adds and removes from both sides merge, per element.
- **The model checker** (`tests/int/tasks-sync-modelcheck.int.spec.ts`; fourth review, extended after the lead's two reviews of the checker). It explores event sequences through `transition()` and the outbox functions over a world of targets, with their task values, GitHub's values, states and outbox rows.
  - **Worlds:**
    - one field, from an ordinary link;
    - from an unlinked task that a create (T24) links mid-sequence, sent as the task has it or with a kept-different field;
    - from two worlds already inside the race window (a row sending after main's read, with and without a newer edit queued), built by real steps with every invariant checked;
    - **two label elements through the real set path**, with case-folded spellings, from a link and from inside the window.
  - **The search:** every sequence up to length 3 from each world, plus 20,000 seeded runs of length 16 that favour the send cycle (start, main's read, GitHub changes, results). A bug inside the window takes five to seven events in order.
  - **Sending has three steps,** with any event allowed between them:
    1. GameGrid's read just before sending; the row is `sending`;
    2. **main's read** just before the write, which holds the row if GitHub changed since GameGrid's read (B2);
    3. a result: applied, not applied, failed, unknown and landed, unknown and lost, signed out.

    Edits, GitHub changes, passes, turning off and restarts (landed or not) can come anywhere.
  - **The events, for both worlds:** edits (including GitHub's own value, and the base), edits to a kept target with Sync again yes and no, stale saves (T3), GitHub edits (including the person's value), creates, passes, Keep mine, Take GitHub's, Keep it in GameGrid only, Decide later, Sync again, reviews, turning off and on, Link (replace) and Relink (compare).
  - **After every step** it checks:
    - I1: no person's value is overwritten without a choice;
    - I2: a pass leaves mirror = GitHub, and an in-step task = GitHub. GameGrid's check just before sending finds only the value the person was last **shown**, or their own, and so does every write, except the race;
    - **the race,** counted: a write after a real GitHub change (one that appears in GitHub's history) made after main's read. The state before sending must still have been sound;
    - B2: main writes only when its read matches GameGrid's; otherwise the row ends Held and nothing is written;
    - I3: at most one row in flight and one queued per target, and one write at a time;
    - I4: base, mirror and task are consistent with the state, including mirror = base while pending;
    - I6: a transition that replaces the task's value asks for a recovery copy (§5.5);
    - §5.5, GitHub's side: a send that replaced a GitHub value records the value main read. It does so in the transition that settles the send, before the base moves to the sent value, and no finished write is left without its copy;
    - every row records the target's base when made, and the check just before sending reads the target's own base.
  - **"Shown"** is a ghost: the last GitHub value the person was shown.
    - It's updated by prompts, choice screens, applied values and in-step targets, including a read pass with two-way off, where the task follows GitHub.
    - **A value counts as seen once it was on screen** (accepted): the checker doesn't model whether the person looked.
  - **At the end of every sequence**, I5: two drains each reach `clean`, in step with GitHub, with no row left. One drain takes GitHub's value. The other keeps the person's own value, which must then land, unless it already landed and a teammate changed it since.
  - **The run fails if:**
    - an (event, state) pair the table defines isn't reached, for the field or for the set;
    - the race or a B2 hold is never reached;
    - the race is never reached from a world with nothing sending.
  - **Numbers:**
    - field: 262,970 sequences, 31,309,135 invariant checks, 76 (event, state) pairs reached, 233 B2 holds, 23,915 writes in the race window, of which **3 from a world with nothing sending**;
    - two label elements: 108,272 sequences, 15,172,890 checks, 71 pairs, 156 B2 holds, 4,994 race writes, of which **8 from a world with nothing sending**;
    - the large race totals come from the two worlds that start inside the window, where every write that follows a GitHub change is one;
    - from an ordinary start, a race takes a GitHub change in the moment between main's read and the write: 3 and 8 runs in about 280,000 hit it;
    - about 25 s in the gate with the mutation checks. `GG_MODELCHECK_DEPTH` and `GG_MODELCHECK_RUNS` run deeper by hand.
  - **Mutation checks are tests** (lead's review). Each known bug is put in through the checker's `mutant` switch, which wraps `transition()`, `nextToSend()` and `planChange()` or changes the harness. The test requires the checker to fail with the expected invariant, so a checker change that stops catching one fails the gate.

    | Bug | Fails |
    |---|---|
    | T14 silently takes GitHub's value while staying pending (field and set) | I2 |
    | Keep mine (T18) without base := mirror | I4, mirror = base while pending |
    | T16's agreement without base := g | I4, clean |
    | T7 with a newer edit moves the base to an unseen value | I2 |
    | T26 on a clean target moves only the mirror | I4, clean |
    | a failed row outside `local-pending` backs off forever | I4 or I5 |
    | the race counted for a GitHub "change" to the same value (field and set) | the race: GitHub changed after main's read |
    | a second write while one is sending | I3, one write at a time |
    | a superseding row carries the oldest row's base | the row-base check |
    | a create that ended `not-applied` blocks its dependants | I5 |
    | a send that replaced a GitHub value records nothing | §5.5 |
    | main writes though GitHub changed since GameGrid's read | B2 |

    T26 on a clean label can't show the bug: one element is present or not, so GitHub can't hold a third value.
  - **What it found, now fixed:**
    - revision 5: T5's Sync again against a stale base; T28 leaving mirror ≠ base; T15 updating the mirror silently;
    - revision 6:
      - T7's newer-edit branch moved the base to an unseen GitHub value (now a conflict);
      - T26 on a clean target moved only the mirror;
      - a row that failed outside `local-pending` backed off forever (now superseded);
      - a create that ended `not-applied` blocked its dependants (an issue was still made);
      - unknown creates settled by comparing values (now main's status first);
    - revision 7: the race window narrowed to after main's own read, and §5.5's GitHub-side copy defined as main's read, carried on `applied` as `before`.
- **The state table, every transition (§2.3 T1–T30), table-driven:** one case per row, from a state and an event to the expected state, rows and effects. It includes the three cases from the third review:
  - A sending, B queued, A lands: B stays `local-pending` and goes next (T6), and nothing is reverted;
  - turn-on differences and fills stay `choice-pending` through a restart and a pass (T23, T17, T25);
  - an offline create sent hours later keeps its `kept-different` fields (T24, T25).
- **The other confirmed cases:**
  - an edit to a `kept` field asks (T5);
  - one label `choice-pending` doesn't freeze the others;
  - an unknown update that didn't land, with no newer row, is Held for review and stays `local-pending`, never Synced (T12).
- **Start-up check:** values that break an invariant become `conflict`; no value is ever reverted (T25).
- **Atomicity:** a crash injected between each pair of writes in a pass, and in a send, never leads to a sent old value or a lost page. Cursors and ETags never get ahead of their data.
- **Edit-began values:** a field changed underneath is neither saved nor queued.
- **Bodies:**
  - a truncated or over-cap body is read-only;
  - **a multi-byte body from T2** (for example 40,000 characters of CJK text, cut at 64 KB of bytes with no flag) is marked `bodyTruncated` by the migration and stays read-only until it has been re-read in full;
  - CRLF and trailing blank-line spaces round-trip;
  - unchanged lines keep their bytes;
  - a worker timeout makes the body read-only.
- **Outbox:**
  - Order per target: a backed-off row is superseded by a newer one and never sent after it.
  - **An older row that leaves `sending` unapplied while a newer row waits behind it** (failed with back-off, failed with a 4xx, or unknown and then not landed) becomes `superseded`. Back-off, Retry and Retry all never send it, and the newer row goes next. With no newer row, an unknown row that didn't land is Held for review (T12).
  - An `unknown` row blocks its target until it reaches a terminal state.
  - A local save writes the task, its change-log entries, the targets' states and its outbox rows in one transaction: a crash injected between them leaves all or none.
  - **Skipped states:** a target in `conflict`, `choice-pending` or `kept` is never sent and never overwritten by GitHub, until the person acts (§2.3).
  - Sets coalesce by element: add then add sends both; add then remove of the same new element cancels.
  - Supersession re-asks for approval.
  - Unknown updates settle as T10–T12.
  - Unknown creates and comments are matched automatically against inbound rows, with a skewed clock; Send again is offered only after a pass finds nothing.
  - A restart while `sending` → `unknown`, and nothing is resent by itself, including by Retry all.
  - A timed-out Project add is retried once.
  - Dependants of a failed create are Held.
  - The delete, move and unlink rules hold.
  - Signed-out rows are held and revoked.
- **Not applied:** dropped labels, milestone and assignees become `not-applied`, never loop, and never show Synced. Without push access, those fields are read-only.
- **Recovery:** both sides' replaced values are written in the same transaction; Restore makes a normal reviewed change.
- **Failure classes:** not-approved-yet, locked, gone, moved and no-permission are each told apart by reading.
- **Clocks:** the `since` margin and de-duplication, and a converted rate-limit reset.
- **Projects:**
  - the status match both ways;
  - writes held when fields change;
  - unmapped fields refused;
  - the hourly full read catches a Status change with `updatedAt` unchanged;
  - GraphQL 200-with-errors is a failure, not sent.

### 8.3 Main (the Czar's module)

- **Approvals:**
  - a write without a matching single-use approval or standing approval is refused;
  - a payload changed after approval is refused;
  - the standing-approval cap holds rows past 10 a minute;
  - a repeated outbox key is refused;
  - main sends exactly the bytes it showed.
- **The confirmation window** opens only within 2 s of real input. It never opens from a timer or the sender.
- **Content:** each refused form is refused (HTML, comments, images, reference definitions, file URLs, bidi and Cf characters); paths and outside links are flagged.
- **Grants:**
  - none by default, and only the window creates one;
  - names, visibility and mapped fields come from main's own reads;
  - at most one window per setup, and one a minute;
  - a replayed old grant file is refused;
  - each revocation trigger revokes;
  - a mock grant is refused against another API base.
- **Binding checks:** a renamed repo, a reused name, a foreign item, field, option or `afterId`, an unmapped field, a text value, and a label that has disappeared are each refused.
- **Outcomes:**
  - a timeout gives `unknown_outcome` with no retry, except a Project add;
  - a 401 retries once; a failed refresh gives `signed_out`;
  - redirects are never followed.
- **The audit log** has intent and result lines, and no body text.
- **The e2e hook** isn't present in a user build: the packaging test checks it. With the mock refused under `GG_E2E=1`, writes are refused.

### 8.4 E2E (the packaged test build, mock GitHub)

1. **Setup.** The permission check fails on a read-only App, then passes. Main's grant window (answered by the test build's hook) names a public repo from main's own read. Nothing is written during setup.
2. **Create an issue from a task** through main's window: exactly one create arrives, and the task is linked.
3. **Offline queue → reconnect → synced.** The mock goes down and three approved changes wait. A fourth change to the same title supersedes the third and asks again. The mock comes back, Sync now sends each once, in order, and the task shows Synced.
4. **Conflict and merge.**
   - The title changed on both sides: the prompt shows both values, with GitHub's editor and time from the events. Nothing is written on either side. Keep mine → main's window → sent.
   - A label added on GitHub and another added here both end up on the issue. A label removed here and kept there is removed. **No set conflict appears.**
   - Take GitHub's on the description, then Restore my value.
5. **Changed while editing.** A sync brings a new GitHub title while the form is open. Save sends nothing for the title, and asks.
6. **Assignment and permissions.** The picker lists the mock's assignable users. One matched and one unmatched login are assigned. The mock silently skips one → "GitHub didn't apply this", with Retry. On a repo where the mock reports no push access, labels, milestone and assignees are read-only from the start.
7. **Comments both ways.** A GitHub comment shows with its author. One sent from GameGrid arrives once. A comment deleted on the mock shows "Deleted on GitHub" after the task is reopened.
8. **Unknown outcome.** The mock receives a comment and doesn't answer. The next pass brings it back in the feed, and it's matched automatically: one entry, no Send again offered. The mock's log shows one comment.
9. **Project.** Add to the Project (and a timed-out add, retried once, still gives one item). A status change sets the mapped option. Renaming an option on the mock holds Project writes, with the banner.
10. **Failure classes.** A comment to a locked issue says "locked". A transferred issue shows "Moved", with Relink. The not-approved App shows one banner, not a failure on each row.
11. **Every request past sign-in** is a GET, a constant GraphQL read, or one of the named writes, and none went anywhere but the mock.

### 8.5 Real GitHub smoke checklist (the owner, once, with their App)

On a throwaway **private** repo and an organisation Project made for the test:
1. Change the App's permissions (§6.11), approve the change for the installation, then sign out of GameGrid and back in.
2. Set up two-way sync on the test repo. Check that main's window says "private" and names the account.
3. Create an issue from a task. Edit its title, body, labels, milestone and assignees. Close it as done, then reopen it.
4. Post a comment from GameGrid, and one on github.com. Check both show on both sides with the right author.
5. Assign a collaborator. Check the picker lists only people who can be assigned.
6. Disconnect the network, make three changes, reconnect and press Sync now. Check each change arrives once.
7. Change the title on github.com and in GameGrid before syncing. Check the prompt shows both, and that neither was overwritten.
8. Add the issue to the test Project. Change its Status in GameGrid and on github.com, and check both directions.
9. Try a body with a local path and an outside link. Check that main's window warns about both.
10. Turn two-way off. Check that nothing more is sent, and that the audit log lists every write.
11. Delete the test repo and the Project yourself; GameGrid can't.

---

## 9. Steps, sizes and what can land in 1.0

Sizes as in the area plan: S ≈ 1–2 days, M ≈ 3–5, L ≈ 1–2 weeks of session work, each followed by the lead's review and the gate. T2 was planned as L and took about that, with three review rounds and two attack rounds. Writes deserve at least as much review. This revision adds main's approvals and content checks, which make T3a larger.

| Step | What | Size | Depends on |
|---|---|---|---|
| **T3a** Issue writes | **Main (Czar), about L on its own:**<ul><li>`githubWrites.ts` and its ops</li><li>the confirmation and grant windows</li><li>single-use and standing approvals with the cap</li><li>content checks</li><li>sent-key record</li><li>binding checks, pacing and audit</li></ul>**The rest:**<ul><li>the outbox with strict order, supersession and coalescing</li><li>the transaction rules and start-up repair</li><li>the edit-began check (the `rebase()` fix)</li><li>body completeness and round-trip</li><li>the recovery store, both sides</li><li>not-applied and the push-access check</li><li>failure classes</li><li>clock handling</li><li>setup</li><li>create, edit text, state, milestone, labels and assignees</li><li>per-field state and the outbox view</li><li>delete, move and unlink rules</li><li>the mock's writes</li></ul> | **L+**, about 3 weeks, with the Czar's part in parallel | this design approved; the owner changes the App's permissions |
| **T3b** Comments | the feed, mirror rows and worker documents, one list, sending through main's window, automatic matching, the deletion re-list, edited marks | **M** | T3a |
| **T3c** People | the assignable cache, the picker, adds and removes, the not-applied report | **S** | T3a |
| **T4** Projects (organisation-owned) | A spike first: a GraphQL call with the App token on a user-owned Project, and whether `updatedAt` moves on a field change. Then: the constant reads and main's id and mapping checks, the field matches, Status both ways, add and move, held writes on field changes, the hourly full read, and the board in the Project's order. | **L**, plus an **S** spike | T3a; the owner adds Projects write |
| **T4b** User-owned Projects (only if the owner asks) | a second sign-in through an OAuth App with `project` only | **M** | T4 |
| **T5** Offline polish | the bulk hold, the account-change hold, Look for it, Retry all, pruning, the activity view with filters | **M** | T3a–T3c |

**Altogether, about 8 to 10 weeks of work, with reviews** (up from 7–9 in revision 1, for main's approvals and content checks).

**1.0 versus 1.x (the owner decides; an honest estimate).**
- **Recommended:** ship 1.0 with today's read-only GitHub (T2), which is complete and gated. Then T3a + T3c as **1.1** (about 4 weeks), T3b with 1.1 or as 1.2, and T4 as **1.2**, with T5 alongside.
- **If 1.0 must include writes:** T3a alone is the smallest safe slice. That's about 3 weeks, plus the owner's App change and the smoke run.
- **Started now, with no GitHub write call** (allowed by the lead), on `v1/github-two-way`:
  - the `task-outbox` collection with its order and supersession rules;
  - the merge engine, with the local-change rule and the edit-began check;
  - the body completeness and round-trip check;
  - the recovery fields;
  - the mock server's writes and GraphQL.

---

## 10. Decisions

**Decided (lead, 2026-11-27):**
1. Conflicts are narrow and never resolved automatically. There are no "wins" rules.
2. Native confirmation, on UX/UI's terms: only on the person's action, Cancel as the default, and main's scrolling window with the full text (§7.2). It comes in addition to main's own approval check.
3. No body text in main's audit log. Full replaced values are kept in the task's change log (§5.5).
4. The send review: always for descriptions, close or reopen, comments, new issues and writes to public or internal repos. Other kinds can be skipped through a standing approval that main caps (§2.3, §7.2).
5. No label, milestone or Project creation, no comment edits or deletes, and no removal of Project items.
6. No bulk conflict choices beyond setup's starting choice.
7. Project fields: Status, priority and due date two-way; iteration read only; everything else ignored.
8. No hidden marker in sent text. Unknown creates and comments are matched automatically, and "Look for it" comes after (§5.3).
9. "Send board order" is off by default.

**Decided in the re-review of revision 2 (lead):**
10. The standing-approval cap: 10 writes a minute and 60 an hour per account.
11. Standing approvals cover structured fields only (labels, milestone, assignees, a Project single-select or iteration). No free text, so `issue.setTitle` and `issue.setBody` are separate operations. Main checks the values against its own reads.
12. The confirmation window opens only within 2 s of real input, at most one a minute, with about 1 s before Send works (§7.2).
13. Content checks work on the parsed Markdown tree. The character ban is narrowed to bidi controls and zero-width characters (§7.2).
14. The comment-deletion re-list cadence (§2.5), and the hourly full Project read until the spike settles `updatedAt` (§3.1).

**Decided in the third review (lead):**
15. An explicit sync state per field, or per element for sets, written in the same transaction as every change; ordering by outbox sequence, never by time; start-up never reverts a person's value (§2.3).
16. An unknown update that didn't land, with no newer row, goes back for review, not superseded (T12).
17. Standing approvals exclude every removal (§7.2).

**Decided in the fourth review (lead):**
18. Delete `remote-pending`; the form's choices are T3.
19. A model checker over the pure transition and outbox functions, run in the gate (§8.2).
21. **Project Status out of standing approvals** (Czar B3; for the lead to confirm, as it changes decision 11), and the Czar's broker hardening adopted in full (§7.6).
20. **The I3 interpretation (for the lead to confirm):** "never two non-terminal rows per target" is checked as at most one row in flight (sending or unknown) and at most one waiting, held or failed row. A new edit made while a row is in flight waits behind it (§5.2); the stricter reading would make the person wait to save.

**For the owner:**
- The App permission change (§6.11).
- User-owned Projects: move them into an organisation (recommended), or ask for T4b (§6.4).
- Whether 1.0 waits for T3a (§9).

---

## Appendix A. The lead's review of revision 1: where each finding is answered

| Finding | Severity | Answered in |
|---|---|---|
| Per-write approval only in the server and renderer; main must refuse unapproved or bulk writes | must-fix | §7.2 (single-use and capped standing approvals in main), §2.3, §7.0 |
| Data can leak out through a private repo in Markdown; main must scan outgoing text | must-fix | §1.3, §7.2 (content checks), §7.0 |
| Coalescing by field drops set adds and removes | must-fix | §5.2 (target per element, net intent) |
| A backed-off older row can overwrite a newer one | must-fix | §5.2 (one non-terminal row per target, supersession) |
| A truncated body can pass the round-trip check | must-fix | §2.4 (cap of 65,536 characters, `bodyTruncated`, read-only) |
| The atomicity of task value, base and mirror is unspecified, and cursor commit order too | must-fix | §5.1, §2.3 (the local-change rule, start-up repair) |
| safeStorage is usable by same-user code on Windows and Linux | should-fix | §7.0 |
| Main must refuse a repeated outbox key | should-fix | §7.2 |
| Visibility and labels must come from main's own reads | should-fix | §7.1, §7.3 |
| Main must send exactly what it showed; bidi and zero-width text | should-fix | §7.2 |
| The grant window must only follow a person's action | should-fix | §7.2, §7.3 |
| Project writes limited to mapped fields and types; the Project in the grant | should-fix | §3.2, §7.1, §7.3 |
| Unknown updates that get overtaken must settle | should-fix | §5.3 |
| An unknown comment that did post shows twice; Send again duplicates it | should-fix | §5.3 (automatic matching) |
| The comments feed can't detect deletions | should-fix | §2.5, §6.2 |
| Clock skew in `since` filters, Look for it and rate-limit resets | should-fix | §5.6, §5.1 |
| A local delete is undefined | should-fix | §2.7 |
| Issue transfer and conversion to a discussion | should-fix | §2.8, §6.9 |
| 403 and 404 misread as App approval | should-fix | §6.10 |
| A stale label list could recreate labels | should-fix | §7.1 |
| The set conflict case can't happen | should-fix | §5.4, §8.4 step 4 |
| No editor or time for title and body on GitHub's side | should-fix | §5.4, §7.1 (events, `userContentEdits`) |
| CRLF and whitespace in the round-trip | should-fix | §2.4 |
| An unchanged `updatedAt` can skip Project reads | should-fix | §3.1, §6.5, §9 spike |
| `addProjectV2ItemById` returns the existing item (documented) | should-fix | §6.5, §3.4, §5.3 |
| Labels and milestone dropped without push access; check `permissions.push` | should-fix | §2.6, §6.1 |
| GraphQL errors come back as HTTP 200 | should-fix | §5.3, §6.5, §7.1 |
| 401, refresh failure and revoked authorisation | nit | §5.3, §7.3 |
| The e2e auto-answer must not ship; mock grants against real GitHub | nit | §7.1 |
| "Create an issue" doesn't accept Pull requests write | nit | §6.1 |
| 900 points a minute is an aggregate, not per endpoint | nit | §6.6 |
| Dependants of a create that never resolves (not in the lead's list, fixed anyway) | nit | §2.2, §5.3 |

## Appendix B. The lead's re-review of revision 2: where each point is answered

| Point | Severity | Answered in |
|---|---|---|
| (a) An older row that leaves `sending` unapplied can be sent over a newer one | must-fix | §5.2 (it becomes `superseded`; "settles" means terminal), §8.2 |
| (b) T2's byte-cut bodies look complete | must-fix | §2.4 (the migration marks every T2 row; turning on re-fetches in full), §8.2 |
| (c) Repair reverts differences the person chose to keep | must-fix | §2.3 (`keep` markers in revision 3; replaced by the sync states in revision 4, Appendix C), §2.2, §2.6, §5.1, §8.2 |
| Content checks on the parsed tree; narrow the character ban | should-fix | §7.2 |
| Standing approvals for structured fields only; split title and body; main checks values | should-fix | §7.2, §7.1, §2.1, §2.3 |
| The 2 s input rule needs a rate limit and an activation delay | should-fix | §7.2 |
| A 404 on removing a label or assignee that's already gone is success | nit | §7.1 |
| The outbox row commits with the task and its change-log entry | nit | §5.1 |
| A partial re-list must not mark deletions; rotate the cap fairly | nit | §2.5 |
| An unknown row blocks its field until it settles | nit | §5.2 |

## Appendix C. The lead's third review (of revision 3): where each point is answered

| Point | Severity | Answered in |
|---|---|---|
| A sending, B queued behind it, A lands: B's edit is reverted and its row orphaned | must-fix | §2.3 (states; T6 by outbox sequence), §5.1, §8.2 |
| Turn-on differences and fills have no base or marker, so they're overwritten | must-fix | §2.3 T23, §1.2, §8.2 |
| An offline create sent later has no marker until the person chooses | must-fix | §2.3 T24, §2.2, §8.2 |
| Edits on a marked field are undefined | should-fix | §2.3 T4, T5 |
| Per-field markers freeze whole label and assignee sets | should-fix | §2.3 (states per element) |
| An unknown update that didn't land, with no newer row, is superseded and shows Synced | should-fix | §2.3 T12, §5.3 |
| The turn-on re-fetch should use the repo-wide list | should-fix | §2.4 |
| "Asked from a Held row" must be main's own Held list | should-fix | §7.2 |
| Main's record of linked issues: its source for T2 links, Import and Relink | should-fix | §7.2 |
| Removes under a standing approval | should-fix | §7.2 (excluded) |
| Refuted, no change: the emoji and RTL ban, the one-a-minute limit in normal work, relink bases | — | — |

## Appendix D. The lead's fourth review (of revision 4): where each point is answered

| Point | Severity | Answered in |
|---|---|---|
| T18 (and T21) never set base := mirror, so Keep mine re-conflicts forever | must-fix | §2.3 T18, T21. The code already set it; the table didn't. The checker fails with the table's version (below). |
| An unknown row is stuck once its target leaves local-pending | must-fix | §2.3 T26 |
| Settle unknown rows before the merge in a pass | should-fix | §2.3 (precedence), §5.4 |
| T16 "g = task: clean" must set base := g | should-fix | §2.3 T16. The code already did; the checker fails with the table's version. |
| A set add-then-remove that cancels leaves the element pending with no row | should-fix | §2.3 T30 |
| remote-pending is unreachable and contradicts T13 | should-fix | §2.3 (deleted; T3 is the form's choices) |
| Offline create: kept-different targets have no base, and the create row has no target | should-fix | §2.3 (create target), T24, T26 |
| Signed-out and moved rows behind a newer one leave two rows | should-fix | §2.3 (`afterUnapplied`), §5.2 |
| Turning off, read-mode passes, turning on again | should-fix | §2.3 T15, T27, T28 |
| Link, Import and Relink need a starting state | should-fix | §2.3 T29 |
| Refuted, no change: Held rows surviving into clean; status driving two targets | — | — |
| **Found by the model checker:** T5's Sync again compared against a stale base | — | §2.3 T5 |
| **Found by the model checker:** T28 left a pending target with mirror ≠ base | — | §2.3 T28, and the mirror = base invariant |
| **Found by the model checker:** T15 updated a pending target's mirror silently | — | §2.3 T15 |
| The Czar's broker concerns on revision 4 (A1–A6, B1–B11) | must and should | §7.6, §7.2 (Held list, Project Status) |

**The checker against revision 4's table** (each put into the code on its own, then restored):
- **T18 without base := mirror:** both runs fail, the field and the set element, with "I4: a pending target has mirror = base".
- **T16's agreement without base := g:** the field run fails, with "I4: clean means task = base = mirror". The set-element run passes, as it should: an element never reaches `conflict` through a pass, so T16 can't arise for it.
