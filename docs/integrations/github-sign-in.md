# Signing in to GitHub

GameGrid ships no GitHub App and registers nothing for you. To sign in, you set up your own GitHub App once and give GameGrid its client id. The client id is public; GameGrid never needs a client secret.

## 1. Set up the GitHub App (done on GitHub, by you)

In the App's settings:

- **Device flow:** on. This is how you sign in: GameGrid shows a short code, and you type it on GitHub.
- **Expiring user tokens:** on. GameGrid renews them for you.
- **Webhooks:** off. GameGrid checks GitHub only while it is open.
- **Permissions:** read-only, and only these.

| Permission | Access | Why |
|---|---|---|
| Metadata | Read | GitHub requires it |
| Issues | Read | Showing and linking issues (planned) |
| Pull requests | Read | Showing pull request references (planned) |
| Contents | Read | Used only for commit history from GitHub on private repositories. Branches, tags and history from folders on your computer don't need it. GitHub's permission would also allow reading files, but GameGrid refuses every request for file contents, file trees or archives. |

Then **install the App** on only the repositories you want GameGrid to see.

## 2. Give GameGrid the client id

Either set the `GG_GITHUB_CLIENT_ID` environment variable before starting GameGrid, or create `github-config.json` in GameGrid's user data folder:

```json
{ "clientId": "your-app-client-id" }
```

The environment variable wins. A settings field is planned. With no client id, GameGrid says GitHub isn't configured.

## 3. Sign in

In **Settings → GitHub**, choose **Sign in to GitHub**, open the address shown and type the code.

## Where your sign-in is kept

- Tokens are encrypted with your operating system's secure storage and saved in `github-accounts.bin` in GameGrid's user data folder. If your system can't encrypt, nothing is saved.
- Only the desktop app's main process reads them. The rest of GameGrid asks it for data and never receives a token.
- GameGrid can only **read** from GitHub. It refuses anything that would change something there.
- **Sign out** deletes the saved tokens from this computer. To withdraw the App's access altogether, remove it in your GitHub account settings.
