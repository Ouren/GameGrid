/**
 * One GitHub rate budget for everything that polls (contract tasks-t2 §4.3): the commit poller
 * and issue sync. Feed it every API response's headers; ask it before the next call.
 * Only the `core` limit is tracked: T2 uses no search or GraphQL.
 */

export interface GithubBudget {
  /** Headers with lower-case names: x-ratelimit-remaining, -limit, -reset, -resource and retry-after. */
  observe(headers: Record<string, string>, now?: Date): void
  /** For a 403/429 the caller knows is a rate limit. A secondary limit with no retry-after waits at least 60 s. */
  noteLimited(kind: 'primary' | 'secondary', retryAfterSec?: number, now?: Date): void
  /** Milliseconds to wait before the next call; 0 when free. At 0 remaining it waits for the reset. */
  waitMs(now?: Date): number
  /** Interval multiplier: 1 normally, 4 below 20% of the core limit. */
  stretch(now?: Date): number
}

const MIN_SECONDARY_MS = 60_000
/** The primary window is an hour; a longer wait from a bad header would stall sync for no reason. */
const MAX_WAIT_MS = 60 * 60 * 1000
/** A reset further out than the window plus some clock skew is not believable. */
const MAX_RESET_AHEAD_MS = MAX_WAIT_MS + 5 * 60_000
const LOW_FRACTION = 0.2
const STRETCH = 4

/** A non-negative number, or undefined for a missing, blank or malformed header. */
const num = (v: string | undefined): number | undefined => {
  if (v === undefined || v.trim() === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

export function createGithubBudget(): GithubBudget {
  let blockedUntil = 0
  /** `reset` is the header's own value (epoch ms), used to order windows; `until` is it, capped. */
  let core: { remaining: number; limit?: number; reset: number; until: number } | undefined

  const block = (ms: number, now: number) => {
    blockedUntil = Math.max(blockedUntil, now + Math.min(ms, MAX_WAIT_MS))
  }
  /** The tracked window, unless it has already reset. */
  const live = (now: number) => (core && core.until > now ? core : undefined)

  return {
    observe(headers, now = new Date()) {
      const t = now.getTime()
      const retryAfter = num(headers['retry-after'])
      if (retryAfter !== undefined) block(retryAfter * 1000, t)

      if ((headers['x-ratelimit-resource'] ?? 'core') !== 'core') return
      const remaining = num(headers['x-ratelimit-remaining'])
      const resetSec = num(headers['x-ratelimit-reset'])
      if (remaining === undefined || resetSec === undefined) return
      const reset = resetSec * 1000
      if (reset <= t) return
      // Never let a bad reset become the tracked window: every real report would then look older.
      if (reset > t + MAX_RESET_AHEAD_MS) return remaining === 0 ? block(MIN_SECONDARY_MS, t) : undefined
      const cur = live(t)
      // Two pollers share this, so responses can arrive out of order: within a window the lowest
      // count wins, and a report from an older window is ignored.
      if (cur && reset < cur.reset) return
      const same = cur && reset === cur.reset ? cur : undefined
      core = {
        remaining: same ? Math.min(same.remaining, remaining) : remaining,
        limit: num(headers['x-ratelimit-limit']) ?? cur?.limit,
        reset,
        until: same ? same.until : Math.min(reset, t + MAX_WAIT_MS),
      }
    },

    noteLimited(kind, retryAfterSec, now = new Date()) {
      const t = now.getTime()
      if (retryAfterSec !== undefined && Number.isFinite(retryAfterSec) && retryAfterSec >= 0) return block(retryAfterSec * 1000, t)
      const cur = live(t)
      block(kind === 'primary' && cur ? cur.until - t : MIN_SECONDARY_MS, t)
    },

    waitMs(now = new Date()) {
      const t = now.getTime()
      const cur = live(t)
      return Math.max(0, blockedUntil - t, cur && cur.remaining === 0 ? cur.until - t : 0)
    },

    stretch(now = new Date()) {
      const cur = live(now.getTime())
      return cur?.limit && cur.remaining / cur.limit < LOW_FRACTION ? STRETCH : 1
    },
  }
}

const G = globalThis as unknown as { __ggGithubBudget?: GithubBudget }

/** The app's budget: one per process, shared by every poller. Tests make their own with createGithubBudget. */
export function getGithubBudget(): GithubBudget {
  return (G.__ggGithubBudget ??= createGithubBudget())
}
