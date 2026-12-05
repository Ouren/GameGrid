/**
 * A fake of the main-process broker (docs/contracts/tasks-t2.md §2) over an in-memory mock of the
 * GitHub REST API, for T2 tests. No network, no tokens, no real repos: every name here is made up.
 * Shapes follow GitHub's documented responses (issues, installations, repositories), written fresh.
 */
import { createHash } from 'crypto'

import type { BrokerAccount, BrokerRequest, BrokerResponse, GithubBrokerLike } from '@/tasks/providers/types'

export interface MockIssue {
  number: number
  title: string
  body?: string | null
  state?: 'open' | 'closed'
  state_reason?: string | null
  labels?: string[]
  assignees?: string[]
  milestone?: string | null
  /** Issue Field values by field id (GitHub Issue Fields). */
  fields?: Record<string, string | number | null>
  /** GitHub's built-in status; left out: the answer doesn't carry one. */
  status?: { name: string; category: string } | null
  pull?: boolean
  /** Pull request metadata (Plan 3, Task 1): draft/merged/headSha/reviews/checkRuns. */
  draft?: boolean
  merged?: boolean
  merged_at?: string | null
  headSha?: string
  requestedReviewers?: string[]
  reviews?: { state: string; user?: { login: string } | null }[]
  checkRuns?: { status: string; conclusion?: string | null }[]
  updated_at: string
  /** 'gone' answers 410, 'moved' answers 301 for this issue. */
  fate?: 'gone' | 'moved'
  /** Optional read-only issue history events for GET /repos/:owner/:repo/issues/:n/events. */
  events?: MockIssueEvent[]
}

export interface MockComment {
  id: number
  issueNumber: number
  body: string
  author: string | null
  created_at: string
  updated_at: string
  /** True when the comment lives on a pull request (excluded by issue comments sync). */
  pull?: boolean
  /** 'gone' answers 410, 'not_found' answers 404 on single-comment GET. */
  fate?: 'gone' | 'not_found'
}

export interface MockIssueEvent {
  id: number | string
  event: string
  actor?: string | null
  created_at: string
  label?: { name: string } | null
  assignee?: { login: string } | null
  milestone?: { title: string } | null
  rename?: { from: string; to: string } | null
  lock_reason?: string | null
  state_reason?: string | null
  commit_id?: string | null
}

export interface MockRepo {
  id: number
  fullName: string
  issues: MockIssue[]
  /** When set, /repos/<fullName>... answers 301 pointing here. */
  renamedTo?: string
  /** For the fake writer and label picker: the repo's labels (string names or { name, color }). */
  labels?: string[]
  /** Optional rich label colors by name for GET /repos/:owner/:repo/labels. */
  labelColors?: Record<string, string>
  /** For the fake writer: the repo's milestones. */
  milestones?: { number: number; title: string; description?: string | null; due_on?: string | null; state?: 'open' | 'closed'; open_issues?: number; closed_issues?: number }[]
  /** For the fake writer: the signed-in person lacks push access, so labels, milestone and assignees are silently dropped (§6.1). */
  noPush?: boolean
  /** For the fake writer: logins that can be assigned (default: any). */
  assignable?: string[]
  /** Who can see the repo (default private). */
  visibility?: 'public' | 'internal' | 'private'
  /** Issue statuses are on: a created issue has one (Backlog). */
  statuses?: boolean
  /** For the fake writer: a status asked for is ignored. */
  statusIgnored?: boolean
  /** For the fake writer: a create's Issue Field values are dropped (an owner with no issue fields). */
  fieldsIgnored?: boolean
  /** For the fake writer: issue numbers whose conversation is locked. */
  locked?: number[]
  /** Issue and PR comments in this repository. */
  comments?: MockComment[]
}

const API = 'https://api.github.com'

export class FakeGithubBroker implements GithubBrokerLike {
  repos = new Map<string, MockRepo>()
  accountList: BrokerAccount[] = [{ accountId: 'github-app:default', kind: 'github-app', login: 'tester', label: 'Test account', userId: 1001, state: 'signed-in' }]
  /** Items per page for list endpoints (GitHub's per_page cap is 100; tests use less). */
  pageSize = 100
  /** Calls, as "GET <path>", for assertions. */
  calls: string[] = []
  /** The next responses to force, consumed first: a status with headers, or a thrown error kind. */
  forced: ((Partial<BrokerResponse> & { status: number }) | { throw: string })[] = []
  installations = [{ id: 7, repos: [] as string[] }]
  /** The App's Issues permission, as GET /user/installations reports it. */
  issuesPermission: 'read' | 'write' = 'write'
  /** Runs before each request is answered, e.g. to change things in the middle of a sync pass. */
  onRequest?: (path: string) => Promise<void> | void
  /** Optional delay per request, to make passes overlap in tests. */
  delayMs = 0

  addRepo(fullName: string, id: number, issues: MockIssue[] = []): MockRepo {
    const r = { id, fullName, issues }
    this.repos.set(fullName.toLowerCase(), r)
    this.installations[0].repos.push(fullName)
    return r
  }

  async accounts(): Promise<BrokerAccount[]> {
    return this.accountList.map((a) => ({ ...a }))
  }

  async request(r: BrokerRequest): Promise<BrokerResponse> {
    if (r.method !== 'GET') throw Object.assign(new Error('refused'), { kind: 'refused' })
    if (!r.path.startsWith('/')) throw Object.assign(new Error('refused'), { kind: 'refused' })
    this.calls.push(`GET ${r.path}`)
    if (this.delayMs) await new Promise((res) => setTimeout(res, this.delayMs))
    await this.onRequest?.(r.path)
    const account = this.accountList.find((a) => a.accountId === r.accountId)
    if (!account || account.state !== 'signed-in') throw Object.assign(new Error('unauthorized'), { kind: 'unauthorized' })
    const forced = this.forced.shift()
    if (forced) {
      if ('throw' in forced) throw Object.assign(new Error(forced.throw), { kind: forced.throw })
      return { headers: {}, json: null, ...forced }
    }
    return this.route(r)
  }

  private ok(json: unknown, extra: Record<string, string> = {}): BrokerResponse {
    return { status: 200, headers: { 'x-ratelimit-remaining': '4999', 'x-ratelimit-limit': '5000', 'x-ratelimit-resource': 'core', ...extra }, json }
  }

  private status(status: number, extra: Partial<BrokerResponse> = {}): BrokerResponse {
    return { status, headers: {}, json: null, ...extra }
  }

  /** Pages a list the way GitHub does, with a Link rel="next" header on the API host. */
  private page(path: string, list: unknown[], etagOf?: string, ifNoneMatch?: string): BrokerResponse {
    const url = new URL(API + path)
    const per = Math.min(Number(url.searchParams.get('per_page') ?? '30'), this.pageSize)
    const page = Number(url.searchParams.get('page') ?? '1')
    const slice = list.slice((page - 1) * per, page * per)
    const headers: Record<string, string> = {}
    if (page * per < list.length) {
      url.searchParams.set('page', String(page + 1))
      headers.link = `<${url.toString()}>; rel="next"`
    }
    if (etagOf !== undefined && page === 1) {
      const etag = `W/"${createHash('sha1').update(etagOf).digest('hex')}"`
      if (ifNoneMatch === etag) return this.status(304, { headers: { etag } })
      headers.etag = etag
    }
    return this.ok(slice, headers)
  }

  private issueJson(repo: MockRepo, i: MockIssue) {
    return {
      node_id: `I_${repo.id}_${i.number}`,
      number: i.number,
      title: i.title,
      body: i.body ?? null,
      state: i.state ?? 'open',
      state_reason: i.state_reason ?? null,
      labels: (i.labels ?? []).map((name) => ({ name })),
      assignees: (i.assignees ?? []).map((login) => ({ login })),
      milestone: i.milestone ? { title: i.milestone } : null,
      html_url: `https://github.com/${repo.fullName}/${i.pull ? 'pull' : 'issues'}/${i.number}`,
      updated_at: i.updated_at,
      ...(i.status !== undefined ? { status: i.status && { id: 1, ...i.status } } : {}),
      ...(i.pull ? { pull_request: { url: `${API}/repos/${repo.fullName}/pulls/${i.number}` } } : {}),
    }
  }

  private commentJson(repo: MockRepo, c: MockComment) {
    const isPull = c.pull ?? repo.issues.find((i) => i.number === c.issueNumber)?.pull === true
    return {
      id: c.id,
      body: c.body,
      user: c.author ? { login: c.author } : null,
      issue_url: `${API}/repos/${repo.fullName}/issues/${c.issueNumber}`,
      html_url: `https://github.com/${repo.fullName}/${isPull ? 'pull' : 'issues'}/${c.issueNumber}#issuecomment-${c.id}`,
      created_at: c.created_at,
      updated_at: c.updated_at,
    }
  }

  private eventJson(e: MockIssueEvent) {
    return {
      id: e.id,
      event: e.event,
      actor: e.actor ? { login: e.actor } : null,
      created_at: e.created_at,
      ...(e.label !== undefined ? { label: e.label } : {}),
      ...(e.assignee !== undefined ? { assignee: e.assignee } : {}),
      ...(e.milestone !== undefined ? { milestone: e.milestone } : {}),
      ...(e.rename !== undefined ? { rename: e.rename } : {}),
      ...(e.lock_reason !== undefined ? { lock_reason: e.lock_reason } : {}),
      ...(e.state_reason !== undefined ? { state_reason: e.state_reason } : {}),
      ...(e.commit_id !== undefined ? { commit_id: e.commit_id } : {}),
    }
  }

  /** The signed-in person's Issue Field definitions (GET /user/issue-fields); null answers 404. */
  issueFields: { id: number; name: string; data_type: 'text' | 'date' | 'single_select' | 'multi_select' | 'number'; options?: { id: number; name: string }[] }[] | null = null

  private route(r: BrokerRequest): BrokerResponse {
    const url = new URL(API + r.path)
    const p = url.pathname
    if (p === '/user/issue-fields') return this.issueFields ? this.ok(this.issueFields) : this.status(404)
    if (p === '/user/installations') return this.ok({ total_count: this.installations.length, installations: this.installations.map((i) => ({ id: i.id, permissions: { issues: this.issuesPermission, metadata: 'read' } })) })
    let m = /^\/user\/installations\/(\d+)\/repositories$/.exec(p)
    if (m) {
      const id = Number(m[1])
      const inst = this.installations.find((i) => i.id === id)
      if (!inst) return this.status(404)
      const repos = inst.repos.map((n) => this.repos.get(n.toLowerCase())).filter((x): x is MockRepo => !!x)
      return this.ok({ total_count: repos.length, repositories: repos.map((x) => ({ id: x.id, full_name: x.fullName })) })
    }
    m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(p)
    if (!m) return this.status(404)
    const repo = this.repos.get(m[1].toLowerCase())
    if (!repo) return this.status(404)
    // As GitHub does: a renamed repo redirects to /repositories/{id}/..., not to its new name.
    if (repo.renamedTo) return this.status(301, { movedTo: `/repositories/${repo.id}${m[2] ?? ''}` })
    const rest = m[2] ?? ''
    if (rest === '') {
      const visibility = repo.visibility ?? 'private'
      return this.ok({ id: repo.id, full_name: repo.fullName, private: visibility !== 'public', visibility, permissions: { push: !repo.noPush } })
    }
    if (rest === '/assignees') return this.page(r.path, (repo.assignable ?? []).map((login) => ({ login })))
    if (rest === '/labels') {
      const names = repo.labels ?? [...new Set(repo.issues.flatMap((i) => i.labels ?? []))]
      const list = names.map((name) => ({ name, color: repo.labelColors?.[name] ?? '0e8a16' }))
      const base = r.path.replace(/[?&]page=\d+/, '')
      return this.page(r.path, list, JSON.stringify([base, list]), r.etag)
    }
    if (rest === '/milestones') return this.page(r.path, (repo.milestones ?? []).map((x) => ({ state: 'open', description: null, due_on: null, open_issues: 0, closed_issues: 0, ...x })))
    const prReviews = /^\/pulls\/(\d+)\/reviews$/.exec(rest)
    if (prReviews) {
      const pr = repo.issues.find((i) => i.number === Number(prReviews[1]) && i.pull)
      if (!pr || pr.fate === 'gone') return this.status(404)
      return this.ok(pr.reviews ?? [])
    }
    const prDetail = /^\/pulls\/(\d+)$/.exec(rest)
    if (prDetail) {
      const pr = repo.issues.find((i) => i.number === Number(prDetail[1]) && i.pull)
      if (!pr || pr.fate === 'gone') return this.status(404)
      if (pr.fate === 'moved') return this.status(301, { movedTo: `/repos/elsewhere/other/pulls/${pr.number}` })
      const payload = {
        number: pr.number,
        state: pr.state ?? 'open',
        draft: pr.draft ?? false,
        merged: pr.merged ?? false,
        merged_at: pr.merged_at ?? (pr.merged ? pr.updated_at : null),
        updated_at: pr.updated_at,
        requested_reviewers: (pr.requestedReviewers ?? []).map((login) => ({ login })),
        head: { sha: pr.headSha ?? '0123456789abcdef0123456789abcdef01234567' },
      }
      const etag = `W/"${createHash('sha1').update(JSON.stringify(payload)).digest('hex')}"`
      if (r.etag && r.etag === etag) return this.status(304, { headers: { etag } })
      return this.ok(payload, { etag })
    }
    const chkRuns = /^\/commits\/([0-9a-fA-F]{7,40})\/check-runs$/.exec(rest)
    if (chkRuns) {
      const sha = chkRuns[1].toLowerCase()
      const pr = repo.issues.find((i) => i.pull && (i.headSha ?? '0123456789abcdef0123456789abcdef01234567').toLowerCase() === sha)
      if (!pr) return this.status(404)
      return this.ok({ total_count: (pr.checkRuns ?? []).length, check_runs: pr.checkRuns ?? [] })
    }
    if (rest === '/issues/comments') {
      const since = url.searchParams.get('since')
      const list = (repo.comments ?? [])
        .filter((c) => !c.fate && (!since || c.updated_at >= since))
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.id - b.id)
        .map((c) => this.commentJson(repo, c))
      const base = r.path.replace(/[?&]page=\d+/, '')
      return this.page(r.path, list, JSON.stringify([base, list]), r.etag)
    }
    const singleComment = /^\/issues\/comments\/(\d+)$/.exec(rest)
    if (singleComment) {
      const cid = Number(singleComment[1])
      const c = (repo.comments ?? []).find((x) => x.id === cid)
      if (!c || c.fate === 'not_found') return this.status(404)
      if (c.fate === 'gone') return this.status(410)
      return this.ok(this.commentJson(repo, c))
    }
    const issueCommentsMatch = /^\/issues\/(\d+)\/comments$/.exec(rest)
    if (issueCommentsMatch) {
      const num = Number(issueCommentsMatch[1])
      const issue = repo.issues.find((i) => i.number === num)
      if (!issue || issue.fate === 'gone') return this.status(404)
      const list = (repo.comments ?? [])
        .filter((c) => c.issueNumber === num && !c.fate)
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
        .map((c) => this.commentJson(repo, c))
      return this.page(r.path, list)
    }
    const issueEventsMatch = /^\/issues\/(\d+)\/events$/.exec(rest)
    if (issueEventsMatch) {
      const num = Number(issueEventsMatch[1])
      const issue = repo.issues.find((i) => i.number === num)
      if (!issue || issue.fate === 'gone') return this.status(404)
      const list = (issue.events ?? []).map((e) => this.eventJson(e))
      const base = r.path.replace(/[?&]page=\d+/, '')
      return this.page(r.path, list, JSON.stringify([base, list]), r.etag)
    }
    if (rest === '/issues') {
      const since = url.searchParams.get('since')
      const list = repo.issues
        .filter((i) => !i.fate && (!since || i.updated_at >= since))
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.number - b.number)
        .map((i) => this.issueJson(repo, i))
      const base = r.path.replace(/[?&]page=\d+/, '')
      return this.page(r.path, list, JSON.stringify([base, list]), r.etag)
    }
    const values = /^\/issues\/(\d+)\/issue-field-values$/.exec(rest)
    if (values) {
      const issue = repo.issues.find((i) => i.number === Number(values[1]))
      if (!issue) return this.status(404)
      return this.ok(
        Object.entries(issue.fields ?? {})
          .filter(([, v]) => v !== null)
          .map(([id, value]) => {
            const def = (this.issueFields ?? []).find((d) => d.id === Number(id))
            const select = def?.data_type === 'single_select' ? (def.options ?? []).find((o) => o.name === value) : undefined
            return { issue_field_id: Number(id), issue_field_name: def?.name ?? '', node_id: `IFV_${id}`, data_type: def?.data_type ?? 'text', value, single_select_option: select ? { ...select, color: 'gray' } : null }
          }),
      )
    }
    m = /^\/issues\/(\d+)$/.exec(rest)
    if (m) {
      const n = Number(m[1])
      const issue = repo.issues.find((i) => i.number === n)
      if (!issue) return this.status(404)
      if (issue.fate === 'gone') return this.status(410)
      if (issue.fate === 'moved') return this.status(301, { movedTo: `/repos/elsewhere/other/issues/${issue.number}` })
      return this.ok(this.issueJson(repo, issue))
    }
    return this.status(404)
  }
}
