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
import { cleanOneLine } from '../tasks/remoteText'
import { envelope, envelopeHash, matchesCommentSnapshot, matchesMilestoneSnapshot, matchesSnapshot, normalState, parseWriteRequest, updatedFields, updatedMilestoneFields } from '../github/writeOps'
import type { Applied, CommentSnapshot, GitHubWriterLike, Held, IssueSnapshot, MilestoneSnapshot, NotSentReason, WriteArgs, WriteOp, WriteOutcome, WriteRequest, WriteState } from '../github/writeOps'
import { ISSUE_FIELDS_API_VERSION, parseDefs, parseValuesDetailed, planFields } from '../github/issueFields'
import type { FieldChange, FieldDef, FieldPlan, FieldScalar, FieldSet } from '../github/issueFields'
import { FETCH_TIMEOUT_MS, MAX_RESPONSE_BYTES, type GithubWriterPort, type WriterSession } from './githubBroker'
import type { WriteAudit } from './githubWriteAudit'
import { API, exchange, fillRoute, parseJson } from './githubWriteExchange'
import { START_GRACE_MS, WINDOW_MS } from './githubWriteLimits'
import type { Grant, StoredState, WriteStore } from './githubWriteStore'

export { WINDOW_MS, WRITE_CALL_TIMEOUT_MS } from './githubWriteLimits'

export const MAX_CANCELS_IN_A_ROW = 3
const CANCEL_BLOCK_MS = 60_000
/** How long a Send click's arm lasts: the page's save and the server's reads, then the request. */
export const ARM_MS = 30_000
/** No wait GitHub asks for is believed past this. */
const MAX_BLOCK_MS = 60 * 60_000
const REFRESH_EARLY_MS = 5 * 60_000
const MAX_LIST_PAGES = 10
const MAX_SEEN = 5000
const MAX_GRANT_REPOS = 100
/** Between the calls of one update: short gap to stay polite while avoiding multi-second stalls. */
const STEP_GAP_MS = 200

/** The check on the exact content of a write. Anything but { ok: true } refuses. */
export type ContentCheck = (request: WriteRequest) => Promise<{ ok: true; warnings: string[] } | { ok: false }>

/** Until the real checks exist, nothing with text or a label name can be sent. */
export const refuseAllContent: ContentCheck = async ({ args }) => {
  const a = args as { title?: unknown; body?: unknown; description?: unknown; label?: unknown; labels?: unknown[]; labelsAdd?: unknown[]; labelsRemove?: unknown[]; fields?: { value: unknown }[] }
  const plain =
    a.title === undefined &&
    a.body === undefined &&
    (a.description === undefined || a.description === null) &&
    a.label === undefined &&
    !a.labels?.length &&
    !a.labelsAdd?.length &&
    !a.labelsRemove?.length &&
    !a.fields?.some((f) => typeof f.value === 'string')
  return plain ? { ok: true, warnings: [] } : { ok: false }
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
  /** null for a create or milestone op. */
  issue: { number: number; title: string; state: 'open' | 'closed' } | null
  /** For milestone.update / milestone.delete: the milestone as GitHub holds it. */
  milestone?: { number: number; title: string; state: 'open' | 'closed' } | null
  /** The field, comment, or milestone being replaced/deleted, as GitHub holds it now; null for a create. */
  current: IssueSnapshot | CommentSnapshot | MilestoneSnapshot | null
  /** An existing issue GameGrid has not written to or created before. */
  newToGameGrid: boolean
  /** Labels the repo doesn't have: the add creates them. */
  newLabels?: string[]
  /** For an update that sets a milestone: its title as main read it. */
  milestoneTitle?: string
  /** The Issue Field values the write sets: the field's name, what it holds now, and the new value. */
  fieldChanges?: FieldChange[]
  /** What this Send leaves out, from the request: the window says so in its own fixed words. */
  held?: Held[]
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
  /**
   * Whether Issue Field values may be written (./fieldWrites.ts, main's own decision). Off: any request
   * carrying them is refused, whatever the server asked.
   */
  fieldWrites?: boolean
  contentCheck?: ContentCheck
  now?: () => number
  /** A clock the wall clock can't move. */
  monotonic?: () => number
  windowMs?: number
  timeoutMs?: number
  maxBytes?: number
  /** Waits between the calls of one update. */
  sleep?: (ms: number) => Promise<void>
  /** Whether there is real input no earlier call has used (src/desktop/inputRecency.ts take()): one arm per click or key. */
  takeInput?(): boolean
  /** One plain line for main's log when something unexpected stops a write: a fixed cause only, never a token, a name or any GitHub text. */
  log?: (line: string) => void
}

/** The answer to the Send click's arm. */
export type ArmAnswer = { ok: true } | { ok: false; reason: 'no-input' | 'cooling-down' | 'busy'; retryAt?: string }

export interface GithubWriter extends GitHubWriterLike {
  /**
   * The Send or Create click, before the page's own save and the server's reads, which can take longer than the
   * 2 s a click counts for. If a real click or key just happened (and none was used to arm already), no window
   * is open and the Cancel cooldown is off, the next write() within ARM_MS counts as started by that click.
   */
  arm(): ArmAnswer
  /** Drops the arm: the page was left, the window closed, the person signed out or a grant was revoked. */
  disarm(): void
  /** `signal`: the caller gave up. Nothing is sent after it aborts. */
  write(req: WriteRequest, signal?: AbortSignal): Promise<WriteOutcome>
  requestGrant(accountId: string, repoIds: number[], signal?: AbortSignal): Promise<{ granted: boolean }>
  /** The server process exited: whatever has not started sending is dropped. */
  abandonPending(): void
  /** For quit: refuses new calls and waits for a send in flight. false: it gave up waiting. */
  drain(): Promise<boolean>
}

// ------------------------------------------------------------------ the operations

type Args = Record<string, unknown>
interface Route {
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  path: string
  /** Fields are picked by name: only what the operation is for is ever sent. */
  body?(a: Args): Record<string, unknown>
}

const ISSUE = '/repos/{owner}/{repo}/issues/{number}'
const ISSUE_COMMENT = '/repos/{owner}/{repo}/issues/comments/{commentId}'
const MILESTONES = '/repos/{owner}/{repo}/milestones'
const MILESTONE = '/repos/{owner}/{repo}/milestones/{number}'

const toGithubDueOn = (dueOn: string | null | undefined): string | null | undefined =>
  dueOn === undefined ? undefined : dueOn === null ? null : `${dueOn}T23:59:59Z`

const fromGithubDueOn = (dueOn: string | null | undefined): string | null => {
  if (typeof dueOn !== 'string' || dueOn.length < 10) return null
  const day = dueOn.slice(0, 10)
  const t = Date.parse(`${day}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day ? day : null
}

const isMilestoneOp = (op: WriteOp): boolean => op === 'milestone.create' || op === 'milestone.update' || op === 'milestone.delete'

const milestoneBody = (a: Args): Record<string, unknown> => ({
  ...(a.title !== undefined ? { title: a.title } : {}),
  ...(a.state !== undefined ? { state: a.state } : {}),
  ...(a.description !== undefined ? { description: a.description ?? '' } : {}),
  ...(a.dueOn !== undefined ? { due_on: toGithubDueOn(a.dueOn as string | null) } : {}),
})

const ROUTES: Record<WriteOp, Route> = {
  'issue.create': { method: 'POST', path: '/repos/{owner}/{repo}/issues', body: (a) => ({ title: a.title, body: a.body, labels: a.labels, assignees: a.assignees }) },
  // Its calls are listed by callsFor(), one by one.
  'issue.update': { method: 'PATCH', path: ISSUE },
  'comment.create': { method: 'POST', path: `${ISSUE}/comments`, body: (a) => ({ body: a.body }) },
  'comment.update': { method: 'PATCH', path: ISSUE_COMMENT, body: (a) => ({ body: a.body }) },
  'comment.delete': { method: 'DELETE', path: ISSUE_COMMENT },
  'milestone.create': { method: 'POST', path: MILESTONES, body: milestoneBody },
  'milestone.update': { method: 'PATCH', path: MILESTONE, body: milestoneBody },
  'milestone.delete': { method: 'DELETE', path: MILESTONE },
}

const argsOf = (req: WriteRequest) => req.args as unknown as Args & { repoId: number; number?: number; commentId?: number }
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** One GitHub call of a write. Fields are picked by name: only what the operation is for is ever sent. */
interface Call {
  method: Route['method']
  path: string
  label?: string
  body?: Record<string, unknown>
  /** A 404 here means what was asked is already so (a label that is gone). */
  goneIsDone?: boolean
  /** Another API version than the default, for the issue-field routes. */
  version?: string
  /** A DELETE that clears this Issue Field: a 404 is only believed once a read shows it has no value. */
  fieldClear?: number
  /** GitHub's built-in status as a PATCH of its own, last: a refusal or a lost answer only leaves the status unsent. */
  statusCall?: boolean
  /** A create's second step: the path names the new issue, known only from the first answer. */
  afterCreate?: boolean
}

/** The calls that set Issue Field values: the whole set in one PUT, and a DELETE only to clear a field. */
function fieldCalls(plan: FieldPlan | undefined, afterCreate: boolean): Call[] {
  if (!plan) return []
  const path = `${ISSUE}/issue-field-values`
  const calls: Call[] = []
  if (plan.put) calls.push({ method: 'PUT', path, body: { issue_field_values: plan.put }, version: ISSUE_FIELDS_API_VERSION, afterCreate })
  for (const id of plan.clears) calls.push({ method: 'DELETE', path: `${path}/{label}`, label: String(id), goneIsDone: true, fieldClear: id, version: ISSUE_FIELDS_API_VERSION, afterCreate })
  return calls
}

/** The calls of a write, in order. An update goes fields first, then labels, then people. */
function callsFor(req: WriteRequest, plan?: FieldPlan): Call[] {
  if (req.op !== 'issue.update') {
    const route = ROUTES[req.op]
    const a = argsOf(req)
    // A create carries its field values in the same call (GitHub drops them silently when the owner has no issue fields: main reads them back).
    const withFields = req.op === 'issue.create' && plan?.put
    const withStatus = req.op === 'issue.create' && a.status !== undefined
    const hasBody = Boolean(route.body || withFields || withStatus)
    const first: Call = {
      method: route.method,
      path: route.path,
      label: String(a.label ?? ''),
      ...(hasBody ? { body: { ...route.body?.(a), ...(withFields ? { issue_field_values: plan.put } : {}), ...(withStatus ? { status: a.status } : {}) } } : {}),
      // Issue fields and statuses are on API version 2026-03-10.
      ...(withFields || withStatus ? { version: ISSUE_FIELDS_API_VERSION } : {}),
    }
    return [first]
  }
  const u = req.args as WriteArgs<'issue.update'>
  const fields: Record<string, unknown> = {}
  if (u.title !== undefined) fields.title = u.title
  if (u.body !== undefined) fields.body = u.body
  if (u.state !== undefined) {
    fields.state = u.state.state
    if (u.state.stateReason !== null) fields.state_reason = u.state.stateReason
  }
  if (u.milestone !== undefined) fields.milestone = u.milestone
  const calls: Call[] = []
  if (Object.keys(fields).length) calls.push({ method: 'PATCH', path: ISSUE, body: fields })
  if (u.labelsAdd.length) calls.push({ method: 'POST', path: ISSUE + '/labels', body: { labels: u.labelsAdd } })
  for (const label of u.labelsRemove) calls.push({ method: 'DELETE', path: ISSUE + '/labels/{label}', label, goneIsDone: true })
  if (u.assigneesAdd.length) calls.push({ method: 'POST', path: ISSUE + '/assignees', body: { assignees: u.assigneesAdd } })
  if (u.assigneesRemove.length) calls.push({ method: 'DELETE', path: ISSUE + '/assignees', body: { assignees: u.assigneesRemove } })
  // The least certain calls go last: if they fail, everything before them has landed and main reads what is there.
  calls.push(...fieldCalls(plan, false))
  // GitHub's built-in status, last and alone: after a reopen (which gives Backlog) and never able to block the rest.
  if (u.status !== undefined) calls.push({ method: 'PATCH', path: ISSUE, body: { status: u.status }, version: ISSUE_FIELDS_API_VERSION, statusCall: true })
  return calls
}

/** The server holds a field's text as one cleaned line (cleanOneLine, 256), so main compares it the same way: a number or a date as it is. */
const cleanedField = (v: FieldScalar | null): FieldScalar | null => (typeof v === 'string' ? cleanOneLine(v, 256) : v)

/** The fields an update changes, as GitHub holds them now. */
function snapshotOf(a: WriteArgs<'issue.update'>, issue: Issue, values?: Record<string, FieldScalar>): IssueSnapshot {
  const s: IssueSnapshot = {}
  for (const f of updatedFields(a)) {
    if (f === 'title') s.title = issue.title
    else if (f === 'body') s.body = issue.body ?? ''
    else if (f === 'state') s.state = normalState(issue.state, issue.state_reason) as IssueSnapshot['state']
    else if (f === 'milestone') s.milestone = issue.milestone?.title ?? null
    else if (f === 'labels') s.labels = issue.labels.map((l) => l.name)
    else if (f === 'assignees') s.assignees = issue.assignees.map((p) => p.login)
    else if (f === 'status') s.status = issue.status?.name ?? null
    else if (f === 'fields' && values) s.fields = Object.fromEntries((a.fields ?? []).map((x) => [String(x.fieldId), cleanedField(values[String(x.fieldId)] ?? null)]))
  }
  return s
}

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
  milestone: z.object({ number: z.number().int(), title: z.string() }).nullable().optional(),
  labels: z.array(z.object({ name: z.string() })),
  assignees: z.array(z.object({ login: z.string() })),
  pull_request: z.unknown().optional(),
  /** GitHub's built-in status (API version 2026-03-10): absent from older answers. */
  status: z.object({ name: z.string() }).nullable().optional(),
})
type Repo = z.infer<typeof repoSchema>
type Issue = z.infer<typeof issueSchema>

const commentSchema = z.object({
  id: z.number().int().positive(),
  body: z.string().nullable().optional(),
  user: z.object({ id: z.number().int().optional(), login: z.string() }).nullable().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  issue_url: z.string().optional(),
})
type Comment = z.infer<typeof commentSchema>

const appliedFromComment = (c: Comment, number?: number): Applied => ({
  ...(number !== undefined ? { number } : {}),
  commentId: c.id,
  commentBody: c.body ?? '',
  commentAuthor: c.user?.login ?? '',
  ...(c.created_at ? { commentCreatedAt: c.created_at } : {}),
  ...(c.updated_at ? { commentUpdatedAt: c.updated_at } : {}),
})

const milestoneSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  description: z.string().nullable().optional(),
  due_on: z.string().nullable().optional(),
  state: z.enum(['open', 'closed']),
})
type RemoteMilestoneObj = z.infer<typeof milestoneSchema>

const milestoneSnapshotOf = (m: RemoteMilestoneObj, fields?: readonly (keyof MilestoneSnapshot)[]): MilestoneSnapshot => {
  const full: MilestoneSnapshot = {
    title: m.title,
    description: m.description ?? null,
    dueOn: fromGithubDueOn(m.due_on),
    state: m.state,
  }
  if (!fields) return full
  const out: MilestoneSnapshot = {}
  for (const f of fields) out[f] = full[f] as never
  return out
}

const appliedFromMilestone = (m: RemoteMilestoneObj): Applied => ({
  milestoneNumber: m.number,
  milestoneTitle: m.title,
  milestoneDescription: m.description ?? null,
  milestoneDueOn: fromGithubDueOn(m.due_on),
  milestoneState: m.state,
})

const userSchema = z.object({ id: z.number().int(), login: z.string().min(1).max(100) })
const installationsSchema = z.object({
  installations: z.array(z.object({ account: z.object({ login: z.string() }), permissions: z.object({ issues: z.string().optional() }) })),
})

const appliedFrom = (i: Issue): Applied => ({
  ...(i.status !== undefined ? { status: i.status?.name ?? null } : {}),
  number: i.number,
  title: i.title,
  body: i.body ?? '',
  state: i.state,
  stateReason: i.state_reason ?? null,
  labels: i.labels.map((l) => l.name),
  assignees: i.assignees.map((a) => a.login),
})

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
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const apiBase = port.mockBase ?? API
  const disabled = deps.e2e && !port.mockBase
  const exchangeDeps = { fetch: deps.fetch, timeoutMs, maxBytes: deps.maxBytes ?? MAX_RESPONSE_BYTES, mockBase: port.mockBase }

  let active: Active | undefined
  let draining = false
  /** A revocation that could not be saved, perhaps by an earlier run: see readable(). */
  let unsavedRevocation = store.hasStopMarker()
  let cancels = 0
  let cancelBlockedUntil = 0
  /** The Send click's arm: one slot, on the monotonic clock. 0: not armed. */
  let armedUntil = 0
  /** Short-lived continuation permit minted after a real modal Send click so multi-write batches don't abort with no-input. */
  let continuationUntil = 0
  let continuationAccount = ''
  const CONTINUATION_MS = 10_000

  function clearContinuation(): void {
    continuationUntil = 0
    continuationAccount = ''
  }

  function spendContinuation(accountId: string): boolean {
    const ok = continuationUntil > 0 && monotonic() <= continuationUntil && continuationAccount === accountId
    clearContinuation()
    return ok
  }

  function arm(): ArmAnswer {
    armedUntil = 0
    clearContinuation()
    if (active) return { ok: false, reason: 'busy' }
    if (monotonic() < cancelBlockedUntil) return { ok: false, reason: 'cooling-down', retryAt: new Date(now() + (cancelBlockedUntil - monotonic())).toISOString() }
    if (!deps.takeInput?.()) return { ok: false, reason: 'no-input' }
    armedUntil = monotonic() + ARM_MS
    return { ok: true }
  }

  /** write() calls this as it arrives, for every request: the arm is spent whether it is used or the request is refused. */
  function spendArm(): boolean {
    const armed = armedUntil > 0 && monotonic() <= armedUntil
    armedUntil = 0
    return armed
  }
  /** When GitHub asked us to wait until, by account, on the wall clock. */
  const blockedUntil = new Map<string, number>()
  /** Counts revocations, so a grant window can't save over one. */
  let revocations = 0

  // ---------------------------------------------------------------- the store

  /**
   * null: the store can't be used, and nothing is written. Never treated as empty. After a
   * revocation that couldn't be saved, it is used again only once every grant has been removed
   * on disk: stricter than what was asked, and a new grant needs main's window.
   */
  function readable(): StoredState | null {
    try {
      if (unsavedRevocation) {
        store.update((s) => void (s.grants = []))
        store.clearStopMarker()
        unsavedRevocation = false
      }
      return store.read()
    } catch {
      return null
    }
  }

  /** A change that takes permission away. If it can't be saved, nothing is written, now or after a restart, until readable() has removed every grant. */
  function takeAway(change: (s: StoredState) => void): void {
    try {
      store.update(change)
    } catch (e) {
      unsavedRevocation = true
      try {
        store.markStop()
      } catch {
        // nothing can be written: it holds for this run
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
    armedUntil = 0 // a revoked grant or a signed-out account leaves nothing armed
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

  const headers = (token: string, version = '2022-11-28'): Record<string, string> => ({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': version,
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
  async function get(accountId: string, token: string, template: string, values: Record<string, string | number> = {}, query = '', version?: string) {
    const url = fillRoute(template, values)
    const out = await exchange(exchangeDeps, url.href + query, { method: 'GET', headers: headers(token, version) })
    if (out.phase !== 'response') throw stop('offline')
    if (out.status === 401) throw new Unauthorized(token)
    const until = limitedUntil(out.status, out.headers, out.text)
    if (until !== undefined) throw new Stop(rateLimited(accountId, until))
    return { status: out.status, json: out.status === 200 ? parseJson(out.text) : undefined }
  }

  /** Said once to main's log; a failing log never changes the answer. */
  function diagnose(cause: string): void {
    try {
      deps.log?.(`github write not sent: ${cause}`)
    } catch {
      // the answer stands
    }
  }

  function readFailure(status: number, missing: NotSentReason = 'no-permission'): Stop {
    if (status >= 300 && status < 400) return stop('moved')
    if (status === 404 || status === 410) return stop(missing)
    if (status === 403) return stop('no-permission')
    // GitHub answered, but not in a way main can use (a reply it can't read, or a refusal it didn't expect): not "offline".
    if (status >= 200 && status < 500 && status !== 408 && status !== 429) {
      diagnose(`a ${status} reply main could not use`)
      return stop('invalid')
    }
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
    const res = await get(accountId, token, ISSUE, { ...repoValues(fullName), number }, '', ISSUE_FIELDS_API_VERSION)
    const issue = issueSchema.safeParse(res.json)
    if (!issue.success || issue.data.number !== number) throw readFailure(res.status, 'not-found')
    if (issue.data.pull_request !== undefined) throw stop('invalid') // never a pull request
    return issue.data
  }

  async function readComment(accountId: string, token: string, fullName: string, id: number): Promise<Comment> {
    const res = await get(accountId, token, ISSUE_COMMENT, { ...repoValues(fullName), commentId: id })
    const comment = commentSchema.safeParse(res.json)
    if (!comment.success || comment.data.id !== id) throw readFailure(res.status, 'not-found')
    return comment.data
  }

  async function readMilestone(accountId: string, token: string, fullName: string, number: number): Promise<RemoteMilestoneObj> {
    const res = await get(accountId, token, MILESTONE, { ...repoValues(fullName), number })
    const m = milestoneSchema.safeParse(res.json)
    if (!m.success || m.data.number !== number) throw readFailure(res.status, 'not-found')
    return m.data
  }

  async function findMilestoneByTitle(accountId: string, token: string, fullName: string, title: string): Promise<RemoteMilestoneObj | null> {
    const want = title.trim().toLowerCase()
    for (let page = 1; page <= MAX_LIST_PAGES; page++) {
      const res = await get(accountId, token, MILESTONES, repoValues(fullName), `?state=all&per_page=100&page=${page}`)
      const items = z.array(milestoneSchema).safeParse(res.json)
      if (!items.success) return null
      const found = items.data.find((m) => m.title.trim().toLowerCase() === want)
      if (found) return found
      if (items.data.length < 100) break
    }
    return null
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

  /** Which of these label names the repo lacks, ignoring case (GitHub treats "Bug" and "bug" as one label). */
  async function missingLabels(accountId: string, token: string, fullName: string, names: string[]): Promise<string[]> {
    const have = new Set<string>()
    for (let page = 1; page <= MAX_LIST_PAGES; page++) {
      const res = await get(accountId, token, '/repos/{owner}/{repo}/labels', repoValues(fullName), '?per_page=100&page=' + page)
      const items = z.array(z.object({ name: z.string() })).safeParse(res.json)
      if (!items.success) throw readFailure(res.status)
      for (const item of items.data) have.add(item.name.toLowerCase())
      if (items.data.length < 100) return names.filter((n) => !have.has(n.toLowerCase()))
    }
    throw stop('invalid') // too many labels to know which are new
  }

  /** The title of the repo's milestone with this number. A number it doesn't have is refused. */
  async function milestoneTitleOf(accountId: string, token: string, fullName: string, number: number): Promise<string> {
    for (let page = 1; page <= MAX_LIST_PAGES; page++) {
      const res = await get(accountId, token, '/repos/{owner}/{repo}/milestones', repoValues(fullName), '?state=all&per_page=100&page=' + page)
      const items = z.array(z.object({ number: z.number().int(), title: z.string() })).safeParse(res.json)
      if (!items.success) throw readFailure(res.status)
      const found = items.data.find((m) => m.number === number)
      if (found) return found.title
      if (items.data.length < 100) break
    }
    throw stop('invalid')
  }

  // ---------------------------------------------------------------- who is writing

  /** The owner's Issue Field definitions (org first when org-owned, falling back to personal on 404). */
  async function readDefs(accountId: string, token: string, repo?: Repo): Promise<Map<number, FieldDef>> {
    const owner = repo?.full_name.split('/')[0]
    const isOrg = repo?.owner?.type === 'Organization' && owner && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner)
    let res = isOrg
      ? await get(accountId, token, '/orgs/{owner}/issue-fields', { owner }, '?per_page=100', ISSUE_FIELDS_API_VERSION)
      : await get(accountId, token, '/user/issue-fields', {}, '?per_page=100', ISSUE_FIELDS_API_VERSION)
    if (isOrg && res.status === 404) {
      res = await get(accountId, token, '/user/issue-fields', {}, '?per_page=100', ISSUE_FIELDS_API_VERSION)
    }
    if (res.status !== 200) throw readFailure(res.status, 'invalid')
    const defs = parseDefs(res.json)
    if (!defs) throw stop('invalid')
    return defs
  }

  /** An issue's Issue Field values by field id, and how many values it holds that main can't read. */
  async function readFieldState(accountId: string, token: string, fullName: string, number: number): Promise<{ values: Record<string, FieldScalar>; unread: number }> {
    const res = await get(accountId, token, `${ISSUE}/issue-field-values`, { ...repoValues(fullName), number }, '?per_page=100', ISSUE_FIELDS_API_VERSION)
    if (res.status !== 200) throw readFailure(res.status, 'invalid')
    const state = parseValuesDetailed(res.json)
    if (!state) throw stop('invalid')
    return state
  }

  async function readFieldValues(accountId: string, token: string, fullName: string, number: number): Promise<Record<string, FieldScalar>> {
    return (await readFieldState(accountId, token, fullName, number)).values
  }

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
    const issue = !isMilestoneOp(op) && a.number !== undefined ? await readIssue(accountId, token, repo.full_name, a.number) : null
    let milestone: RemoteMilestoneObj | null = null
    let current: IssueSnapshot | CommentSnapshot | MilestoneSnapshot | null
    let milestoneTitle: string | undefined
    // Issue Field values: main reads the owner's definitions and the issue's values, and checks every id, option and kind.
    let plan: FieldPlan | undefined
    let fieldValues: Record<string, FieldScalar> | undefined
    const sets = (req.args as { fields?: FieldSet[] }).fields ?? []
    if (sets.length) {
      const defs = await readDefs(accountId, token, repo)
      const held = op === 'issue.create' ? { values: {}, unread: 0 } : await readFieldState(accountId, token, repo.full_name, a.number as number)
      fieldValues = held.values
      // A PUT replaces every value: with one main can't read, nothing is sent (see planFields).
      plan = planFields(defs, held.values, sets, held.unread)
      if (!plan) throw stop('invalid')
    }
    if (op === 'issue.update') {
      const u = req.args as WriteArgs<'issue.update'>
      current = snapshotOf(u, issue!, fieldValues)
      if (!matchesSnapshot(u, (req.expected as { snapshot: IssueSnapshot }).snapshot, current)) throw new Stop({ kind: 'conflict', current })
      if (typeof u.milestone === 'number') milestoneTitle = await milestoneTitleOf(accountId, token, repo.full_name, u.milestone)
    } else if (op === 'comment.update' || op === 'comment.delete') {
      const comment = await readComment(accountId, token, repo.full_name, a.commentId as number)
      if (comment.issue_url && !comment.issue_url.endsWith(`/issues/${a.number}`)) throw stop('invalid')
      if (!comment.user || (comment.user.id !== undefined && comment.user.id !== auth.userId)) throw stop('no-permission')
      const commentSnap: CommentSnapshot = { body: comment.body ?? '' }
      current = commentSnap
      if (!matchesCommentSnapshot((req.expected as { comment: CommentSnapshot }).comment, commentSnap)) throw new Stop({ kind: 'conflict', current: commentSnap })
    } else if (op === 'milestone.update') {
      const u = req.args as WriteArgs<'milestone.update'>
      milestone = await readMilestone(accountId, token, repo.full_name, u.number)
      const fields = updatedMilestoneFields(u)
      const mSnap = milestoneSnapshotOf(milestone, fields)
      current = mSnap
      if (!matchesMilestoneSnapshot(fields, (req.expected as { milestone: MilestoneSnapshot }).milestone, mSnap)) {
        throw new Stop({ kind: 'conflict', current: mSnap })
      }
    } else if (op === 'milestone.delete') {
      const d = req.args as WriteArgs<'milestone.delete'>
      milestone = await readMilestone(accountId, token, repo.full_name, d.number)
      const mSnap = milestoneSnapshotOf(milestone)
      current = mSnap
      if (!matchesMilestoneSnapshot(['title'], (req.expected as { milestone: MilestoneSnapshot }).milestone, mSnap)) {
        throw new Stop({ kind: 'conflict', current: mSnap })
      }
    } else {
      current = null // a create writes no existing field, comment, or milestone (the parser already requires expected null)
    }
    const people = op === 'issue.create' ? (a.assignees as string[]) : op === 'issue.update' ? (a.assigneesAdd as string[]) : []
    if (people.length && !(await listHas(accountId, token, repo.full_name, 'assignees', people))) throw stop('invalid')
    // A create or an update may create labels: the window says which are new.
    let newLabels: string[] = []
    const labelNames = op === 'issue.create' ? (a.labels as string[]) : op === 'issue.update' ? (a.labelsAdd as string[]) : []
    if (labelNames.length) newLabels = await missingLabels(accountId, token, repo.full_name, labelNames)
    if (op === 'issue.update' && callsFor(req, plan).length === 0) {
      diagnose('nothing to send: the update holds no change')
      throw stop('nothing')
    }
    if (!auth.session.sameSignIn()) throw stop('signed-out')
    return { repo, issue, milestone, current, newLabels, milestoneTitle, plan }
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
      number: a.number ?? applied?.number ?? applied?.milestoneNumber ?? null,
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

  /** Main's read of the field, comment, or milestone after an answer was lost, if it can make one. */
  async function afterLost(req: WriteRequest, auth: Auth, fullName: string): Promise<WriteOutcome> {
    const a = argsOf(req)
    const { number, commentId } = a
    try {
      if (req.op === 'milestone.create' && auth.session.sameSignIn()) {
        const found = await findMilestoneByTitle(req.accountId, auth.session.accessToken, fullName, String(a.title ?? ''))
        if (found) return { kind: 'unknown', current: milestoneSnapshotOf(found) }
        return { kind: 'unknown' }
      }
      if ((req.op === 'milestone.update' || req.op === 'milestone.delete') && number !== undefined && auth.session.sameSignIn()) {
        const m = await readMilestone(req.accountId, auth.session.accessToken, fullName, number)
        return { kind: 'unknown', current: milestoneSnapshotOf(m) }
      }
      if ((req.op === 'comment.update' || req.op === 'comment.delete') && commentId !== undefined && auth.session.sameSignIn()) {
        const c = await readComment(req.accountId, auth.session.accessToken, fullName, commentId)
        return { kind: 'unknown', current: { body: c.body ?? '' } }
      }
      if (number !== undefined && auth.session.sameSignIn()) {
        const issue = await readIssue(req.accountId, auth.session.accessToken, fullName, number)
        const values = (req.args as { fields?: unknown[] }).fields?.length ? await readFieldValues(req.accountId, auth.session.accessToken, fullName, number).catch(() => undefined) : undefined
        if (req.op === 'issue.update') return { kind: 'unknown', current: snapshotOf(req.args as WriteArgs<'issue.update'>, issue, values) }
      }
    } catch {
      // the page reads for itself
    }
    return { kind: 'unknown' }
  }

  /** What GitHub holds after a 2xx. Never turns a sent write into anything else. */
  async function readBack(req: WriteRequest, auth: Auth, fullName: string, text: string | undefined): Promise<Applied> {
    const a = argsOf(req)
    if (req.op === 'milestone.delete') {
      return { milestoneNumber: a.number, deleted: true }
    }
    if (req.op === 'milestone.create' || req.op === 'milestone.update') {
      const parsed = milestoneSchema.safeParse(parseJson(text))
      const num = a.number ?? (parsed.success ? parsed.data.number : undefined)
      if (num === undefined) return { unverified: true }
      try {
        if (auth.session.sameSignIn()) return appliedFromMilestone(await readMilestone(req.accountId, auth.session.accessToken, fullName, num))
      } catch {
        // fall back to the write's own answer
      }
      return parsed.success && parsed.data.number === num ? { ...appliedFromMilestone(parsed.data), unverified: true } : { milestoneNumber: num, unverified: true }
    }
    if (req.op === 'comment.delete') {
      return { number: a.number, commentId: a.commentId, deleted: true }
    }
    if (req.op === 'comment.create' || req.op === 'comment.update') {
      const parsed = commentSchema.safeParse(parseJson(text))
      const cid = a.commentId ?? (parsed.success ? parsed.data.id : undefined)
      if (cid === undefined) return { number: a.number, unverified: true }
      try {
        if (auth.session.sameSignIn()) return appliedFromComment(await readComment(req.accountId, auth.session.accessToken, fullName, cid), a.number)
      } catch {
        // fall back to the write's own answer
      }
      return parsed.success && parsed.data.id === cid ? { ...appliedFromComment(parsed.data, a.number), unverified: true } : { number: a.number, commentId: cid, unverified: true }
    }
    const parsed = issueSchema.safeParse(parseJson(text))
    const number = a.number ?? (parsed.success ? parsed.data.number : undefined)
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
    const { number, commentId } = argsOf(req)
    try {
      if (isMilestoneOp(req.op)) {
        if ((req.op === 'milestone.update' || req.op === 'milestone.delete') && number !== undefined && auth.session.sameSignIn()) {
          await readMilestone(req.accountId, auth.session.accessToken, fullName, number)
        }
        return notSent('no-permission')
      }
      if (number !== undefined && auth.session.sameSignIn()) {
        const issue = await readIssue(req.accountId, auth.session.accessToken, fullName, number)
        if (issue.locked) return notSent('locked')
      }
      if ((req.op === 'comment.update' || req.op === 'comment.delete') && commentId !== undefined && auth.session.sameSignIn()) {
        await readComment(req.accountId, auth.session.accessToken, fullName, commentId)
      }
    } catch (e) {
      if (e instanceof Stop && e.outcome.kind === 'not_sent' && e.outcome.reason === 'not-found') return e.outcome
    }
    return notSent('no-permission')
  }

  /** The status decides once headers are in. */
  async function answered(req: WriteRequest, auth: Auth, fullName: string, before: IssueSnapshot | CommentSnapshot | MilestoneSnapshot | null, res: { status: number; headers: Headers; text: string | undefined }): Promise<WriteOutcome> {
    const { status } = res
    if (status >= 200 && status < 300) return { kind: 'sent', applied: await readBack(req, auth, fullName, res.text), before }
    if (status >= 300 && status < 400) return notSent('moved')
    const until = limitedUntil(status, res.headers, res.text)
    if (until !== undefined) return rateLimited(req.accountId, until)
    if (status < 400 || status >= 500 || status === 408) return afterLost(req, auth, fullName)
    if (status === 403 || status === 404 || status === 410) return classify(req, auth, fullName)
    diagnose(`a ${status} refusal`)
    return notSent('invalid')
  }

  /** After Send: everything again, then the one fetch. Throws Stop or Unauthorized if nothing was sent. */
  async function send(job: Active, req: WriteRequest, shown: string, auth: Auth): Promise<WriteOutcome> {
    // What the window showed is what is sent, as the same user.
    if (envelope(req, { apiBase, accountUserId: auth.userId }) !== shown) throw stop('signed-out')
    const { repo, issue, current, plan } = await look(job, req, auth)

    // From here to the fetch nothing is awaited.
    const a = argsOf(req)
    grantFor(wanted(job), req.accountId, a.repoId, auth)
    if (!auth.session.sameSignIn() || !auth.session.isCurrent()) throw stop('signed-out')
    const waiting = owedWait(req.accountId)
    if (waiting) throw new Stop(waiting)
    const calls = callsFor(req, plan)
    const planned = calls.map((c) => ({
      c,
      // A create's field calls name the new issue, known from the first answer.
      url: c.afterCreate ? undefined : fillRoute(c.path, { ...repoValues(repo.full_name), number: a.number ?? '', commentId: a.commentId ?? '', label: c.label ?? '' }),
      body: c.body ? JSON.stringify(c.body) : undefined,
    }))
    try {
      log(req, auth.userId, 'intent', 'intent')
      if (issue) remember(req.accountId, a.repoId, issue.number)
    } catch {
      throw stop('stopped')
    }
    job.sending = true
    let token = auth.session.accessToken
    // Whoever reads back after a mid-update renewal must use the renewed token.
    let reader: Auth = auth
    const fetchCall = (p: (typeof planned)[number], url: URL) =>
      exchange(exchangeDeps, url.href, { method: p.c.method, headers: { ...headers(token, p.c.version), ...(p.body ? { 'Content-Type': 'application/json' } : {}) }, body: p.body })

    let outcome: WriteOutcome | undefined
    let lastText: string | undefined
    let createText: string | undefined
    const unconfirmedClears: number[] = []
    let statusFailed = false
    let created: number | undefined
    // After a create, a lost field call leaves an issue that exists: sent, with the fields not confirmed.
    const lost = async (i: number): Promise<WriteOutcome> =>
      req.op === 'issue.create' && i > 0 ? { kind: 'sent', applied: { ...(await readBack(req, reader, repo.full_name, createText)), fieldsUnsent: true }, before: null } : afterLost(req, reader, repo.full_name)
    try {
      for (let i = 0; i < planned.length && !outcome; i++) {
        const p = planned[i]!
        // The calls of one confirmed update go one after another, with a gap between them.
        if (i > 0) await sleep(STEP_GAP_MS)
        const url = p.url ?? (created === undefined ? undefined : fillRoute(p.c.path, { ...repoValues(repo.full_name), number: created, label: p.c.label ?? '' }))
        if (!url) {
          outcome = await lost(i) // the first answer did not name the new issue
          break
        }
        let res = await fetchCall(p, url)
        if (res.phase === 'response' && res.status === 401) {
          if (i === 0) {
            job.sending = false
            logResult(req, auth.userId, 'not_sent:unauthorized')
            throw new Unauthorized(token)
          }
          // Something already landed: renew the sign-in once and go on with this call, or stop as unknown.
          const refreshed = await port.refresh(req.accountId, token)
          const session = refreshed === 'ok' ? await port.session(req.accountId) : null
          if (!session || !auth.session.sameSignIn()) {
            outcome = await lost(i)
            break
          }
          token = session.accessToken
          reader = { ...auth, session }
          res = await fetchCall(p, url)
        }
        if (p.c.statusCall && i > 0 && !(res.phase === 'response' && res.status >= 200 && res.status < 300)) {
          // Refused, or the answer was lost: everything before it was sent, so only the status is in doubt. The read below says whether it landed.
          if (res.phase === 'response') {
            const until = limitedUntil(res.status, res.headers, res.text)
            if (until !== undefined) rateLimited(req.accountId, until)
          }
          statusFailed = true
          diagnose(res.phase === 'response' ? `the status was refused with ${res.status}` : 'the status call got no answer')
          continue
        }
        if (res.phase === 'not_sent') outcome = i === 0 ? notSent('offline') : await lost(i)
        else if (res.phase === 'unknown') outcome = await lost(i)
        else if (res.status >= 200 && res.status < 300) {
          lastText = res.text
          if (i === 0 && req.op === 'issue.create') {
            createText = res.text
            created = issueSchema.safeParse(parseJson(res.text)).data?.number
          }
        }
        // A label already gone is what was asked, whichever call it is.
        else if (res.status === 404 && p.c.goneIsDone) {
          // The next call goes on; a field that was to be cleared is checked by a read below.
          if (p.c.fieldClear !== undefined) unconfirmedClears.push(p.c.fieldClear)
        }
        else if (i === 0) outcome = await answered(req, reader, repo.full_name, current, res)
        else {
          const until = limitedUntil(res.status, res.headers, res.text)
          if (until !== undefined) rateLimited(req.accountId, until)
          // Anything but a success after the first call is unknown: something landed.
          outcome = await lost(i)
        }
      }
      if (!outcome && unconfirmedClears.length) {
        let stillHeld = true
        try {
          if (reader.session.sameSignIn()) {
            const values = await readFieldValues(req.accountId, reader.session.accessToken, repo.full_name, a.number as number)
            stillHeld = unconfirmedClears.some((id) => String(id) in values)
          }
        } catch {
          // not confirmed
        }
        if (stillHeld) outcome = await afterLost(req, reader, repo.full_name)
      }
      outcome ??= { kind: 'sent', applied: await readBack(req, reader, repo.full_name, req.op === 'issue.create' ? createText : lastText), before: current }
      // GitHub's built-in status: unsent if it was ignored or refused (the rest of the Send stands).
      const wantStatus = (req.args as { status?: string }).status
      if (wantStatus !== undefined && outcome.kind === 'sent') {
        if (outcome.applied.unverified) {
          if (statusFailed) outcome.applied.statusUnsent = true
        } else if (outcome.applied.status !== wantStatus) outcome.applied.statusUnsent = true
      }
      // What GitHub holds for the fields that were set, for the page to show.
      const setIds = (req.args as { fields?: FieldSet[] }).fields ?? []
      if (outcome.kind === 'sent' && setIds.length && !outcome.applied.fieldsUnsent && outcome.applied.number !== undefined && reader.session.sameSignIn()) {
        try {
          const values = await readFieldValues(req.accountId, reader.session.accessToken, repo.full_name, outcome.applied.number)
          outcome.applied.fields = Object.fromEntries(setIds.map((x) => [String(x.fieldId), values[String(x.fieldId)] ?? null]))
          // GitHub drops a create's field values silently when the owner has no issue fields: a value not there is not set.
          if (req.op === 'issue.create' && setIds.some((x) => x.value !== null && values[String(x.fieldId)] !== x.value)) outcome.applied.fieldsUnsent = true
        } catch {
          // sent all the same; the page reads for itself
          if (req.op === 'issue.create') outcome.applied.fieldsUnsent = true
        }
      }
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

  /** A Cancel in either window. Too many in a row and no window opens for a minute. */
  function countCancel(): void {
    clearContinuation()
    if (++cancels >= MAX_CANCELS_IN_A_ROW) {
      cancels = 0
      cancelBlockedUntil = monotonic() + CANCEL_BLOCK_MS
    }
  }

  async function confirmAndSend(job: Active, req: WriteRequest): Promise<WriteOutcome> {
    const { accountId, op } = req
    const a = argsOf(req)
    const checked = await contentCheck(structuredClone(req)).catch(() => ({ ok: false as const }))
    if (checked.ok !== true) return notSent('invalid')

    const view = await signedIn(job, async (auth): Promise<WriteView> => {
      const { repo, issue, milestone, current, newLabels, milestoneTitle, plan } = await look(job, req, auth)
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
        ...(milestone ? { milestone: { number: milestone.number, title: milestone.title, state: milestone.state } } : {}),
        current,
        newLabels,
        ...(milestoneTitle !== undefined ? { milestoneTitle } : {}),
        ...(plan ? { fieldChanges: plan.changes } : {}),
        ...(req.held?.length ? { held: structuredClone(req.held) } : {}),
        newToGameGrid: issue !== null && !seen.some((x) => x.accountId === accountId && x.repoId === a.repoId && x.number === issue.number),
        warnings: checked.warnings,
        envelope: envelope(req, { apiBase, accountUserId: auth.userId }),
      }
    })

    wanted(job)
    const clicked = await windowAnswer(job, (signal) => windows.confirmWrite(structuredClone(view), signal))
    if (clicked !== 'send') {
      countCancel()
      return notSent('cancelled')
    }
    cancels = 0
    const outcome = await signedIn(job, (auth) => send(job, req, view.envelope, auth))
    if (outcome.kind === 'sent') {
      continuationUntil = monotonic() + CONTINUATION_MS
      continuationAccount = req.accountId
    } else {
      clearContinuation()
    }
    return outcome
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
    arm,

    disarm() {
      armedUntil = 0
      clearContinuation()
    },

    async write(raw, caller) {
      const armed = spendArm()
      let req: WriteRequest
      try {
        req = parseWriteRequest(raw)
      } catch (e) {
        clearContinuation()
        // An update that changes nothing asks GitHub for nothing: that is not a value GitHub refused.
        if (e instanceof z.ZodError && e.issues.length === 1 && e.issues[0]!.message === 'an update changes something') {
          diagnose('nothing to send: the update holds no change')
          return notSent('nothing')
        }
        return notSent('invalid')
      }
      const continued = !armed && spendContinuation(req.accountId)
      if (!deps.fieldWrites && ((argsOf(req) as { fields?: unknown[] }).fields?.length ?? 0) > 0) return notSent('invalid')
      if (disabled || !readable()) return notSent('stopped')
      if (draining) return notSent('cancelled')
      // Checked when the request arrives, before any read.
      // An armed click or a modal-confirmed continuation stands for the real input; without one, input must be within the last 2 s.
      if (active) return notSent('busy')
      if (monotonic() < cancelBlockedUntil) return notSent('cooling-down', new Date(now() + (cancelBlockedUntil - monotonic())).toISOString())
      if (!armed && !continued && !deps.inputRecently()) return notSent('no-input')
      const waiting = owedWait(req.accountId)
      if (waiting) return waiting
      return alone(req.accountId, [argsOf(req).repoId], caller, async (job) => {
        try {
          return await confirmAndSend(job, req)
        } catch (e) {
          // Nothing below throws a Stop once a fetch of the write has started.
          if (e instanceof Stop) return e.outcome
          if (job.sending) return { kind: 'unknown' }
          // Only a failure to reach GitHub is "offline". Anything else that went wrong before the write says what it was.
          const kind = e instanceof GitHubError ? e.kind : undefined
          diagnose(`unexpected ${e instanceof Error ? e.name : typeof e}${kind ? ` (${kind})` : ''}`)
          return notSent(kind === 'store_unavailable' ? 'stopped' : kind === 'unauthorized' ? 'signed-out' : kind === 'network' ? 'offline' : 'invalid')
        }
      })
    },

    async requestGrant(accountId, repoIds, caller) {
      const refused = { granted: false }
      const ids = z.array(z.number().int().positive()).min(1).max(MAX_GRANT_REPOS).safeParse(repoIds)
      if (!ids.success || typeof accountId !== 'string' || !accountId) return refused
      if (disabled || draining || !readable() || active || monotonic() < cancelBlockedUntil || !deps.inputRecently()) return refused
      const unique = [...new Set(ids.data)]
      return alone(accountId, unique, caller, async (job) => {
        try {
          const before = revocations
          const read = (auth: Auth) => readGrant(accountId, unique, auth)
          const shown = await signedIn(job, read)
          wanted(job)
          if (!(await windowAnswer(job, (signal) => windows.confirmGrant(structuredClone(shown.view), signal)))) {
            countCancel()
            return refused
          }
          cancels = 0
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
      armedUntil = 0
      clearContinuation()
      revokeNow(accountId, repoId, 'no-grant')
    },

    async state(accountId): Promise<WriteState> {
      const s = disabled ? null : readable()
      if (!s) return { stopped: true, repoIds: [] }
      return { stopped: false, repoIds: s.grants.filter((g) => g.accountId === accountId && g.apiBase === apiBase).map((g) => g.repoId) }
    },

    abandonPending() {
      clearContinuation()
      abortActive('cancelled')
    },

    async drain() {
      draining = true
      clearContinuation()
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
