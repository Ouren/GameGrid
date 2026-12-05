/**
 * The GitHub provider, read mode (docs/contracts/tasks-t2.md §3), over the main-process broker: the
 * server never sees a token. Every response is checked with zod; anything unexpected is a
 * ProviderError('corrupt'), never a crash. Nothing here logs remote text.
 */
import { z } from 'zod'

import { githubAvatarFetchUrl } from '../../github/avatarUrl'
import { ACCEPTED_PERMISSIONS_HEADER } from '../../github/broker'
import { REPO_PART, isRepoName } from '../refs'
import { TASK_LIMITS } from '../constants'
import { isYmd } from '../dates'
import { capUtf8, cleanOneLine, cleanText, sliceWhole } from '../remoteText'
import { ProviderError } from './types'
import { githubDescriptor } from './tracker'
import type {
  BrokerResponse,
  CommentGetResult,
  CommentsPage,
  GetResult,
  GithubBrokerLike,
  IssueEventsResult,
  PullChecksState,
  PullLifecycleState,
  PullReviewState,
  PullStateResult,
  RemoteCommentData,
  RemoteIssueEvent,
  RemoteItemData,
  RemoteMilestone,
  RemoteRepo,
  RepoCursor,
  RepoLabel,
  RepoPage,
  RepoResolution,
  TaskProvider,
  TrackerPerson,
} from './types'

const API = 'https://api.github.com'
export const MAX_PAGES_PER_PASS = 10
/** GitHub's own limit for an issue body, in characters (two-way design §2.4). Longer bodies are stored cut, and flagged. */
export const BODY_MAX = githubDescriptor.capabilities.maxBody
export const TITLE_MAX = 256

const issueSchema = z.object({
  node_id: z.string().min(1).max(200),
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.enum(['open', 'closed']),
  state_reason: z.string().nullable().optional(),
  // In public preview: anything unreadable is as if not said.
  status: z.object({ name: z.string().max(100), category: z.string().max(50) }).nullable().optional().catch(undefined),
  labels: z.array(z.union([z.string(), z.object({ name: z.string().nullable().optional() })])).optional(),
  assignees: z.array(z.object({ login: z.string() })).nullable().optional(),
  milestone: z.object({ title: z.string() }).nullable().optional(),
  html_url: z.string(),
  // A bad date is a corrupt response (never a RangeError later on).
  updated_at: z.string().refine((v) => Number.isFinite(Date.parse(v)), 'not a date'),
  pull_request: z.unknown().optional(),
})
const reposSchema = z.object({ repositories: z.array(z.object({ id: z.number().int(), full_name: z.string() })) })
const installationsSchema = z.object({ installations: z.array(z.object({ id: z.number().int(), permissions: z.record(z.string(), z.string()).optional() })) })
const repoSchema = z.object({
  id: z.number().int(),
  full_name: z.string(),
  private: z.boolean().optional(),
  visibility: z.enum(['public', 'internal', 'private']).optional(),
  permissions: z.object({ push: z.boolean().optional() }).partial().optional(),
})
const fieldTypes = ['text', 'date', 'single_select', 'multi_select', 'number'] as const
/**
 * Issue Fields (GitHub's REST docs: users/issue-fields and issues/issue-field-values): each list
 * is a plain array. An item that doesn't read (a type GameGrid doesn't know, say) is skipped, never
 * failing the rest. A list wrapped in an object isn't what GitHub documents: it is still read, and
 * logged once, so a change on GitHub's side is seen.
 */
let wrappedLogged = false
const fieldDefItem = z
  .object({
    id: z.number().int().positive(),
    name: z.string().max(256),
    data_type: z.enum(fieldTypes),
    options: z.array(z.object({ name: z.string().max(256) }).passthrough()).max(100).nullable().optional(),
  })
  .passthrough()
const fieldValueItem = z
  .object({
    issue_field_id: z.number().int().positive(),
    issue_field_name: z.string().max(256).optional(),
    data_type: z.enum(fieldTypes),
    value: z.union([z.string().max(1_024), z.number()]).nullable().optional(),
    single_select_option: z.object({ name: z.string().max(256) }).passthrough().nullable().optional(),
  })
  .passthrough()
/** The items of a list GitHub returned bare, or under one of `keys`; at most 100. */
function itemsOf<T>(item: z.ZodType<T>, json: unknown, keys: string[]): T[] {
  const wrapped = json && typeof json === 'object' && !Array.isArray(json) ? keys.map((k) => (json as Record<string, unknown>)[k]).find(Array.isArray) : undefined
  const list = Array.isArray(json) ? json : Array.isArray(wrapped) ? wrapped : null
  if (!list) throw new ProviderError('corrupt')
  if (!Array.isArray(json) && !wrappedLogged) {
    wrappedLogged = true
    console.warn('GitHub Issue Fields: a list came wrapped in an object, not as the documented array; read anyway.')
  }
  return list.slice(0, 100).flatMap((x) => {
    const r = item.safeParse(x)
    return r.success ? [r.data] : []
  })
}
const milestonesSchema = z.array(z.object({ number: z.number().int().positive(), title: z.string().max(1_024) }).passthrough()).max(100)
const milestoneSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().max(1_024),
  description: z.string().nullable().optional(),
  due_on: z.string().max(40).nullable().optional(),
  state: z.enum(['open', 'closed']),
  open_issues: z.number().int().nonnegative().optional(),
  closed_issues: z.number().int().nonnegative().optional(),
})
const assigneesSchema = z.array(z.object({ login: z.string() }))
const peopleSchema = z.array(z.object({ login: z.string(), avatar_url: z.string().optional() }))
const meSchema = z.object({ login: z.string(), name: z.string().nullable().optional(), avatar_url: z.string().optional() })
const pullDetailSchema = z.object({
  state: z.enum(['open', 'closed']),
  draft: z.boolean().optional(),
  merged: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  updated_at: z.string().optional(),
  requested_reviewers: z.array(z.unknown()).optional(),
  requested_teams: z.array(z.unknown()).optional(),
  head: z.object({ sha: z.string().regex(/^[0-9a-fA-F]{7,40}$/) }).optional(),
})
const pullReviewsSchema = z.array(
  z.object({
    state: z.string(),
    user: z.object({ login: z.string() }).nullable().optional(),
  }),
)
const checkRunsSchema = z.object({
  check_runs: z.array(
    z.object({
      status: z.string(),
      conclusion: z.string().nullable().optional(),
    }),
  ),
})
const repoLabelsSchema = z.array(
  z.object({
    name: z.string().max(100),
    color: z.string().max(16).optional(),
  }),
)
const issueCommentSchema = z.object({
  id: z.number().int().positive(),
  body: z.string().nullable().optional(),
  user: z.object({ login: z.string() }).nullable().optional(),
  issue_url: z.string().optional(),
  html_url: z.string().optional(),
  created_at: z.string().refine((v) => Number.isFinite(Date.parse(v)), 'not a date'),
  updated_at: z.string().refine((v) => Number.isFinite(Date.parse(v)), 'not a date'),
})
const issueEventSchema = z.object({
  id: z.union([z.number().int(), z.string().min(1).max(100)]),
  event: z.string().min(1).max(100),
  actor: z.object({ login: z.string() }).nullable().optional(),
  created_at: z.string().refine((v) => Number.isFinite(Date.parse(v)), 'not a date'),
  label: z.object({ name: z.string() }).nullable().optional(),
  assignee: z.object({ login: z.string() }).nullable().optional(),
  milestone: z.object({ title: z.string() }).nullable().optional(),
  rename: z.object({ from: z.string(), to: z.string() }).nullable().optional(),
  lock_reason: z.string().nullable().optional(),
  state_reason: z.string().nullable().optional(),
  commit_id: z.string().nullable().optional(),
})
const ISSUE_HISTORY_CAP = 200

function issueNumberFromComment(raw: z.infer<typeof issueCommentSchema>, fallback?: number): { number: number; isPull: boolean } | null {
  const isPull = typeof raw.html_url === 'string' && /\/pull\/\d+(?:#|$)/.test(raw.html_url)
  const fromIssue = typeof raw.issue_url === 'string' ? /\/issues\/(\d+)$/.exec(raw.issue_url) : null
  if (fromIssue) return { number: Number(fromIssue[1]), isPull }
  const fromHtml = typeof raw.html_url === 'string' ? /\/(?:issues|pull)\/(\d+)(?:#|$)/.exec(raw.html_url) : null
  if (fromHtml) return { number: Number(fromHtml[1]), isPull }
  if (fallback !== undefined && Number.isInteger(fallback) && fallback > 0) return { number: fallback, isPull }
  return null
}

function toComment(raw: z.infer<typeof issueCommentSchema>, repo: string, fallbackIssue?: number): RemoteCommentData | null {
  const num = issueNumberFromComment(raw, fallbackIssue)
  if (!num) return null
  const body = raw.body ?? ''
  return {
    remoteId: String(raw.id),
    repo,
    issueNumber: num.number,
    author: raw.user?.login ? cleanOneLine(raw.user.login, 39) : '',
    bodyMarkdown: capUtf8(sliceWhole(body, BODY_MAX), 4 * BODY_MAX),
    bodyTruncated: raw.body === undefined || body.length > BODY_MAX,
    rawBody: body,
    createdAt: new Date(raw.created_at).toISOString(),
    updatedAt: new Date(raw.updated_at).toISOString(),
    isPullRequest: num.isPull,
  }
}

function eventDetail(raw: z.infer<typeof issueEventSchema>): string | null {
  if (raw.label?.name) return cleanOneLine(raw.label.name, 100) || null
  if (raw.assignee?.login) return cleanOneLine(raw.assignee.login, 39) || null
  if (raw.milestone?.title) return cleanOneLine(raw.milestone.title, 120) || null
  if (raw.rename) {
    const from = cleanOneLine(raw.rename.from, 120)
    const to = cleanOneLine(raw.rename.to, 120)
    return from || to ? `${from} -> ${to}` : null
  }
  if (raw.lock_reason) return cleanOneLine(raw.lock_reason, 60) || null
  if (raw.state_reason) return cleanOneLine(raw.state_reason, 60) || null
  if (raw.commit_id) return cleanOneLine(raw.commit_id.slice(0, 7), 16) || null
  return null
}
const HEX_COLOR = /^[0-9a-fA-F]{6}$/
const FAIL_CONCLUSIONS = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'])
const PASS_CONCLUSIONS = new Set(['success', 'neutral', 'skipped'])

function summarizeReviews(
  reviews: z.infer<typeof pullReviewsSchema>,
  hasRequested: boolean,
): PullReviewState {
  const latestByUser = new Map<string, string>()
  let anonIndex = 0
  let hasPending = false
  for (const r of reviews) {
    const st = r.state.toUpperCase()
    if (st === 'PENDING') {
      hasPending = true
      continue
    }
    if (st !== 'APPROVED' && st !== 'CHANGES_REQUESTED' && st !== 'DISMISSED') continue
    const key = r.user?.login ? r.user.login.toLowerCase() : `__anon_${++anonIndex}`
    latestByUser.set(key, st)
  }
  const states = [...latestByUser.values()]
  if (states.includes('CHANGES_REQUESTED')) return 'changes'
  if (states.includes('APPROVED')) return 'approved'
  if (hasRequested || hasPending) return 'pending'
  return 'none'
}

function summarizeChecks(runs: z.infer<typeof checkRunsSchema>['check_runs']): PullChecksState {
  if (!runs.length) return 'none'
  let hasRunning = false
  let hasPass = false
  for (const r of runs) {
    const conc = (r.conclusion ?? '').toLowerCase()
    if (conc && FAIL_CONCLUSIONS.has(conc)) return 'fail'
    if (r.status.toLowerCase() !== 'completed') hasRunning = true
    else if (PASS_CONCLUSIONS.has(conc)) hasPass = true
  }
  if (hasRunning) return 'running'
  return hasPass ? 'pass' : 'none'
}

/** The repo part of an issue's html_url (`https://github.com/<owner>/<name>/...`), when it is one. */
function repoOfUrl(url: string): string | null {
  const m = new RegExp(`^https://github\\.com/(${REPO_PART})/(?:issues|pull)/\\d+$`).exec(url)
  return m ? m[1] : null
}

function toItem(raw: z.infer<typeof issueSchema>, repo: string): RemoteItemData {
  const labels = (raw.labels ?? []).map((l) => (typeof l === 'string' ? l : (l.name ?? ''))).filter(Boolean)
  return {
    remoteId: raw.node_id,
    repo: repoOfUrl(raw.html_url) ?? repo,
    number: raw.number,
    kind: raw.pull_request !== undefined && raw.pull_request !== null ? 'pull' : 'issue',
    state: raw.state,
    stateReason: raw.state_reason ? cleanOneLine(raw.state_reason, 40) : null,
    ...(raw.status === undefined ? {} : { statusName: raw.status ? cleanOneLine(raw.status.name, 100) : null, statusCategory: raw.status ? cleanOneLine(raw.status.category, 50) : null }),
    // One-line remote text is cleaned on the way into the mirror (contract §6): no control or bidi
    // characters, capped without splitting a character. The body is capped at GitHub's own 65,536
    // characters (T2 cut at 64 KB of UTF-8, with no flag); a cut body is flagged, so two-way sync never
    // edits it (design §2.4).
    title: cleanOneLine(raw.title, TITLE_MAX),
    bodyMarkdown: capUtf8(sliceWhole(raw.body ?? '', BODY_MAX), 4 * BODY_MAX),
    // With no body field at all, nothing was read: the row stays flagged. (An empty issue says null.)
    bodyTruncated: raw.body === undefined || (raw.body ?? '').length > BODY_MAX,
    labels: labels.slice(0, 100).map((l) => cleanOneLine(l, 50)).filter(Boolean),
    assignees: (raw.assignees ?? []).slice(0, 50).map((a) => cleanOneLine(a.login, 39)).filter(Boolean),
    milestone: raw.milestone?.title ? cleanOneLine(raw.milestone.title, 120) || null : null,
    // Only github.com issue and PR URLs are kept; anything else becomes the canonical form.
    url: raw.html_url.length <= 300 && repoOfUrl(raw.html_url) ? raw.html_url : `https://github.com/${repo}/issues/${raw.number}`,
    remoteUpdatedAt: new Date(raw.updated_at).toISOString(),
  }
}

/** The next page as an API path, when the Link header has one on the API host. */
export function nextPath(res: BrokerResponse): string | null {
  const m = /<([^>]+)>;\s*rel="next"/.exec(res.headers.link ?? '')
  if (!m || !m[1].startsWith(`${API}/`)) return null
  return m[1].slice(API.length)
}

/** Maps a status the broker returned (it throws for its own error kinds) to a ProviderError. */
function failFor(res: BrokerResponse, now: Date): ProviderError {
  if (res.status === 403 || res.status === 429) {
    const after = Number(res.headers['retry-after'])
    const reset = Number(res.headers['x-ratelimit-reset'])
    if (Number.isFinite(after) && after >= 0) return new ProviderError('rate_limited', new Date(now.getTime() + after * 1000))
    if (res.headers['x-ratelimit-remaining'] === '0' && Number.isFinite(reset)) return new ProviderError('rate_limited', new Date(reset * 1000))
    if (res.limited === 'secondary') return new ProviderError('rate_limited', new Date(now.getTime() + 60_000))
    if (res.limited === 'primary' || res.status === 429) return new ProviderError('rate_limited', new Date(now.getTime() + 60_000))
    return new ProviderError('forbidden')
  }
  if (res.status === 404) return new ProviderError('not_found')
  if (res.status === 401) return new ProviderError('unauthorized')
  if (res.status === 410) return new ProviderError('not_found')
  return new ProviderError(res.status >= 500 ? 'network' : 'corrupt')
}

/** The parts of the shared budget (Connections' src/github/budget.ts, getGithubBudget()) the provider uses. */
export interface ProviderBudget {
  observe(headers: Record<string, string>, now?: Date): void
  noteLimited(kind: 'primary' | 'secondary', retryAfterSec?: number, now?: Date): void
  waitMs(now?: Date): number
}

export interface GithubProviderDeps {
  broker: GithubBrokerLike
  now?: () => Date
  /** Checked before EVERY request (each page too) and fed every response (contract §4.3). */
  budget?: ProviderBudget
}

export function createGithubProvider(deps: GithubProviderDeps): TaskProvider {
  const now = deps.now ?? (() => new Date())
  const labelCache = new Map<string, { etag?: string; labels: RepoLabel[] }>()

  async function get(accountId: string, path: string, etag?: string): Promise<BrokerResponse> {
    const wait = deps.budget?.waitMs(now()) ?? 0
    if (wait > 0) throw new ProviderError('rate_limited', new Date(now().getTime() + wait))
    try {
      const res = await deps.broker.request({ accountId, method: 'GET', path, ...(etag ? { etag } : {}) })
      deps.budget?.observe(res.headers, now())
      if (res.limited) {
        const after = Number(res.headers['retry-after'])
        deps.budget?.noteLimited(res.limited, Number.isFinite(after) ? after : undefined, now())
      }
      return res
    } catch (e) {
      if (e instanceof ProviderError) throw e
      const kind = (e as { kind?: string })?.kind
      if (kind && ['unauthorized', 'not_configured', 'network', 'corrupt', 'refused', 'too_large', 'store_unavailable'].includes(kind)) throw new ProviderError(kind as never)
      throw new ProviderError('network')
    }
  }

  const parse = <T>(schema: z.ZodType<T>, json: unknown): T => {
    const p = schema.safeParse(json)
    if (!p.success) throw new ProviderError('corrupt')
    return p.data
  }

  const checkRepo = (repo: string) => {
    if (!isRepoName(repo)) throw new ProviderError('not_found')
  }

  return {
    id: 'github',
    describe: () => githubDescriptor,

    async changes(accountId, repo, cursor: RepoCursor): Promise<RepoPage> {
      checkRepo(repo)
      const q = new URLSearchParams({ state: 'all', sort: 'updated', direction: 'asc', per_page: '100' })
      if (cursor.since) q.set('since', cursor.since)
      let path: string | null = `/repos/${repo}/issues?${q.toString()}`
      const items: RemoteItemData[] = []
      const unreadable: number[] = []
      let etag: string | undefined
      for (let page = 1; path; page++) {
        const res = await get(accountId, path, page === 1 ? cursor.etag : undefined)
        if (page === 1 && res.status === 304) return { notModified: true, items: [], cursor, more: false }
        // A 3xx on the feed means the repo moved: the engine asks resolveRepo where to (contract §2).
        if (res.status === 301 || res.status === 302 || res.status === 307) throw new ProviderError('not_found')
        if (res.status !== 200) throw failFor(res, now())
        if (page === 1) etag = res.headers.etag
        // Each issue is read by itself: one in a shape that cannot be read is left out and reported,
        // never the whole page. A page in which none can be read is a wrong answer.
        const list = parse(z.array(z.unknown()), res.json)
        let read = 0
        for (const raw of list) {
          const issue = issueSchema.safeParse(raw)
          if (issue.success) {
            items.push(toItem(issue.data, repo))
            read++
          } else {
            const number = (raw as { number?: unknown } | null)?.number
            unreadable.push(typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : 0)
          }
        }
        if (list.length && !read) throw new ProviderError('corrupt')
        path = nextPath(res)
        if (path && page >= MAX_PAGES_PER_PASS) {
          // Carry on next pass from the newest item seen (since is inclusive: re-reading it is harmless).
          const last = items[items.length - 1]
          return { notModified: false, items, unreadable, cursor: { since: last?.remoteUpdatedAt ?? cursor.since }, more: true }
        }
      }
      const newest = items.reduce<string | undefined>((m, i) => (!m || i.remoteUpdatedAt > m ? i.remoteUpdatedAt : m), cursor.since)
      // The ETag belongs to the URL with the old `since`; once `since` moves it no longer applies.
      const nextCursor: RepoCursor = newest && newest !== cursor.since ? { since: newest } : { since: cursor.since, etag }
      return { notModified: false, items, unreadable, cursor: nextCursor, more: false }
    },

    async get(accountId, repo, number): Promise<GetResult> {
      checkRepo(repo)
      if (!Number.isInteger(number) || number < 1) return { missing: true, reason: 'not_found' }
      const res = await get(accountId, `/repos/${repo}/issues/${number}`)
      if (res.status === 200) {
        const raw = parse(issueSchema, res.json)
        return {
          item: toItem(raw, repo),
          // As GitHub has them, for a write's `expected` (main compares raw values, design §4).
          raw: {
            title: raw.title,
            body: raw.body ?? '',
            state: raw.state,
            stateReason: raw.state_reason ?? null,
            labels: (raw.labels ?? []).map((l) => (typeof l === 'string' ? l : (l.name ?? ''))).filter(Boolean),
            assignees: (raw.assignees ?? []).map((a) => a.login),
            milestone: raw.milestone?.title ?? null,
            ...(raw.status === undefined ? {} : { status: raw.status?.name ?? null }),
          },
        }
      }
      // A moved or transferred issue counts as missing (lead decision, contract §2).
      if (res.status === 301 || res.status === 302 || res.status === 307) return { missing: true, reason: 'moved' }
      if (res.status === 404) return { missing: true, reason: 'not_found' }
      if (res.status === 410) return { missing: true, reason: 'gone' }
      throw failFor(res, now())
    },

    async listRepos(accountId): Promise<RemoteRepo[]> {
      const out: RemoteRepo[] = []
      let path: string | null = '/user/installations?per_page=100'
      const ids: number[] = []
      for (let page = 1; path && page <= MAX_PAGES_PER_PASS; page++) {
        const res = await get(accountId, path)
        if (res.status !== 200) throw failFor(res, now())
        ids.push(...parse(installationsSchema, res.json).installations.map((i) => i.id))
        path = nextPath(res)
      }
      for (const id of ids) {
        let rp: string | null = `/user/installations/${id}/repositories?per_page=100`
        for (let page = 1; rp && page <= MAX_PAGES_PER_PASS; page++) {
          const res = await get(accountId, rp)
          if (res.status !== 200) throw failFor(res, now())
          for (const r of parse(reposSchema, res.json).repositories) if (isRepoName(r.full_name)) out.push({ fullName: r.full_name, repoId: r.id })
          rp = nextPath(res)
        }
      }
      const seen = new Set<number>()
      return out.filter((r) => (seen.has(r.repoId) ? false : (seen.add(r.repoId), true))).sort((a, b) => a.fullName.localeCompare(b.fullName))
    },

    async resolveRepo(accountId, fullName): Promise<RepoResolution> {
      checkRepo(fullName)
      const res = await get(accountId, `/repos/${fullName}`)
      if (res.status === 200) {
        const r = parse(repoSchema, res.json)
        return { repo: { fullName: r.full_name, repoId: r.id } }
      }
      if ((res.status === 301 || res.status === 307 || res.status === 302) && res.movedTo) {
        // GitHub points a renamed repo at /repositories/{id}: the id, not the new name (review 3).
        const byId = /^\/repositories\/(\d{1,15})(?:[/?].*)?$/.exec(res.movedTo)
        return byId ? { movedToId: Number(byId[1]) } : { movedTo: res.movedTo }
      }
      if (res.status === 404 || res.status === 410) return { missing: true }
      throw failFor(res, now())
    },

    async repoInfo(accountId, fullName) {
      checkRepo(fullName)
      const res = await get(accountId, `/repos/${fullName}`)
      if (res.status === 404 || res.status === 410 || res.status === 301 || res.status === 302 || res.status === 307) return null
      if (res.status !== 200) throw failFor(res, now())
      const r = parse(repoSchema, res.json)
      return { visibility: r.visibility ?? (r.private === false ? 'public' : 'private'), push: r.permissions?.push === true }
    },

    async assignees(accountId, fullName, max) {
      checkRepo(fullName)
      const logins: string[] = []
      let path: string | null = `/repos/${fullName}/assignees?per_page=100`
      for (let page = 1; path && page <= MAX_PAGES_PER_PASS; page++) {
        const res = await get(accountId, path)
        if (res.status !== 200) throw failFor(res, now())
        for (const a of parse(assigneesSchema, res.json)) {
          const login = cleanOneLine(a.login, 39)
          if (login) logins.push(login)
        }
        path = nextPath(res)
        if (logins.length >= max) return { logins: logins.slice(0, max), capped: true }
      }
      return { logins, capped: Boolean(path) }
    },

    async people(accountId, fullName, max) {
      checkRepo(fullName)
      const out: TrackerPerson[] = []
      let path: string | null = `/repos/${fullName}/assignees?per_page=100`
      for (let page = 1; path && page <= MAX_PAGES_PER_PASS && out.length < max; page++) {
        const res = await get(accountId, path)
        if (res.status !== 200) throw failFor(res, now())
        for (const a of parse(peopleSchema, res.json)) {
          const login = cleanOneLine(a.login, 39)
          // Only GitHub's own avatar host: anything else is dropped, and the person shows initials.
          const avatarUrl = githubAvatarFetchUrl(a.avatar_url) ? a.avatar_url : undefined
          if (login) out.push({ login, ...(avatarUrl ? { avatarUrl } : {}) })
        }
        path = nextPath(res)
      }
      return out.slice(0, max)
    },

    async me(accountId) {
      const account = (await deps.broker.accounts()).find((a) => a.accountId === accountId)
      if (account?.state !== 'signed-in') return null
      const res = await get(accountId, '/user')
      if (res.status !== 200) throw failFor(res, now())
      const u = parse(meSchema, res.json)
      const login = cleanOneLine(u.login, 39)
      if (!login) return null
      const name = u.name ? cleanOneLine(u.name, 100) : ''
      const avatarUrl = githubAvatarFetchUrl(u.avatar_url) ? u.avatar_url : undefined
      return { login, ...(name ? { name } : {}), ...(avatarUrl ? { avatarUrl } : {}) }
    },

    async avatar(accountId, avatarUrl) {
      if (!deps.broker.avatar || !githubAvatarFetchUrl(avatarUrl)) return null
      return deps.broker.avatar(accountId, avatarUrl)
    },

    async milestones(accountId, fullName) {
      checkRepo(fullName)
      const out: { id: number; title: string }[] = []
      let path: string | null = `/repos/${fullName}/milestones?state=all&per_page=100`
      for (let page = 1; path && page <= MAX_PAGES_PER_PASS; page++) {
        const res = await get(accountId, path)
        if (res.status !== 200) throw failFor(res, now())
        for (const m of parse(milestonesSchema, res.json)) out.push({ id: m.number, title: m.title })
        path = nextPath(res)
      }
      return out
    },

    async milestoneList(accountId, fullName) {
      checkRepo(fullName)
      const items: RemoteMilestone[] = []
      let path: string | null = `/repos/${fullName}/milestones?state=all&per_page=100`
      let unread = false
      for (let page = 1; path && page <= MAX_PAGES_PER_PASS; page++) {
        const res = await get(accountId, path)
        if (res.status !== 200) throw failFor(res, now())
        for (const raw of parse(z.array(z.unknown()), res.json)) {
          const m = milestoneSchema.safeParse(raw)
          const title = m.success ? cleanOneLine(m.data.title, TASK_LIMITS.milestoneTitleMax) : ''
          // One that can't be read is left out, and then the list isn't whole.
          if (!m.success || !title) {
            unread = true
            continue
          }
          const d = m.data
          const day = d.due_on?.slice(0, 10)
          items.push({
            number: d.number,
            title,
            description: cleanText(d.description ?? '', TASK_LIMITS.milestoneDescriptionMax) || null,
            dueOn: isYmd(day) ? day : null,
            state: d.state,
            counts: d.open_issues !== undefined && d.closed_issues !== undefined ? { open: d.open_issues, closed: d.closed_issues } : null,
          })
        }
        path = nextPath(res)
      }
      return { items, complete: !path && !unread }
    },

    async issueFieldDefs(accountId, owner) {
      const path =
        owner?.type === 'Organization' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner.login)
          ? `/orgs/${owner.login}/issue-fields?per_page=100`
          : '/user/issue-fields?per_page=100'
      const res = await get(accountId, path)
      if (res.status !== 200) {
        const e = failFor(res, now())
        throw new ProviderError(e.kind, e.retryAt, res.status, res.headers[ACCEPTED_PERMISSIONS_HEADER])
      }
      return itemsOf(fieldDefItem, res.json, ['issue_fields', 'fields']).map((f) => ({
        id: f.id,
        name: cleanOneLine(f.name, 100),
        type: f.data_type,
        options: (f.options ?? []).map((o) => cleanOneLine(o.name, 100)).filter(Boolean),
      }))
    },

    async issueFieldValues(accountId, fullName, number) {
      checkRepo(fullName)
      const res = await get(accountId, `/repos/${fullName}/issues/${number}/issue-field-values`)
      if (res.status !== 200) throw failFor(res, now())
      const out: Record<string, { name: string; type: (typeof fieldTypes)[number]; value: string | number | null }> = {}
      for (const v of itemsOf(fieldValueItem, res.json, ['issue_field_values', 'values'])) {
        // A select's value is its option's name; a date is YYYY-MM-DD; text is one cleaned line.
        const raw = v.data_type === 'single_select' ? (v.single_select_option?.name ?? v.value ?? null) : (v.value ?? null)
        const value = typeof raw === 'number' ? raw : raw === null ? null : v.data_type === 'date' ? String(raw).slice(0, 10) : cleanOneLine(String(raw), 256)
        out[String(v.issue_field_id)] = { name: cleanOneLine(v.issue_field_name ?? '', 100), type: v.data_type, value }
      }
      return out
    },

    async appCanWriteIssues(accountId) {
      const res = await get(accountId, '/user/installations?per_page=100')
      if (res.status !== 200) return null
      const list = parse(installationsSchema, res.json).installations
      if (!list.some((i) => i.permissions)) return null
      return list.some((i) => i.permissions?.issues === 'write')
    },

    async pullState(accountId, repo, number, opts): Promise<PullStateResult> {
      if (!isRepoName(repo) || !Number.isInteger(number) || number < 1) return { unavailable: true }
      const budgetWait = (): string | null => {
        const w = deps.budget?.waitMs(now()) ?? 0
        return w > 0 ? new Date(now().getTime() + w).toISOString() : null
      }
      const initialWait = budgetWait()
      if (initialWait) return { waitingUntil: initialWait }

      try {
        const prRes = await get(accountId, `/repos/${repo}/pulls/${number}`, opts?.etag)
        if (prRes.status === 304 && opts?.cached) {
          return {
            state: opts.cached.state,
            review: opts.cached.review,
            checks: opts.cached.checks,
            updatedAt: opts.cached.updatedAt,
            etag: prRes.headers.etag ?? opts.etag,
            notModified: true,
          }
        }
        if (prRes.status === 404 || prRes.status === 410 || prRes.status === 301 || prRes.status === 302 || prRes.status === 307) {
          return { unavailable: true }
        }
        if (prRes.status !== 200) {
          const err = failFor(prRes, now())
          if (err.kind === 'rate_limited') {
            return { waitingUntil: (err.retryAt ?? new Date(now().getTime() + 60_000)).toISOString() }
          }
          return { unavailable: true }
        }

        const pr = parse(pullDetailSchema, prRes.json)
        const state: PullLifecycleState =
          pr.merged || pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : pr.draft ? 'draft' : 'open'
        const etag = prRes.headers.etag ?? opts?.etag
        const updatedAt = pr.updated_at

        // Unchanged since cached: skip reviews and check-runs GETs.
        if (opts?.cached && updatedAt && updatedAt === opts.cached.updatedAt) {
          return {
            state,
            review: opts.cached.review,
            checks: opts.cached.checks,
            updatedAt,
            ...(etag ? { etag } : {}),
          }
        }

        const waitBeforeReviews = budgetWait()
        if (waitBeforeReviews) return { waitingUntil: waitBeforeReviews }

        let review: PullReviewState = 'none'
        const hasRequested = (pr.requested_reviewers?.length ?? 0) + (pr.requested_teams?.length ?? 0) > 0
        const revRes = await get(accountId, `/repos/${repo}/pulls/${number}/reviews?per_page=100`)
        if (revRes.status === 200) {
          const parsed = pullReviewsSchema.safeParse(revRes.json)
          if (parsed.success) review = summarizeReviews(parsed.data, hasRequested)
        } else if (revRes.status === 403 || revRes.status === 429) {
          const err = failFor(revRes, now())
          if (err.kind === 'rate_limited') {
            return { waitingUntil: (err.retryAt ?? new Date(now().getTime() + 60_000)).toISOString() }
          }
          if (hasRequested) review = 'pending'
        } else if (hasRequested) {
          review = 'pending'
        }

        let checks: PullChecksState = 'none'
        if (pr.head?.sha) {
          const waitBeforeChecks = budgetWait()
          if (waitBeforeChecks) return { waitingUntil: waitBeforeChecks }
          const chkRes = await get(accountId, `/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`)
          if (chkRes.status === 200) {
            const parsed = checkRunsSchema.safeParse(chkRes.json)
            if (parsed.success) checks = summarizeChecks(parsed.data.check_runs)
          } else if (chkRes.status === 403 || chkRes.status === 429) {
            const err = failFor(chkRes, now())
            if (err.kind === 'rate_limited') {
              return { waitingUntil: (err.retryAt ?? new Date(now().getTime() + 60_000)).toISOString() }
            }
          }
        }

        return {
          state,
          review,
          checks,
          ...(updatedAt ? { updatedAt } : {}),
          ...(etag ? { etag } : {}),
        }
      } catch (e) {
        if (e instanceof ProviderError && e.kind === 'rate_limited') {
          return { waitingUntil: (e.retryAt ?? new Date(now().getTime() + 60_000)).toISOString() }
        }
        return { unavailable: true }
      }
    },

    async labels(accountId, fullName, opts): Promise<RepoLabel[]> {
      checkRepo(fullName)
      const cacheKey = `${accountId}:${fullName.toLowerCase()}`
      const cached = opts?.refresh ? undefined : labelCache.get(cacheKey)
      let path: string | null = `/repos/${fullName}/labels?per_page=100`
      const out: RepoLabel[] = []
      let etag: string | undefined
      for (let page = 1; path && page <= MAX_PAGES_PER_PASS; page++) {
        const res = await get(accountId, path, page === 1 ? cached?.etag : undefined)
        if (page === 1 && res.status === 304 && cached) return cached.labels.map((l) => ({ ...l }))
        if (res.status !== 200) throw failFor(res, now())
        if (page === 1) etag = res.headers.etag
        for (const raw of parse(repoLabelsSchema, res.json)) {
          const name = cleanOneLine(raw.name, 50)
          if (!name) continue
          const rawColor = (raw.color ?? '').replace(/^#/, '')
          const color = HEX_COLOR.test(rawColor) ? rawColor.toLowerCase() : '888888'
          out.push({ name, color })
        }
        path = nextPath(res)
      }
      labelCache.set(cacheKey, { etag, labels: out })
      return out.map((l) => ({ ...l }))
    },

    async comments(accountId, repo, cursor): Promise<CommentsPage> {
      checkRepo(repo)
      const q = new URLSearchParams({ sort: 'updated', direction: 'asc', per_page: '100' })
      if (cursor.since) q.set('since', cursor.since)
      let path: string | null = `/repos/${repo}/issues/comments?${q.toString()}`
      const out: RemoteCommentData[] = []
      let etag: string | undefined
      let newest = cursor.since
      for (let page = 1; path; page++) {
        const res = await get(accountId, path, page === 1 ? cursor.etag : undefined)
        if (page === 1 && res.status === 304) return { notModified: true, comments: [], cursor, more: false }
        if (res.status === 301 || res.status === 302 || res.status === 307) throw new ProviderError('not_found')
        if (res.status !== 200) throw failFor(res, now())
        if (page === 1) etag = res.headers.etag
        const list = parse(z.array(z.unknown()), res.json)
        for (const raw of list) {
          const parsed = issueCommentSchema.safeParse(raw)
          if (!parsed.success) continue
          const c = toComment(parsed.data, repo)
          if (!c) continue
          if (!newest || c.updatedAt > newest) newest = c.updatedAt
          // Pull request comments are explicitly excluded from issue comments sync.
          if (!c.isPullRequest) out.push(c)
        }
        path = nextPath(res)
        if (path && page >= MAX_PAGES_PER_PASS) {
          return { notModified: false, comments: out, cursor: { since: newest }, more: true }
        }
      }
      const nextCursor = newest && newest !== cursor.since ? { since: newest } : { since: cursor.since, etag }
      return { notModified: false, comments: out, cursor: nextCursor, more: false }
    },

    async issueComments(accountId, repo, number): Promise<RemoteCommentData[]> {
      checkRepo(repo)
      if (!Number.isInteger(number) || number < 1) return []
      let path: string | null = `/repos/${repo}/issues/${number}/comments?per_page=100`
      const out: RemoteCommentData[] = []
      for (let page = 1; path && page <= MAX_PAGES_PER_PASS; page++) {
        const res = await get(accountId, path)
        if (res.status === 404 || res.status === 410) return []
        if (res.status !== 200) throw failFor(res, now())
        for (const raw of parse(z.array(z.unknown()), res.json)) {
          const parsed = issueCommentSchema.safeParse(raw)
          if (!parsed.success) continue
          const c = toComment(parsed.data, repo, number)
          if (c && !c.isPullRequest) out.push(c)
        }
        path = nextPath(res)
      }
      return out
    },

    async comment(accountId, repo, commentId): Promise<CommentGetResult> {
      checkRepo(repo)
      if (!/^[1-9]\d{0,15}$/.test(commentId)) return { missing: true, reason: 'not_found' }
      const res = await get(accountId, `/repos/${repo}/issues/comments/${commentId}`)
      if (res.status === 404) return { missing: true, reason: 'not_found' }
      if (res.status === 410) return { missing: true, reason: 'gone' }
      if (res.status !== 200) throw failFor(res, now())
      const parsed = parse(issueCommentSchema, res.json)
      const c = toComment(parsed, repo)
      if (!c) throw new ProviderError('corrupt')
      return { comment: c }
    },

    async history(accountId, repo, number, opts): Promise<IssueEventsResult> {
      checkRepo(repo)
      if (!Number.isInteger(number) || number < 1) return { notModified: false, events: [] }
      let path: string | null = `/repos/${repo}/issues/${number}/events?per_page=100`
      const events: RemoteIssueEvent[] = []
      let etag: string | undefined
      for (let page = 1; path && page <= MAX_PAGES_PER_PASS; page++) {
        const res = await get(accountId, path, page === 1 ? opts?.etag : undefined)
        if (page === 1 && res.status === 304) return { notModified: true, events: [], etag: res.headers.etag ?? opts?.etag }
        if (res.status === 404 || res.status === 410) return { notModified: false, events: [] }
        if (res.status !== 200) throw failFor(res, now())
        if (page === 1) etag = res.headers.etag
        for (const raw of parse(z.array(z.unknown()), res.json)) {
          const parsed = issueEventSchema.safeParse(raw)
          if (!parsed.success) continue
          const d = parsed.data
          events.push({
            id: String(d.id),
            event: cleanOneLine(d.event, 60),
            actor: d.actor?.login ? cleanOneLine(d.actor.login, 39) || null : null,
            at: new Date(d.created_at).toISOString(),
            detail: eventDetail(d),
          })
        }
        path = nextPath(res)
      }
      // Keep only the newest 200 events per issue in chronological order.
      return { notModified: false, events: events.slice(-ISSUE_HISTORY_CAP), ...(etag ? { etag } : {}) }
    },
  }
}
