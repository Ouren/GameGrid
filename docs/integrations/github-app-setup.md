# Setting up the GameGrid GitHub App

> **Status:** available (reading, linking and importing GitHub issues, pull request status/checks and repository labels, plus optional two-way issue and comment sync when **Allow edits to GitHub** is turned on). The app-side steps are for whoever administers your GitHub organisation or account; the GameGrid steps are for each person.

GameGrid reads your GitHub issues and pull requests through a **GitHub App** that your organisation installs. Each person signs in with their own GitHub account on their own computer. GameGrid has no server: nothing goes through us, and your sign-in is kept in your computer's secure storage, never in GameGrid's database.

## 1. Create the App (organisation admin, once)

Step-by-step registration and sign-in: [github-sign-in.md](github-sign-in.md).

On GitHub: **Organisation settings → Developer settings → GitHub Apps → New GitHub App**.

- **Name:** anything your team will recognise, for example "GameGrid (studio name)".
- **Homepage URL:** your studio's site, or the GameGrid project page.
- **Callback URL:** not needed. GameGrid signs in with the device flow.
- **Enable Device Flow:** **on**. This is how GameGrid signs in from a desktop app.
- **Expire user authorization tokens:** **on**. GameGrid refreshes them itself, so nobody has to sign in again every few hours.
- **Webhook:** **off**. GameGrid checks for changes while it's open, so it needs no public address.
- **Where can this App be installed?** Only on this account, if the repos belong to the same organisation as the App. If they belong to another account or organisation, choose **Any account**, then install it only on the repos you pick (step 2).

### Permissions (least privilege)

| Permission | Level | Why |
|---|---|---|
| Repository → Metadata | Read | Required by GitHub for every App |
| Repository → Contents | Read | Commit history, already used for linking commits to versions |
| Repository → Issues | **Read and write** | Reading and linking issues, and the issue edits each person confirms ([what GameGrid writes](github-sign-in.md#what-gamegrid-writes)). **Read** is enough if nobody should change issues from GameGrid. |
| Repository → Pull requests | **Read** | Showing which pull requests mention a task's issue |
| Account → Issue fields | **Read and write** | Reading and sending your own Issue Fields (Priority, Start date, Due date, Effort, Asset, Version, Art Review) so a task's fields can match them. Only for repositories under your own account |

**Leave everything else at "No access"**, including organisation permissions. GameGrid uses write permissions (**Issues** and **Issue fields**) only for the changes a person sends with **Send to GitHub** and confirms in GameGrid's own window. It never deletes issues or labels on GitHub (an opted-in comment you authored, or a milestone, is deleted on GitHub only when you explicitly choose a remote-delete option and confirm it in main's window).

After creating it, copy the App's **Client ID** (not the client secret; GameGrid never needs a secret). Each person enters it under **Settings → GitHub → GitHub App Client ID** ([github-sign-in.md](github-sign-in.md) has the details, and the `github-config.json` alternative).

## 2. Install it on the repos you choose

From the App's page: **Install App** → your organisation → **Only select repositories**, and pick the repos your projects use. GameGrid can only ever see repos the App is installed on, and of those, only the ones a project has been connected to.

## 3. In GameGrid (each person)

1. **Settings → GitHub:** enter the Client ID (above), then **Sign in**. GameGrid shows a short code; enter it on the GitHub page it opens.
2. **With the project selected, Settings → Connections → GitHub → GitHub issues for the project → Connect GitHub.** Tick the repos this project uses (at most 20). **None is ticked by default.**
3. **Optional:** under **GitHub users and profiles**, match GitHub users to GameGrid profiles, so assignees come across.
4. **Link** a task to an issue from the task's page (the GitHub section under the form: paste `#123`, `owner/repo#123` or the issue link), or **Import** issues by repo, state, labels or milestone in Settings → Connections → GitHub. Both always show a preview first: what linking replaces, or how many issues an import makes into tasks.

## What GameGrid does with GitHub

- It reads issues, issue comments, issue history, milestones, labels and pull requests of connected repos about every 5 minutes while it's open, or when you click **Sync now**. It stays well inside GitHub's usage limits and slows down by itself if they run low.
- With **Allow edits to GitHub** off (read mode), the title, description, open/closed state and matched assignees follow GitHub, while local-only fields stay yours. With **Allow edits to GitHub** on ([github-hybrid-tasks.md](github-hybrid-tasks.md)), a linked task is one task and one issue: edit any field offline, opt individual task notes in with **Comment on GitHub** ([comments-sync.md](comments-sync.md)), and press **Send to GitHub** to confirm in GameGrid's own window.
- Linking shows you first what it will replace. Your old title and description are kept in the task's history.
- Issue and comment text is shown as formatted text (headings, lists, bold, links and code; a table shows as plain text rows). It is never inserted as web page code. Pictures don't load; a label says there is an image on GitHub. `https` links open in your normal browser, never inside GameGrid. Other links don't open. Very long or very complex text (roughly over 20 KB) is shown unformatted, as plain paragraphs, so a huge issue can never slow GameGrid down.
- A linked task's page lists the pull requests (with their state, review status and CI checks) and commits that mention the issue or name the task's reference (for example `GGT-12`), and which of them will close the issue.

## What GameGrid never does

- **Write to GitHub in the background or without your confirmation.** Nothing goes to GitHub unless **Allow edits to GitHub** is granted in GameGrid's own window and you press **Send** there. In read mode, the desktop app refuses every write.
- **Delete issues or local records when remote items disappear.** If an issue, comment or milestone is deleted on GitHub, the task, local note or milestone stays in GameGrid, marked as missing or deleted on GitHub. Disconnecting a repo keeps every task and milestone locally. (Only your own opted-in issue comment, or a milestone when you explicitly pick **Remove from GitHub (keep here)** or **Delete here and on GitHub**, can be removed on GitHub, and only after confirmation in main's window.)
- **Look at repos you didn't connect,** or keep your sign-in anywhere but your computer's secure storage.
- **Send your files, paths, private local notes or profile names** to GitHub.

## Removing access

- **One person:** in GameGrid, Settings → GitHub → **Sign out**. On GitHub, they can revoke the App under Settings → Applications.
- **The whole studio:** uninstall the App from the organisation, or remove repos from it. GameGrid then shows the connection as needing sign-in or the issues as missing, and keeps every task.
