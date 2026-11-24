/**
 * GitHub adapter: device-flow sign-in and read-only commit listing over fetch. No GitHub App or
 * client id is built in: the client id comes from settings (`getClientId`). Every response is
 * checked with zod; anything unexpected is a GitHubError, never a crash. Nothing is logged.
 */
import { z } from 'zod'

import { GitHubError } from './types'
import type { CommitPage, DeviceFlow, DevicePollResult, GitHostAdapter, RemoteCommit, TokenStore } from './types'

export interface GithubAdapterDeps {
  /** Injected so tests never touch the network. */
  fetch: typeof fetch
  tokens: TokenStore
  /** From settings; undefined until the owner provides one. */
  getClientId: () => Promise<string | undefined> | string | undefined
  /** Defaults: https://github.com and https://api.github.com. */
  webUrl?: string
  apiUrl?: string
  now?: () => Date
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

const deviceCodeSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.url(),
  expires_in: z.number().positive(),
  interval: z.number().positive().optional(),
})
const tokenSchema = z.union([
  z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().optional(),
    expires_in: z.number().positive().optional(),
  }),
  z.object({ error: z.string(), interval: z.number().optional() }),
])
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

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
  })

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export function createGithubAdapter(deps: GithubAdapterDeps): GitHostAdapter {
  const web = (deps.webUrl ?? 'https://github.com').replace(/\/$/, '')
  const api = (deps.apiUrl ?? 'https://api.github.com').replace(/\/$/, '')
  const now = deps.now ?? (() => new Date())
  const sleep = deps.sleep ?? defaultSleep

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await deps.fetch(url, { ...init, redirect: 'error' })
    } catch {
      throw new GitHubError('network')
    }
  }

  async function clientId(): Promise<string> {
    const id = (await deps.getClientId())?.trim()
    if (!id) throw new GitHubError('not_configured')
    return id
  }

  async function json(res: Response): Promise<unknown> {
    try {
      return await res.json()
    } catch {
      throw new GitHubError('corrupt')
    }
  }

  const form = (data: Record<string, string>) => ({
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString(),
  })

  function rateLimitError(res: Response): GitHubError | null {
    const retryAfter = res.headers.get('retry-after')
    const remaining = res.headers.get('x-ratelimit-remaining')
    const reset = res.headers.get('x-ratelimit-reset')
    if (retryAfter !== null && Number.isFinite(Number(retryAfter))) {
      return new GitHubError('rate_limited', new Date(now().getTime() + Number(retryAfter) * 1000))
    }
    if (remaining === '0' && reset !== null && Number.isFinite(Number(reset))) {
      return new GitHubError('rate_limited', new Date(Number(reset) * 1000))
    }
    if (res.status === 429) return new GitHubError('rate_limited', new Date(now().getTime() + 60_000))
    return null
  }

  const toRemote = (c: z.infer<typeof commitsSchema>[number]): RemoteCommit => ({
    oid: c.sha,
    message: c.commit.message.slice(0, 2000),
    authorName: c.commit.author?.name ?? '',
    authoredAt: c.commit.author?.date ? new Date(c.commit.author.date).toISOString() : '',
    parents: c.parents.map((p) => p.sha),
  })

  const nextLink = (res: Response): string | null => {
    const m = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')
    if (!m) return null
    // Only follow links that stay on the API host.
    return m[1].startsWith(api + '/') ? m[1] : null
  }

  const adapter: GitHostAdapter = {
    id: 'github',

    async isConfigured() {
      return !!(await deps.getClientId())?.trim()
    },

    async startDeviceFlow(): Promise<DeviceFlow> {
      const id = await clientId()
      const res = await send(`${web}/login/device/code`, form({ client_id: id }))
      if (!res.ok) throw new GitHubError(res.status === 404 || res.status === 400 ? 'not_configured' : 'network')
      const p = deviceCodeSchema.safeParse(await json(res))
      if (!p.success) throw new GitHubError('corrupt')
      return {
        deviceCode: p.data.device_code,
        userCode: p.data.user_code,
        verificationUri: p.data.verification_uri,
        expiresAt: new Date(now().getTime() + p.data.expires_in * 1000),
        intervalSec: p.data.interval ?? 5,
      }
    },

    async pollDeviceFlow(flow): Promise<DevicePollResult> {
      if (now() >= flow.expiresAt) throw new GitHubError('device_expired')
      const id = await clientId()
      const res = await send(
        `${web}/login/oauth/access_token`,
        form({ client_id: id, device_code: flow.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
      )
      const p = tokenSchema.safeParse(await json(res))
      if (!p.success) throw new GitHubError('corrupt')
      if ('access_token' in p.data) {
        await deps.tokens.set({
          accessToken: p.data.access_token,
          refreshToken: p.data.refresh_token,
          expiresAt: p.data.expires_in ? new Date(now().getTime() + p.data.expires_in * 1000).toISOString() : undefined,
        })
        return { status: 'authorized' }
      }
      switch (p.data.error) {
        case 'authorization_pending':
          return { status: 'pending', intervalSec: flow.intervalSec }
        case 'slow_down':
          return { status: 'pending', intervalSec: p.data.interval ?? flow.intervalSec + 5 }
        case 'expired_token':
          throw new GitHubError('device_expired')
        case 'access_denied':
          throw new GitHubError('device_denied')
        default:
          throw new GitHubError('corrupt')
      }
    },

    async completeDeviceFlow(flow, signal) {
      let current = flow
      while (!signal?.aborted) {
        await sleep(current.intervalSec * 1000, signal)
        if (signal?.aborted) return
        const r = await adapter.pollDeviceFlow(current)
        if (r.status === 'authorized') return
        current = { ...current, intervalSec: r.intervalSec }
      }
    },

    async signOut() {
      await deps.tokens.clear()
    },

    async listCommits(repo, opts = {}): Promise<CommitPage> {
      if (!REPO.test(repo)) throw new GitHubError('not_found')
      const maxPages = opts.maxPages ?? 5
      const commits: RemoteCommit[] = []
      let url: string | null = `${api}/repos/${repo}/commits?per_page=100`
      let etag: string | undefined
      let more = false
      let rateRemaining: number | undefined
      let rateResetAt: Date | undefined
      for (let page = 1; url; page++) {
        const stored = await deps.tokens.get()
        if (!stored) throw new GitHubError('unauthorized')
        if (stored.expiresAt && new Date(stored.expiresAt) <= now()) throw new GitHubError('unauthorized')
        const headers: Record<string, string> = {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          Authorization: `Bearer ${stored.accessToken}`,
        }
        if (page === 1 && opts.etag) headers['If-None-Match'] = opts.etag
        const res = await send(url, { headers })
        const rem = res.headers.get('x-ratelimit-remaining')
        const reset = res.headers.get('x-ratelimit-reset')
        if (rem !== null && Number.isFinite(Number(rem))) rateRemaining = Number(rem)
        if (reset !== null && Number.isFinite(Number(reset))) rateResetAt = new Date(Number(reset) * 1000)
        if (res.status === 304) return { notModified: true, commits: [], etag: opts.etag, more: false, rateRemaining, rateResetAt }
        if (res.status === 401) {
          await deps.tokens.clear() // a dead token is dropped; the UI asks for sign-in
          throw new GitHubError('unauthorized')
        }
        if (res.status === 403 || res.status === 429) throw rateLimitError(res) ?? new GitHubError('forbidden')
        if (res.status === 404) throw new GitHubError('not_found')
        if (!res.ok) throw new GitHubError('network')
        if (page === 1) etag = res.headers.get('etag') ?? undefined
        const parsed = commitsSchema.safeParse(await json(res))
        if (!parsed.success) throw new GitHubError('corrupt')
        let reachedKnown = false
        for (const c of parsed.data) {
          if (c.sha === opts.untilOid) {
            reachedKnown = true
            break
          }
          commits.push(toRemote(c))
        }
        const next = nextLink(res)
        if (reachedKnown || !next) break
        if (page >= maxPages) {
          more = true
          break
        }
        url = next
      }
      return { notModified: false, commits, etag, more, rateRemaining, rateResetAt }
    },
  }
  return adapter
}
