/**
 * What the "Connect GitHub" settings UI calls (through /git/github/<action>). The device code and
 * tokens stay in the Electron main process; the browser sees only the user code, the verification
 * URL, the account's login and states.
 */
import { DEFAULT_ACCOUNT_ID } from './broker'
import type { SignInPoll as BrokerPoll } from './broker'
import { getGithub } from './runtime'
import { GitHubError } from './types'
import type { CheckResult, PollerStatus } from './poller'

export interface GithubStatus {
  /** startGithubPolling was called (desktop app running). */
  available: boolean
  /** A client id is set in settings. */
  configured: boolean
  signedIn: boolean
  /** The account that signed in (also while it needs to sign in again). */
  login?: string
  /** GitHub rejected the saved sign-in: sign in again. */
  needsSignIn?: boolean
  /** The saved sign-in can't be read or written on this computer. */
  storeProblem?: boolean
  poller: PollerStatus['state']
  lastRunAt?: string
  /** A sign-in is waiting for the user to enter the code. */
  pendingSignIn?: { userCode: string; verificationUri: string; expiresAt: string; intervalSec: number }
}

export type SignInPoll =
  | { status: 'pending'; intervalSec: number }
  | { status: 'authorized' }
  | { status: 'expired' | 'denied' | 'none' | 'error'; error?: string }

const kindOf = (e: unknown) => (e instanceof GitHubError ? e.kind : 'network')

export async function githubStatus(): Promise<GithubStatus> {
  const g = getGithub()
  if (!g) return { available: false, configured: false, signedIn: false, poller: 'idle' }
  const configured = await g.adapter.isConfigured().catch(() => false)
  // A Client ID set since the last check: don't go on saying there is none.
  if (configured && g.poller.getStatus().state === 'not-configured') g.poller.resume()
  const p = g.poller.getStatus()
  const pending = g.pending && new Date(g.pending.expiresAt) > new Date() ? g.pending : undefined
  const status: GithubStatus = {
    available: true,
    configured,
    signedIn: false,
    poller: p.state,
    lastRunAt: p.lastRunAt,
    pendingSignIn: pending,
  }
  try {
    const account = (await g.broker.accounts()).find((a) => a.accountId === DEFAULT_ACCOUNT_ID)
    status.signedIn = account?.state === 'signed-in'
    status.needsSignIn = account?.state === 'needs-signin'
    status.login = account?.login || undefined
  } catch (e) {
    status.storeProblem = kindOf(e) === 'store_unavailable'
  }
  return status
}

export async function githubStartSignIn(): Promise<GithubStatus['pendingSignIn'] | { error: string }> {
  const g = getGithub()
  if (!g) return { error: 'unavailable' }
  try {
    g.pending = await g.broker.startSignIn(DEFAULT_ACCOUNT_ID)
    return g.pending
  } catch (e) {
    return { error: kindOf(e) }
  }
}

/** One check of the sign-in. The UI calls it every `intervalSec` seconds. */
export async function githubPollSignIn(): Promise<SignInPoll> {
  const g = getGithub()
  const asked = g?.pending
  if (!g || !asked) return { status: 'none' }
  let r: BrokerPoll
  try {
    r = await g.broker.pollSignIn(DEFAULT_ACCOUNT_ID)
  } catch (e) {
    return g.pending === asked ? { status: 'error', error: kindOf(e) } : { status: 'none' }
  }
  // Cancelled or started again while this was out: the answer is about an old code.
  if (g.pending !== asked) return { status: 'none' }
  if (r.status === 'pending') {
    g.pending = { ...asked, intervalSec: r.intervalSec }
    return r
  }
  // After a lost connection the sign-in is still open; every other answer ends it.
  if (!(r.status === 'error' && r.error === 'network')) g.pending = undefined
  if (r.status === 'authorized') {
    g.poller.resume()
    void g.poller.tick().catch(() => undefined) // first poll right away
  }
  return r
}

/** Ends a waiting sign-in without signing anyone out. */
export async function githubCancelSignIn(): Promise<void> {
  const g = getGithub()
  if (!g) return
  g.pending = undefined
  await g.broker.cancelSignIn(DEFAULT_ACCOUNT_ID)
}

export async function githubSignOut(): Promise<void> {
  const g = getGithub()
  if (!g) return
  g.pending = undefined
  await g.broker.signOut(DEFAULT_ACCOUNT_ID)
}

/** "Check now": one pass, then the status with what that pass found. No `check` if it broke off. */
export async function githubRefreshNow(): Promise<GithubStatus & { check?: CheckResult & { at: string } }> {
  const g = getGithub()
  let check: (CheckResult & { at: string }) | undefined
  if (g) {
    g.poller.resume()
    try {
      const { lastCheck } = await g.poller.tick()
      check = lastCheck && { ...lastCheck, at: new Date().toISOString() }
    } catch {
      check = undefined
    }
  }
  return { ...(await githubStatus()), check }
}
