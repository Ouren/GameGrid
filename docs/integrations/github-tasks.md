# Tasks and GitHub Issues & Projects

> **Status:** in 1.0, GameGrid **reads and links** GitHub issues. **Writing to GitHub (two-way) and GitHub Projects boards are planned for 1.1**, and Projects only when an organisation owns them. The engineering plan is `.claude/plans/task-tracking-plan.md`.

GameGrid keeps your tasks on your own computer. If your team uses GitHub, you can connect a GameGrid project to GitHub repositories, so that tasks and issues show the same work, and you can still click straight from a task to the asset, version or file it's about.

## Available now

### Tasks, with or without GitHub

- **Description** with simple formatting, **assignees** chosen from the GameGrid profiles on your machine, and **status, priority, due date, labels and milestones**.
- **Links** to assets, versions and files.
- **Comments** and a change log.
- **List and board views.** On the board you can move cards by mouse or keyboard.
- **My tasks**, filters and saved task views.
- **Review to task:** when you mark a version "Needs changes", GameGrid offers to create a task for it. It isn't created unless you say so.

### GitHub issues (read and link)

Setup: [register your App and sign in](github-sign-in.md), then [connect your repositories](github-app-setup.md).

- **Connect:** with the project selected, **Settings → Connections → GitHub → GitHub issues for the project → Connect GitHub**, and tick the repositories (at most 20). None is ticked by default.
- **Link** a task to an issue (paste `#123`, `owner/repo#123` or the link) or **import** issues by repository, state, labels or milestone. Both show a preview first.
- On a linked task, the title, description, open or closed state and matched assignees come from GitHub.
- Mention **`GGT-42`** in a commit to link it to GameGrid task 42; `GG-42` keeps meaning *version* 42. A linked task also lists pull requests and commits that mention its issue.
- GameGrid looks for changes about every 5 minutes while it is open (less often if GitHub's limits run low), or when you click **Sync now**.
- **Connect** and **Change repos:** a repository you add is read at once, open and closed issues alike. Its issues don't become tasks by themselves: **Import N issues as tasks** appears beside **Sync now** whenever issues read from GitHub aren't tasks yet, and opens the import with a preview. A repository you remove takes its links with it, after a warning: its tasks stay, as local tasks, with a note in their history.
- Each repository says when it was last synced, or why its last sync failed, in words. One not read yet says **Not read yet**, with **Sync now** beside it.
- If an issue is deleted, moved or no longer visible to you, the task stays, marked "missing on GitHub". Unlinking changes nothing on GitHub.
- Issue text is rebuilt from a short list of allowed formatting and never inserted as web page code. Pictures aren't loaded.
- GameGrid asks GitHub only to **read**. The desktop app refuses calls that would change something.

## Planned for 1.1

Nothing in this section exists yet, and details may change.

- **Two-way Issues:** creating and changing issues from GameGrid, if your team turns it on. The intent: nothing is sent without a preview, only what the preview shows is sent, file paths, computer names and profile names aren't added, and when both sides changed a field, GameGrid asks you instead of choosing. GameGrid won't delete GitHub issues.
- **GitHub Projects boards**, for boards **owned by an organisation**. Boards owned by a personal account are not planned: GitHub doesn't let a GitHub App's user sign-in reach them.
- A queue for changes made offline, and a log of what was sent.

Later, the same design may support other tools such as GitLab, Jira, Linear and Trello.
