/**
 * Starts and stops GitHub polling inside the server process. Kept on globalThis like the other
 * runtime state so every bundle sees one poller. Nothing starts by itself: the app calls
 * startGithubPolling once the Electron main process can serve as the GitHub broker (over IPC).
 */
import type { Payload } from 'payload'

import { createGithubAdapter } from './adapter'
import { getGithubBudget } from './budget'
import { createGithubPoller } from './poller'
import type { GithubPoller, PollerStatus } from './poller'
import type { GitHubBroker, SignInStart } from './broker'
import type { GitHostAdapter } from './types'

interface State {
  poller: GithubPoller
  adapter: GitHostAdapter
  broker: GitHubBroker
  /** The sign-in in progress, for a reloaded page. The device code stays in the main process. */
  pending?: SignInStart
}
const G = globalThis as unknown as { __ggGithub?: State }

export interface StartGithubOptions {
  broker: GitHubBroker
  intervalMs?: number
}

export function startGithubPolling(payload: Payload, opts: StartGithubOptions): GitHostAdapter {
  stopGithubPolling()
  // The broker makes every call (D6); the poller shares the one rate budget with issue sync (§4.3).
  const budget = getGithubBudget()
  const adapter = createGithubAdapter({ broker: opts.broker, budget })
  const poller = createGithubPoller({ payload, adapter, budget, intervalMs: opts.intervalMs })
  G.__ggGithub = { poller, adapter, broker: opts.broker }
  poller.start()
  return adapter
}

export function stopGithubPolling(): void {
  G.__ggGithub?.poller.stop()
  G.__ggGithub = undefined
}

/** For sign-in routes and "refresh now": the running adapter and poller, if started. */
export const getGithub = (): State | undefined => G.__ggGithub

/** For issue sync and other server code that reads GitHub. Undefined outside the desktop app. */
export const getGithubBroker = (): GitHubBroker | undefined => G.__ggGithub?.broker

export function getGithubStatus(): PollerStatus & { running: boolean } {
  const s = G.__ggGithub?.poller.getStatus()
  return { running: !!s, state: s?.state ?? 'idle', waitingUntil: s?.waitingUntil ?? {}, failures: s?.failures ?? {}, lastRunAt: s?.lastRunAt }
}
