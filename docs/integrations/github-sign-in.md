# Register your GitHub App and sign in

GameGrid ships no GitHub App and registers nothing for you. You register your own App once, install it on the repositories you choose, and give GameGrid its **Client ID**. The Client ID is public. GameGrid never needs a client secret or a private key, so don't create either for it.

The form labels below were checked against [GitHub's guide to registering an App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app). If GitHub has renamed something since, follow the meaning.

## 1. Open the registration form

Decide who owns the App. If your repositories belong to an organisation, create the App under that organisation.

- **For your own account:** your profile picture → **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**.
- **For an organisation:** your profile picture → **Settings** → **Your organizations** → **Settings** next to the organisation → **Developer settings** → **GitHub Apps** → **New GitHub App**. You need to own the organisation or manage its Apps.

## 2. Fill in the form

| Field | What to enter |
|---|---|
| **GitHub App name** | Any name you'll recognise, for example "GameGrid (studio name)". It must be unique on GitHub, and at most 34 characters. |
| **Homepage URL** | Your site, a project page, or your GitHub account page. |
| **Callback URL** | Leave empty. GitHub ignores it for the device flow. |
| **Expire user authorization tokens** | **Ticked.** Tokens expire, and GameGrid renews them by itself. |
| **Request user authorization (OAuth) during installation** | Unticked. |
| **Enable Device Flow** | **Ticked.** This is how you sign in: GameGrid shows a short code, and you type it on GitHub. Sign-in fails without it. |
| **Webhook → Active** | **Unticked.** GameGrid checks GitHub only while it's open. |

## 3. Choose the permissions

Under **Permissions**, set these four repository permissions as shown. Leave everything else at **No access**.

| Repository permission | Access | Why |
|---|---|---|
| **Metadata** | Read-only | GitHub requires it |
| **Contents** | Read-only | Used only for commit history from GitHub on private repositories. Branches, tags and history from folders on your computer don't need it. |
| **Issues** | Read and write | Reading, linking and importing issues, and the issue edits you confirm (see [What GameGrid writes](#what-gamegrid-writes)). Choose **Read-only** if you never want GameGrid to change an issue. |
| **Pull requests** | Read-only | Showing pull requests (and their review and check status) that mention a task's issue |

If you also use GitHub **Issue Fields** on repositories under your personal account, set **Account permissions → Issue fields** to **Read and write** (or **Read-only** if you never send Issue Field values).

If you change a permission on an App that is already installed, GitHub asks whoever installed it to approve the new permission before it applies.

GitHub's Contents permission would also allow reading files. GameGrid refuses every request for file contents, file trees or archives.

Under **Where can this GitHub App be installed?**, choose **Only on this account**. Choose **Any account** only if the repositories belong to a different account from the App.

Select **Create GitHub App**.

## 4. Copy the Client ID

The App's settings page shows its **Client ID**. Copy that one. It is not the **App ID**. Don't generate a client secret or a private key.

## 5. Install the App on your repositories

1. On the App's settings page, select **Install App**.
2. Select **Install** next to your account or organisation.
3. Choose **Only select repositories**, and pick the repositories GameGrid should see.
4. Select **Install**.

If your organisation controls which Apps can be installed, an owner may have to approve this.

## 6. Give GameGrid the Client ID

**In GameGrid:** open **Settings → GitHub**, paste the Client ID and choose **Use this App**. GameGrid asks you to confirm in its own window. Check that the ID it shows is yours.

You can also set it without the screen:

**A settings file.** Create `github-config.json` in GameGrid's data folder, `%APPDATA%\GameGrid` on Windows:

```json
{ "clientId": "your-app-client-id" }
```

**Or an environment variable.** Set `GG_GITHUB_CLIENT_ID` before you start GameGrid. If it's set, it wins over the file.

GameGrid reads the file again each time it needs it. After changing the environment variable, restart GameGrid. With no Client ID, GameGrid says GitHub sign-in isn't configured.

## 7. Sign in

1. In GameGrid, open **Settings → GitHub** and choose **Sign in to GitHub**.
2. Open the address GameGrid shows, and type the code. Only type a code that you just asked GameGrid for.
3. GitHub asks you to authorise your App. GameGrid then shows that you're signed in.

Signing in and installing are separate steps. If you're signed in but a repository can't be read, check that the App is installed on it (step 5).

Once signed in:

- GameGrid looks for new commits on linked repositories while it is open. **Check now** in **Settings → GitHub** asks at once. It checks commits, not issues.
- To link tasks to issues, connect repositories to a project: [github-app-setup.md](github-app-setup.md), step 3.

## What GameGrid writes

GameGrid changes GitHub only when you press **Send to GitHub** (or **Create on GitHub…**) in the app and then confirm it in the desktop app's own window. Task and note edits save locally at once, online or offline; nothing is ever sent in the background or without main's confirmation window (if you press **Send** while offline, GameGrid remembers the task and offers the confirmation window once you're back online, skipping safely if the issue changed on GitHub meanwhile).

**What it can change:** creating an issue; editing an issue's title, description, open/closed state and close reason, built-in issue status, labels (including labels GitHub creates at Send), assignees, milestone (when the repository has that milestone), and Issue Field values; creating, editing or deleting your own opted-in issue comments (**Comment on GitHub**); and explicitly creating, editing or deleting milestones from Milestones (**Send to GitHub** / three-way delete choice, each confirmed in main's window). It can't delete, lock or transfer issues, or post local notes you didn't opt in.

**First, you allow repositories.** In a GameGrid window you see each repository, whether it's public, and its owner type, and choose **Allow**. The App must have Issues read and write on it. Signing out, signing in again (even as yourself) or changing the Client ID removes this permission. So does a repository changing between public, internal and private. To stop GameGrid changing a connection's issues, turn off **Allow edits to GitHub** for it. Turning it on again needs your **Allow** in the desktop window.

**Then you confirm every change.** The window shows the repository, whether it's public, the issue, the account that sends it, and the whole new text exactly as it will be sent. It says when GameGrid hasn't written to that issue before.

- **Cancel** is selected when the window opens. **Send** works once the window has been in front for a second. A window left open for 10 minutes closes, and nothing is sent.
- Only one window or change can be open at a time. After three cancels in a row, GameGrid waits a minute before it shows another.
- GameGrid reads the issue again just before sending. If what you edited has changed on GitHub, it sends nothing and shows you both versions. GitHub has no way to make an edit only if nothing changed, so a change made in the moment between that read and the send can be replaced. GitHub's history keeps it.
- If GitHub's answer is lost, GameGrid says it can't tell whether the change was saved, shows what it can read, and doesn't send it again. Before creating an issue again, check that it doesn't already exist.

**Text checks.** GameGrid won't send text with hidden characters, HTML (comments too, such as those in some issue templates), images, link reference definitions, footnotes, or links other than web and email links. It warns you, and still lets you send, about text that looks like a path on your computer, links to sites other than github.com, every mention (the person is notified, and that can't be undone), and every issue or commit reference.

GameGrid keeps a log of what it sent in `github-write-audit.jsonl` in its data folder. It holds the time, the kind of change, the repository and issue numbers and the result, with no titles, text or tokens.

## Where your sign-in is kept

- Tokens are encrypted with your operating system's secure storage and saved in `github-accounts.bin` in GameGrid's data folder. If your system can't encrypt, nothing is saved.
- Only the desktop app's main process reads them. The rest of GameGrid asks it for data and never receives a token.
- GameGrid reads from GitHub. The only things it can change are the issue edits under [What GameGrid writes](#what-gamegrid-writes), each after you confirm it.
- Changing the Client ID in **Settings → GitHub** asks you to confirm, then signs you out.
- If you change the Client ID in `github-config.json` or `GG_GITHUB_CLIENT_ID`, GameGrid deletes the saved tokens without asking, the next time it uses your sign-in. Changing it back doesn't restore them, so you sign in again.

## Removing access

**Sign out** in GameGrid deletes the saved tokens from this computer. To withdraw access on GitHub as well, revoke the App under your GitHub **Settings → Applications**, or uninstall it from your account or organisation.
