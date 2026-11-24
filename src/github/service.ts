/**
 * What the "Connect GitHub" settings UI calls (through /git/github/<action>). The device code and
 * tokens stay on the server; the browser sees only the user code, the verification URL and states.
 */
import { getGithub } from './runtime'
import { GitHubError } from './types'
import type { PollerStatus } from './poller'

export interface GithubStatus {
  /** startGithubPolling was called (desktop app running). */
  available: boolean
  /** A client id is set in settings. */
  configured: boolean
  signedIn: boolean
  poller: PollerStatus['state']
  lastRunAt?: string
  /** A sign-in is waiting for the user to enter the code. */
  pendingSignIn?: { userCode: string; verificationUri: string; expiresAt: string; intervalSec: number }
}

export type SignInPoll =
  | { status: 'pending'; intervalSec: number }
  | { status: 'authorized' }
  | { status: 'expired' | 'denied' | 'none' | 'error'; error?: string }

export async function githubStatus(): Promise<GithubStatus> {
  const g = getGithub()
  if (!g) return { available: false, configured: false, signedIn: false, poller: 'idle' }
  const p = g.poller.getStatus()
  const f = g.flow && g.flow.expiresAt > new Date() ? g.flow : undefined
  return {
    available: true,
    configured: await g.adapter.isConfigured(),
    signedIn: !!(await g.tokens.get().catch(() => null)),
    poller: p.state,
    lastRunAt: p.lastRunAt,
    pendingSignIn: f && { userCode: f.userCode, verificationUri: f.verificationUri, expiresAt: f.expiresAt.toISOString(), intervalSec: f.intervalSec },
  }
}

export async function githubStartSignIn(): Promise<GithubStatus['pendingSignIn'] | { error: string }> {
  const g = getGithub()
  if (!g) return { error: 'unavailable' }
  try {
    g.flow = await g.adapter.startDeviceFlow()
    return { userCode: g.flow.userCode, verificationUri: g.flow.verificationUri, expiresAt: g.flow.expiresAt.toISOString(), intervalSec: g.flow.intervalSec }
  } catch (e) {
    return { error: e instanceof GitHubError ? e.kind : 'network' }
  }
}

/** One check of the sign-in. The UI calls it every `intervalSec` seconds. */
export async function githubPollSignIn(): Promise<SignInPoll> {
  const g = getGithub()
  if (!g?.flow) return { status: 'none' }
  try {
    const r = await g.adapter.pollDeviceFlow(g.flow)
    if (r.status === 'pending') {
      g.flow = { ...g.flow, intervalSec: r.intervalSec }
      return r
    }
    g.flow = undefined
    g.poller.resume()
    void g.poller.tick().catch(() => undefined) // first poll right away
    return { status: 'authorized' }
  } catch (e) {
    const kind = e instanceof GitHubError ? e.kind : 'network'
    if (kind === 'device_expired' || kind === 'device_denied') g.flow = undefined
    return kind === 'device_expired' ? { status: 'expired' } : kind === 'device_denied' ? { status: 'denied' } : { status: 'error', error: kind }
  }
}

export async function githubSignOut(): Promise<void> {
  const g = getGithub()
  if (!g) return
  g.flow = undefined
  await g.adapter.signOut()
}

/** "Refresh now". Returns the status after one poll pass. */
export async function githubRefreshNow(): Promise<GithubStatus> {
  const g = getGithub()
  if (g) {
    g.poller.resume()
    await g.poller.tick().catch(() => undefined)
  }
  return githubStatus()
}
