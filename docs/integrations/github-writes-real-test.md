# Real-GitHub test of one task, one issue (1.1) and comments, history & milestones (1.2)

The owner's test of GameGrid's GitHub sync against a real repository, through the app. A task linked to an issue has one set of fields, edited in GameGrid online or offline, and nothing goes to GitHub until you press **Send to GitHub** and confirm in GameGrid's own window. Nothing here uses `gh`, a script or GitHub's API directly.

Use a **private** test repository you own. Use test titles only, never a local path or a task's real text, and assign only your own account.

How it works: [github-hybrid-tasks.md](github-hybrid-tasks.md), [github-status.md](github-status.md), [comments-sync.md](comments-sync.md), and [../architecture/task-sync.md](../architecture/task-sync.md). The 1.1 tests passed on 2026-12-02 and 2026-12-03 ([status](../status.md)).

## 1. Setup

Already done:
- **App permissions.** Repository permission **Issues: Read and write**, and account permission **Issue fields: Read and write** ([github-app-setup.md](github-app-setup.md)). If you changed the App's permissions since you last signed in, accept them on the App's installation, then sign in to GitHub in GameGrid again.
- **Issue Fields.** Up to seven fields on your account (your account settings, **Issue fields**), each **Restricted**: **Asset** (text), **Version** (text), **Art Review** (single select: Pending, Needs changes, Approved), **Priority** (single select), **Start date** (date), **Due date** (date), **Effort** (single select). Open work steps (**Backlog**, **To do**, **In progress**, **In review**, plus **Blocked** via label `blocked`) use GitHub's built-in issue status ([github-status.md](github-status.md)).

Before the test:
1. **Start GameGrid normally.** Issue Field writes have been **on by default** since `1.1.3` (`GG_ISSUE_FIELD_WRITES=0` in Electron main's environment turns them off if needed). Close any running copy first (a second copy quits at once).
2. **The repository.** In its **Settings → General → Features**, **Issues** is on. Make sure it has a label to test with, and one milestone, say `Test milestone`.
3. **Connect.** In GameGrid's **Settings**, under the project's GitHub issues: connect the project, tick the test repository, **Save repos**, **Sync now**. **Check permissions** should say the App can write issues and mark the repository **PRIVATE**.
4. **Allow edits.** Press **Allow edits to GitHub**. GameGrid's window, **Allow GameGrid to write**, names your account and the repository. Choose **Allow**.

## 2. The writes

Each Send opens one window, **Confirm sending to GitHub**, listing every change it will make. Check it shows exactly what you changed, then press **Send**. Afterwards, look at the issue on GitHub and at the task. Note each result (pass, or what happened) and the issue numbers.

| # | In GameGrid | Expected |
|---|---|---|
| 1 | Create a task `GameGrid sync test (safe to ignore)` with Status **In progress**, a Priority, a Due date and an Effort. Press **Create on GitHub…**, choose the repository, confirm | One new issue with that title. On GitHub its **Stage** is In progress, and Priority, Due date and Effort match. The task is linked to it |
| 2 | Change the title, the description and a label (add one) on the task. Nothing goes yet: each shows **Changed here**, and the button counts them. Press **Send to GitHub** | **One** window lists all three; after Send, GitHub has all three and the marks are gone |
| 3 | Each Issue Field type, in one Send: Priority and Effort (single select), Start date (date), and an Asset on the task (text: the asset's **name** only) | GitHub shows each value; the Asset field holds the name, never a path |
| 4 | Clear the Due date and set Priority to **No priority**, then Send | Both fields are empty on GitHub |
| 5 | On GitHub, change the title. In GameGrid, change the title differently, and also change the description. Press **Send to GitHub** | The title is held back as a conflict (both values shown, with **Keep mine** and **Use GitHub’s**); the description is sent. Then choose **Use GitHub’s**: the task takes GitHub's title |
| 6 | Turn the network off (Windows: airplane mode). Change two fields. Close GameGrid and open it again: the changes are still there. Press **Send to GitHub** | It says **Offline · 2 changes kept until you Send**, and nothing is sent. Turn the network on and press Send: both go, in one window |
| 7 | Start a change, press Send, and in the window press **Cancel** (once more with **Esc**) | Nothing changes on GitHub; the change stays on the task, still marked |
| 8 | Set Status to **Cancelled**, then Send | GitHub shows the issue closed as **not planned** |
| 9 | Reopen it on GitHub (and add the label `blocked` there). Press **Sync now** in Settings | The task's Status becomes **Blocked**, with no mark |

## 2a. Two-way comments and issue history (1.2)

| # | In GameGrid / GitHub | Expected |
|---|---|---|
| 10 | Write a local note on the linked task without ticking **Comment on GitHub**. Press **Send to GitHub** | Nothing is sent: local studio notes stay private |
| 11 | Write a second note with **Comment on GitHub** ticked (including `@your-login`), then press **Send to GitHub** | Main's confirmation window shows **Add a comment**, the full text, and the `@mention` warning; after **Send**, the comment appears on GitHub and shows **In step** |
| 12 | Edit that comment on GitHub and also edit it differently in GameGrid, then press **Send to GitHub** | Marked as a comment conflict with both versions shown (**Keep mine** and **Use GitHub’s**) |
| 13 | Delete an opted-in synced comment in GameGrid and choose **Delete here only**, then create another synced comment and choose **Delete here and on GitHub at next Send** + **Send** | The first stays on GitHub and is not re-imported; the second opens **Delete a comment** in main's window and removes the comment on GitHub |
| 14 | Add a comment directly on GitHub, press **Sync now**, then delete that comment on GitHub and press **Sync now** | First sync brings it into the note thread; after remote deletion, GameGrid keeps the local note text and marks it **Deleted on GitHub** |
| 15 | Open the task's change log after label/status changes on GitHub | **Issue history from GitHub (read-only)** shows the remote events (deduplicating changes GameGrid itself sent), and clears if you unlink the task |
| 16 | Create a new local milestone `Sprint test` in GameGrid, assign a linked task to it, and view the task | Task shows the milestone is only in GameGrid with **Send milestone to GitHub first** (task **Send** does not auto-create the milestone). Click **Send milestone to GitHub first** (or **Send to GitHub** on Milestones) and confirm **Create a milestone** in main's window, then send the task |
| 17 | Edit `Sprint test` (description, due date or closed/open) in GameGrid and click **Send to GitHub**, then delete `Sprint test` choosing **Remove from GitHub (keep here)** or **Delete here and on GitHub** | Main's window confirms **Update a milestone** and **Delete a milestone**; GitHub updates/removes the milestone while local tasks remain intact when keeping locally |

**If a field write is refused (403):** GitHub may also want the App's account permission **Issue fields: Read and write**, not only Read. Change it in the App's settings, accept it on the installation, sign in to GameGrid again, and repeat that step. Tell the lead, so the setup docs say so.

## 3. Hand checks

Use a physical keyboard and mouse, not a remote session.

- **The confirmation window.** **Cancel** has the focus; **Send** stays inactive for about a second, and keys typed straight away do nothing. **Tab** to **Send** and **Enter** sends; **Esc** cancels.
- **High contrast.** Turn on a Windows contrast theme (**Settings → Accessibility → Contrast themes**). On the task page, every field, the **Changed here** and conflict notes, **Keep mine**, **Use GitHub’s**, **Undo** and the floating **Send to GitHub** button are visible and readable, with their focus outline. The confirmation window is readable too.
- **Narrator** (Ctrl + Windows + Enter). On the task page, Narrator reads each field's note ("Changed here", a conflict with both values, "Stays in GameGrid"), and the Send button with its count ("2 changes ready to send to GitHub"). **Skip to Send** reaches the button from the keyboard. In the window, Narrator reads the title, each change and both buttons.

## 4. Clean-up

1. On GitHub, add a comment to each issue the test created: `Test of GameGrid's sync. Safe to ignore.` Close each one.
2. Record the issue numbers, with the results of sections 2 and 3, in the status note for 1.1.
3. Close GameGrid and start it normally from the Start menu. Turn **Allow edits to GitHub** off if you don't want edits from this project; that also takes back GameGrid's own permission to write.
4. Keep **Issue fields** at **Read and write** if you continue sending Issue Field values (or drop back to **Read** if you want read-only Issue Fields).
