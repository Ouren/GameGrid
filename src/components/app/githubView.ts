/** What the GitHub sign-in screens say for each state. Plain functions, so they can be tested. */

export interface Pending {
  userCode: string
  verificationUri: string
  expiresAt: string
  intervalSec: number
}

/** What GET /git/github/status answers. It never holds a token. */
export interface GithubStatus {
  available: boolean
  configured: boolean
  signedIn: boolean
  login?: string
  needsSignIn?: boolean
  storeProblem?: boolean
  poller: 'idle' | 'polling' | 'needs-signin' | 'not-configured' | 'paused'
  lastRunAt?: string
  pendingSignIn?: Pending
}

/** What POST /git/github/refresh found. */
export interface CheckReport {
  at: string
  linked: number
  checked: number
  newCommits: number
  waiting: number
  failed: { repo: string; kind: string }[]
  stopped?: 'needs-signin' | 'not-configured' | 'paused'
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const MAX_NAMED_FAILURES = 3

function failureReason(kind: string): string {
  switch (kind) {
    case 'not_found':
      return 'GitHub can’t find it, or your GitHub App isn’t installed on it'
    case 'moved':
      return 'it was renamed or moved. Unlink it on the Sources page, then link its new name'
    case 'forbidden':
      return 'GitHub refused access. Check that your GitHub App can read the repository’s contents'
    case 'network':
      return 'GitHub couldn’t be reached'
    case 'internal':
      return 'GameGrid hit a problem on this computer while checking it'
    case 'corrupt':
    case 'too_large':
      return 'GitHub sent an answer GameGrid couldn’t read'
    default:
      return 'something went wrong'
  }
}

/** The finished result of "Check now", in plain words. */
export function checkMessage(check: CheckReport | undefined, time: (iso: string) => string = (iso) => new Date(iso).toLocaleTimeString()): string {
  if (!check) return 'The check didn’t finish. Try again.'
  if (check.stopped === 'not-configured') return 'GitHub sign-in isn’t configured.'
  const lead = `Checked at ${time(check.at)}:`
  if (check.stopped === 'needs-signin') return `${lead} GitHub wants you to sign in again.`
  if (check.linked === 0) return `${lead} no folders are linked to a GitHub repository yet. Link one on the Sources page.`
  const parts: string[] = []
  if (check.checked > 0) {
    const commits = check.newCommits === 0 ? 'no new commits' : count(check.newCommits, 'new commit')
    parts.push(`${count(check.checked, 'repository', 'repositories')}, ${commits}.`)
  }
  for (const f of check.failed.slice(0, MAX_NAMED_FAILURES)) parts.push(`Couldn’t check ${f.repo}: ${failureReason(f.kind)}.`)
  const more = check.failed.length - MAX_NAMED_FAILURES
  if (more > 0) parts.push(`${count(more, 'more repository', 'more repositories')} couldn’t be checked.`)
  if (check.waiting > 0) {
    parts.push(`${count(check.waiting, 'repository is', 'repositories are')} waiting for GitHub’s usage limit and will be checked later.`)
  }
  if (check.stopped === 'paused') parts.push('Automatic checking is paused after repeated failures. Check now tries again.')
  return `${lead} ${parts.join(' ')}`
}

export type ConnectState = 'desktop-only' | 'not-configured' | 'store-problem' | 'signed-in' | 'needs-signin' | 'signed-out'

export function connectState(s: GithubStatus): ConnectState {
  if (!s.available) return 'desktop-only'
  if (!s.configured) return 'not-configured'
  if (s.storeProblem) return 'store-problem'
  if (s.signedIn) return 'signed-in'
  return s.needsSignIn ? 'needs-signin' : 'signed-out'
}

export const STORE_PROBLEM = 'GameGrid can’t use your computer’s secure storage for the saved GitHub sign-in.'

export function sourcesLine(s: GithubStatus): { text: string; action: string | null; attention: boolean } {
  switch (connectState(s)) {
    case 'desktop-only':
      return { text: 'GitHub sign-in works in the desktop app.', action: null, attention: false }
    case 'not-configured':
      return { text: 'GitHub sign-in isn’t configured.', action: 'Set it up in Settings', attention: false }
    case 'store-problem':
      return { text: STORE_PROBLEM, action: 'GitHub settings', attention: true }
    case 'signed-in':
      return { text: s.login ? `GitHub: signed in as ${s.login}.` : 'GitHub: signed in.', action: 'GitHub settings', attention: false }
    case 'needs-signin':
      return { text: 'GitHub needs you to sign in again.', action: 'Sign in again', attention: true }
    case 'signed-out':
      return { text: 'GitHub: not signed in.', action: 'Sign in to GitHub', attention: false }
  }
}

/** The answer of window.gamegrid.githubSetClientId. The confirmation is the desktop app's own dialog. */
export function clientIdMessage(r: { ok: boolean; reason?: string }): string {
  if (r.ok) return 'Client ID saved. If the GG_GITHUB_CLIENT_ID environment variable is set, it still wins.'
  switch (r.reason) {
    case 'busy':
      return 'A change is already in progress.'
    case 'cancelled':
      return 'The Client ID wasn’t changed.'
    case 'invalid':
      return 'That doesn’t look like a Client ID. Copy it from your App’s settings page on GitHub.'
    default:
      return 'The Client ID couldn’t be changed. Try signing out first, then try again.'
  }
}

export function signInError(kind: string | undefined): string {
  switch (kind) {
    case 'unavailable':
      return 'GitHub sign-in is only available in the desktop app.'
    case 'not_configured':
      return 'GitHub didn’t accept this App. Check the Client ID, and that device flow is on for the App.'
    case 'store_unavailable':
      return STORE_PROBLEM
    case 'network':
      return 'Could not reach GitHub. Check your connection and try again.'
    default:
      return 'Sign-in couldn’t start or finish. Try again.'
  }
}

/** What to do after one check of a waiting sign-in. */
export function pollStep(r: { status?: unknown; intervalSec?: unknown; error?: unknown }): { again: boolean; intervalSec?: number; message: string | null } {
  if (r.status === 'pending') return { again: true, intervalSec: typeof r.intervalSec === 'number' ? r.intervalSec : undefined, message: null }
  // The sign-in stays open when the connection drops, so keep checking until the code expires.
  if (r.status === 'error' && r.error === 'network') return { again: true, message: 'Can’t reach GitHub right now. Still trying.' }
  const message =
    r.status === 'authorized'
      ? 'Signed in to GitHub.'
      : r.status === 'denied'
        ? 'Sign-in was denied.'
        : r.status === 'expired'
          ? 'The code expired. Start again.'
          : r.status === 'error'
            ? signInError(String(r.error))
            : 'Sign-in stopped. Try again.'
  return { again: false, message }
}
