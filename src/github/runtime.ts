/**
 * Starts and stops GitHub polling inside the server process. Kept on globalThis like the other
 * runtime state so every bundle sees one poller. Nothing starts by itself: the app calls
 * startGithubPolling once the Electron main process can serve tokens (TokenStore over IPC).
 */
import type { Payload } from 'payload'

import { createGithubAdapter } from './adapter'
import { getGithubBudget } from './budget'
import type { GithubBudget } from './budget'
import { createGithubPoller } from './poller'
import type { GithubPoller, PollerStatus } from './poller'
import type { DeviceFlow, GitHostAdapter, TokenStore } from './types'

interface State {
  poller: GithubPoller
  adapter: GitHostAdapter
  tokens: TokenStore
  /** The sign-in in progress, kept server-side: the device code never goes to the browser. */
  flow?: DeviceFlow
}
const G = globalThis as unknown as { __ggGithub?: State }

export interface StartGithubOptions {
  tokens: TokenStore
  /** From settings. Defaults to the GG_GITHUB_CLIENT_ID environment variable, which Electron sets from its settings. */
  getClientId?: () => string | undefined
  fetch?: typeof fetch
  intervalMs?: number
}

/** Every response's rate-limit headers go to the shared budget. */
const observed =
  (base: typeof fetch, budget: GithubBudget): typeof fetch =>
  async (input, init) => {
    const res = await base(input, init)
    budget.observe(Object.fromEntries(res.headers))
    // A secondary limit can be a 403 with no retry-after; only the body tells it from a permission error.
    if (res.status === 403 && !res.headers.has('retry-after') && res.headers.get('x-ratelimit-remaining') !== '0') {
      const body = await res.clone().text().catch(() => '')
      if (body.toLowerCase().includes('secondary rate limit')) budget.noteLimited('secondary')
    }
    return res
  }

export function startGithubPolling(payload: Payload, opts: StartGithubOptions): GitHostAdapter {
  stopGithubPolling()
  const budget = getGithubBudget()
  const adapter = createGithubAdapter({
    fetch: observed(opts.fetch ?? fetch, budget),
    tokens: opts.tokens,
    getClientId: opts.getClientId ?? (() => process.env.GG_GITHUB_CLIENT_ID),
  })
  const poller = createGithubPoller({ payload, adapter, budget, intervalMs: opts.intervalMs })
  G.__ggGithub = { poller, adapter, tokens: opts.tokens }
  poller.start()
  return adapter
}

export function stopGithubPolling(): void {
  G.__ggGithub?.poller.stop()
  G.__ggGithub = undefined
}

/** For sign-in routes and "refresh now": the running adapter and poller, if started. */
export const getGithub = (): State | undefined => G.__ggGithub

export function getGithubStatus(): PollerStatus & { running: boolean } {
  const s = G.__ggGithub?.poller.getStatus()
  return { running: !!s, state: s?.state ?? 'idle', waitingUntil: s?.waitingUntil ?? {}, failures: s?.failures ?? {}, lastRunAt: s?.lastRunAt }
}
