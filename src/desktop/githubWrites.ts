/**
 * GitHub issue writes, in the Electron main process only (docs/integrations/github-two-way-sync.md,
 * revision 7, §4 and §5). Online only, one at a time, each confirmed in main's own window: nothing
 * is queued, nothing approved is stored, and nothing is ever resent by itself.
 *
 * One write:
 *  1. checks that need no network, then the content check on the exact text;
 *  2. main's own reads; if GitHub no longer holds what the person edited from, `conflict`;
 *  3. main's window, which lives at most WINDOW_MS on the monotonic clock;
 *  4. after Send, every read and check again. From the last of them to the fetch nothing is awaited,
 *     and nothing is sent once the caller has given up or the start deadline has passed.
 * After a 401 (GitHub carried nothing out) a step runs once more.
 *
 * The windows and the content checks are injected. Without a content check, every write with text
 * or a label is refused. Nothing here logs, and no GitHub error text is returned.
 */
import { z } from 'zod'

import { GitHubError } from '../github/types'
import { envelope, envelopeHash, fieldOf, matchesExpected, normalState, parseWriteRequest } from '../github/writeOps'
import type { Applied, FieldValue, GitHubWriterLike, NotSentReason, WriteOp, WriteOutcome, WriteRequest, WriteState } from '../github/writeOps'
import { FETCH_TIMEOUT_MS, MAX_RESPONSE_BYTES, type GithubWriterPort, type WriterSession } from './githubBroker'
import type { WriteAudit } from './githubWriteAudit'
import { API, exchange, fillRoute, parseJson } from './githubWriteExchange'
import { START_GRACE_MS, WINDOW_MS } from './githubWriteLimits'
import type { Grant, StoredState, WriteStore } from './githubWriteStore'

export { WINDOW_MS, WRITE_CALL_TIMEOUT_MS } from './githubWriteLimits'

export const MAX_CANCELS_IN_A_ROW = 3
const CANCEL_BLOCK_MS = 60_000
/** No wait GitHub asks for is believed past this. */
const MAX_BLOCK_MS = 60 * 60_000
const REFRESH_EARLY_MS = 5 * 60_000
const MAX_LIST_PAGES = 10
const MAX_SEEN = 5000
const MAX_GRANT_REPOS = 100

/** The check on the exact content of a write. Anything but { ok: true } refuses. */
export type ContentCheck = (request: WriteRequest) => Promise<{ ok: true; warnings: string[] } | { ok: false }>

/** Until the real checks exist, nothing with text or a label name can be sent. */
export const refuseAllContent: ContentCheck = async ({ args }) => {
  const a = args as { title?: unknown; body?: unknown; label?: unknown; labels?: unknown[] }
  return a.title === undefined && a.body === undefined && a.label === undefined && !a.labels?.length ? { ok: true, warnings: [] } : { ok: false }
}

export interface RepoShown {
  id: number
  fullName: string
  visibility: 'public' | 'private' | 'internal'
  ownerType: string
}

/** What main's write window shows: main's own reads, and exactly the arguments that will be sent. */
export interface WriteView {
  accountId: string
  /** "Sends as @login". */
  login: string
  repo: RepoShown
  op: WriteOp
  args: Record<string, unknown>
  /** null for a create. */
  issue: { number: number; title: string; state: 'open' | 'closed' } | null
  /** The field being replaced, as GitHub holds it now; null for a create. */
  current: FieldValue | null
  /** An existing issue GameGrid has not written to or created before. */
  newToGameGrid: boolean
  warnings: string[]
  envelope: string
}

export interface GrantView {
  accountId: string
  login: string
  repos: RepoShown[]
}

/** Main's own windows. A window must close, and may resolve anything, once `signal` aborts. */
export interface WriteWindows {
  /** Resolves 'send' only from the person's click on Send. */
  confirmWrite(view: WriteView, signal: AbortSignal): Promise<'send' | 'cancel'>
  confirmGrant(view: GrantView, signal: AbortSignal): Promise<boolean>
}

export interface GithubWriterDeps {
  fetch: typeof fetch
  port: GithubWriterPort
  store: WriteStore
  audit: WriteAudit
  windows: WriteWindows
  /** Whether the person gave the app real input within the last 2 seconds. */
  inputRecently(): boolean
  /** An e2e run: without the mock GitHub, nothing is ever written. */
  e2e: boolean
  contentCheck?: ContentCheck
  now?: () => number
  /** A clock the wall clock can't move. */
  monotonic?: () => number
  windowMs?: number
  timeoutMs?: number
  maxBytes?: number
}

export interface GithubWriter extends GitHubWriterLike {
  /** `signal`: the caller gave up. Nothing is sent after it aborts. */
  write(req: WriteRequest, signal?: AbortSignal): Promise<WriteOutcome>
  requestGrant(accountId: string, repoIds: number[], signal?: AbortSignal): Promise<{ granted: boolean }>
  /** Main only. "Stop all writing": revokes every grant and refuses until resume(). */
  stopAll(): void
  resume(): void
  /** The server process exited: whatever has not started sending is dropped. */
  abandonPending(): void
  /** For quit: refuses new calls and waits for a send in flight. false: it gave up waiting. */
  drain(): Promise<boolean>
}

// ------------------------------------------------------------------ the operations

type Args = Record<string, unknown>
interface Route {
  method: 'POST' | 'PATCH' | 'DELETE'
  path: string
  /** Fields are picked by name: only what the operation is for is ever sent. */
  body?(a: Args): Record<string, unknown>
}

const ISSUE = '/repos/{owner}/{repo}/issues/{number}'

const ROUTES: Record<WriteOp, Route> = {
  'issue.create': { method: 'POST', path: '/repos/{owner}/{repo}/issues', body: (a) => ({ title: a.title, body: a.body, labels: a.labels, assignees: a.assignees }) },
  'issue.setTitle': { method: 'PATCH', path: ISSUE, body: (a) => ({ title: a.title }) },
  'issue.setBody': { method: 'PATCH', path: ISSUE, body: (a) => ({ body: a.body }) },
  'issue.setState': { method: 'PATCH', path: ISSUE, body: (a) => ({ state: a.state, ...(a.stateReason === null ? {} : { state_reason: a.stateReason }) }) },
  'issue.labels.add': { method: 'POST', path: `${ISSUE}/labels`, body: (a) => ({ labels: [a.label] }) },
  'issue.labels.remove': { method: 'DELETE', path: `${ISSUE}/labels/{label}` },
  'issue.assignees.add': { method: 'POST', path: `${ISSUE}/assignees`, body: (a) => ({ assignees: [a.login] }) },
  'issue.assignees.remove': { method: 'DELETE', path: `${ISSUE}/assignees`, body: (a) => ({ assignees: [a.login] }) },
}

const argsOf = (req: WriteRequest) => req.args as unknown as Args & { repoId: number; number?: number }
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

// ------------------------------------------------------------------ what main reads

const repoSchema = z.object({
  id: z.number().int(),
  full_name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  visibility: z.enum(['public', 'private', 'internal']),
  owner: z.object({ type: z.string() }).optional(),
})
const issueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.enum(['open', 'closed']),
  state_reason: z.string().nullable().optional(),
  locked: z.boolean().optional(),
  labels: z.array(z.object({ name: z.string() })),
  assignees: z.array(z.object({ login: z.string() })),
  pull_request: z.unknown().optional(),
})
type Repo = z.infer<typeof repoSchema>
type Issue = z.infer<typeof issueSchema>

const userSchema = z.object({ id: z.number().int(), login: z.string().min(1).max(100) })
const installationsSchema = z.object({
  installations: z.array(z.object({ account: z.object({ login: z.string() }), permissions: z.object({ issues: z.string().optional() }) })),
})

const appliedFrom = (i: Issue): Applied => ({
  number: i.number,
  title: i.title,
  body: i.body ?? '',
  state: i.state,
  stateReason: i.state_reason ?? null,
  labels: i.labels.map((l) => l.name),
  assignees: i.assignees.map((a) => a.login),
})

/** The op's field as GitHub holds it, raw; null for a create. */
function fieldFrom(op: WriteOp, issue: Issue | null): FieldValue | null {
  const field = fieldOf(op)
  if (!field || !issue) return null
  switch (field) {
    case 'title':
      return { title: issue.title }
    case 'body':
      return { body: issue.body ?? '' }
    case 'state':
      return normalState(issue.state, issue.state_reason)
    case 'labels':
      return { labels: issue.labels.map((l) => l.name) }
    case 'assignees':
      return { assignees: issue.assignees.map((a) => a.login) }
  }
}

const repoValues = (fullName: string) => {
  const [owner = '', repo = ''] = fullName.split('/')
  return { owner, repo }
}

const shownRepo = (repo: Repo): RepoShown => ({ id: repo.id, fullName: repo.full_name, visibility: repo.visibility, ownerType: repo.owner?.type ?? '' })

/** A step ends here, with this answer, and nothing sent. */
class Stop {
  constructor(readonly outcome: WriteOutcome) {}
}
/** GitHub answered 401: it carried nothing out. */
class Unauthorized {
  constructor(readonly token: string) {}
}
const notSent = (reason: NotSentReason, retryAt?: string): WriteOutcome => ({ kind: 'not_sent', reason, ...(retryAt ? { retryAt } : {}) })
const stop = (reason: NotSentReason) => new Stop(notSent(reason))

/** The one write or grant under way. */
interface Active {
  accountId: string
  repoIds: number[]
  /** Aborted with the NotSentReason to answer. It no longer matters once `sending` is true. */
  abort: AbortController
  /** On the monotonic clock: the window closes at windowBy, and no fetch starts from startBy. */
  windowBy: number
  startBy: number
  sending: boolean
  done: Promise<void>
}

export function createGithubWriter(deps: GithubWriterDeps): GithubWriter {
  const { port, store, audit, windows } = deps
  const now = deps.now ?? Date.now
  const monotonic = deps.monotonic ?? (() => performance.now())
  const windowMs = deps.windowMs ?? WINDOW_MS
  const timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS
  const contentCheck = deps.contentCheck ?? refuseAllContent
  const apiBase = port.mockBase ?? API
  const disabled = deps.e2e && !port.mockBase
  const exchangeDeps = { fetch: deps.fetch, timeoutMs, maxBytes: deps.maxBytes ?? MAX_RESPONSE_BYTES, mockBase: port.mockBase }

  let active: Active | undefined
  let draining = false
  /** A stop or revocation that could not be saved: everything stops until resume() saves. */
  let stopRequested = store.hasStopMarker()
  let cancels = 0
  let cancelBlockedUntil = 0
  /** When GitHub asked us to wait until, by account, on the wall clock. */
  const blockedUntil = new Map<string, number>()
  /** Counts revocations, so a grant window can't save over one. */
  let revocations = 0

  // ---------------------------------------------------------------- the store

  /** null: stopped, or the store can't be read. Never treated as empty. */
  function readable(): StoredState | null {
    try {
      const s = store.read()
      return stopRequested || s.stopped ? null : s
    } catch {
      return null
    }
  }

  /** A change that takes permission away. If it can't be saved, everything stops, now and after a restart. */
  function takeAway(change: (s: StoredState) => void): void {
    try {
      store.update(change)
    } catch (e) {
      stopRequested = true
      try {
        store.markStop()
      } catch {
        // nothing can be written: the stop holds for this run
      }
      throw e
    }
  }

  const abortActive = (reason: NotSentReason, accountId?: string, repoId?: number) => {
    if (!active) return
    if (accountId !== undefined && active.accountId !== accountId) return
    if (repoId !== undefined && !active.repoIds.includes(repoId)) return
    active.abort.abort(reason)
  }

  function revokeNow(accountId: string, repoId: number | undefined, reason: NotSentReason): void {
    revocations++
    abortActive(reason, accountId, repoId)
    if (repoId === undefined) blockedUntil.delete(accountId)
    takeAway((s) => {
      s.grants = s.grants.filter((g) => g.accountId !== accountId || (repoId !== undefined && g.repoId !== repoId))
    })
  }

  // A sign-out, a replaced or rejected sign-in, another user or another App: nothing granted stays.
  port.onRevocation((accountId) => {
    try {
      revokeNow(accountId, undefined, 'signed-out')
    } catch {
      // takeAway has stopped everything
    }
  })

  // ---------------------------------------------------------------- reading GitHub

  const headers = (token: string): Record<string, string> => ({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'GameGrid',
    Authorization: `Bearer ${token}`,
  })

  /** When GitHub says to wait: at least a minute, at most an hour, on the local clock. */
  function limitedUntil(status: number, h: Headers, text: string | undefined): number | undefined {
    if (status !== 403 && status !== 429) return undefined
    const retryAfter = h.get('retry-after')
    const spent = h.get('x-ratelimit-remaining') === '0'
    if (status !== 429 && retryAfter === null && !spent && !/secondary rate limit|abuse detection/i.test(text ?? '')) return undefined
    const waits = [now() + 60_000]
    if (retryAfter && Number.isFinite(Number(retryAfter))) waits.push(now() + Number(retryAfter) * 1000)
    const reset = Number(h.get('x-ratelimit-reset'))
    if (spent && reset > 0) {
      const github = Date.parse(h.get('date') ?? '')
      waits.push(reset * 1000 + (Number.isNaN(github) ? 0 : now() - github))
    }
    return Math.min(Math.max(...waits), now() + MAX_BLOCK_MS)
  }

  function rateLimited(accountId: string, until: number): WriteOutcome {
    blockedUntil.set(accountId, until)
    return notSent('rate-limited', new Date(until).toISOString())
  }

  /** The wait still owed. A wall clock set back never makes it longer than an hour. */
  function owedWait(accountId: string): WriteOutcome | undefined {
    const until = Math.min(blockedUntil.get(accountId) ?? 0, now() + MAX_BLOCK_MS)
    return until > now() ? rateLimited(accountId, until) : undefined
  }

  /** One of main's own GETs. A failure to read means nothing was sent. */
  async function get(accountId: string, token: string, template: string, values: Record<string, string | number> = {}, query = '') {
    const url = fillRoute(template, values)
    const out = await exchange(exchangeDeps, url.href + query, { method: 'GET', headers: headers(token) })
    if (out.phase !== 'response') throw stop('offline')
    if (out.status === 401) throw new Unauthorized(token)
    const until = limitedUntil(out.status, out.headers, out.text)
    if (until !== undefined) throw new Stop(rateLimited(accountId, until))
    return { status: out.status, json: out.status === 200 ? parseJson(out.text) : undefined }
  }

  function readFailure(status: number, missing: NotSentReason = 'no-permission'): Stop {
    if (status >= 300 && status < 400) return stop('moved')
    if (status === 404 || status === 410) return stop(missing)
    if (status === 403) return stop('no-permission')
    return stop('offline')
  }

  async function readRepo(accountId: string, token: string, repoId: number): Promise<Repo> {
    const res = await get(accountId, token, '/repositories/{id}', { id: repoId })
    const repo = repoSchema.safeParse(res.json)
    if (!repo.success) throw readFailure(res.status)
    if (repo.data.id !== repoId) throw stop('no-grant')
    return repo.data
  }

  /** Whether owner/name still resolves to the pinned id. */
  async function nameIsRepo(accountId: string, token: string, repoId: number, fullName: string): Promise<boolean> {
    const res = await get(accountId, token, '/repos/{owner}/{repo}', repoValues(fullName))
    const named = z.object({ id: z.number() }).safeParse(res.json)
    if (!named.success) throw readFailure(res.status)
    return named.data.id === repoId
  }

  async function readIssue(accountId: string, token: string, fullName: string, number: number): Promise<Issue> {
    const res = await get(accountId, token, ISSUE, { ...repoValues(fullName), number })
    const issue = issueSchema.safeParse(res.json)
    if (!issue.success || issue.data.number !== number) throw readFailure(res.status, 'not-found')
    if (issue.data.pull_request !== undefined) throw stop('invalid') // never a pull request
    return issue.data
  }

  /** Whether every wanted name is, exactly, in one of the repo's lists. */
  async function listHas(accountId: string, token: string, fullName: string, list: 'labels' | 'assignees', wantedNames: string[]): Promise<boolean> {
    const missing = new Set(wantedNames)
    for (let page = 1; page <= MAX_LIST_PAGES && missing.size > 0; page++) {
      const res = await get(accountId, token, `/repos/{owner}/{repo}/${list}`, repoValues(fullName), `?per_page=100&page=${page}`)
      const items = z.array(z.object({ name: z.string().optional(), login: z.string().optional() })).safeParse(res.json)
      if (!items.success) throw readFailure(res.status)
      for (const item of items.data) missing.delete((list === 'labels' ? item.name : item.login)!)
      if (items.data.length < 100) break
    }
    return missing.size === 0
  }

  // ---------------------------------------------------------------- who is writing

  /** A token that works for the current sign-in, and the user id GitHub gave that sign-in. */
  async function authenticate(accountId: string): Promise<{ session: WriterSession; userId: number }> {
    let session = await port.session(accountId)
    if (!session) throw stop('signed-out')
    const expires = session.expiresAt ? Date.parse(session.expiresAt) : undefined
    if (expires !== undefined && expires - now() <= REFRESH_EARLY_MS) {
      const refreshed = await port.refresh(accountId, session.accessToken)
      if (refreshed === 'rejected' || refreshed === 'signed_out') throw stop('signed-out')
      if (refreshed === 'transient' && expires <= now()) throw stop('offline')
    }
    const who = await port.identity(accountId)
    if (who === 'signed_out') throw stop('signed-out')
    if (who === 'unavailable') throw stop('offline')
    session = await port.session(accountId)
    if (!session || session.generation !== who.generation) throw stop('signed-out')
    return { session, userId: who.userId }
  }
  type Auth = Awaited<ReturnType<typeof authenticate>>

  const abortedReason = (job: Active) => job.abort.signal.reason as NotSentReason

  /** Runs `step`, and once more after a 401 with a refreshed token. */
  async function signedIn<T>(job: Active, step: (auth: Auth) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await step(await authenticate(job.accountId))
      } catch (e) {
        if (!(e instanceof Unauthorized)) throw e
        if (job.abort.signal.aborted) throw stop(abortedReason(job))
        if (attempt > 1) {
          await port.reject(job.accountId, e.token).catch(() => undefined)
          throw stop('signed-out')
        }
        const refreshed = await port.refresh(job.accountId, e.token)
        if (refreshed === 'rejected' || refreshed === 'signed_out') throw stop('signed-out')
        if (refreshed === 'transient') throw stop('offline')
      }
    }
  }

  /** Whether the call is still wanted. No network: it also runs last, right before the fetch. */
  function wanted(job: Active): StoredState {
    if (job.abort.signal.aborted) throw stop(abortedReason(job))
    if (draining) throw stop('cancelled')
    if (monotonic() >= job.startBy) throw stop('expired')
    const state = readable()
    if (!state) throw stop('stopped')
    return state
  }

  function grantFor(state: StoredState, accountId: string, repoId: number, auth: Auth): Grant {
    const grant = state.grants.find((g) => g.accountId === accountId && g.repoId === repoId && g.apiBase === apiBase)
    if (!grant) throw stop('no-grant')
    if (grant.accountUserId !== auth.userId || grant.clientId !== auth.session.clientId) {
      revokeNow(accountId, undefined, 'no-grant')
      throw stop('no-grant')
    }
    return grant
  }

  /** Every read and check for a write. */
  async function look(job: Active, req: WriteRequest, auth: Auth) {
    const { accountId, op } = req
    const a = argsOf(req)
    const token = auth.session.accessToken
    const grant = grantFor(wanted(job), accountId, a.repoId, auth)
    const repo = await readRepo(accountId, token, a.repoId)
    if (repo.visibility !== grant.visibility) {
      revokeNow(accountId, a.repoId, 'no-grant')
      throw stop('no-grant')
    }
    if (repo.full_name !== grant.fullName) throw stop('moved')
    if (!(await nameIsRepo(accountId, token, a.repoId, repo.full_name))) {
      revokeNow(accountId, a.repoId, 'no-grant')
      throw stop('no-grant')
    }
    const issue = a.number === undefined ? null : await readIssue(accountId, token, repo.full_name, a.number)
    const current = fieldFrom(op, issue)
    if (current && !matchesExpected(req, current)) throw new Stop({ kind: 'conflict', current })
    const people = op === 'issue.create' ? (a.assignees as string[]) : op === 'issue.assignees.add' ? [a.login as string] : []
    if (people.length && !(await listHas(accountId, token, repo.full_name, 'assignees', people))) throw stop('invalid')
    // The last read, so a label deleted meanwhile is never created by an add.
    const labels = op === 'issue.create' ? (a.labels as string[]) : op === 'issue.labels.add' ? [a.label as string] : []
    if (labels.length && !(await listHas(accountId, token, repo.full_name, 'labels', labels))) throw stop('label-gone')
    if (!auth.session.sameSignIn()) throw stop('signed-out')
    return { repo, issue, current }
  }

  // ---------------------------------------------------------------- the window

  /** Waits for a window, closing it after its lifetime. Throws if the call stops being wanted. */
  async function windowAnswer<T>(job: Active, open: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { signal } = job.abort
    if (signal.aborted) throw stop(abortedReason(job))
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort = () => {}
    const ended = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(stop(abortedReason(job)))
      signal.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => job.abort.abort('expired' satisfies NotSentReason), Math.max(0, job.windowBy - monotonic()))
    })
    try {
      const shown = open(signal).catch(() => {
        throw stop('cancelled') // the window failed
      })
      const answer = await Promise.race([shown, ended])
      if (signal.aborted) throw stop(abortedReason(job))
      // The monotonic clock decides, even if the timer is late (the computer slept).
      if (monotonic() >= job.windowBy) {
        job.abort.abort('expired' satisfies NotSentReason)
        throw stop('expired')
      }
      return answer
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  // ---------------------------------------------------------------- sending

  function log(req: WriteRequest, userId: number, phase: 'intent' | 'result', status: string, applied?: Applied): void {
    const a = argsOf(req)
    audit.append({
      phase,
      time: new Date(now()).toISOString(),
      op: req.op,
      repoId: a.repoId,
      number: a.number ?? applied?.number ?? null,
      accountUserId: userId,
      argsHash: envelopeHash(req, { apiBase, accountUserId: userId }),
      status,
      applied,
    })
  }

  function logResult(req: WriteRequest, userId: number, status: string, applied?: Applied): void {
    try {
      log(req, userId, 'result', status, applied)
    } catch {
      // the write has happened or not either way
    }
  }

  function remember(accountId: string, repoId: number, number: number): void {
    store.update((s) => {
      if (s.seen.some((x) => x.accountId === accountId && x.repoId === repoId && x.number === number)) return
      s.seen = [...s.seen, { accountId, repoId, number }].slice(-MAX_SEEN)
    })
  }

  /** Main's read of the field after an answer was lost, if it can make one. */
  async function afterLost(req: WriteRequest, auth: Auth, fullName: string): Promise<WriteOutcome> {
    const { number } = argsOf(req)
    try {
      if (number !== undefined && auth.session.sameSignIn()) {
        const current = fieldFrom(req.op, await readIssue(req.accountId, auth.session.accessToken, fullName, number))
        if (current) return { kind: 'unknown', current }
      }
    } catch {
      // the page reads for itself
    }
    return { kind: 'unknown' }
  }

  /** What GitHub holds after a 2xx. Never turns a sent write into anything else. */
  async function readBack(req: WriteRequest, auth: Auth, fullName: string, text: string | undefined): Promise<Applied> {
    const parsed = issueSchema.safeParse(parseJson(text))
    const number = argsOf(req).number ?? (parsed.success ? parsed.data.number : undefined)
    if (number === undefined) return { unverified: true }
    try {
      if (auth.session.sameSignIn()) return appliedFrom(await readIssue(req.accountId, auth.session.accessToken, fullName, number))
    } catch {
      // fall back to the write's own answer
    }
    return parsed.success && parsed.data.number === number ? { ...appliedFrom(parsed.data), unverified: true } : { number, unverified: true }
  }

  /** A refusal is classified by reading, never assumed. */
  async function classify(req: WriteRequest, auth: Auth, fullName: string): Promise<WriteOutcome> {
    const { number } = argsOf(req)
    try {
      if (number !== undefined && auth.session.sameSignIn()) {
        const issue = await readIssue(req.accountId, auth.session.accessToken, fullName, number)
        if (issue.locked) return notSent('locked')
      }
    } catch (e) {
      if (e instanceof Stop && e.outcome.kind === 'not_sent' && e.outcome.reason === 'not-found') return e.outcome
    }
    return notSent('no-permission')
  }

  /** The status decides once headers are in. */
  async function answered(req: WriteRequest, auth: Auth, fullName: string, before: FieldValue | null, res: { status: number; headers: Headers; text: string | undefined }): Promise<WriteOutcome> {
    const { status } = res
    if (status >= 200 && status < 300) return { kind: 'sent', applied: await readBack(req, auth, fullName, res.text), before }
    if (status >= 300 && status < 400) return notSent('moved')
    const until = limitedUntil(status, res.headers, res.text)
    if (until !== undefined) return rateLimited(req.accountId, until)
    if (status < 400 || status >= 500 || status === 408) return afterLost(req, auth, fullName)
    if (status === 404 && (req.op === 'issue.labels.remove' || req.op === 'issue.assignees.remove') && auth.session.sameSignIn()) {
      try {
        // Already gone is success.
        const issue = await readIssue(req.accountId, auth.session.accessToken, fullName, argsOf(req).number!)
        const field = fieldFrom(req.op, issue) as { labels?: string[]; assignees?: string[] }
        const element = String(argsOf(req).label ?? argsOf(req).login)
        if (!(field.labels ?? field.assignees ?? []).some((x) => same(x, element))) return { kind: 'sent', applied: appliedFrom(issue), before }
      } catch {
        // classified below
      }
    }
    if (status === 403 || status === 404 || status === 410) return classify(req, auth, fullName)
    return notSent('invalid')
  }

  /** After Send: everything again, then the one fetch. Throws Stop or Unauthorized if nothing was sent. */
  async function send(job: Active, req: WriteRequest, shown: string, auth: Auth): Promise<WriteOutcome> {
    // What the window showed is what is sent, as the same user.
    if (envelope(req, { apiBase, accountUserId: auth.userId }) !== shown) throw stop('signed-out')
    const { repo, issue, current } = await look(job, req, auth)

    // From here to the fetch nothing is awaited.
    const a = argsOf(req)
    grantFor(wanted(job), req.accountId, a.repoId, auth)
    if (!auth.session.sameSignIn() || !auth.session.isCurrent()) throw stop('signed-out')
    const waiting = owedWait(req.accountId)
    if (waiting) throw new Stop(waiting)
    const route = ROUTES[req.op]
    const url = fillRoute(route.path, { ...repoValues(repo.full_name), number: a.number ?? '', label: String(a.label ?? '') })
    const body = route.body ? JSON.stringify(route.body(a)) : undefined
    try {
      log(req, auth.userId, 'intent', 'intent')
      if (issue) remember(req.accountId, a.repoId, issue.number)
    } catch {
      throw stop('stopped')
    }
    job.sending = true
    const sending = exchange(exchangeDeps, url.href, {
      method: route.method,
      headers: { ...headers(auth.session.accessToken), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body,
    })

    let outcome: WriteOutcome
    try {
      const res = await sending
      if (res.phase === 'response' && res.status === 401) {
        job.sending = false
        logResult(req, auth.userId, 'not_sent:unauthorized')
        throw new Unauthorized(auth.session.accessToken)
      }
      outcome = res.phase === 'not_sent' ? notSent('offline') : res.phase === 'unknown' ? await afterLost(req, auth, repo.full_name) : await answered(req, auth, repo.full_name, current, res)
    } catch (e) {
      if (e instanceof Unauthorized && !job.sending) throw e
      outcome = { kind: 'unknown' } // once a fetch has started, never "not sent" by accident
    }
    const applied = outcome.kind === 'sent' ? outcome.applied : undefined
    if (req.op === 'issue.create' && applied?.number !== undefined) {
      try {
        remember(req.accountId, a.repoId, applied.number)
      } catch {
        // only the "new to GameGrid" mark is lost
      }
    }
    logResult(req, auth.userId, outcome.kind === 'not_sent' ? `not_sent:${outcome.reason}` : outcome.kind, applied)
    return outcome
  }

  // ---------------------------------------------------------------- one at a time

  /** Takes the one slot, synchronously, and gives it back when `run` ends. */
  async function alone<T>(accountId: string, repoIds: number[], caller: AbortSignal | undefined, run: (job: Active) => Promise<T>): Promise<T> {
    let finish!: () => void
    const done = new Promise<void>((r) => (finish = r))
    const started = monotonic()
    const job: Active = { accountId, repoIds, abort: new AbortController(), windowBy: started + windowMs, startBy: started + windowMs + START_GRACE_MS, sending: false, done }
    active = job
    const gaveUp = () => job.abort.abort('cancelled' satisfies NotSentReason)
    if (caller?.aborted) gaveUp()
    caller?.addEventListener('abort', gaveUp, { once: true })
    try {
      return await run(job)
    } finally {
      caller?.removeEventListener('abort', gaveUp)
      active = undefined
      finish()
    }
  }

  async function confirmAndSend(job: Active, req: WriteRequest): Promise<WriteOutcome> {
    const { accountId, op } = req
    const a = argsOf(req)
    const checked = await contentCheck(structuredClone(req)).catch(() => ({ ok: false as const }))
    if (checked.ok !== true) return notSent('invalid')

    const view = await signedIn(job, async (auth): Promise<WriteView> => {
      const { repo, issue, current } = await look(job, req, auth)
      const res = await get(accountId, auth.session.accessToken, '/user')
      const user = userSchema.safeParse(res.json)
      if (!user.success) throw readFailure(res.status)
      if (user.data.id !== auth.userId) throw stop('signed-out')
      const { seen } = wanted(job)
      return {
        accountId,
        login: user.data.login,
        repo: shownRepo(repo),
        op,
        args: structuredClone(a),
        issue: issue && { number: issue.number, title: issue.title, state: issue.state },
        current,
        newToGameGrid: issue !== null && !seen.some((x) => x.accountId === accountId && x.repoId === a.repoId && x.number === issue.number),
        warnings: checked.warnings,
        envelope: envelope(req, { apiBase, accountUserId: auth.userId }),
      }
    })

    wanted(job)
    const clicked = await windowAnswer(job, (signal) => windows.confirmWrite(structuredClone(view), signal))
    if (clicked !== 'send') {
      if (++cancels >= MAX_CANCELS_IN_A_ROW) {
        cancels = 0
        cancelBlockedUntil = monotonic() + CANCEL_BLOCK_MS
      }
      return notSent('cancelled')
    }
    cancels = 0
    return signedIn(job, (auth) => send(job, req, view.envelope, auth))
  }

  /** Main's own reads of everything the grant window shows. Throws if any repo can't be written. */
  async function readGrant(accountId: string, repoIds: number[], auth: Auth) {
    const token = auth.session.accessToken
    const res = await get(accountId, token, '/user')
    const user = userSchema.safeParse(res.json)
    if (!user.success || user.data.id !== auth.userId) throw readFailure(res.status)
    const installs = installationsSchema.parse((await get(accountId, token, '/user/installations', {}, '?per_page=100')).json)
    const repos: RepoShown[] = []
    for (const id of repoIds) {
      const repo = await readRepo(accountId, token, id)
      if (!(await nameIsRepo(accountId, token, id, repo.full_name))) throw stop('no-grant')
      const mine = installs.installations.find((i) => same(i.account.login, repoValues(repo.full_name).owner))
      if (mine?.permissions.issues !== 'write') throw stop('no-permission')
      repos.push(shownRepo(repo))
    }
    const view: GrantView = { accountId, login: user.data.login, repos }
    return { view, userId: auth.userId, session: auth.session }
  }

  return {
    async write(raw, caller) {
      let req: WriteRequest
      try {
        req = parseWriteRequest(raw)
      } catch {
        return notSent('invalid')
      }
      if (disabled || !readable()) return notSent('stopped')
      if (draining) return notSent('cancelled')
      // Checked when the request arrives, before any read.
      if (active || monotonic() < cancelBlockedUntil || !deps.inputRecently()) return notSent('busy')
      const waiting = owedWait(req.accountId)
      if (waiting) return waiting
      return alone(req.accountId, [argsOf(req).repoId], caller, async (job) => {
        try {
          return await confirmAndSend(job, req)
        } catch (e) {
          // Nothing below throws a Stop once a fetch of the write has started.
          if (e instanceof Stop) return e.outcome
          if (job.sending) return { kind: 'unknown' }
          return notSent(e instanceof GitHubError && e.kind === 'store_unavailable' ? 'stopped' : 'offline')
        }
      })
    },

    async requestGrant(accountId, repoIds, caller) {
      const refused = { granted: false }
      const ids = z.array(z.number().int().positive()).min(1).max(MAX_GRANT_REPOS).safeParse(repoIds)
      if (!ids.success || typeof accountId !== 'string' || !accountId) return refused
      if (disabled || draining || !readable() || active || !deps.inputRecently()) return refused
      const unique = [...new Set(ids.data)]
      return alone(accountId, unique, caller, async (job) => {
        try {
          const before = revocations
          const read = (auth: Auth) => readGrant(accountId, unique, auth)
          const shown = await signedIn(job, read)
          wanted(job)
          if (!(await windowAnswer(job, (signal) => windows.confirmGrant(structuredClone(shown.view), signal)))) return refused
          const again = await signedIn(job, read)
          // Saved only if nothing the person saw has changed, and nothing was revoked meanwhile.
          wanted(job)
          if (JSON.stringify(again.view) !== JSON.stringify(shown.view) || again.userId !== shown.userId) return refused
          if (revocations !== before || !again.session.sameSignIn()) return refused
          store.update((s) => {
            s.grants = [
              ...s.grants.filter((g) => g.accountId !== accountId || !unique.includes(g.repoId)),
              ...shown.view.repos.map((r) => ({ accountId, apiBase, accountUserId: shown.userId, clientId: again.session.clientId, repoId: r.id, fullName: r.fullName, ownerType: r.ownerType, visibility: r.visibility })),
            ]
          })
          return { granted: true }
        } catch {
          return refused
        }
      })
    },

    async revoke(accountId, repoId) {
      revokeNow(accountId, repoId, 'no-grant')
    },

    async state(accountId): Promise<WriteState> {
      const s = disabled ? null : readable()
      if (!s) return { stopped: true, repoIds: [] }
      return { stopped: false, repoIds: s.grants.filter((g) => g.accountId === accountId && g.apiBase === apiBase).map((g) => g.repoId) }
    },

    stopAll() {
      revocations++
      stopRequested = true
      abortActive('stopped')
      takeAway((s) => {
        s.stopped = true
        s.grants = []
      })
    },

    resume() {
      const marked = store.hasStopMarker()
      store.update((s) => {
        s.stopped = false
        // A marker means something taken away was never saved, so nothing granted is trusted.
        if (marked) s.grants = []
      })
      store.clearStopMarker()
      stopRequested = false
    },

    abandonPending() {
      abortActive('cancelled')
    },

    async drain() {
      draining = true
      abortActive('cancelled')
      if (!active) return true
      let timer: ReturnType<typeof setTimeout> | undefined
      const gaveUp = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), 2 * timeoutMs + 5000)))
      const finished = await Promise.race([active.done.then(() => true), gaveUp])
      clearTimeout(timer)
      return finished
    },
  }
}
