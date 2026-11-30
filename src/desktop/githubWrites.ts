/**
 * GitHub writes, in the Electron main process only (docs/integrations/github-two-way-sync.md §7).
 * The server can call write() and status(), nothing else. Everything else here is for main's own
 * confirmation and grant windows and is never an IPC op.
 *
 * A write goes in two steps:
 *  - claim, synchronously inside write(): the outbox key, the approval and the cap slot are taken
 *    together and on disk before anything is awaited;
 *  - attempt, one at a time per account (§7.6 B9): refresh, read GitHub, check everything, then
 *    fetch, with only synchronous local work between the last check and the fetch. After a 401 the
 *    whole attempt runs once more.
 *
 * Milestone 1: the issue operations except comments. Comments and Projects have no route here.
 * Content checks (§7.2) are injected; without one, every write with text or a label is refused.
 * Nothing here logs, and no GitHub error text is returned.
 */
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'

import { GitHubError } from '../github/types'
import { envelopeHash, parseWriteRequest, STANDING_KINDS } from '../github/writeOps'
import type { Applied, GitHubWriterLike, WriteOp, WriteOutcome, WriteRequest, WriteStatus } from '../github/writeOps'
import { FETCH_TIMEOUT_MS, MAX_RESPONSE_BYTES, type GithubWriterPort, type RevocationReason, type WriterSession } from './githubBroker'
import type { WriteAudit } from './githubWriteAudit'
import { API, exchange, fillRoute, parseJson } from './githubWriteExchange'
import type { Approval, Grant, KeyRecord, WriteState, WriteStore } from './githubWriteStore'

/** How long a write may wait in main for its turn (§7.6 A6): past it, rate_limited, nothing sent. */
const MAX_WAIT_MS = 10_000
/** The checks before a send must finish within this, so the answer beats the server's IPC timeout. */
const MAX_PRE_SEND_MS = 90_000
const REFRESH_EARLY_MS = 5 * 60 * 1000
const GAP_MS = 1000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const PACE = [
  { max: 30, windowMs: MINUTE },
  { max: 300, windowMs: HOUR },
]
const STANDING_CAP = [
  { max: 10, windowMs: MINUTE },
  { max: 60, windowMs: HOUR },
]
const MAX_HELD = 200
/** Past this many barred keys, no standing approval sends anything: a bar is never pushed out. */
const MAX_BARRED = 10_000
const MAX_LIST_PAGES = 10

/** The check on the exact content of a write (§7.2, §7.6 A2). Anything but { ok: true } refuses. */
export type ContentCheck = (request: WriteRequest) => Promise<{ ok: boolean }>

/** Until the real checks exist, nothing with text or a label name can be sent. */
export const refuseAllContent: ContentCheck = async ({ args }) => {
  const a = args as { title?: unknown; body?: unknown; label?: unknown; labels?: unknown[] }
  return { ok: a.title === undefined && a.body === undefined && a.label === undefined && !a.labels?.length }
}

// ------------------------------------------------------------------ the operations

type SupportedOp = Exclude<WriteOp, 'issue.comment.create' | 'project.item.add' | 'project.item.setField' | 'project.item.move'>
type Args = Record<string, unknown>

interface Route {
  method: 'POST' | 'PATCH' | 'DELETE'
  path: string
  /** Fields are picked by name: only what the operation is for is ever sent. */
  body?(a: Args): Record<string, unknown>
}

const ISSUE = '/repos/{owner}/{repo}/issues/{number}'

const ROUTES: Record<SupportedOp, Route> = {
  'issue.create': {
    method: 'POST',
    path: '/repos/{owner}/{repo}/issues',
    body: (a) => ({ title: a.title, body: a.body, labels: a.labels, assignees: a.assignees, ...(a.milestone === null ? {} : { milestone: a.milestone }) }),
  },
  'issue.setTitle': { method: 'PATCH', path: ISSUE, body: (a) => ({ title: a.title }) },
  'issue.setBody': { method: 'PATCH', path: ISSUE, body: (a) => ({ body: a.body }) },
  'issue.setState': { method: 'PATCH', path: ISSUE, body: (a) => ({ state: a.state, ...(a.stateReason === null ? {} : { state_reason: a.stateReason }) }) },
  'issue.setMilestone': { method: 'PATCH', path: ISSUE, body: (a) => ({ milestone: a.milestone }) },
  'issue.labels.add': { method: 'POST', path: `${ISSUE}/labels`, body: (a) => ({ labels: [a.label] }) },
  'issue.labels.remove': { method: 'DELETE', path: `${ISSUE}/labels/{label}` },
  'issue.assignees.add': { method: 'POST', path: `${ISSUE}/assignees`, body: (a) => ({ assignees: [a.login] }) },
  'issue.assignees.remove': { method: 'DELETE', path: `${ISSUE}/assignees`, body: (a) => ({ assignees: [a.login] }) },
}

const isSupported = (op: WriteOp): op is SupportedOp => Object.hasOwn(ROUTES, op)
const argsOf = (req: WriteRequest) => req.args as unknown as Args & { repoId: number; number?: number }

// ------------------------------------------------------------------ what main reads

const repoSchema = z.object({
  id: z.number().int(),
  full_name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  visibility: z.enum(['public', 'private', 'internal']),
  owner: z.object({ type: z.string() }).optional(),
  permissions: z.object({ push: z.boolean() }).optional(),
})
const issueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.enum(['open', 'closed']),
  state_reason: z.string().nullable().optional(),
  locked: z.boolean().optional(),
  milestone: z.object({ number: z.number().int() }).nullable(),
  labels: z.array(z.object({ name: z.string() })),
  assignees: z.array(z.object({ login: z.string() })),
  pull_request: z.unknown().optional(),
})
type Repo = z.infer<typeof repoSchema>
type Issue = z.infer<typeof issueSchema>

const installationsSchema = z.object({
  installations: z.array(z.object({ account: z.object({ login: z.string() }), permissions: z.object({ issues: z.string().optional() }) })),
})

const appliedFrom = (i: Issue): Applied => ({
  number: i.number,
  title: i.title,
  state: i.state,
  milestone: i.milestone?.number ?? null,
  labels: i.labels.map((l) => l.name),
  assignees: i.assignees.map((a) => a.login),
})

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The value a write replaces, as GitHub has it now: what an approval binds (§7.6 B2). For sets, the one element. */
function currentValue(req: WriteRequest, issue: Issue | null): unknown {
  if (!issue) return null
  const a = argsOf(req)
  switch (req.op as SupportedOp) {
    case 'issue.setTitle':
      return issue.title
    case 'issue.setBody':
      return issue.body ?? ''
    case 'issue.setState':
      return { state: issue.state, stateReason: issue.state_reason ?? null }
    case 'issue.setMilestone':
      return issue.milestone?.number ?? null
    case 'issue.labels.add':
    case 'issue.labels.remove':
      return issue.labels.some((l) => same(l.name, a.label as string))
    case 'issue.assignees.add':
    case 'issue.assignees.remove':
      return issue.assignees.some((x) => same(x.login, a.login as string))
    default:
      return null
  }
}

/** The recovery copy (§5.5): the whole value or list that was there before. */
function replacedValue(req: WriteRequest, issue: Issue): unknown {
  if (req.op.startsWith('issue.labels.')) return issue.labels.map((l) => l.name)
  if (req.op.startsWith('issue.assignees.')) return issue.assignees.map((a) => a.login)
  return currentValue(req, issue)
}

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')

/** The same content whatever its line endings and blank-line spaces (§2.4). */
const normalised = (s: string) => s.replace(/\r\n/g, '\n').replace(/^[ \t]+$/gm, '').trimEnd()
const contentHash = (req: WriteRequest) => {
  const a = argsOf(req)
  return sha([normalised(String(a.title ?? '')), normalised(String(a.body ?? ''))])
}

// ------------------------------------------------------------------ the stored state

const sameRepo = (accountId: string, repoId: number) => (x: { accountId: string; repoId: number }) => x.accountId === accountId && x.repoId === repoId

const isLinked = (s: WriteState, accountId: string, repoId: number, number: number) => s.linked.some((l) => l.accountId === accountId && l.repoId === repoId && l.number === number)

/** Create intents that are sent, may have been sent, or have no result yet (§7.6 B6). */
const duplicatesOf = (s: WriteState, req: WriteRequest, accountUserId: number) => {
  if (req.op !== 'issue.create') return []
  const hash = contentHash(req)
  const repoId = argsOf(req).repoId
  return s.intents.filter((i) => i.accountUserId === accountUserId && i.repoId === repoId && i.issue === 'new' && i.hash === hash && i.key !== req.key)
}

/** Takes back what was allowed: one repo's grant, or everything the account has. */
function revokeIn(s: WriteState, accountId: string, repoId?: number): void {
  const gone = (x: { accountId: string; repoId: number }) => x.accountId === accountId && (repoId === undefined || x.repoId === repoId)
  const generation = (s.revocations[accountId] ?? 0) + 1
  s.revocations[accountId] = generation
  // The grants that stay move to the new counter. A grant already behind it (an old copy put back) is dropped.
  s.grants = s.grants.filter((g) => !gone(g) && (g.accountId !== accountId || g.generation === generation - 1))
  for (const g of s.grants) if (g.accountId === accountId) g.generation = generation
  s.linked = s.linked.filter((x) => !gone(x))
  s.standing = s.standing.filter((x) => !gone(x))
  s.approvals = s.approvals.filter((x) => !gone(x))
  for (const rec of Object.values(s.keys)) if (rec.approval && gone(rec.approval)) delete rec.approval
  if (repoId === undefined) {
    s.held = s.held.filter((h) => h.accountId !== accountId)
    s.unproven = s.unproven.filter((id) => id !== accountId)
  }
}

function bar(s: WriteState, key: string): void {
  if (!s.barred.includes(key) && s.barred.length < MAX_BARRED) s.barred.push(key)
}
const isBarred = (s: WriteState, key: string) => s.barred.length >= MAX_BARRED || s.barred.includes(key)

/** GitHub said who is signed in: unproven grants stay only if every one is that person's. */
function proveIn(s: WriteState, accountId: string, userId: number): void {
  if (!s.unproven.includes(accountId)) return
  if (s.grants.some((g) => g.accountId === accountId && g.accountUserId !== userId)) revokeIn(s, accountId)
  else s.unproven = s.unproven.filter((id) => id !== accountId)
}

function dropApprovalsIn(s: WriteState, accountId: string): void {
  s.approvals = s.approvals.filter((a) => a.accountId !== accountId)
  for (const rec of Object.values(s.keys)) if (rec.accountId === accountId) delete rec.approval
}

function addHeld(s: WriteState, entry: Omit<WriteState['held'][number], 'used'>): void {
  bar(s, entry.key) // whether or not the list has room
  if (s.held.some((h) => h.key === entry.key)) return
  // Full: the oldest used entry makes room. Unused ones are never pushed out, and past the cap nothing is added.
  const spent = s.held.length >= MAX_HELD ? s.held.findIndex((h) => h.used) : -1
  if (spent >= 0) s.held.splice(spent, 1)
  if (s.held.length >= MAX_HELD) return
  s.held.push({ ...entry, used: false })
}

// ------------------------------------------------------------------ the writer

export interface GithubWriterDeps {
  fetch: typeof fetch
  /** writerPortOf(broker). Its mockBase is the one reads use. */
  port: GithubWriterPort
  store: WriteStore
  audit: WriteAudit
  /** GG_E2E=1. Then, unless the mock base was accepted, every write is refused. */
  e2e: boolean
  contentCheck?: ContentCheck
  now?: () => number
  sleep?: (ms: number) => Promise<unknown>
  timeoutMs?: number
  maxBytes?: number
  maxWaitMs?: number
  /** How long drain() waits for the write in flight. */
  drainMs?: number
}

export type Prepared =
  | { ok: false; key: string; reason: string }
  | {
      ok: true
      key: string
      /** What approve() takes. Main keeps the request itself: nothing is taken from the caller later. */
      preparedId: string
      request: WriteRequest
      envelopeHash: string
      currentHash: string
      accountUserId: number
      accountGeneration: number
      repo: { id: number; fullName: string; visibility: Grant['visibility'] }
      target: { number: number; title: string; state: 'open' | 'closed' } | null
      /** main's own current value, to show beside the new one. */
      current: unknown
      duplicate?: { at: string; number?: number }
    }

export type ApproveResult = { ok: true; approvalId: string } | { ok: false; reason: 'invalid' | 'stopped' | 'changed-since-approval' | 'duplicate' | 'no-grant' | 'not-linked' | 'key-seen' }

/** What the grant window shows, from main's own reads. Only its id confirms it. */
export interface PreparedGrant {
  preparedId: string
  repo: { id: number; fullName: string; visibility: Grant['visibility']; ownerType: string }
  accountUserId: number
  accountGeneration: number
}

/** What the Link window shows: main's own number and title for each issue. */
export interface PreparedLinkedIssues {
  preparedId: string
  repo: { id: number; fullName: string }
  issues: { number: number; title: string }[]
}

/** GitHubWriterLike is what IPC carries. Everything else is for main's own windows only. */
export interface GithubWriter extends GitHubWriterLike {
  prepare(requests: WriteRequest[]): Promise<Prepared[]>
  approve(preparedId: string, flags?: { confirmDuplicate?: boolean }): ApproveResult
  cancel(key: string): void
  prepareGrant(accountId: string, repoId: number): Promise<PreparedGrant>
  /** Reads again, and refuses on any difference from what was prepared. */
  confirmGrant(preparedId: string): Promise<Grant>
  /** Without a repo id: every grant of the account. */
  revoke(accountId: string, repoId?: number): void
  grants(accountId: string): Grant[]
  prepareLinkedIssues(accountId: string, repoId: number, numbers: number[]): Promise<PreparedLinkedIssues>
  confirmLinkedIssues(preparedId: string): Promise<void>
  removeLinkedIssue(accountId: string, repoId: number, number: number): void
  linkedIssues(accountId: string, repoId: number): number[]
  addStanding(accountId: string, repoId: number, op: WriteOp): Promise<void>
  revokeStanding(accountId: string, repoId: number, op: WriteOp): void
  /** Stop all writing: sets the flag and revokes every grant. */
  stopAll(): void
  resume(): void
  held(accountId: string): { key: string; envelopeHash: string; reason: string; at: string }[]
  /** Uses a Held row's one exemption from the window rate limit. */
  takeHeld(key: string): boolean
  recovery(key: string): { op: string; repoId: number; number: number; before?: unknown; at: string } | undefined
  acknowledgeRecovery(key: string): void
  /** For the server's exit: ends every write not yet at its fetch; none of them is sent later. */
  abandonPending(): void
  /** For quit: refuses new writes, ends queued ones, waits for the one in flight. false: it gave up. */
  drain(): Promise<boolean>
}

/** An attempt ends here, with this answer. */
class Stop {
  constructor(readonly outcome: WriteOutcome) {}
}
/** GitHub answered 401: it carried nothing out. */
class Unauthorized {
  constructor(readonly token: string) {}
}

const refused = (reason: Extract<WriteOutcome, { kind: 'refused' }>['reason']) => new Stop({ kind: 'refused', reason })
const notSent = (error: Extract<WriteOutcome, { kind: 'not_sent' }>['error']): WriteOutcome => ({ kind: 'not_sent', error })
const SIGNED_OUT: WriteOutcome = { kind: 'signed_out' }

interface Job {
  req: WriteRequest
  envelopeHash: string
  standing: boolean
  approvalId: string
  /** On the injected clock: the latest the job may still be waiting for its turn. */
  deadline: number
  startedAt: number
  state: 'queued' | 'running' | 'done'
  /** Quit or the server's exit: the claim is never given back. */
  abandoned?: boolean
  /** Held before any fetch: the row can be reviewed again, so the claim is given back. */
  held?: boolean
  /** True from the moment a fetch of the write itself starts. */
  fetched: boolean
  timer?: ReturnType<typeof setTimeout>
  result: Promise<WriteOutcome>
  resolve(outcome: WriteOutcome): void
}

export function createGithubWriter(deps: GithubWriterDeps): GithubWriter {
  const { port, store, audit } = deps
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  const timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS
  const maxBytes = deps.maxBytes ?? MAX_RESPONSE_BYTES
  const maxWaitMs = deps.maxWaitMs ?? MAX_WAIT_MS
  const contentCheck = deps.contentCheck ?? refuseAllContent
  const apiBase = port.mockBase ?? API
  const disabled = deps.e2e && !port.mockBase
  const run = randomUUID()
  const iso = (t: number = now()) => new Date(t).toISOString()

  const queues = new Map<string, Promise<void>>()
  const live = new Map<string, Job>()
  /** What status() says when a result could not be saved. */
  const unsaved = new Map<string, WriteStatus>()
  const prepared = new Map<string, Extract<Prepared, { ok: true }> & { session: WriterSession; shownDuplicates: string[]; revocation: number }>()
  /** What a grant or Link window is showing. */
  interface Shown {
    accountId: string
    repoId: number
    revocation: number
    session: WriterSession
  }
  const preparedGrants = new Map<string, Shown & PreparedGrant>()
  const preparedLinks = new Map<string, Shown & PreparedLinkedIssues>()
  /** Drops what any window is showing: all of it, one account's, or one repo's. */
  function forget(accountId?: string, repoId?: number): void {
    const hit = (account: string, repo: number) => accountId === undefined || (account === accountId && (repoId === undefined || repo === repoId))
    for (const [id, p] of prepared) if (hit(p.request.accountId, argsOf(p.request).repoId)) prepared.delete(id)
    for (const map of [preparedGrants, preparedLinks]) for (const [id, p] of map) if (hit(p.accountId, p.repoId)) map.delete(id)
  }
  const revocationOf = (s: WriteState, accountId: string) => s.revocations[accountId] ?? 0
  /** Revocations that may not be on disk yet: applied to every read until a write holds them. */
  const owedRevoke = new Set<string>()
  const owedSuspend = new Set<string>()
  const owedRepos = new Map<string, { accountId: string; repoId: number }>()
  /** A marker on disk: an earlier run couldn't save a stop or a revocation, so everything stops. */
  let marked = store.hasStopMarker()
  let owedStop = marked
  let stopRequested = marked
  let draining = false

  function applyOwed(s: WriteState): void {
    if (owedStop) {
      s.stopped = true
      for (const id of new Set([...s.grants, ...s.approvals, ...s.linked, ...s.standing].map((x) => x.accountId))) revokeIn(s, id)
    }
    for (const id of owedRevoke) revokeIn(s, id)
    for (const { accountId, repoId } of owedRepos.values()) revokeIn(s, accountId, repoId)
    for (const id of owedSuspend) {
      dropApprovalsIn(s, id)
      if (s.grants.some((g) => g.accountId === id) && !s.unproven.includes(id)) s.unproven.push(id)
    }
  }
  function read(): WriteState {
    const s = store.read()
    applyOwed(s)
    return s
  }
  function update<T>(change: (s: WriteState) => T): T {
    const result = store.update((s) => {
      applyOwed(s)
      return change(s)
    })
    owedStop = false
    owedRevoke.clear()
    owedRepos.clear()
    owedSuspend.clear()
    if (marked) {
      try {
        store.clearStopMarker()
        marked = false
      } catch {
        // left in place, the next start stops everything
      }
    }
    return result
  }
  const owing = () => owedStop || owedRevoke.size > 0 || owedRepos.size > 0 || owedSuspend.size > 0

  /** Saves what is owed. If it can't, a marker makes a restart fail closed, and this throws. */
  function saveOwed(): void {
    try {
      update(() => undefined)
    } catch (e) {
      try {
        store.markStop()
        marked = true
      } catch {
        // nothing can be written: what is owed holds in this run, and later writes retry it
      }
      throw e
    }
  }

  /** Takes back one grant, or everything the account has. It holds even if it can't be saved yet. */
  function takeBack(accountId: string, repoId?: number): void {
    forget(accountId, repoId)
    if (repoId === undefined) owedRevoke.add(accountId)
    else owedRepos.set(JSON.stringify([accountId, repoId]), { accountId, repoId })
    saveOwed()
  }

  port.onRevocation((accountId: string, reason: RevocationReason) => {
    forget(accountId)
    if (reason !== 'replaced') return takeBack(accountId)
    // Replaced again before GitHub said who the last sign-in was: that one is never proven the same.
    let unprovenAlready = true
    try {
      unprovenAlready = read().unproven.includes(accountId)
    } catch {
      // not knowing, revoke
    }
    if (unprovenAlready) return takeBack(accountId)
    owedSuspend.add(accountId)
    saveOwed()
  })
  port.onIdentified((accountId, userId) => {
    const s = read()
    if (!s.unproven.includes(accountId)) return
    if (s.grants.some((g) => g.accountId === accountId && g.accountUserId !== userId)) takeBack(accountId)
    else update((x) => proveIn(x, accountId, userId))
  })

  const validGrant = (s: WriteState, accountId: string, repoId: number) =>
    s.grants.find((g) => sameRepo(accountId, repoId)(g) && !g.suspended && g.apiBase === apiBase && g.generation === (s.revocations[accountId] ?? 0))

  const isStopped = (s: WriteState) => stopRequested || s.stopped

  // ---------------------------------------------------------------- reading GitHub

  const headers = (token: string): Record<string, string> => ({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'GameGrid',
    Authorization: `Bearer ${token}`,
  })
  const exchangeDeps = { fetch: deps.fetch, timeoutMs, maxBytes, mockBase: port.mockBase }

  /** When GitHub says to wait: never less than a minute, on the local clock (§5.6, §5.7). */
  function limitedUntil(status: number, h: Headers, text: string | undefined): number | undefined {
    if (status !== 403 && status !== 429) return undefined
    const retryAfter = h.get('retry-after')
    const spent = h.get('x-ratelimit-remaining') === '0'
    if (status !== 429 && retryAfter === null && !spent && !/secondary rate limit|abuse detection/i.test(text ?? '')) return undefined
    const waits = [now() + MINUTE]
    if (retryAfter && Number.isFinite(Number(retryAfter))) waits.push(now() + Number(retryAfter) * 1000)
    const reset = Number(h.get('x-ratelimit-reset'))
    if (spent && reset > 0) {
      const github = Date.parse(h.get('date') ?? '')
      waits.push(reset * 1000 + (Number.isNaN(github) ? 0 : now() - github))
    }
    return Math.max(...waits)
  }

  function block(accountId: string, until: number): WriteOutcome {
    try {
      update((s) => void (s.blockedUntil[accountId] = Math.max(until, s.blockedUntil[accountId] ?? 0)))
    } catch {
      // the answer still tells the caller to wait
    }
    return { kind: 'rate_limited', retryAt: iso(until) }
  }

  /** One of main's own GETs. A failure to read means nothing was sent. */
  async function get(accountId: string, token: string, template: string, values: Record<string, string | number> = {}, query = '') {
    const url = fillRoute(template, values)
    const out = await exchange(exchangeDeps, url.href + query, { method: 'GET', headers: headers(token) })
    if (out.phase !== 'response') throw new Stop(notSent('network'))
    if (out.status === 401) throw new Unauthorized(token)
    const until = limitedUntil(out.status, out.headers, out.text)
    if (until !== undefined) throw new Stop(block(accountId, until))
    return { status: out.status, json: out.status === 200 ? parseJson(out.text) : undefined }
  }

  const repoValues = (fullName: string) => {
    const [owner = '', repo = ''] = fullName.split('/')
    return { owner, repo }
  }

  function readFailure(status: number): Stop {
    if (status >= 300 && status < 400) return new Stop({ kind: 'moved' })
    if (status === 403 || status === 404 || status === 410) return new Stop(notSent('no-permission'))
    return new Stop(notSent('network'))
  }

  async function readRepoById(accountId: string, token: string, repoId: number): Promise<Repo> {
    const res = await get(accountId, token, '/repositories/{id}', { id: repoId })
    const repo = repoSchema.safeParse(res.json)
    if (!repo.success) throw readFailure(res.status)
    if (repo.data.id !== repoId) throw refused('no-grant')
    return repo.data
  }

  /** owner/name must still resolve to the pinned id (§7.1). */
  async function confirmName(accountId: string, token: string, repoId: number, fullName: string): Promise<void> {
    const res = await get(accountId, token, '/repos/{owner}/{repo}', repoValues(fullName))
    const named = z.object({ id: z.number() }).safeParse(res.json)
    if (!named.success) throw readFailure(res.status)
    if (named.data.id !== repoId) {
      takeBack(accountId, repoId)
      throw refused('no-grant')
    }
  }

  async function readIssue(accountId: string, token: string, repoId: number, fullName: string, number: number): Promise<Issue> {
    const res = await get(accountId, token, ISSUE, { ...repoValues(fullName), number })
    if ([301, 404, 410].includes(res.status)) {
      update((s) => void (s.linked = s.linked.filter((l) => !(sameRepo(accountId, repoId)(l) && l.number === number))))
      throw new Stop(res.status === 301 ? { kind: 'moved' } : notSent('gone'))
    }
    const issue = issueSchema.safeParse(res.json)
    if (!issue.success || issue.data.number !== number) throw readFailure(res.status)
    if (issue.data.pull_request !== undefined) throw refused('invalid') // never a pull request (B2)
    return issue.data
  }

  /** Whether every wanted name is in one of the repo's lists, read page by page. */
  async function listHas(accountId: string, token: string, fullName: string, list: 'labels' | 'assignees' | 'milestones', wanted: (string | number)[]): Promise<boolean> {
    const missing = new Set(wanted)
    const state = list === 'milestones' ? '&state=open' : ''
    for (let page = 1; page <= MAX_LIST_PAGES && missing.size > 0; page++) {
      const res = await get(accountId, token, `/repos/{owner}/{repo}/${list}`, repoValues(fullName), `?per_page=100&page=${page}${state}`)
      const items = z.array(z.object({ name: z.string().optional(), login: z.string().optional(), number: z.number().optional() })).safeParse(res.json)
      if (!items.success) throw readFailure(res.status)
      // Names must match exactly, so nothing GitHub might treat as new is ever sent.
      for (const item of items.data) missing.delete((list === 'labels' ? item.name : list === 'assignees' ? item.login : item.number)!)
      if (items.data.length < 100) break
    }
    return missing.size === 0
  }

  const labelsToAdd = (req: WriteRequest): string[] => (req.op === 'issue.create' ? (argsOf(req).labels as string[]) : req.op === 'issue.labels.add' ? [argsOf(req).label as string] : [])

  // ---------------------------------------------------------------- who is writing

  async function contentAllowed(req: WriteRequest): Promise<boolean> {
    try {
      return (await contentCheck(structuredClone(req))).ok === true
    } catch {
      return false
    }
  }

  /** A token that works for the current sign-in, and the user id GitHub gave that sign-in. */
  async function authenticate(accountId: string): Promise<{ session: WriterSession; userId: number; generation: number }> {
    let session = await port.session(accountId)
    if (!session) throw new Stop(SIGNED_OUT)
    const expires = session.expiresAt ? Date.parse(session.expiresAt) : undefined
    if (expires !== undefined && expires - now() <= REFRESH_EARLY_MS) {
      const refreshed = await port.refresh(accountId, session.accessToken)
      if (refreshed === 'rejected' || refreshed === 'signed_out') throw new Stop(SIGNED_OUT)
      if (refreshed === 'transient' && expires <= now()) throw new Stop(notSent('network'))
    }
    const who = await port.identity(accountId)
    if (who === 'signed_out') throw new Stop(SIGNED_OUT)
    if (who === 'unavailable') throw new Stop(notSent('network'))
    session = await port.session(accountId)
    if (!session || session.generation !== who.generation) throw new Stop(SIGNED_OUT)
    return { session, userId: who.userId, generation: who.generation }
  }
  type Auth = Awaited<ReturnType<typeof authenticate>>

  /** The grant for this account and repo, made by this user with this App. */
  function grantFor(s: WriteState, accountId: string, repoId: number, auth: Auth): Grant {
    const grant = validGrant(s, accountId, repoId)
    if (!grant) throw refused('no-grant')
    if (grant.accountUserId !== auth.userId || grant.clientId !== auth.session.clientId) {
      takeBack(accountId)
      throw refused('no-grant')
    }
    if (s.unproven.includes(accountId)) update((x) => proveIn(x, accountId, auth.userId))
    return grant
  }

  /** A repo whose visibility changed since its grant holds all writes until it is granted again (§7.3). */
  function sameVisibility(grant: Grant, seen: Repo['visibility']): boolean {
    if (seen === grant.visibility) return true
    update((s) => {
      for (const g of s.grants) if (sameRepo(grant.accountId, grant.repoId)(g)) g.suspended = true
    })
    return false
  }

  /** Every check that needs no network. It runs before the reads and again, last, before the fetch. */
  function authority(job: Job, auth: Auth): { state: WriteState; grant: Grant; approval?: Approval } {
    if (draining || job.state === 'done') throw new Stop(notSent('network'))
    const state = read()
    if (isStopped(state)) throw refused('stopped')
    if (!auth.session.sameSignIn()) throw new Stop(SIGNED_OUT)
    if (!auth.session.isCurrent()) throw new Stop(notSent('network'))
    const { accountId, key } = job.req
    const { repoId, number } = argsOf(job.req)
    const grant = grantFor(state, accountId, repoId, auth)
    if (number !== undefined && !isLinked(state, accountId, repoId, number)) throw refused('not-linked')
    if (job.standing) {
      if (isBarred(state, key)) throw refused('no-approval')
      if (!state.standing.some((x) => sameRepo(accountId, repoId)(x) && x.op === job.req.op)) throw refused('no-approval')
      return { state, grant }
    }
    const approval = state.keys[key]?.approval
    if (!approval || approval.approvalId !== job.approvalId) throw refused('no-approval')
    if (approval.accountUserId !== auth.userId || approval.accountGeneration !== auth.generation || approval.repoId !== repoId) throw holdChanged(job)
    return { state, grant, approval }
  }

  /** The person saw this row in a window and it can't go as they saw it: Held (§7.2). */
  function holdChanged(job: Job): Stop {
    update((s) => addHeld(s, { accountId: job.req.accountId, key: job.req.key, envelopeHash: job.envelopeHash, reason: 'changed-since-approval', at: iso() }))
    job.held = true
    return refused('changed-since-approval')
  }

  // ---------------------------------------------------------------- sending

  /** How long until the next write may go (§5.7). */
  function paceWait(s: WriteState, accountId: string): number {
    const sends = (s.sends[accountId] ?? []).filter((t) => t > now() - HOUR).sort((a, b) => a - b)
    let at = Math.max(now(), s.blockedUntil[accountId] ?? 0)
    const last = sends.at(-1)
    if (last !== undefined) at = Math.max(at, last + GAP_MS)
    for (const { max, windowMs } of PACE) {
      const oldest = sends[sends.length - max]
      if (oldest !== undefined) at = Math.max(at, oldest + windowMs)
    }
    return at - now()
  }

  function auditLine(job: Job, userId: number, phase: 'intent' | 'result', status: string, applied?: Applied): void {
    const a = argsOf(job.req)
    audit.append({
      phase,
      time: iso(),
      op: job.req.op,
      repoId: a.repoId,
      number: a.number ?? null,
      accountUserId: userId,
      argsHash: job.envelopeHash,
      approvalId: job.approvalId,
      key: job.req.key,
      status,
      applied,
    })
  }

  function auditResult(job: Job, userId: number, outcome: WriteOutcome | 'unauthorized'): void {
    const status = outcome === 'unauthorized' ? 'not_sent:unauthorized' : outcome.kind === 'not_sent' ? `not_sent:${outcome.error}` : outcome.kind
    try {
      auditLine(job, userId, 'result', status, outcome !== 'unauthorized' && outcome.kind === 'sent' ? outcome.applied : undefined)
    } catch {
      // the write has happened or not either way; the store holds its result too
    }
  }

  /** What GitHub applied, once it has answered 2xx. Never turns a sent write into anything else. */
  async function readApplied(job: Job, auth: Auth, fullName: string, text: string | undefined): Promise<Applied> {
    const answered = issueSchema.safeParse(parseJson(text))
    const number = argsOf(job.req).number ?? (answered.success ? answered.data.number : undefined)
    if (number === undefined) return { unverified: true }
    try {
      // After a sign-out the old token isn't used again.
      if (auth.session.sameSignIn()) {
        const res = await get(job.req.accountId, auth.session.accessToken, ISSUE, { ...repoValues(fullName), number })
        const issue = issueSchema.safeParse(res.json)
        if (issue.success && issue.data.number === number) return appliedFrom(issue.data)
      }
    } catch {
      // fall back to the write's own answer
    }
    return answered.success && answered.data.number === number ? { ...appliedFrom(answered.data), unverified: true } : { number, unverified: true }
  }

  /** A refusal is classified by reading, never assumed to be about approval (§6.10). */
  async function classify(job: Job, auth: Auth, fullName: string): Promise<WriteOutcome> {
    const { accountId } = job.req
    const { repoId, number } = argsOf(job.req)
    try {
      if (!auth.session.sameSignIn()) return notSent('no-permission')
      const token = auth.session.accessToken
      const installs = installationsSchema.safeParse((await get(accountId, token, '/user/installations', {}, '?per_page=100')).json)
      const mine = installs.success ? installs.data.installations.find((i) => same(i.account.login, repoValues(fullName).owner)) : undefined
      if (mine && mine.permissions.issues !== 'write') return notSent('not-approved-yet')
      const repo = await readRepoById(accountId, token, repoId)
      if (number !== undefined) {
        const issue = await readIssue(accountId, token, repoId, fullName, number)
        if (issue.locked && !repo.permissions?.push) return notSent('locked')
      }
    } catch (e) {
      if (e instanceof Stop && e.outcome.kind === 'not_sent' && e.outcome.error === 'gone') return e.outcome
    }
    return notSent('no-permission')
  }

  /** The status decides once headers are in (§7.6 B7). */
  async function answer(job: Job, auth: Auth, fullName: string, res: { status: number; headers: Headers; text: string | undefined }): Promise<WriteOutcome> {
    const { status } = res
    if (status >= 200 && status < 300) return { kind: 'sent', applied: await readApplied(job, auth, fullName, res.text) }
    if (status >= 300 && status < 400) return { kind: 'moved' }
    const until = limitedUntil(status, res.headers, res.text)
    if (until !== undefined) return block(job.req.accountId, until)
    if (status < 400 || status >= 500 || status === 408) return { kind: 'unknown_outcome' }
    if (status === 404 && (job.req.op === 'issue.labels.remove' || job.req.op === 'issue.assignees.remove') && auth.session.sameSignIn()) {
      try {
        const { repoId, number } = argsOf(job.req)
        const issue = await readIssue(job.req.accountId, auth.session.accessToken, repoId, fullName, number!)
        if (currentValue(job.req, issue) === false) return { kind: 'sent', applied: appliedFrom(issue) }
      } catch {
        // classified below
      }
    }
    if (status === 403 || status === 404 || status === 410) return classify(job, auth, fullName)
    return notSent('rejected')
  }

  /** One whole attempt (§7.6 B9). Throws Stop or Unauthorized when nothing was sent. */
  async function attempt(job: Job): Promise<{ outcome: WriteOutcome; userId: number }> {
    const { req } = job
    const { accountId, key, op } = req
    const a = argsOf(req)
    if (!(await contentAllowed(req))) throw refused('invalid')

    const wait = paceWait(read(), accountId)
    if (wait > 0) {
      if (now() + wait > job.deadline) throw new Stop({ kind: 'rate_limited', retryAt: iso(now() + wait) })
      await sleep(wait)
    }

    const auth = await authenticate(accountId)
    const token = auth.session.accessToken
    const first = authority(job, auth)
    const repo = await readRepoById(accountId, token, a.repoId)
    const unchanged = sameVisibility(first.grant, repo.visibility)
    if (first.approval && repo.visibility !== first.approval.visibility) throw holdChanged(job)
    if (!unchanged) throw refused('no-grant')
    if (repo.full_name !== first.grant.fullName) throw new Stop({ kind: 'moved' })
    await confirmName(accountId, token, a.repoId, repo.full_name)
    const issue = a.number === undefined ? null : await readIssue(accountId, token, a.repoId, repo.full_name, a.number)
    if (job.standing) {
      if (repo.visibility !== 'private') throw refused('no-approval')
      if (op === 'issue.assignees.add' && !(await listHas(accountId, token, repo.full_name, 'assignees', [a.login as string]))) throw refused('no-approval')
      if (op === 'issue.setMilestone' && !(await listHas(accountId, token, repo.full_name, 'milestones', [a.milestone as number]))) throw refused('no-approval')
    }
    // Last of the reads, so a label deleted meanwhile is never created by an add.
    const labels = labelsToAdd(req)
    if (labels.length && !(await listHas(accountId, token, repo.full_name, 'labels', labels))) throw refused('label-gone')

    // From here to the fetch nothing is awaited.
    const { state, approval } = authority(job, auth)
    const blocked = state.blockedUntil[accountId] ?? 0
    if (blocked > now()) throw new Stop({ kind: 'rate_limited', retryAt: iso(blocked) })
    if (approval && approval.currentHash !== sha(currentValue(req, issue))) throw holdChanged(job)
    if (envelopeHash(req, { apiBase, accountUserId: auth.userId }) !== (approval?.envelopeHash ?? job.envelopeHash)) throw refused('changed-since-approval')
    if (approval && duplicatesOf(state, req, auth.userId).some((d) => !approval.acknowledgedDuplicates.includes(d.key))) throw holdChanged(job)
    if (now() - job.startedAt > MAX_PRE_SEND_MS) throw new Stop({ kind: 'rate_limited', retryAt: iso(now() + GAP_MS) })
    const route = ROUTES[op as SupportedOp]
    const url = fillRoute(route.path, { ...repoValues(repo.full_name), number: a.number ?? '', label: String(a.label ?? '') })
    const body = route.body ? JSON.stringify(route.body(a)) : undefined

    // The intent and the claim are on disk before the fetch (§7.6 A4). Without them, nothing goes.
    try {
      auditLine(job, auth.userId, 'intent', 'intent')
    } catch {
      throw refused('stopped')
    }
    try {
      update((s) => {
        const rec = s.keys[key]
        if (!rec) throw new GitHubError('store_unavailable')
        rec.status = 'in_flight'
        s.sends[accountId] = [...(s.sends[accountId] ?? []).filter((t) => t > now() - HOUR), now()]
        if (issue) s.recovery[key] = { op, repoId: a.repoId, number: issue.number, before: replacedValue(req, issue), at: iso() }
        if (op === 'issue.create') {
          s.intents = s.intents.filter((i) => i.key !== key)
          s.intents.push({ key, accountUserId: auth.userId, repoId: a.repoId, issue: 'new', hash: contentHash(req), outcome: 'pending', at: iso() })
        }
      })
    } catch {
      auditResult(job, auth.userId, notSent('rejected'))
      throw refused('stopped')
    }
    job.fetched = true
    const sending = exchange(exchangeDeps, url.href, {
      method: route.method,
      headers: { ...headers(token), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body,
    })

    let outcome: WriteOutcome
    try {
      const res = await sending
      if (res.phase === 'response' && res.status === 401) {
        auditResult(job, auth.userId, 'unauthorized')
        throw new Unauthorized(token)
      }
      outcome = res.phase === 'not_sent' ? notSent('network') : res.phase === 'unknown' ? { kind: 'unknown_outcome' } : await answer(job, auth, repo.full_name, res)
    } catch (e) {
      if (e instanceof Unauthorized) throw e
      outcome = { kind: 'unknown_outcome' } // once a fetch has started, never 'network'
    }
    auditResult(job, auth.userId, outcome)
    return { outcome, userId: auth.userId }
  }

  /** The attempt, and once more after a 401 (GitHub carried nothing out). */
  async function execute(job: Job): Promise<WriteOutcome> {
    const { accountId, key } = job.req
    try {
      return (await attempt(job)).outcome
    } catch (e) {
      if (!(e instanceof Unauthorized)) throw e
      if (job.fetched) {
        job.fetched = false
        update((s) => {
          const rec = s.keys[key]
          if (rec?.status === 'in_flight') rec.status = 'queued'
          delete s.recovery[key]
          s.intents = s.intents.filter((i) => i.key !== key)
        })
      }
      if (draining || job.abandoned) return notSent('network')
      const refreshed = await port.refresh(accountId, e.token)
      if (refreshed === 'rejected' || refreshed === 'signed_out') return SIGNED_OUT
      if (refreshed === 'transient') return notSent('network')
    }
    try {
      return (await attempt(job)).outcome
    } catch (e) {
      if (!(e instanceof Unauthorized)) throw e
      job.fetched = false
      await port.reject(accountId, e.token)
      return SIGNED_OUT
    }
  }

  // ---------------------------------------------------------------- claiming and settling

  /**
   * Records the result. A claim is given back only after a proven not_sent that is worth trying
   * again (network, rate_limited): the key may then be claimed once more by the same envelope, a
   * single-use approval is restored as it was (unless it was revoked or cancelled meanwhile) and
   * the standing cap slot is freed. A row Held before any fetch gives its claim back too, without
   * the approval, so it can be reviewed again. Every other answer leaves the key seen and the
   * approval spent, and so does any answer once quit or the server's exit has ended the job.
   */
  function finish(job: Job, outcome: WriteOutcome, mayRelease = true): void {
    if (job.state === 'done') return
    job.state = 'done'
    clearTimeout(job.timer)
    const { key, accountId } = job.req
    const retry = mayRelease && !draining && !job.abandoned && (outcome.kind === 'rate_limited' || (outcome.kind === 'not_sent' && outcome.error === 'network'))
    const review = job.held === true && outcome.kind === 'refused' && outcome.reason === 'changed-since-approval'
    let stored: KeyRecord['applied']
    if (outcome.kind === 'sent') {
      const { title: _title, ...nonText } = outcome.applied
      stored = nonText
    }
    const status: KeyRecord['status'] = outcome.kind === 'sent' ? 'sent' : outcome.kind === 'unknown_outcome' ? 'unknown' : 'not_sent'
    try {
      update((s) => {
        const rec = s.keys[key]
        if (!rec || rec.run !== run) return
        rec.status = status
        const approval = rec.approval
        delete rec.approval
        const intent = s.intents.find((i) => i.key === key)
        if (outcome.kind === 'sent') {
          rec.applied = stored
          const number = outcome.applied.number
          if (intent) Object.assign(intent, { outcome: 'sent', createdNumber: number })
          // An issue main created is one it may write to.
          const { repoId } = argsOf(job.req)
          if (job.req.op === 'issue.create' && number !== undefined && validGrant(s, accountId, repoId) && !isLinked(s, accountId, repoId, number)) s.linked.push({ accountId, repoId, number })
        } else if (outcome.kind === 'unknown_outcome') {
          if (intent) intent.outcome = 'unknown'
        } else {
          delete s.recovery[key]
          s.intents = s.intents.filter((i) => i.key !== key)
          if (retry || review) {
            rec.released = true
            if (retry && approval) s.approvals.push(approval)
            s.standingUses[accountId] = (s.standingUses[accountId] ?? []).filter((u) => u.key !== key)
          }
        }
      })
    } catch {
      unsaved.set(key, outcome.kind === 'sent' ? { kind: 'sent', applied: stored! } : { kind: status === 'unknown' ? 'unknown' : 'not_sent' })
    }
    live.delete(key)
    job.resolve(outcome)
  }

  /** The first step of a write: synchronous, so two calls can't both take a key, approval or slot. */
  function claim(req: WriteRequest): Job | WriteOutcome {
    const { accountId, key, op } = req
    const { repoId, number, milestone } = argsOf(req)
    const taken = update((s): { hash: string; standing: boolean; approvalId: string } | WriteOutcome => {
      const no = (reason: Extract<WriteOutcome, { kind: 'refused' }>['reason']): WriteOutcome => ({ kind: 'refused', reason })
      if (isStopped(s)) return no('stopped')
      const seen = s.keys[key]
      if (seen && !seen.released) return no('key-seen')
      const grant = validGrant(s, accountId, repoId)
      if (!grant) return no(seen ? 'key-seen' : 'no-grant')
      const approval = s.approvals.find((x) => x.accountId === accountId && x.key === key)
      const hash = envelopeHash(req, { apiBase, accountUserId: approval?.accountUserId ?? grant.accountUserId })
      if (seen && seen.envelopeHash !== hash) return no('key-seen')
      if (number !== undefined && !isLinked(s, accountId, repoId, number)) return no('not-linked')
      if (approval) {
        s.approvals = s.approvals.filter((x) => x !== approval)
        if (approval.envelopeHash !== hash || approval.repoId !== repoId) {
          addHeld(s, { accountId, key, envelopeHash: approval.envelopeHash, reason: 'changed-since-approval', at: iso() })
          return no('changed-since-approval')
        }
      } else {
        // Standing approvals: structured adds and sets in private repos only; never a removal (§7.2).
        const covered =
          STANDING_KINDS.has(op) &&
          !(op === 'issue.setMilestone' && milestone === null) &&
          grant.visibility === 'private' &&
          s.standing.some((x) => sameRepo(accountId, repoId)(x) && x.op === op)
        if (!covered || isBarred(s, key)) return no('no-approval')
        const uses = (s.standingUses[accountId] ?? []).filter((u) => u.at > now() - HOUR)
        if (STANDING_CAP.some(({ max, windowMs }) => uses.filter((u) => u.at > now() - windowMs).length >= max)) {
          addHeld(s, { accountId, key, envelopeHash: hash, reason: 'cap', at: iso() })
          return no('no-approval')
        }
        s.standingUses[accountId] = [...uses, { at: now(), key }]
      }
      s.keys[key] = { accountId, envelopeHash: hash, status: 'queued', run, released: false, approval }
      return { hash, standing: !approval, approvalId: approval?.approvalId ?? `standing:${op}` }
    })
    if ('kind' in taken) return taken
    let resolve!: (o: WriteOutcome) => void
    const result = new Promise<WriteOutcome>((r) => (resolve = r))
    unsaved.delete(key)
    return {
      req,
      envelopeHash: taken.hash,
      standing: taken.standing,
      approvalId: taken.approvalId,
      deadline: now() + maxWaitMs,
      startedAt: now(),
      state: 'queued',
      fetched: false,
      result,
      resolve,
    }
  }

  function enqueue(job: Job): void {
    live.set(job.req.key, job)
    // A job still waiting at the deadline is ended, whatever is ahead of it.
    job.timer = setTimeout(() => {
      if (job.state === 'queued') finish(job, { kind: 'rate_limited', retryAt: iso(now() + GAP_MS) })
    }, maxWaitMs)
    const { accountId } = job.req
    const next = (queues.get(accountId) ?? Promise.resolve()).then(async () => {
      if (job.state !== 'queued') return
      job.state = 'running'
      job.startedAt = now()
      clearTimeout(job.timer)
      let outcome: WriteOutcome
      try {
        outcome = await execute(job)
      } catch (e) {
        if (e instanceof Stop) outcome = e.outcome
        else if (job.fetched) outcome = { kind: 'unknown_outcome' }
        else if (e instanceof GitHubError && e.kind === 'store_unavailable') outcome = { kind: 'refused', reason: 'stopped' }
        else outcome = notSent('network')
      }
      finish(job, outcome)
    })
    queues.set(accountId, next.catch(() => undefined))
  }

  // ---------------------------------------------------------------- for main's windows

  async function prepareOne(raw: WriteRequest, retried = false): Promise<Prepared> {
    const no = (reason: string): Prepared => ({ ok: false, key: String(raw?.key ?? ''), reason })
    let req: WriteRequest
    try {
      req = parseWriteRequest(raw)
    } catch {
      return no('invalid')
    }
    if (!isSupported(req.op)) return no('invalid')
    if (disabled || draining) return no('stopped')
    const { accountId, key } = req
    const a = argsOf(req)
    try {
      if (isStopped(read())) return no('stopped')
      if (!(await contentAllowed(req))) return no('invalid')
      const auth = await authenticate(accountId)
      const token = auth.session.accessToken
      const grant = grantFor(read(), accountId, a.repoId, auth)
      // Anything revoked from here on, and this preparation can't be approved.
      const revocation = revocationOf(read(), accountId)
      const hash = envelopeHash(req, { apiBase, accountUserId: auth.userId })
      const seen = read().keys[key]
      if (seen && !(seen.released && seen.envelopeHash === hash)) return no('key-seen')
      if (a.number !== undefined && !isLinked(read(), accountId, a.repoId, a.number)) return no('not-linked')
      const repo = await readRepoById(accountId, token, a.repoId)
      if (!sameVisibility(grant, repo.visibility)) return no('no-grant')
      if (repo.full_name !== grant.fullName) return no('moved')
      await confirmName(accountId, token, a.repoId, repo.full_name)
      const issue = a.number === undefined ? null : await readIssue(accountId, token, a.repoId, repo.full_name, a.number)
      const labels = labelsToAdd(req)
      if (labels.length && !(await listHas(accountId, token, repo.full_name, 'labels', labels))) return no('label-gone')
      if (!auth.session.sameSignIn()) return no('signed_out')
      const duplicates = duplicatesOf(read(), req, auth.userId)
      const latest = duplicates.at(-1)
      const current = currentValue(req, issue)
      const shown: Extract<Prepared, { ok: true }> = {
        ok: true,
        key,
        preparedId: randomUUID(),
        request: req,
        envelopeHash: hash,
        currentHash: sha(current),
        accountUserId: auth.userId,
        accountGeneration: auth.generation,
        repo: { id: a.repoId, fullName: repo.full_name, visibility: repo.visibility },
        target: issue && { number: issue.number, title: issue.title, state: issue.state },
        current,
        duplicate: latest && { at: latest.at, number: latest.createdNumber },
      }
      prepared.set(shown.preparedId, { ...structuredClone(shown), session: auth.session, shownDuplicates: duplicates.map((d) => d.key), revocation })
      return shown
    } catch (e) {
      if (e instanceof Unauthorized && !retried) {
        return (await port.refresh(accountId, e.token)) === 'ok' ? prepareOne(raw, true) : no('signed_out')
      }
      if (!(e instanceof Stop)) return no(e instanceof GitHubError ? e.kind : 'network')
      const o = e.outcome
      return no(o.kind === 'refused' ? o.reason : o.kind === 'not_sent' ? o.error : o.kind)
    }
  }

  /** For grants, linked issues and standing approvals: main's own reads, or an error. */
  async function readForWindow<T>(accountId: string, reads: (auth: Auth) => Promise<T>): Promise<T> {
    if (disabled || draining || isStopped(read())) throw new GitHubError('refused')
    try {
      const auth = await authenticate(accountId)
      const result = await reads(auth)
      if (!auth.session.sameSignIn() || isStopped(read())) throw new GitHubError('refused')
      return result
    } catch (e) {
      if (e instanceof GitHubError) throw e
      throw new GitHubError('refused')
    }
  }

  const stillGranted = (s: WriteState, accountId: string, repoId: number): Grant => {
    const grant = validGrant(s, accountId, repoId)
    if (!grant || isStopped(s)) throw new GitHubError('refused')
    return grant
  }

  /** The repo as the grant window names it: read by id, and its name still that id's. */
  async function readGrantTarget(accountId: string, auth: Auth, repoId: number): Promise<Repo> {
    const repo = await readRepoById(accountId, auth.session.accessToken, repoId)
    await confirmName(accountId, auth.session.accessToken, repoId, repo.full_name)
    return repo
  }

  async function readLinkTargets(accountId: string, auth: Auth, repoId: number, fullName: string, numbers: number[]): Promise<PreparedLinkedIssues['issues']> {
    await confirmName(accountId, auth.session.accessToken, repoId, fullName)
    const issues: PreparedLinkedIssues['issues'] = []
    for (const number of numbers) issues.push({ number, title: (await readIssue(accountId, auth.session.accessToken, repoId, fullName, number)).title })
    return issues
  }

  /** Ends every job that hasn't reached its fetch, and marks them all never to be tried again. */
  function abandon(): void {
    for (const job of [...live.values()]) {
      job.abandoned = true
      if (!job.fetched) finish(job, notSent('network'), false)
    }
  }

  return {
    async write(raw) {
      let req: WriteRequest
      try {
        req = parseWriteRequest(raw)
      } catch {
        return { kind: 'refused', reason: 'invalid' }
      }
      // A key naming an object internal could not be recorded as seen.
      if (!isSupported(req.op) || req.key in Object.prototype) return { kind: 'refused', reason: 'invalid' }
      if (draining) return notSent('network')
      if (disabled || stopRequested) return { kind: 'refused', reason: 'stopped' }
      let job: Job | WriteOutcome
      try {
        job = claim(req)
      } catch {
        return { kind: 'refused', reason: 'stopped' } // the store can't be read or written (A4)
      }
      if ('kind' in job) return job
      enqueue(job)
      return job.result
    },

    async status(key) {
      const kept = unsaved.get(key)
      if (kept) return kept
      let rec: KeyRecord | undefined
      try {
        const keys = read().keys
        rec = Object.hasOwn(keys, key) ? keys[key] : undefined
      } catch {
        return { kind: 'unknown' }
      }
      if (!rec) return { kind: 'none' }
      if (rec.status === 'sent') return { kind: 'sent', applied: rec.applied ?? {} }
      // Another run's claim: without an intent it never reached a fetch; with one, nobody knows.
      if (rec.status === 'queued') return { kind: rec.run === run && live.has(key) ? 'queued' : 'not_sent' }
      if (rec.status === 'in_flight') return { kind: rec.run === run && live.has(key) ? 'in_flight' : 'unknown' }
      return { kind: rec.status }
    },

    async prepare(requests) {
      const out: Prepared[] = []
      for (const r of requests) out.push(await prepareOne(r))
      return out
    },

    approve(preparedId, flags = {}) {
      const p = prepared.get(preparedId)
      if (!p) return { ok: false, reason: 'invalid' }
      if (disabled || draining) return { ok: false, reason: 'stopped' }
      if (!p.session.sameSignIn()) return { ok: false, reason: 'changed-since-approval' }
      const { accountId, key } = p.request
      const { repoId, number } = argsOf(p.request)
      const result = update((s): ApproveResult => {
        if (isStopped(s)) return { ok: false, reason: 'stopped' }
        const seen = s.keys[key]
        if (seen && !(seen.released && seen.envelopeHash === p.envelopeHash)) return { ok: false, reason: 'key-seen' }
        const grant = validGrant(s, accountId, repoId)
        if (!grant || grant.accountUserId !== p.accountUserId) return { ok: false, reason: 'no-grant' }
        if (revocationOf(s, accountId) !== p.revocation) return { ok: false, reason: 'changed-since-approval' }
        if (number !== undefined && !isLinked(s, accountId, repoId, number)) return { ok: false, reason: 'not-linked' }
        const duplicates = duplicatesOf(s, p.request, p.accountUserId).map((d) => d.key)
        // Only what the person was shown can be confirmed.
        if (duplicates.length && (!flags.confirmDuplicate || duplicates.some((d) => !p.shownDuplicates.includes(d)))) return { ok: false, reason: 'duplicate' }
        const approvalId = randomUUID()
        s.approvals = s.approvals.filter((x) => !(x.accountId === accountId && x.key === key))
        s.approvals.push({
          approvalId,
          accountId,
          key,
          envelopeHash: p.envelopeHash,
          currentHash: p.currentHash,
          accountUserId: p.accountUserId,
          repoId,
          visibility: p.repo.visibility,
          accountGeneration: p.accountGeneration,
          acknowledgedDuplicates: duplicates,
        })
        s.held = s.held.filter((h) => h.key !== key)
        return { ok: true, approvalId }
      })
      if (result.ok) prepared.delete(preparedId)
      return result
    },

    cancel(key) {
      for (const [id, p] of prepared) if (p.key === key) prepared.delete(id)
      update((s) => {
        bar(s, key)
        s.approvals = s.approvals.filter((a) => a.key !== key)
        const rec = Object.hasOwn(s.keys, key) ? s.keys[key] : undefined
        if (rec) delete rec.approval
      })
    },

    async prepareGrant(accountId, repoId) {
      return readForWindow(accountId, async (auth) => {
        const revocation = revocationOf(read(), accountId)
        const repo = await readGrantTarget(accountId, auth, repoId)
        const shown: PreparedGrant = {
          preparedId: randomUUID(),
          repo: { id: repoId, fullName: repo.full_name, visibility: repo.visibility, ownerType: repo.owner?.type ?? '' },
          accountUserId: auth.userId,
          accountGeneration: auth.generation,
        }
        preparedGrants.set(shown.preparedId, { ...structuredClone(shown), accountId, repoId, revocation, session: auth.session })
        return shown
      })
    },

    async confirmGrant(preparedId) {
      const p = preparedGrants.get(preparedId)
      preparedGrants.delete(preparedId) // one click, one use
      if (!p) throw new GitHubError('refused')
      const { accountId, repoId } = p
      return readForWindow(accountId, async (auth) => {
        const repo = await readGrantTarget(accountId, auth, repoId)
        const ownerType = repo.owner?.type ?? ''
        const differs = repo.full_name !== p.repo.fullName || repo.visibility !== p.repo.visibility || ownerType !== p.repo.ownerType
        if (differs || auth.userId !== p.accountUserId || auth.generation !== p.accountGeneration) throw new GitHubError('refused')
        const grant = update((s) => {
          if (isStopped(s) || !p.session.sameSignIn() || !auth.session.sameSignIn() || revocationOf(s, accountId) !== p.revocation) throw new GitHubError('refused')
          proveIn(s, accountId, auth.userId)
          // A new grant starts clean: nothing approved under the old one carries over.
          s.approvals = s.approvals.filter((x) => !sameRepo(accountId, repoId)(x))
          if (repo.visibility !== 'private') s.standing = s.standing.filter((x) => !sameRepo(accountId, repoId)(x))
          const made: Grant = {
            accountId,
            apiBase,
            accountUserId: auth.userId,
            clientId: auth.session.clientId,
            repoId,
            fullName: repo.full_name,
            ownerType,
            visibility: repo.visibility,
            grantedAt: iso(),
            generation: revocationOf(s, accountId),
          }
          s.grants = [...s.grants.filter((g) => !sameRepo(accountId, repoId)(g)), made]
          return made
        })
        // A write shown under the grant this one replaces is shown again.
        for (const [id, w] of prepared) if (w.request.accountId === accountId && argsOf(w.request).repoId === repoId) prepared.delete(id)
        return grant
      })
    },

    revoke(accountId, repoId) {
      takeBack(accountId, repoId)
    },

    grants: (accountId) => read().grants.filter((g) => g.accountId === accountId && validGrant(read(), accountId, g.repoId) !== undefined),

    async prepareLinkedIssues(accountId, repoId, numbers) {
      return readForWindow(accountId, async (auth) => {
        const grant = grantFor(read(), accountId, repoId, auth)
        const revocation = revocationOf(read(), accountId)
        const shown: PreparedLinkedIssues = {
          preparedId: randomUUID(),
          repo: { id: repoId, fullName: grant.fullName },
          issues: await readLinkTargets(accountId, auth, repoId, grant.fullName, numbers),
        }
        preparedLinks.set(shown.preparedId, { ...structuredClone(shown), accountId, repoId, revocation, session: auth.session })
        return shown
      })
    },

    async confirmLinkedIssues(preparedId) {
      const p = preparedLinks.get(preparedId)
      preparedLinks.delete(preparedId)
      if (!p) throw new GitHubError('refused')
      const { accountId, repoId } = p
      await readForWindow(accountId, async (auth) => {
        const grant = grantFor(read(), accountId, repoId, auth)
        if (grant.fullName !== p.repo.fullName) throw new GitHubError('refused')
        const numbers = p.issues.map((i) => i.number)
        const again = await readLinkTargets(accountId, auth, repoId, grant.fullName, numbers)
        if (again.some((issue, i) => issue.title !== p.issues[i]!.title)) throw new GitHubError('refused')
        update((s) => {
          stillGranted(s, accountId, repoId)
          if (!p.session.sameSignIn() || revocationOf(s, accountId) !== p.revocation) throw new GitHubError('refused')
          for (const number of numbers) if (!isLinked(s, accountId, repoId, number)) s.linked.push({ accountId, repoId, number })
        })
      })
    },

    removeLinkedIssue(accountId, repoId, number) {
      update((s) => void (s.linked = s.linked.filter((l) => !(sameRepo(accountId, repoId)(l) && l.number === number))))
    },

    linkedIssues: (accountId, repoId) =>
      read()
        .linked.filter(sameRepo(accountId, repoId))
        .map((l) => l.number),

    async addStanding(accountId, repoId, op) {
      if (!isSupported(op) || !STANDING_KINDS.has(op)) throw new GitHubError('refused')
      await readForWindow(accountId, async (auth) => {
        const granted = grantFor(read(), accountId, repoId, auth)
        const repo = await readRepoById(accountId, auth.session.accessToken, repoId)
        sameVisibility(granted, repo.visibility)
        update((s) => {
          if (stillGranted(s, accountId, repoId).visibility !== 'private' || repo.visibility !== 'private') throw new GitHubError('refused')
          if (!s.standing.some((x) => sameRepo(accountId, repoId)(x) && x.op === op)) s.standing.push({ accountId, repoId, op })
        })
      })
    },

    revokeStanding(accountId, repoId, op) {
      update((s) => void (s.standing = s.standing.filter((x) => !(sameRepo(accountId, repoId)(x) && x.op === op))))
    },

    stopAll() {
      stopRequested = true // holds even if it can't be saved
      owedStop = true
      forget()
      saveOwed()
    },

    resume() {
      // What is owed is applied first, so nothing revoked comes back.
      update((s) => void (s.stopped = false))
      stopRequested = false
    },

    abandonPending: abandon,

    held: (accountId) =>
      read()
        .held.filter((h) => h.accountId === accountId && !h.used)
        .map(({ key, envelopeHash: hash, reason, at }) => ({ key, envelopeHash: hash, reason, at })),

    takeHeld(key) {
      return update((s) => {
        const entry = s.held.find((h) => h.key === key && !h.used)
        if (entry) entry.used = true
        return entry !== undefined
      })
    },

    recovery: (key) => {
      const all = read().recovery
      return Object.hasOwn(all, key) ? all[key] : undefined
    },

    acknowledgeRecovery(key) {
      update((s) => void delete s.recovery[key])
    },

    async drain() {
      draining = true
      forget()
      // A job that hasn't started its fetch ends now, not sent, and is never sent later.
      abandon()
      const retryOwed = () => {
        if (!owing()) return
        try {
          saveOwed()
        } catch {
          // the marker, if it could be made, stops the next run
        }
      }
      retryOwed()
      const inFlight = [...live.values()].map((j) => j.result)
      let timer: ReturnType<typeof setTimeout> | undefined
      const gaveUp = new Promise<false>((r) => (timer = setTimeout(() => r(false), deps.drainMs ?? 2 * timeoutMs + 5000)))
      const done = await Promise.race([Promise.all(inFlight).then(() => true), gaveUp])
      clearTimeout(timer)
      retryOwed()
      return done && !owing()
    },
  }
}
