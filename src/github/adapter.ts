/**
 * GitHub adapter: read-only commit listing over the broker, which signs in, holds the tokens and
 * refreshes them (./broker.ts). Every response is checked with zod; anything unexpected is a
 * GitHubError, never a crash. Nothing is logged.
 */
import { z } from 'zod'

import { DEFAULT_ACCOUNT_ID } from './broker'
import type { BrokerResponse, GitHubBroker } from './broker'
import type { GithubBudget } from './budget'
import { GitHubError } from './types'
import type { CommitPage, GitHostAdapter, RemoteCommit } from './types'

const API = 'https://api.github.com'
/** GitHub asks for at least a minute when a secondary limit names no wait. */
const SECONDARY_WAIT_MS = 60_000

export interface GithubAdapterDeps {
  broker: GitHubBroker
  accountId?: string
  /** The shared rate budget: asked before every page, told about every response. */
  budget?: GithubBudget
  now?: () => Date
}

const commitsSchema = z.array(
  z.object({
    sha: z.string().regex(/^[0-9a-f]{40,64}$/),
    commit: z.object({
      message: z.string(),
      author: z.object({ name: z.string(), date: z.string() }).nullable().optional(),
    }),
    parents: z.array(z.object({ sha: z.string() })),
  }),
)

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export function createGithubAdapter(deps: GithubAdapterDeps): GitHostAdapter {
  const accountId = deps.accountId ?? DEFAULT_ACCOUNT_ID
  const now = deps.now ?? (() => new Date())

  const number = (v: string | undefined) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined)

  function rateLimitError(res: BrokerResponse): GitHubError | null {
    const retryAfter = number(res.headers['retry-after'])
    const reset = number(res.headers['x-ratelimit-reset'])
    if (retryAfter !== undefined) return new GitHubError('rate_limited', new Date(now().getTime() + retryAfter * 1000))
    if (res.headers['x-ratelimit-remaining'] === '0' && reset !== undefined) return new GitHubError('rate_limited', new Date(reset * 1000))
    if (res.status === 429 || res.limited) return new GitHubError('rate_limited', new Date(now().getTime() + SECONDARY_WAIT_MS))
    return null
  }

  const toRemote = (c: z.infer<typeof commitsSchema>[number]): RemoteCommit => ({
    oid: c.sha,
    message: c.commit.message.slice(0, 2000),
    authorName: c.commit.author?.name ?? '',
    authoredAt: c.commit.author?.date ? new Date(c.commit.author.date).toISOString() : '',
    parents: c.parents.map((p) => p.sha),
  })

  /** The next page as a broker path. Only links that stay on the API host are followed. */
  const nextPath = (res: BrokerResponse): string | null => {
    const m = /<([^>]+)>;\s*rel="next"/.exec(res.headers.link ?? '')
    if (!m) return null
    return m[1].startsWith(API + '/') ? m[1].slice(API.length) : null
  }

  return {
    id: 'github',

    isConfigured: () => deps.broker.isConfigured(),

    async listCommits(repo, opts = {}): Promise<CommitPage> {
      if (!REPO.test(repo)) throw new GitHubError('not_found')
      const maxPages = opts.maxPages ?? 5
      const commits: RemoteCommit[] = []
      let path: string | null = `/repos/${repo}/commits?per_page=100`
      let etag: string | undefined
      let more = false
      let rateRemaining: number | undefined
      let rateResetAt: Date | undefined
      for (let page = 1; path; page++) {
        // Pages already read are dropped on a wait: keeping them would move the poller past the unread rest.
        const wait = deps.budget?.waitMs(now()) ?? 0
        if (wait > 0) throw new GitHubError('rate_limited', new Date(now().getTime() + wait))
        const res: BrokerResponse = await deps.broker.request({ accountId, method: 'GET', path, etag: page === 1 ? opts.etag : undefined })
        deps.budget?.observe(res.headers, now())
        if (res.limited) deps.budget?.noteLimited(res.limited, number(res.headers['retry-after']), now())
        rateRemaining = number(res.headers['x-ratelimit-remaining']) ?? rateRemaining
        const reset = number(res.headers['x-ratelimit-reset'])
        if (reset !== undefined) rateResetAt = new Date(reset * 1000)
        if (res.status === 304) return { notModified: true, commits: [], etag: opts.etag, more: false, rateRemaining, rateResetAt }
        if (res.status === 403 || res.status === 429) throw rateLimitError(res) ?? new GitHubError('forbidden')
        if (res.status >= 300 && res.status < 400) throw new GitHubError('moved')
        if (res.status === 404) throw new GitHubError('not_found')
        if (res.status < 200 || res.status >= 300) throw new GitHubError('network')
        if (page === 1) etag = res.headers.etag
        const parsed = commitsSchema.safeParse(res.json)
        if (!parsed.success) throw new GitHubError('corrupt')
        let reachedKnown = false
        for (const c of parsed.data) {
          if (c.sha === opts.untilOid) {
            reachedKnown = true
            break
          }
          commits.push(toRemote(c))
        }
        const next = nextPath(res)
        if (reachedKnown || !next) break
        if (page >= maxPages) {
          more = true
          break
        }
        path = next
      }
      return { notModified: false, commits, etag, more, rateRemaining, rateResetAt }
    },
  }
}
