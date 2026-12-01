# Real-GitHub test of issue writes (1.1)

The first writes to a real GitHub repository, made by the owner through the app before 1.1 is released. Every write goes through GameGrid's own confirmation window, and you confirm each one yourself. Nothing here uses `gh`, a script or GitHub's API directly.

The test repository is public, so everything you write there can be read by anyone: use test titles only, and never put a local path, a task's real text or anyone else's name into it. Assign only your own account. Never assign or mention another person's or a bot's account.

How writes work is in [github-two-way-sync.md](github-two-way-sync.md); the code is described in [../architecture/task-sync.md](../architecture/task-sync.md) and [../architecture/desktop.md](../architecture/desktop.md).

## 1. Setup

1. **The App's permission.** On GitHub: your avatar → **Settings** → **Developer settings** → **GitHub Apps** → your GameGrid App → **Permissions & events** → **Repository permissions** → **Issues: Read and write**, then **Save changes** ([github-app-setup.md](github-app-setup.md)). GitHub then asks the installation to accept the new permission: open the App's installation (your account's **Settings** → **Applications** → **Installed GitHub Apps** → **Configure**) and accept it.
2. **The repository.** In the repository's **Settings** → **General** → **Features**, **Issues** is on. Make sure it has at least one label to test with. Create one named `test` on GitHub if it has none.
3. **The app.** Install or run a build of `main` with these docs, and sign in to GitHub in **Settings**.
4. **Connect.** In **Settings**, under the project's GitHub issues: connect the project, tick the test repository, **Save repos**, **Sync now**.
5. **Check.** Press **Check permissions**: it should say the App can write issues, and mark the repository **PUBLIC**.
6. **Allow edits.** Press **Allow edits to GitHub**. GameGrid's own window, **Allow GameGrid to write**, opens. It names your account and the repository, marked **PUBLIC**. Choose **Allow**.

## 2. The writes

For each one: make the change in the task's GitHub section, press **Continue to confirm…**, check that GameGrid's window (**Confirm sending to GitHub**) shows exactly that change, then press **Send**. Afterwards, check the issue on GitHub and the task in GameGrid. Note each result (pass, or what happened) and the issue number.

| # | In GameGrid | Expected |
|---|---|---|
| 1 | Create a task titled `GameGrid write test (safe to ignore)`, with no description. Under **Create an issue from this task**, choose the repository and confirm | A new issue with that title. The task is linked to it, and its change log says "Created issue …#N on GitHub" |
| 2 | Change the issue title to `GameGrid write test, title edited` | GitHub shows the new title; the task's title follows |
| 3 | Set the description to `Test description from GameGrid.` | GitHub shows that text; the change log keeps the old value |
| 4 | Add the label `test`, then remove it (two confirmations) | The label appears on GitHub, then is gone |
| 5 | Assign your own account, then unassign it (two confirmations) | You appear as the assignee, then no one does |
| 6 | Start a title change, then press **Cancel** in GameGrid's window (and once more, start one and press **Esc**) | Nothing changes on GitHub; the form keeps your value |
| 7 | On GitHub, change the title to `Changed on GitHub`. In GameGrid, without reloading, change the title and confirm | No window opens: GameGrid shows both titles. Choose **Use GitHub’s**: the task takes GitHub's title, and the change log keeps yours |
| 8 | Set **Open or closed** to **Closed as won’t do** | GitHub shows it closed as not planned; the task's status becomes Done |

## 3. Hand checks

Use a physical keyboard and mouse, not a remote session.

- **Keyboard.** When the confirmation window opens, **Cancel** has the focus. **Send** stays inactive for about a second, and **Tab** and **Space** typed straight away do nothing. Then **Tab** to **Send** and **Enter** sends; try once more with **Space**. **Esc** cancels. Do the same for **Allow** in the grant window.
- **Mouse.** A click on **Send** (and on **Allow**) sends. Clicking another window and coming back starts the short wait again.
- **Narrator** (Ctrl + Windows + Enter). It reads the window's title, the change (old and new value), the repository (with **public** for a public one) and both buttons. **Tab** to **Send** then **Enter** works. Note whether Narrator's own activate command (Narrator key + Enter) presses **Send**: if it can't, say so, and a clearly labelled keyboard route will be added.
- **Light and dark.** In GameGrid's **Settings → Appearance → Theme**, choose **light**, then **dark**: the confirmation window matches GameGrid's choice. With **system**, it follows Windows (**Settings → Personalization → Colors**). Its text stays readable in each, also at 150% display scale.

## 4. Clean-up

1. On GitHub, add a comment to each issue the test created: `Test of GameGrid's issue writes. Safe to ignore.` GameGrid doesn't write comments, so add it on GitHub itself. Make sure each one is closed.
2. Record the issue numbers created, with the results of sections 2 and 3, in the status note for 1.1.
3. In GameGrid, turn **Allow edits to GitHub** off if you don't want edits from this project: that also takes back GameGrid's own permission to write. Delete the local test task if you like; the issue stays on GitHub.
4. If you only allowed **Issues: Read and write** for this test, set it back to **Read** in the App's permissions.
