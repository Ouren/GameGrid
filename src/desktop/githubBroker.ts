/**
 * GitHub sign-in and authenticated requests, for the Electron main process only (plan §7.1, D6).
 * Tokens are created, stored, refreshed and used here; nothing returned from this module holds one.
 * Device flow needs no client secret, for sign-in or for refresh. Nothing here logs, and every
 * error is a GitHubError kind with no response text.
 */
import { z } from 'zod'

import { ACCEPTED_PERMISSIONS_HEADER, cleanAcceptedPermissions, DEFAULT_ACCOUNT_ID, RESPONSE_HEADERS } from '../github/broker'
import type { BrokerRequest, BrokerResponse, GitHubAccount, GitHubBroker, SignInPoll, SignInStart } from '../github/broker'
import { ISSUE_FIELDS_API_VERSION } from '../github/issueFields'
import { GitHubError } from '../github/types'
import type { AccountStore, AccountTokens, StoredAccount } from './githubAccountStore'
import type { ClientIdSetting } from './githubClientId'
import { isClientId } from './githubClientId'

const WEB = 'https://github.com'
const API = 'https://api.github.com'

const REFRESH_EARLY_MS = 5 * 60 * 1000
export const FETCH_TIMEOUT_MS = 30_000
export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024

/**
 * The only paths a request may name. GET-only, and no file contents, git objects or archives, so
 * the server can't use the token to read code. Projects (T4) needs POST /graphql: add it as its
 * own named read route with an allowlist of queries, never by allowing POST in general.
 */
// GitHub writes its next-page links as /repositories/{id}/..., the same repository by number.
const REPO = '(?:/repos/(?!\\.{1,2}/)[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+|/repositories/\\d+)'
const ROUTES = [
  '/user',
  '/user/installations',
  '/user/installations/\\d+/repositories',
  `${REPO}(?:/(?:commits|issues|pulls|labels|milestones|assignees))?`,
  `${REPO}/milestones/\\d+`,
  `${REPO}/issues/comments`,
  `${REPO}/issues/comments/\\d+`,
  `${REPO}/issues/\\d+(?:/(?:comments|events))?`,
  `${REPO}/pulls/\\d+(?:/reviews)?`,
  `${REPO}/commits/[0-9a-fA-F]{7,40}/check-runs`,
  // Issue Fields (API version 2026-03-10): personal or org definitions and one issue's values. Reads only.
  '/user/issue-fields',
  '/orgs/(?!\\.{1,2}$)[A-Za-z0-9][A-Za-z0-9-]{0,38}/issue-fields',
  `${REPO}/issues/\\d+/issue-field-values`,
].map((r) => new RegExp(`^${r}$`))

/** The Issue Field routes (the ones in ROUTES above): the only ones whose 403 carries the permissions header. */
const ISSUE_FIELD_ROUTES = [
  new RegExp('^/user/issue-fields$'),
  new RegExp('^/orgs/(?!\\.{1,2}$)[A-Za-z0-9][A-Za-z0-9-]{0,38}/issue-fields$'),
  new RegExp(`^${REPO}/issues/\\d+/issue-field-values$`),
]

/** An issue, and a repository's issue list: read on the newer API version, which carries the built-in status. */
const ISSUE_READ = new RegExp(`^${REPO}/issues(?:/\\d+)?$`)

const deviceCodeSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1).max(32),
  verification_uri: z.string().startsWith(`${WEB}/`),
  expires_in: z.number().positive(),
  interval: z.number().positive().optional(),
})
const grantSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
  refresh_token_expires_in: z.number().positive().optional(),
})
const oauthErrorSchema = z.object({ error: z.string(), interval: z.number().optional() })
const userSchema = z.object({ login: z.string().min(1).max(100), id: z.number() })

interface Flow {
  deviceCode: string
  clientId: string
  expiresAt: number
  intervalSec: number
  nextPollAt: number
  polling?: Promise<SignInPoll>
}

export interface GithubBrokerDeps {
  fetch: typeof fetch
  store: AccountStore
  clientId: ClientIdSetting
  now?: () => number
  timeoutMs?: number
  maxBytes?: number
  /** E2E only, and only as decideMockBase (./githubMockBase.ts) allows. */
  mockBase?: string
}

export interface MainGithubBroker extends GitHubBroker {
  /**
   * Sets the App's client id, only if `confirm` says yes. Signs out accounts that aren't known to be
   * on the new App. 'busy': a change is already in progress.
   */
  changeClientId(id: unknown, confirm: (id: string) => Promise<boolean>): Promise<'saved' | 'cancelled' | 'invalid' | 'busy'>
  /** Before quit: retries a token write that failed. */
  flush(): Promise<boolean>
}

/** Why what an account was allowed to write must go ('replaced': suspend, until the user id is proven the same). */
export type RevocationReason = 'signed-out' | 'client-id-changed' | 'client-id-dropped' | 'refresh-rejected' | 'user-changed' | 'replaced'

export interface WriterSession {
  accessToken: string
  expiresAt?: string
  /** Bumped when the account is signed out or replaced. */
  generation: number
  clientId?: string
  /** The account has not been signed out or replaced since. Synchronous. */
  sameSignIn(): boolean
  /** Still the same sign-in and the same token. Synchronous, for the last check before a fetch. */
  isCurrent(): boolean
}

/**
 * What main's writer (./githubWrites.ts) needs from the broker. It hands out tokens, so it is not
 * part of MainGithubBroker: nothing that is given the broker (the IPC layer) can reach it.
 */
export interface GithubWriterPort {
  mockBase?: string
  /** null: signed out. */
  session(accountId: string): Promise<WriterSession | null>
  /** The user id as GET /user gave it to a token of the current generation. */
  identity(accountId: string): Promise<{ userId: number; generation: number } | 'signed_out' | 'unavailable'>
  /** Replaces `used`, unless that has happened already. Only 'rejected' means GitHub said no. */
  refresh(accountId: string, used: string): Promise<'ok' | 'rejected' | 'transient' | 'signed_out'>
  /** GitHub answered 401 to a token that had just been refreshed. */
  reject(accountId: string, used: string): Promise<void>
  onRevocation(listener: (accountId: string, reason: RevocationReason) => void): void
  /** GET /user has said who the current sign-in is, by whichever path asked. */
  onIdentified(listener: (accountId: string, userId: number) => void): void
}

const writerPorts = new WeakMap<object, GithubWriterPort>()

export function writerPortOf(broker: MainGithubBroker): GithubWriterPort {
  const port = writerPorts.get(broker)
  if (!port) throw new Error('not a main GitHub broker')
  return port
}

export function createGithubBroker(deps: GithubBrokerDeps): MainGithubBroker {
  const now = deps.now ?? Date.now
  const timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS
  const maxBytes = deps.maxBytes ?? MAX_RESPONSE_BYTES
  const { store } = deps

  const flows = new Map<string, Flow>()
  /** Newest startSignIn per account, so a slow one can't replace a later one. */
  const starts = new Map<string, number>()
  /** Bumped when an account is signed out or replaced; work begun before that is dropped. */
  const generations = new Map<string, number>()
  const refreshes = new Map<string, Promise<void>>()
  const identified = new Set<string>()
  /** True while the client id is being changed: no sign-in may start on the old App. */
  let changing = false
  /** True from the question about a new client id until the change is finished. */
  let asking = false
  const gen = (id: string) => generations.get(id) ?? 0
  const bump = (id: string) => {
    generations.set(id, gen(id) + 1)
    identified.delete(id)
    verified.delete(id)
  }
  /** User ids that GET /user gave to the current generation. */
  const verified = new Map<string, { userId: number; generation: number }>()
  const listeners: ((accountId: string, reason: RevocationReason) => void)[] = []
  const identityListeners: ((accountId: string, userId: number) => void)[] = []
  const isWho = (id: string, userId: number) => {
    for (const listener of identityListeners) {
      try {
        listener(id, userId)
      } catch {
        // the writer checks the user id again before any send
      }
    }
  }
  const revoked = (id: string, reason: RevocationReason) => {
    for (const listener of listeners) {
      try {
        listener(id, reason)
      } catch {
        // the writer keeps what it couldn't save, and refuses until it can
      }
    }
  }

  /** v1 has one account; the personal-board account (T4) adds an id here. */
  function known(id: unknown): string {
    if (id !== DEFAULT_ACCOUNT_ID) throw new GitHubError('refused')
    return id
  }

  async function readCapped(res: Response): Promise<string> {
    if (!res.body) return ''
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new GitHubError('too_large')
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  /** One HTTP exchange with a deadline that covers the body. Redirects are never followed. */
  async function exchange(url: string, init: RequestInit): Promise<{ res: Response; text: string }> {
    // Every check was made on the real GitHub URL; only the wire address changes.
    const target = deps.mockBase ? url.replace(/^https:\/\/(?:api\.)?github\.com(?=\/)/, deps.mockBase) : url
    try {
      const res = await deps.fetch(target, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
      return { res, text: await readCapped(res) }
    } catch (e) {
      if (e instanceof GitHubError) throw e
      throw new GitHubError('network') // never the original: it may quote the request
    }
  }

  const parseJson = (text: string): unknown => {
    try {
      // A short-lived git credential that GitHub puts in some repository replies.
      return JSON.parse(text, (key, value) => (key === 'temp_clone_token' ? undefined : (value as unknown)))
    } catch {
      return undefined
    }
  }

  async function oauth(route: string, form: Record<string, string>) {
    const { res, text } = await exchange(`${WEB}${route}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    })
    return { status: res.status, body: parseJson(text) }
  }

  function toTokens(grant: z.infer<typeof grantSchema>): AccountTokens {
    const at = (seconds?: number) => (seconds ? new Date(now() + seconds * 1000).toISOString() : undefined)
    return {
      accessToken: grant.access_token,
      refreshToken: grant.refresh_token,
      expiresAt: at(grant.expires_in),
      refreshExpiresAt: at(grant.refresh_token_expires_in),
    }
  }

  /** GitHub has rejected the account's tokens: keep who it was, drop what it held. */
  async function needsSignIn(id: string, account: StoredAccount, keepTokens = false, reason: RevocationReason = 'refresh-rejected'): Promise<void> {
    account.state = 'needs-signin'
    if (!keepTokens) delete account.tokens
    verified.delete(id)
    revoked(id, reason)
    await store.save()
  }

  async function doRefresh(id: string): Promise<void> {
    const started = gen(id)
    const account = (await store.load()).get(id)
    const refreshToken = account?.tokens?.refreshToken
    if (!account || !refreshToken) throw new GitHubError('unauthorized')
    const clientId = account.clientId ?? deps.clientId.get()
    if (!clientId) throw new GitHubError('not_configured')
    const { status, body } = await oauth('/login/oauth/access_token', {
      client_id: clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    })
    if (gen(id) !== started) throw new GitHubError('unauthorized') // signed out meanwhile
    const grant = grantSchema.safeParse(body)
    if (status === 200 && grant.success) {
      account.tokens = toTokens(grant.data)
      account.clientId = clientId
      account.state = 'signed-in'
      // The old pair is now dead, so this is saved before anything uses the new one. If the write
      // fails, the pair stays in memory and is written again before the next request.
      await store.save()
      return
    }
    const failure = oauthErrorSchema.safeParse(body)
    if (failure.success && failure.data.error === 'bad_refresh_token') {
      await needsSignIn(id, account)
      throw new GitHubError('unauthorized')
    }
    if (failure.success && failure.data.error === 'incorrect_client_credentials') {
      await needsSignIn(id, account, true)
      throw new GitHubError('unauthorized')
    }
    throw new GitHubError('network')
  }

  /** One refresh at a time per account: GitHub kills the old pair as soon as it is used. */
  function refresh(id: string): Promise<void> {
    let running = refreshes.get(id)
    if (!running) {
      running = doRefresh(id).finally(() => refreshes.delete(id))
      refreshes.set(id, running)
    }
    return running
  }

  /**
   * The stored accounts, minus anything that belongs to an App other than the configured one (the
   * id changed while GameGrid was closed, or a change was interrupted): those tokens are dropped.
   */
  async function usableAccounts(): Promise<Map<string, StoredAccount>> {
    const accounts = await store.load()
    const current = deps.clientId.get()
    if (current) {
      for (const [id, a] of accounts) {
        if (!a.clientId && a.tokens) {
          // A migrated sign-in belongs to the App configured now; remember it, so a later change shows.
          a.clientId = current
          await store.save()
        } else if (a.clientId && a.clientId !== current && (a.tokens || a.state === 'signed-in')) {
          bump(id)
          await needsSignIn(id, a, false, 'client-id-dropped')
        }
      }
    }
    return accounts
  }

  async function signedIn(id: string): Promise<StoredAccount & { tokens: AccountTokens }> {
    const account = (await usableAccounts()).get(id)
    if (!account?.tokens || account.state !== 'signed-in') throw new GitHubError('unauthorized')
    return account as StoredAccount & { tokens: AccountTokens }
  }

  function apiUrl(path: unknown): URL {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.length > 2048) {
      throw new GitHubError('refused')
    }
    const url = new URL(API + path)
    if (url.origin !== API || url.username || url.password || !ROUTES.some((r) => r.test(url.pathname))) throw new GitHubError('refused')
    return url
  }

  function toResponse(res: Response, text: string, path: string): BrokerResponse {
    const headers: Record<string, string> = {}
    for (const name of RESPONSE_HEADERS) {
      const value = res.headers.get(name)
      if (value !== null) headers[name] = value
    }
    // A 403 on an Issue Field route says which permission it wants: kept, cleaned and capped, for those two routes only.
    if (res.status === 403 && ISSUE_FIELD_ROUTES.some((r) => r.test(path))) {
      const needed = cleanAcceptedPermissions(res.headers.get(ACCEPTED_PERMISSIONS_HEADER))
      if (needed) headers[ACCEPTED_PERMISSIONS_HEADER] = needed
    }
    const out: BrokerResponse = { status: res.status, headers, json: null }
    if (res.ok && res.status !== 204) {
      const parsed = parseJson(text)
      if (parsed === undefined) throw new GitHubError('corrupt')
      out.json = parsed
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const location = res.headers.get('location')
      if (location?.startsWith(`${API}/`)) out.movedTo = location.slice(API.length)
    }
    if (res.status === 403 || res.status === 429) {
      if (headers['x-ratelimit-remaining'] === '0' && res.status === 403) out.limited = 'primary'
      else if (res.status === 429 || headers['retry-after'] !== undefined || /secondary rate limit|abuse detection/i.test(text)) {
        out.limited = 'secondary'
      }
    }
    return out
  }

  async function request(r: BrokerRequest): Promise<BrokerResponse> {
    const id = known(r?.accountId)
    const { method, etag, ...rest } = r
    if (method !== 'GET' || 'body' in rest) throw new GitHubError('refused')
    const url = apiUrl(r.path)
    if (etag !== undefined && (typeof etag !== 'string' || !/^[\x20-\x7e]{1,256}$/.test(etag))) throw new GitHubError('refused')

    await store.flush()
    let account = await signedIn(id)
    const started = gen(id)
    const stillSame = () => {
      if (gen(id) !== started) throw new GitHubError('unauthorized')
    }

    const expires = account.tokens.expiresAt ? Date.parse(account.tokens.expiresAt) : undefined
    if (expires !== undefined && expires - now() <= REFRESH_EARLY_MS && account.tokens.refreshToken) {
      try {
        await refresh(id)
      } catch (e) {
        // An early refresh that merely failed must not block a token that still works.
        if (!(e instanceof GitHubError) || e.kind !== 'network' || expires <= now()) throw e
      }
      stillSame()
      account = await signedIn(id)
    }

    const send = async (accessToken: string) => {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': /\/issue-field/.test(url.pathname) || ISSUE_READ.test(url.pathname) ? ISSUE_FIELDS_API_VERSION : '2022-11-28',
        'User-Agent': 'GameGrid',
        Authorization: `Bearer ${accessToken}`,
      }
      if (etag) headers['If-None-Match'] = etag
      const result = await exchange(url.href, { method: 'GET', headers })
      stillSame() // never hand one sign-in's data to the next
      return result
    }

    let used = account.tokens.accessToken
    let result = await send(used)
    if (result.res.status === 401) {
      account = await signedIn(id)
      // If another request already replaced the token, retry with that one: don't rotate again.
      if (account.tokens.accessToken === used) {
        if (!account.tokens.refreshToken) {
          await needsSignIn(id, account)
          throw new GitHubError('unauthorized')
        }
        await refresh(id)
        stillSame()
        account = await signedIn(id)
      }
      used = account.tokens.accessToken
      result = await send(used)
      if (result.res.status === 401) {
        const latest = await signedIn(id)
        if (latest.tokens.accessToken === used) await needsSignIn(id, latest)
        throw new GitHubError('unauthorized')
      }
    }
    return toResponse(result.res, result.text, url.pathname)
  }

  /** Fills in who signed in. A failure leaves the sign-in as it is. */
  async function identify(id: string): Promise<void> {
    if (identified.has(id)) return
    identified.add(id)
    const started = gen(id)
    try {
      const res = await request({ accountId: id, method: 'GET', path: '/user' })
      const user = userSchema.safeParse(res.json)
      const account = (await store.load()).get(id)
      if (!user.success || !account || gen(id) !== started) {
        identified.delete(id)
        return
      }
      account.login = user.data.login
      account.userId = user.data.id
      isWho(id, user.data.id)
      await store.save()
    } catch {
      identified.delete(id)
    }
  }

  async function pollOnce(id: string, flow: Flow): Promise<SignInPoll> {
    let reply: Awaited<ReturnType<typeof oauth>>
    try {
      reply = await oauth('/login/oauth/access_token', {
        client_id: flow.clientId,
        device_code: flow.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      })
    } catch (e) {
      flow.nextPollAt = now() + flow.intervalSec * 1000
      return { status: 'error', error: e instanceof GitHubError ? e.kind : 'network' }
    }
    if (flows.get(id) !== flow) return { status: 'none' } // cancelled while waiting
    flow.nextPollAt = now() + flow.intervalSec * 1000
    const grant = grantSchema.safeParse(reply.body)
    if (grant.success) {
      flows.delete(id)
      // A sign-out or a newer sign-in during either wait below must win.
      const startedGen = gen(id)
      const startedStart = starts.get(id)
      const accounts = await store.recover()
      if (gen(id) !== startedGen || starts.get(id) !== startedStart) return { status: 'none' }
      bump(id)
      revoked(id, 'replaced') // at once: who signed in is not yet known
      const mine = gen(id)
      const previous = accounts.get(id)
      accounts.set(id, { kind: 'github-app', state: 'signed-in', clientId: flow.clientId, tokens: toTokens(grant.data) })
      const saved = await store.save()
      if (gen(id) !== mine) return { status: 'none' }
      // Cancelled (or started over) while it was being saved.
      const superseded = starts.get(id) !== startedStart
      if (!saved || superseded) {
        // Back to what was there. A failed write is retried with this; after a cancel it's written now.
        if (previous) accounts.set(id, previous)
        else accounts.delete(id)
        if (!superseded) return { status: 'error', error: 'store_unavailable' }
        bump(id)
        if (accounts.size === 0) store.erase()
        else await store.save()
        return { status: 'none' }
      }
      await identify(id)
      const signedInId = accounts.get(id)?.userId
      if (previous?.userId !== undefined && signedInId !== undefined && signedInId !== previous.userId) revoked(id, 'user-changed')
      return { status: 'authorized' }
    }
    const failure = oauthErrorSchema.safeParse(reply.body)
    if (!failure.success) return { status: 'error', error: reply.status >= 500 ? 'network' : 'corrupt' }
    switch (failure.data.error) {
      case 'slow_down':
        flow.intervalSec = failure.data.interval ?? flow.intervalSec + 5
        flow.nextPollAt = now() + flow.intervalSec * 1000
        return { status: 'pending', intervalSec: flow.intervalSec }
      case 'authorization_pending':
        return { status: 'pending', intervalSec: flow.intervalSec }
      case 'expired_token':
        flows.delete(id)
        return { status: 'expired' }
      case 'access_denied':
        flows.delete(id)
        return { status: 'denied' }
      default:
        // device_flow_disabled, incorrect_client_credentials and the like: the App is set up wrong.
        flows.delete(id)
        return { status: 'error', error: 'not_configured' }
    }
  }

  async function signOut(accountId: string): Promise<void> {
    const id = known(accountId)
    flows.delete(id)
    starts.set(id, (starts.get(id) ?? 0) + 1)
    bump(id)
    revoked(id, 'signed-out')
    let accounts: Map<string, StoredAccount>
    try {
      accounts = await store.recover()
    } catch {
      store.erase() // can't read it (no OS encryption): deleting needs none, and v1 has one account
      return
    }
    accounts.delete(id)
    // With no account left, remove the files outright so no token can survive a failed write.
    if (accounts.size === 0) store.erase()
    else if (!(await store.save())) throw new GitHubError('store_unavailable')
  }

  const api: MainGithubBroker = {
    async isConfigured() {
      return !!deps.clientId.get()
    },

    async accounts(): Promise<GitHubAccount[]> {
      await store.flush()
      const accounts = await usableAccounts()
      for (const [id, a] of accounts) if (a.state === 'signed-in' && !a.login) await identify(id)
      return [...accounts].map(([accountId, a]) => ({
        accountId,
        kind: a.kind,
        login: a.login ?? '',
        label: a.login ? `GitHub (${a.login})` : 'GitHub',
        state: a.state,
        userId: a.userId,
        expiresAt: a.tokens?.expiresAt,
      }))
    },

    async startSignIn(accountId): Promise<SignInStart> {
      const id = known(accountId)
      const clientId = deps.clientId.get()
      if (!clientId) throw new GitHubError('not_configured')
      if (changing) throw new GitHubError('refused')
      await store.recover() // fail now, not after the user has typed the code
      const mine = (starts.get(id) ?? 0) + 1
      starts.set(id, mine)
      flows.delete(id)
      const { status, body } = await oauth('/login/device/code', { client_id: clientId })
      if (status === 400 || status === 404) throw new GitHubError('not_configured')
      if (status !== 200) throw new GitHubError('network')
      const parsed = deviceCodeSchema.safeParse(body)
      if (!parsed.success) {
        throw new GitHubError(oauthErrorSchema.safeParse(body).success ? 'not_configured' : 'corrupt')
      }
      if (changing || starts.get(id) !== mine || deps.clientId.get() !== clientId) throw new GitHubError('refused')
      const intervalSec = parsed.data.interval ?? 5
      const expiresAt = now() + parsed.data.expires_in * 1000
      flows.set(id, { deviceCode: parsed.data.device_code, clientId, expiresAt, intervalSec, nextPollAt: now() + intervalSec * 1000 })
      return {
        userCode: parsed.data.user_code,
        verificationUri: parsed.data.verification_uri,
        expiresAt: new Date(expiresAt).toISOString(),
        intervalSec,
      }
    },

    async pollSignIn(accountId): Promise<SignInPoll> {
      const id = known(accountId)
      const flow = flows.get(id)
      if (!flow) return { status: 'none' }
      if (flow.polling) return flow.polling
      if (now() >= flow.expiresAt) {
        flows.delete(id)
        return { status: 'expired' }
      }
      // GitHub's interval is a minimum, enforced here whatever the caller does.
      if (now() < flow.nextPollAt) return { status: 'pending', intervalSec: flow.intervalSec }
      flow.polling = pollOnce(id, flow).finally(() => {
        flow.polling = undefined
      })
      return flow.polling
    },

    async cancelSignIn(accountId) {
      const id = known(accountId)
      flows.delete(id)
      starts.set(id, (starts.get(id) ?? 0) + 1) // a start or a save still under way is dropped too
    },

    signOut,
    request,
    flush: () => store.flush(),

    async changeClientId(value, confirm) {
      const next = typeof value === 'string' ? value.trim() : ''
      if (!isClientId(next)) return 'invalid'
      // One at a time, from the question on: the user is never asked about a change that can't happen.
      if (asking) return 'busy'
      asking = true
      try {
        if (!(await confirm(next))) return 'cancelled'
        await apply(next)
        return 'saved'
      } finally {
        asking = false
      }
    },
  }

  /** Changes the id the user confirmed. */
  async function apply(next: string): Promise<void> {
    const before = deps.clientId.get()
    const after = deps.clientId.preview(next)
    if (after === before) {
      deps.clientId.set(next) // nothing changes now (the environment variable wins)
      return
    }
    // Old sign-ins go first. The new id is saved only once none of them can survive on disk; if
    // that fails, this throws and the old id stays.
    changing = true
    revoked(DEFAULT_ACCOUNT_ID, 'client-id-changed')
    try {
      flows.clear()
      starts.set(DEFAULT_ACCOUNT_ID, (starts.get(DEFAULT_ACCOUNT_ID) ?? 0) + 1)
      let accounts: Map<string, StoredAccount> | undefined
      try {
        accounts = await store.load()
      } catch {
        accounts = undefined
      }
      if (!accounts) {
        // Locked or unreadable: it can't be checked, so it goes. Deleting needs no encryption.
        bump(DEFAULT_ACCOUNT_ID)
        store.erase()
      } else {
        // A migrated account has no id of its own to compare, so it goes too: it was signed in with
        // an App we can't name.
        for (const [id, a] of [...accounts]) {
          if (a.clientId !== after) await signOut(id)
        }
        // What's in memory isn't proof of what's on disk (an earlier erase may have failed), so
        // with nothing to keep, the files are deleted again here.
        if (accounts.size === 0) store.erase()
        else store.removeSetAside()
      }
      deps.clientId.set(next)
    } finally {
      changing = false
    }
  }

  function writerPort(): GithubWriterPort {
    const signedInNow = async (id: string) => {
      const account = (await usableAccounts()).get(id)
      return account?.tokens && account.state === 'signed-in' ? { account, tokens: account.tokens } : null
    }
    return {
      mockBase: deps.mockBase,
      async session(accountId) {
        const id = known(accountId)
        await store.flush()
        const found = await signedInNow(id)
        if (!found) return null
        const { account, tokens } = found
        const generation = gen(id)
        const clientId = account.clientId
        return {
          accessToken: tokens.accessToken,
          expiresAt: tokens.expiresAt,
          generation,
          clientId,
          sameSignIn: () => gen(id) === generation,
          isCurrent: () => {
            const configured = deps.clientId.get()
            if (changing || gen(id) !== generation || (configured && configured !== clientId)) return false
            return account.state === 'signed-in' && account.tokens?.accessToken === tokens.accessToken
          },
        }
      },
      async identity(accountId) {
        const id = known(accountId)
        const started = gen(id)
        const have = verified.get(id)
        if (have?.generation === started) return have
        try {
          const res = await request({ accountId: id, method: 'GET', path: '/user' })
          const user = userSchema.safeParse(res.status === 200 ? res.json : undefined)
          if (gen(id) !== started) return 'signed_out'
          if (!user.success) return 'unavailable'
          const account = (await store.load()).get(id)
          if (!account) return 'signed_out'
          if (account.userId !== user.data.id) {
            if (account.userId !== undefined) revoked(id, 'user-changed')
            account.userId = user.data.id
            account.login = user.data.login
            await store.save()
          }
          if (gen(id) !== started) return 'signed_out'
          const proven = { userId: user.data.id, generation: started }
          verified.set(id, proven)
          isWho(id, proven.userId)
          return proven
        } catch (e) {
          return e instanceof GitHubError && e.kind === 'unauthorized' ? 'signed_out' : 'unavailable'
        }
      },
      async refresh(accountId, used) {
        const id = known(accountId)
        const found = await signedInNow(id)
        if (!found) return 'signed_out'
        if (found.tokens.accessToken !== used) return 'ok'
        if (!found.tokens.refreshToken) {
          await needsSignIn(id, found.account)
          return 'rejected'
        }
        const started = gen(id)
        try {
          await refresh(id)
        } catch {
          if (gen(id) !== started) return 'signed_out'
          // Only an answer from GitHub that rejects the refresh marks the account.
          return found.account.state === 'needs-signin' ? 'rejected' : 'transient'
        }
        return gen(id) === started ? 'ok' : 'signed_out'
      },
      async reject(accountId, used) {
        const id = known(accountId)
        const found = await signedInNow(id)
        if (found && found.tokens.accessToken === used) await needsSignIn(id, found.account)
      },
      onRevocation: (listener) => void listeners.push(listener),
      onIdentified: (listener) => void identityListeners.push(listener),
    }
  }

  writerPorts.set(api, writerPort())
  return api
}
