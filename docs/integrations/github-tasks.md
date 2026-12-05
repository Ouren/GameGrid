# Tasks and GitHub Issues & Projects

> **Status:** checked against `main` at commit `312324d` (2026-12-05). GameGrid supports local tasks, reading/linking/importing GitHub issues, milestones, labels, PR status/checks and read-only issue history, and optional confirmed two-way issue and comment sync ([github-hybrid-tasks.md](github-hybrid-tasks.md), [comments-sync.md](comments-sync.md)). Writing milestones and organisation-owned GitHub Projects boards remain planned; see [../architecture/task-sync.md](../architecture/task-sync.md).

GameGrid keeps your tasks on your own computer. If your team uses GitHub, you can connect a GameGrid project to GitHub repositories, so that tasks and issues show the same work, and you can still click straight from a task to the asset, version or file it's about.

## Available now

### Tasks, with or without GitHub

- **Description** with simple formatting, **assignees** chosen from the GameGrid profiles on your machine, and **status, priority, due date, labels and milestones**.
- **Links** to assets, versions and files.
- **Comments** and a change log.
- **List and board views.** On the board you can move cards by mouse or keyboard.
- **My tasks**, filters and saved task views.
- **Review to task:** when you mark a version "Needs changes", GameGrid offers to create a task for it. It isn't created unless you say so.

### GitHub issues (read, link and optional two-way sync)

Setup: [register your App and sign in](github-sign-in.md), then [connect your repositories](github-app-setup.md).

- **Connect:** with the project selected, **Settings → Connections → GitHub → GitHub issues for the project → Connect GitHub**, and tick the repositories (at most 20). None is ticked by default. You can also pick a default repository for **Create on GitHub** on new tasks.
- **Link** a task to an issue (paste `#123`, `owner/repo#123` or the link), **create** an issue from a task, or **import** issues by repository, state, labels or milestone. Linking and importing show a preview first.
- **One task, one issue ([github-hybrid-tasks.md](github-hybrid-tasks.md)):** edit title, description, status (including GitHub's built-in Backlog / To do / In progress / In review steps and `blocked`), assignees, labels, milestone, and Issue Fields (Priority, Start date, Due date, Effort, Asset, Version, Art Review) offline or online. When **Allow edits to GitHub** is on, changes wait locally until you press **Send to GitHub** and confirm in GameGrid's own window; conflicts ask **Keep mine** or **Use GitHub’s**. Pressing Send while offline remembers the task and offers to confirm it once back online.
- **Two-way comments and read-only issue history ([comments-sync.md](comments-sync.md)):** incoming issue comments appear in the task's note thread; local notes stay private unless you opt a note in with **Comment on GitHub**. Linked tasks also display **Issue history from GitHub (read-only)** in their change log.
- Mention **`GGT-42`** in a commit to link it to GameGrid task 42; `GG-42` keeps meaning *version* 42. A linked task's `TrackerCard` also lists pull requests (with Open/Draft/Merged/Closed state, review status and CI checks) and commits that mention its issue.
- GameGrid looks for changes about every 5 minutes while it is open (less often if GitHub's limits run low), or when you click **Sync now**.
- **Connect** and **Change repos:** a repository you add is read at once, open and closed issues alike. Its issues don't become tasks by themselves: **Import N issues as tasks** appears beside **Sync now** whenever issues read from GitHub aren't tasks yet, and opens the import with a preview. A repository you remove takes its links with it, after a warning: its tasks stay, as local tasks, with a note in their history.
- Each repository says when it was last synced, or why its last sync failed, in words. One not read yet says **Not read yet**, with **Sync now** beside it.
- If an issue is deleted, moved or no longer visible to you, the task stays, marked "missing on GitHub". Unlinking changes nothing on GitHub.
- Issue and comment text is rebuilt from a short list of allowed formatting and never inserted as web page code. Pictures aren't loaded.

## Planned next

- **Writing milestones to GitHub** (creating and editing milestones from GameGrid only when explicitly sent and confirmed; [comments-sync.md](comments-sync.md)).
- **GitHub Projects boards**, for boards **owned by an organisation**. Boards owned by a personal account are not planned: GitHub doesn't let a GitHub App's user sign-in reach them.
- Additional trackers over the `TaskProvider` / `TaskWriter` seam ([adding-a-tracker.md](adding-a-tracker.md)), such as GitLab, Forgejo/Gitea, Jira or Linear.
