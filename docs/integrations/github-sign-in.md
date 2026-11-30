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

Under **Permissions**, set these four repository permissions to **Read-only**. Leave everything else at **No access**.

| Repository permission | Access | Why |
|---|---|---|
| **Metadata** | Read-only | GitHub requires it |
| **Contents** | Read-only | Used only for commit history from GitHub on private repositories. Branches, tags and history from folders on your computer don't need it. |
| **Issues** | Read-only | Reading, linking and importing issues |
| **Pull requests** | Read-only | Showing pull requests that mention a task's issue |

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

## Where your sign-in is kept

- Tokens are encrypted with your operating system's secure storage and saved in `github-accounts.bin` in GameGrid's data folder. If your system can't encrypt, nothing is saved.
- Only the desktop app's main process reads them. The rest of GameGrid asks it for data and never receives a token.
- GameGrid can only **read** from GitHub. It refuses anything that would change something there.
- Changing the Client ID in **Settings → GitHub** asks you to confirm, then signs you out.
- If you change the Client ID in `github-config.json` or `GG_GITHUB_CLIENT_ID`, GameGrid deletes the saved tokens without asking, the next time it uses your sign-in. Changing it back doesn't restore them, so you sign in again.

## Removing access

**Sign out** in GameGrid deletes the saved tokens from this computer. To withdraw access on GitHub as well, revoke the App under your GitHub **Settings → Applications**, or uninstall it from your account or organisation.
