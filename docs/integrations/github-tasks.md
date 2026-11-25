# Tasks and GitHub Issues & Projects

> **Status: PLANNED.** Nothing on this page exists yet. It describes what we plan to build so you can tell us what you think. Details may change. The engineering plan is `.claude/plans/task-tracking-plan.md`.

GameGrid keeps your tasks on your own computer. If your team uses GitHub, you can connect a GameGrid project to GitHub repositories and an organization's Projects board. Then the same work shows up in both places, and you can still click straight from a task to the asset, version or file it's about.

## What you can do today

- Create, edit and delete tasks with a title, an owner (free text), a status (To do, In progress, Blocked, Done) and your own custom fields.
- Link a task to one asset and one version, and add tasks from an asset or version page.
- Filter the Tasks page by status.

GameGrid already reads commits from GitHub. It doesn't yet read issues or Projects boards.

## What's planned

### Better tasks, with or without GitHub

You don't need a GitHub account for any of this.

- **Description** with simple formatting.
- **Assignees** chosen from the GameGrid profiles on your machine.
- **Due date, priority, labels and milestones.**
- **Links** to several files, as well as an asset and a version.
- **Comments** on tasks.
- **List and board views.** Group by status, assignee, milestone, label or priority. On the board, drag a card to change it.
- **My tasks:** what's assigned to you, what's due soon, what's overdue and what's blocked. It also appears on the home page.
- **Filters and saved views** for tasks, which work the same way as in the file browser.
- **Review to task:** when you mark a version "Needs changes", GameGrid offers to create a task with your review note, already linked to that version. You can untick it, and a task is never created without you seeing it.

### Connecting GitHub

1. Sign in to GitHub from **Settings → Integrations**, the same way you sign in for commits today. Your sign-in is kept in your system's secure storage, never in GameGrid's database.
2. Pick the repositories for this GameGrid project and, if you use one, a **Projects** board. Both kinds of board are planned:
   - **Organization boards** use your normal GameGrid sign-in.
   - **Personal boards** (owned by your own GitHub account) need a second, separate sign-in that can only see and update Projects boards. It can't read or change your code. GameGrid shows which sign-in each board uses, and you can sign out of either one on its own.
3. Match board columns to GameGrid statuses, and GitHub users to GameGrid profiles. GameGrid suggests matches, and you confirm them.

Then you can:
- **Link** a task to an existing issue (paste its link or number), **create an issue** from a task, or **import** issues by label or milestone.
- See each task's GitHub state: in step, waiting to send, needs your choice, or missing on GitHub.
- Use the GameGrid board with your GitHub board's own columns.
- Mention **`GGT-42`** in a commit to link it to GameGrid task 42. Each task has a **Copy ref** button. `GG-42` keeps meaning *version* 42, as it does today, so your existing commit links don't change. Mentions like `#123` of a linked issue also show on the task.

### Two modes

- **Read and link** (planned first): GameGrid shows and links GitHub issues and board items, and you edit them on GitHub. GameGrid-only details, such as asset links, stay editable in GameGrid.
- **Two-way** (planned next, if your team turns it on): changes made in GameGrid can be sent to GitHub.

### What GameGrid sends to GitHub, and when

- **Nothing without a preview.** Before GameGrid creates, changes, closes or comments on anything, it shows you exactly what will be sent.
- **You confirm the first time** each kind of change goes to a connection. Changes to many items at once always ask.
- **Only what you see in the preview** is sent. GameGrid doesn't add file paths, computer names or profile names.
- **Asset, version and file links and your custom fields stay in GameGrid.** They're never sent.
- **Every change sent is logged** in Settings → Integrations → Activity, and the log can't be edited or deleted.

### When both sides changed

GameGrid remembers what both sides last agreed on:
- If only one side changed a field, that change is kept.
- If both sides changed it differently, GameGrid shows you both and lets you choose. It never picks for you.

### Nothing disappears

- If an issue is deleted, moved or no longer visible to you on GitHub, the GameGrid task stays, marked "missing on GitHub".
- Deleting a linked task in GameGrid leaves the GitHub issue alone unless you ask to close it too, and you see a preview first.
- GameGrid never deletes GitHub issues.

### Working offline

You can keep working offline. Changes for GitHub wait in a queue you can see, and they're sent when you're back online. If GitHub changed in the meantime, GameGrid asks you before overwriting anything.

### Safety

- Text from GitHub (titles, descriptions, comments) is shown as plain formatted text. Web code in it is never run, and **pictures in issues aren't loaded automatically**; you get a link to open them on GitHub instead.
- Links open in your normal web browser, never inside GameGrid.
- GameGrid checks GitHub only while it's open (every 5 to 10 minutes, or when you click **Sync now**), and it stays well inside GitHub's usage limits.
- GameGrid asks GitHub only for the access it needs:
  - reading repositories and pull requests;
  - reading, or with two-way, writing issues and Projects boards.

  It never asks for the right to change your code.

### Limits we know about

- On a **personal board**, an item whose issue sits in a private repository you haven't connected may show as "no access" instead of its title. GameGrid won't ask for full access to your code just to fill it in.
- One GitHub person per GameGrid copy, using up to two sign-ins (normal, and personal boards).
- The order is: better local tasks first, then reading and linking GitHub issues, then sending changes to GitHub and Projects boards.
- No GitHub webhooks: updates arrive at the next check, not instantly.

### Later

The same design is meant to support other tools later, such as GitLab, Jira, Linear and Trello.
