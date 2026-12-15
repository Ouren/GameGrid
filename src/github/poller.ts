/**
 * Periodic GitHub polling (no webhooks in v1). Runs only while the app is open: the timer lives
 * in the server process. Polls the default branch of each local repo the user linked to
 * "owner/name", stores new commits as source 'github', and never hammers: ETag, rate-limit and
 * Retry-After waits, and a pause after repeated failures.
 */
import type { Payload } from 'payload'

import { explicitRefs } from '../git/scan'
import { storeCommitsForRepo } from '../git/sync'
import { createGithubBudget } from './budget'
import type { GithubBudget } from './budget'
import { GitHubError } from './types'
import type { GitHostAdapter, GitHubErrorKind } from './types'

export const DEFAULT_POLL_MS = 5 * 60 * 1000
const MAX_FAILURES = 3
const MIN_LIMIT_WAIT_MS = 60_000
const MAX_LIMIT_WAIT_MS = 60 * 60 * 1000

export type PollerState = 'idle' | 'polling' | 'needs-signin' | 'not-configured' | 'paused'

/** What one finished pass over the linked repositories found. */
export interface CheckResult {
  /** Repositories linked to GitHub. */
  linked: number
  checked: number
  newCommits: number
  /** Left for later because of a rate limit or a back-off. */
  waiting: number
  /** 'internal': the problem was on this computer (saving, say), not with GitHub. */
  failed: { repo: string; kind: GitHubErrorKind | 'internal' }[]
  /** Why the pass ended early, if it did. */
  stopped?: 'needs-signin' | 'not-configured' | 'paused'
}

export interface PollerStatus {
  /** The last pass that finished; unset while one runs, and after one that broke off. */
  lastCheck?: CheckResult
  state: PollerState
  lastRunAt?: string
  /** Per repo id: when polling may resume after a rate limit or error. */
  waitingUntil: Record<string, string>
  failures: Record<string, number>
}

export interface PollerDeps {
  payload: Payload
  adapter: GitHostAdapter
  intervalMs?: number
  /** The app passes the shared budget (getGithubBudget); without one the poller keeps its own. */
  budget?: GithubBudget
  now?: () => Date
  /** Injected for tests; defaults to setTimeout. Must return a cancel function. */
  schedule?: (fn: () => void, ms: number) => () => void
}

interface RepoRow {
  id: string
  githubRepo: string
  sourceId: string
  rootRelPath: string
  linkedRepoKey: string | null
  etag?: string
  lastSha?: string
}

interface Loose {
  find(a: Record<string, unknown>): Promise<{ docs: Record<string, unknown>[] }>
  update(a: Record<string, unknown>): Promise<unknown>
}

export function createGithubPoller(deps: PollerDeps) {
  const now = deps.now ?? (() => new Date())
  const intervalMs = deps.intervalMs ?? DEFAULT_POLL_MS
  const budget = deps.budget ?? createGithubBudget()
  const schedule =
    deps.schedule ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return () => clearTimeout(t)
    })
  const db = deps.payload as unknown as Loose
  const status: PollerStatus = { state: 'idle', waitingUntil: {}, failures: {} }
  /** Per repo: times in a row it was moved or missing. Kept apart so they never count toward a pause. */
  const gone: Record<string, number> = {}
  let cancel: (() => void) | undefined
  let running = false
  let running_tick: Promise<void> | undefined

  async function linkedRepos(): Promise<RepoRow[]> {
    const res = await db.find({ collection: 'git-repos', where: { githubRepo: { exists: true } }, limit: 0, pagination: false, depth: 0 })
    return res.docs
      .filter((d) => typeof d.githubRepo === 'string' && d.githubRepo)
      .map((d) => ({
        id: String(d.id),
        githubRepo: String(d.githubRepo),
        sourceId: String(d.sourceId),
        rootRelPath: String(d.rootRelPath ?? ''),
        linkedRepoKey: typeof d.linkedRepoKey === 'string' && d.linkedRepoKey ? d.linkedRepoKey : null,
        etag: typeof d.githubEtag === 'string' ? d.githubEtag : undefined,
        lastSha: typeof d.githubLastSha === 'string' ? d.githubLastSha : undefined,
      }))
  }

  const norm = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

  /** Re-reads the repo row so an in-flight poll never writes stale commits or cursors after a worktree switch or unlink. */
  async function rowStillMatches(r: RepoRow): Promise<boolean> {
    const res = await db.find({ collection: 'git-repos', where: { id: { equals: r.id } }, limit: 1, depth: 0 })
    const cur = res.docs.find((d) => String(d.id) === r.id)
    if (!cur) return false
    return (
      norm(cur.githubRepo) === r.githubRepo &&
      norm(cur.linkedRepoKey) === r.linkedRepoKey &&
      norm(cur.githubEtag) === norm(r.etag) &&
      norm(cur.githubLastSha) === norm(r.lastSha)
    )
  }

  /** A rate-limit wait from a header, made safe: invalid or already past becomes 60 s, and never over an hour. */
  const limitWait = (until: Date): number => {
    const ms = until.getTime() - now().getTime()
    return ms > 0 ? Math.min(ms, MAX_LIMIT_WAIT_MS) : MIN_LIMIT_WAIT_MS // NaN fails the comparison too
  }
  const after = (ms: number): string => new Date(now().getTime() + ms).toISOString()

  /** Returns how many commits were new to GameGrid, or null if the repo row changed while polling. */
  async function pollRepo(r: RepoRow): Promise<number | null> {
    const clearTracking = () => {
      delete status.failures[r.id]
      delete gone[r.id]
      delete status.waitingUntil[r.id]
    }
    let added = 0
    const page = await deps.adapter.listCommits(r.githubRepo, { etag: r.etag, untilOid: r.lastSha })
    if (!(await rowStillMatches(r))) {
      clearTracking()
      return null
    }
    const stamp = now().toISOString()
    if (page.notModified) {
      await db.update({ collection: 'git-repos', id: r.id, data: { githubLastPollAt: stamp } })
    } else {
      added = await storeCommitsForRepo(
        deps.payload,
        r.id,
        r.sourceId,
        r.rootRelPath,
        page.commits.map((c) => ({
          oid: c.oid,
          message: c.message,
          authorName: c.authorName,
          authoredAt: c.authoredAt,
          parents: c.parents,
          changedPaths: [], // the list-commits endpoint doesn't include files
          explicitRefs: explicitRefs(c.message),
        })),
        'github',
      )
      if (!(await rowStillMatches(r))) {
        clearTracking()
        return null
      }
      await db.update({
        collection: 'git-repos',
        id: r.id,
        data: { githubEtag: page.etag ?? null, githubLastSha: page.commits[0]?.oid ?? r.lastSha ?? null, githubLastPollAt: stamp },
      })
    }
    clearTracking()
    // Remaining 0 on a good response: wait for the reset before the next call.
    if (page.rateRemaining === 0 && page.rateResetAt) status.waitingUntil[r.id] = after(limitWait(page.rateResetAt))
    return added
  }

  /** One pass over every linked repo. Safe to call by hand ("refresh now"). */
  async function tick(): Promise<PollerStatus> {
    if (status.state === 'paused' || status.state === 'needs-signin' || status.state === 'not-configured') return status
    if (running_tick) {
      await running_tick
      return status
    }
    const run = (async () => {
      status.state = 'polling'
      status.lastRunAt = now().toISOString()
      status.lastCheck = undefined
      const result: CheckResult = { linked: 0, checked: 0, newCommits: 0, waiting: 0, failed: [] }
      const stop = (why: NonNullable<CheckResult['stopped']>) => {
        status.state = why
        status.lastCheck = { ...result, stopped: why }
      }
      try {
        if (!(await deps.adapter.isConfigured())) {
          stop('not-configured')
          return
        }
        const repos = await linkedRepos()
        result.linked = repos.length
        for (const [i, r] of repos.entries()) {
          const wait = status.waitingUntil[r.id]
          if (wait && new Date(wait) > now()) {
            result.waiting++
            continue
          }
          if (budget.waitMs(now()) > 0) {
            result.waiting += repos.length - i
            break // shared with issue sync: nobody calls until it frees
          }
          try {
            const added = await pollRepo(r)
            if (added !== null) {
              result.newCommits += added
              result.checked++
            }
          } catch (e) {
            const kind = e instanceof GitHubError ? e.kind : 'network'
            if (kind === 'unauthorized') {
              stop('needs-signin')
              return
            }
            if (kind === 'not_configured') {
              stop('not-configured')
              return
            }
            if (e instanceof GitHubError && kind === 'rate_limited' && e.retryAt) {
              const ms = limitWait(e.retryAt)
              status.waitingUntil[r.id] = after(ms) // waiting is not a failure
              budget.noteLimited('primary', ms / 1000, now())
              result.waiting++
              continue
            }
            result.failed.push({ repo: r.githubRepo, kind: e instanceof GitHubError ? e.kind : 'internal' })
            // A repo that moved or is gone is that repo's own problem: it backs off alone, up to a limit.
            const own = kind === 'moved' || kind === 'not_found'
            const count = own ? gone : status.failures
            const n = (count[r.id] ?? 0) + 1
            count[r.id] = n
            // Back off 1, 2, 4 ... intervals for this repo.
            status.waitingUntil[r.id] = new Date(now().getTime() + intervalMs * 2 ** Math.min(n - 1, own ? 4 : 30)).toISOString()
            if (!own && n >= MAX_FAILURES) {
              stop('paused')
              return
            }
          }
        }
        status.state = 'idle'
        status.lastCheck = result
      } finally {
        if (status.state === 'polling') status.state = 'idle'
      }
    })()
    running_tick = run
    try {
      await run
    } finally {
      running_tick = undefined
    }
    return status
  }

  /**
   * A pass made for a person who asked now. One already under way may have started before what they
   * just changed, so it is left to finish and a new one is run.
   */
  async function checkNow(): Promise<CheckResult | undefined> {
    while (running_tick) await running_tick.catch(() => undefined)
    resume()
    return (await tick()).lastCheck
  }

  /** After the user signs in again, fixes the settings, or wants to retry a paused poller. */
  function resume() {
    status.state = 'idle'
    status.failures = {}
    for (const id of Object.keys(gone)) delete gone[id]
    status.waitingUntil = {}
  }

  function loop() {
    if (!running) return
    cancel = schedule(() => {
      void tick()
        .catch(() => undefined)
        .finally(loop)
    }, intervalMs * budget.stretch(now()))
  }

  return {
    tick,
    checkNow,
    resume,
    getStatus: (): PollerStatus => ({ ...status, waitingUntil: { ...status.waitingUntil }, failures: { ...status.failures } }),
    /** Starts the timer. The first poll runs after one interval; call tick() for an immediate one. */
    start() {
      if (running) return
      running = true
      loop()
    },
    stop() {
      running = false
      cancel?.()
      cancel = undefined
    },
  }
}

export type GithubPoller = ReturnType<typeof createGithubPoller>
