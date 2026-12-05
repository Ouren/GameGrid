/**
 * A mock GitHub for main's write HTTP (src/desktop/githubWrites.ts), as a `fetch` replacement, plus
 * a harness that puts the real broker and writer on it. No network, no real tokens or repositories.
 */
import fs from 'node:fs'

import { createWriteAudit, type AuditFs } from '../../src/desktop/githubWriteAudit'
import { createWriteStore, type WriteFs } from '../../src/desktop/githubWriteStore'
import { createGithubWriter, type GithubWriter, type GithubWriterDeps, type GrantView, type WriteView, type WriteWindows } from '../../src/desktop/githubWrites'
import { writerPortOf } from '../../src/desktop/githubBroker'
import { DEFAULT_ACCOUNT_ID } from '../../src/github/broker'
import { normalState, type IssueSnapshot, type WriteOp, type WriteRequest } from '../../src/github/writeOps'
import { createTestBroker, testCipher, type TestBrokerOptions } from './githubBroker'
import { FAKE_OWNER, FAKE_REPO, json } from './fixturesGit'

export const ID = DEFAULT_ACCOUNT_ID
export const REPO_ID = 77
export const FULL = `${FAKE_OWNER}/${FAKE_REPO}`

export interface WIssue {
  number: number
  title: string
  body: string
  state: 'open' | 'closed'
  state_reason: string | null
  milestone: number | null
  labels: string[]
  assignees: string[]
  pull?: boolean
  locked?: boolean
  /** Issue Field values by field id. */
  fields?: Record<string, string | number>
  /** GitHub's built-in status (name); when unset, Backlog for an open issue and Done for a closed one. */
  status?: string
  /** Values of kinds main can't read (a multi-select, another owner's field), listed as they are; a PUT clears them, as GitHub's does. */
  rawFieldItems?: unknown[]
}

export interface WComment {
  id: number
  issueNumber: number
  body: string
  user: { id: number; login: string } | null
  created_at: string
  updated_at: string
}

/** The owner's Issue Field definitions, as the (unverified) real API is believed to list them. */
export const FIELD_DEFS = [
  { id: 11, name: 'Asset', data_type: 'text' },
  { id: 12, name: 'Priority', data_type: 'single_select', options: [{ id: 1, name: 'Low' }, { id: 2, name: 'High' }] },
  { id: 13, name: 'Due date', data_type: 'date' },
  { id: 14, name: 'Effort', data_type: 'number' },
]

export interface Seen {
  method: string
  path: string
  url: string
  body?: string
  headers: Record<string, string>
  redirect?: string
}

export type Intercept = (r: Seen) => Response | Promise<Response> | undefined

export function createWriteGithub() {
  const repo = {
    id: REPO_ID,
    fullName: FULL,
    visibility: 'private' as string,
    ownerType: 'Organization',
    push: true,
    labels: ['bug', 'art'],
    assignees: ['ada', 'bo'],
    milestones: [
      { number: 3, title: 'Alpha', description: 'First milestone', due_on: '2026-12-24T23:59:59Z', state: 'open' as 'open' | 'closed' },
      { number: 4, title: 'Beta', description: null as string | null, due_on: null as string | null, state: 'open' as 'open' | 'closed' },
    ],
    issues: [] as WIssue[],
    comments: [] as WComment[],
    /** false: the owner has no issue fields, so a create's field values are dropped. */
    fieldsEnabled: true,
    /** false: statuses are not available in this repository: a status is ignored and the issue shows none. */
    statuses: true,
  }
  const issue = (n: number, extra: Partial<WIssue> = {}): WIssue => ({
    number: n,
    title: `Issue ${n}`,
    body: 'old body',
    state: 'open',
    state_reason: null,
    milestone: null,
    labels: ['bug'],
    assignees: ['ada'],
    ...extra,
  })
  repo.issues.push(issue(1), issue(2), issue(9, { pull: true }))
  const user = { id: 1, login: 'test-user' }
  repo.comments.push(
    { id: 501, issueNumber: 1, body: 'my original comment', user: { id: 1, login: 'test-user' }, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' },
    { id: 502, issueNumber: 1, body: 'someone elses comment', user: { id: 2, login: 'other-user' }, created_at: '2026-12-01T10:05:00Z', updated_at: '2026-12-01T10:05:00Z' },
  )
  const seen: Seen[] = []
  const intercepts: Intercept[] = []

  /** The API version of the request being answered: the built-in status is in answers to 2026-03-10 only. */
  let version = ''
  const statusOf = (i: WIssue) => i.status ?? (i.state === 'open' ? 'Backlog' : i.state_reason === 'not_planned' ? 'Not planned' : 'Done')
  const shape = (i: WIssue) => ({
    number: i.number,
    title: i.title,
    body: i.body,
    state: i.state,
    state_reason: i.state_reason,
    locked: i.locked ?? false,
    milestone: i.milestone === null ? null : { number: i.milestone, title: repo.milestones.find((m) => m.number === i.milestone)?.title ?? 'unknown' },
    labels: i.labels.map((name) => ({ name })),
    assignees: i.assignees.map((login) => ({ login })),
    ...(i.pull ? { pull_request: {} } : {}),
    ...(version === '2026-03-10' && repo.statuses ? { status: { id: 1, name: statusOf(i), category: statusOf(i) === 'Backlog' ? 'backlog' : statusOf(i) === 'Todo' ? 'planned' : 'started' } } : {}),
  })
  const repoShape = () => ({
    id: repo.id,
    full_name: repo.fullName,
    visibility: repo.visibility,
    owner: { type: repo.ownerType },
    permissions: { push: repo.push },
    temp_clone_token: 'test-clone-value',
  })
  const notFound = () => json({ message: 'Not Found' }, { status: 404 })

  function route(r: Seen): Response {
    version = r.headers['x-github-api-version'] ?? ''
    const url = new URL(r.url)
    const page = Number(url.searchParams.get('page') ?? 1)
    const list = <T>(all: T[]) => json(all.slice((page - 1) * 100, page * 100))
    // A token refresh: the broker asks GitHub's sign-in host, which the mock answers too.
    if (r.path === '/login/oauth/access_token') return json({ access_token: 'new-access-value', refresh_token: 'new-refresh-value', expires_in: 28800, refresh_token_expires_in: 15897600 })
    if (r.path === '/user/issue-fields') return json(FIELD_DEFS)
    if (r.path === '/user') return json(user)
    if (r.path === '/user/installations') return json({ installations: [{ account: { login: repo.fullName.split('/')[0] }, permissions: { issues: 'write' } }] })
    if (r.path === `/repositories/${repo.id}`) return json(repoShape())
    const base = `/repos/${repo.fullName}`
    if (r.path === base) return json(repoShape())
    if (!r.path.startsWith(`${base}/`)) return notFound()
    const rest = r.path.slice(base.length + 1)
    if (r.method === 'GET' && rest === 'labels') return list(repo.labels.map((name) => ({ name })))
    if (r.method === 'GET' && rest === 'assignees') return list(repo.assignees.map((login) => ({ login })))
    if (r.method === 'GET' && rest === 'milestones') return list(repo.milestones.map((m) => ({ ...m })))
    const sent = r.body ? (JSON.parse(r.body) as Record<string, unknown>) : {}
    if (r.method === 'POST' && rest === 'milestones') {
      const nextNum = Math.max(0, ...repo.milestones.map((m) => m.number)) + 1
      const made = {
        number: nextNum,
        title: String(sent.title ?? ''),
        description: sent.description === undefined ? null : (sent.description as string | null),
        due_on: sent.due_on === undefined ? null : (sent.due_on as string | null),
        state: (sent.state === 'closed' ? 'closed' : 'open') as 'open' | 'closed',
      }
      repo.milestones.push(made)
      return json(made, { status: 201 })
    }
    const singleMilestone = /^milestones\/(\d+)$/.exec(rest)
    if (singleMilestone) {
      const num = Number(singleMilestone[1])
      const idx = repo.milestones.findIndex((m) => m.number === num)
      if (idx === -1) return notFound()
      const ms = repo.milestones[idx]!
      if (r.method === 'GET') return json({ ...ms })
      if (r.method === 'PATCH') {
        if (sent.title !== undefined) ms.title = String(sent.title)
        if (sent.description !== undefined) ms.description = sent.description as string | null
        if (sent.due_on !== undefined) ms.due_on = sent.due_on as string | null
        if (sent.state === 'open' || sent.state === 'closed') ms.state = sent.state
        return json({ ...ms })
      }
      if (r.method === 'DELETE') {
        repo.milestones.splice(idx, 1)
        return new Response(null, { status: 204 })
      }
      return notFound()
    }
    if (r.method === 'POST' && rest === 'issues') {
      const made = issue(Math.max(...repo.issues.map((i) => i.number)) + 1, {
        title: sent.title as string,
        body: sent.body as string,
        labels: repo.push ? ((sent.labels as string[]) ?? []) : [],
        assignees: repo.push ? ((sent.assignees as string[]) ?? []) : [],
        milestone: repo.push ? ((sent.milestone as number) ?? null) : null,
      })
      // Field values on a create are dropped silently when the owner has no issue fields.
      if (repo.fieldsEnabled && Array.isArray(sent.issue_field_values)) made.fields = Object.fromEntries((sent.issue_field_values as { field_id: number; value: string | number }[]).map((x) => [String(x.field_id), x.value]))
      // A status on a create is dropped silently where statuses are not available.
      if (repo.statuses && typeof sent.status === 'string') made.status = sent.status
      for (const n of made.labels) if (!repo.labels.includes(n)) repo.labels.push(n)
      repo.issues.push(made)
      return json(shape(made), { status: 201 })
    }
    const commentShape = (c: WComment) => ({
      id: c.id,
      body: c.body,
      user: c.user,
      issue_url: `https://api.github.com/repos/${repo.fullName}/issues/${c.issueNumber}`,
      created_at: c.created_at,
      updated_at: c.updated_at,
    })
    const singleComment = /^issues\/comments\/(\d+)$/.exec(rest)
    if (singleComment) {
      const cid = Number(singleComment[1])
      const idx = repo.comments.findIndex((c) => c.id === cid)
      if (idx === -1) return notFound()
      const c = repo.comments[idx]!
      if (r.method === 'GET') return json(commentShape(c))
      if (r.method === 'PATCH') {
        c.body = String(sent.body ?? '')
        c.updated_at = '2026-12-05T12:00:00Z'
        return json(commentShape(c))
      }
      if (r.method === 'DELETE') {
        repo.comments.splice(idx, 1)
        return new Response(null, { status: 204 })
      }
      return notFound()
    }
    const issueComments = /^issues\/(\d+)\/comments$/.exec(rest)
    if (issueComments) {
      const num = Number(issueComments[1])
      const targetIssue = repo.issues.find((i) => i.number === num)
      if (!targetIssue) return notFound()
      if (r.method === 'GET') return list(repo.comments.filter((c) => c.issueNumber === num).map(commentShape))
      if (r.method === 'POST') {
        if (targetIssue.locked) return json({ message: 'Locked' }, { status: 403 })
        const nextId = Math.max(500, ...repo.comments.map((c) => c.id)) + 1
        const made: WComment = {
          id: nextId,
          issueNumber: num,
          body: String(sent.body ?? ''),
          user: { id: user.id, login: user.login },
          created_at: '2026-12-05T12:00:00Z',
          updated_at: '2026-12-05T12:00:00Z',
        }
        repo.comments.push(made)
        return json(commentShape(made), { status: 201 })
      }
      return notFound()
    }
    const fv = /^issues\/(\d+)\/issue-field-values(?:\/(\d+))?$/.exec(rest)
    const fvIssue = fv && repo.issues.find((i) => i.number === Number(fv[1]))
    if (fv) {
      if (!fvIssue) return notFound()
      const held = (fvIssue.fields ??= {})
      if (r.method === 'GET') {
        return json([
          ...Object.entries(held).map(([id, value]) => {
            const def = FIELD_DEFS.find((d) => d.id === Number(id))!
            return def.data_type === 'single_select' ? { issue_field_id: Number(id), data_type: def.data_type, single_select_option: { name: value } } : { issue_field_id: Number(id), data_type: def.data_type, value }
          }),
          ...(fvIssue.rawFieldItems ?? []),
        ])
      }
      if (!repo.push) return json({ message: 'Forbidden' }, { status: 403 })
      if (r.method === 'PUT') {
        // The whole set is replaced, as a PUT does.
        const next: Record<string, string | number> = {}
        for (const x of (sent.issue_field_values as { field_id: number; value: string | number }[]) ?? []) next[String(x.field_id)] = x.value
        fvIssue.fields = next
        fvIssue.rawFieldItems = []
        return json([])
      }
      if (r.method === 'DELETE' && fv[2]) {
        if (!(fv[2] in held)) return notFound()
        delete held[fv[2]]
        return new Response(null, { status: 204 })
      }
      return notFound()
    }
    const m = /^issues\/(\d+)(?:\/(labels|assignees)(?:\/([^/]+))?)?$/.exec(rest)
    const found = m && repo.issues.find((i) => i.number === Number(m[1]))
    if (!m || !found) return notFound()
    const [, , kind, name] = m
    if (!kind) {
      if (r.method === 'PATCH') {
        const { milestone, status, ...other } = sent
        const wasClosed = found.state === 'closed'
        Object.assign(found, other)
        // As GitHub does: a close takes the status of its reason, and a reopen is Backlog again.
        if (other.state === 'closed') found.status = other.state_reason === 'not_planned' ? 'Not planned' : 'Done'
        if (other.state === 'open' && wasClosed) found.status = 'Backlog'
        if (typeof status === 'string' && repo.statuses && repo.push) found.status = status
        if (milestone !== undefined && repo.push) found.milestone = milestone as number | null
      }
      return json(shape(found))
    }
    if (kind === 'labels') {
      if (r.method === 'POST' && repo.push) {
        // As GitHub does: a name the repo doesn't have is created, and a name in another case is the existing label.
        const wanted = (sent.labels as string[]).map((n) => repo.labels.find((l) => l.toLowerCase() === n.toLowerCase()) ?? n)
        for (const n of wanted) if (!repo.labels.includes(n)) repo.labels.push(n)
        found.labels = [...new Set([...found.labels, ...wanted])]
      }
      if (r.method === 'DELETE') {
        const gone = decodeURIComponent(name!)
        if (!found.labels.includes(gone)) return notFound()
        found.labels = found.labels.filter((l) => l !== gone)
      }
      return json(found.labels.map((n) => ({ name: n })))
    }
    if (r.method === 'POST' && repo.push) found.assignees = [...new Set([...found.assignees, ...(sent.assignees as string[])])]
    if (r.method === 'DELETE') found.assignees = found.assignees.filter((a) => !(sent.assignees as string[]).includes(a))
    return json(shape(found), { status: r.method === 'POST' ? 201 : 200 })
  }

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v))
    const r: Seen = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      url: url.href,
      body: typeof init?.body === 'string' ? init.body : undefined,
      headers,
      redirect: init?.redirect,
    }
    seen.push(r)
    for (const i of intercepts) {
      const out = i(r)
      if (out !== undefined) return out
    }
    return route(r)
  }) as typeof fetch

  const isWrite = (r: Seen) => r.method !== 'GET' && r.path.startsWith('/repos/')
  return {
    fetch: mockFetch,
    repo,
    user,
    seen,
    route,
    intercepts,
    /** Writes to the repo that reached the mock. */
    writes: () => seen.filter(isWrite),
    /** Answers the next matching repo write with `respond` instead (once). */
    onWrite(respond: (r: Seen) => Response | Promise<Response>) {
      let used = false
      intercepts.push((r) => {
        if (used || !isWrite(r)) return undefined
        used = true
        return respond(r)
      })
    },
    issue: (n: number) => repo.issues.find((i) => i.number === n)!,
    /** The built-in status the mock holds for an issue, as it would answer it. */
    statusOf,
  }
}

export type WriteGithub = ReturnType<typeof createWriteGithub>

export interface HarnessOptions extends TestBrokerOptions {
  writer?: Partial<GithubWriterDeps>
  /** false: the default content check (refuses all text and labels). */
  allowText?: boolean
  writeFs?: WriteFs
  auditFs?: AuditFs
  auditMaxBytes?: number
}

/** What a fake main window does: click Send or Cancel at once, or stay open until the test decides. */
export type Click = 'send' | 'cancel' | 'wait'

export function createFakeWindows() {
  const writes: WriteView[] = []
  const grants: GrantView[] = []
  const open: { signal: AbortSignal; click(c: 'send' | 'cancel'): void }[] = []
  const state = { click: 'send' as Click, grant: true, beforeClick: undefined as undefined | (() => void | Promise<void>) }
  const windows: WriteWindows = {
    async confirmWrite(view, signal) {
      writes.push(view)
      await state.beforeClick?.()
      if (state.click !== 'wait') return state.click
      return new Promise((click) => open.push({ signal, click }))
    },
    async confirmGrant(view) {
      grants.push(view)
      await state.beforeClick?.()
      return state.grant
    },
  }
  return { windows, writes, grants, open, state }
}

export function createWriteHarness(gh: WriteGithub = createWriteGithub(), opts: HarnessOptions = {}) {
  const t = createTestBroker(gh.fetch, opts)
  const store = createWriteStore(t.dir, testCipher, opts.writeFs ?? fs)
  const audit = createWriteAudit(t.dir, opts.auditFs ?? fs, { maxBytes: opts.auditMaxBytes })
  const ui = createFakeWindows()
  const input = { recent: true }
  const mono = { t: 1_000 }
  /** A second call is a restart over the same files. */
  const makeWriter = (extra: Partial<GithubWriterDeps> = {}) =>
    createGithubWriter({
      fetch: gh.fetch,
      port: writerPortOf(t.broker),
      store,
      audit,
      windows: ui.windows,
      inputRecently: () => input.recent,
      e2e: false,
      // Issue Field values on, as main allows with GG_ISSUE_FIELD_WRITES=1; a test turns it off with { fieldWrites: false }.
      fieldWrites: true,
      now: () => t.clock.t,
      monotonic: () => mono.t,
      ...(opts.allowText === false ? {} : { contentCheck: async () => ({ ok: true as const, warnings: [] }) }),
      ...opts.writer,
      ...extra,
    })
  const writer = makeWriter()
  /** A create (expected null). */
  const req = (op: WriteOp, args: Record<string, unknown>): WriteRequest => ({ accountId: ID, op, args: { repoId: REPO_ID, ...args }, expected: null }) as WriteRequest
  /** An update, as the server builds it: what GameGrid read when the edit began, for exactly the fields it changes. */
  const update = (number: number, change: UpdateChange, snapshot?: IssueSnapshot): WriteRequest => {
    const args = { repoId: REPO_ID, number, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [], ...change }
    const i = gh.issue(number)
    const expected: IssueSnapshot = {}
    if (args.title !== undefined) expected.title = i.title
    if (args.body !== undefined) expected.body = i.body
    if (args.state !== undefined) expected.state = normalState(i.state, i.state_reason)
    if (args.milestone !== undefined) expected.milestone = i.milestone === null ? null : (gh.repo.milestones.find((m) => m.number === i.milestone)?.title ?? null)
    if (args.labelsAdd.length || args.labelsRemove.length) expected.labels = [...i.labels]
    if (args.assigneesAdd.length || args.assigneesRemove.length) expected.assignees = [...i.assignees]
    if (args.status !== undefined) expected.status = gh.repo.statuses ? gh.statusOf(i) : null
    if (args.fields?.length) expected.fields = Object.fromEntries(args.fields.map((f) => [String(f.fieldId), i.fields?.[String(f.fieldId)] ?? null]))
    return { accountId: ID, op: 'issue.update', args, expected: { snapshot: { ...expected, ...snapshot } } } as WriteRequest
  }
  const setup = async (w: GithubWriter = writer) => {
    const out = await w.requestGrant(ID, [REPO_ID])
    if (!out.granted) throw new Error('grant refused')
  }
  const auditLines = () =>
    fs.existsSync(audit.file)
      ? fs
          .readFileSync(audit.file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : []
  return { ...t, gh, ui, input, mono, writer, makeWriter, writeStore: store, audit, auditLines, req, update, setup }
}

export interface UpdateChange {
  title?: string
  body?: string
  state?: { state: 'open' | 'closed'; stateReason: 'completed' | 'not_planned' | null }
  milestone?: number | null
  labelsAdd?: string[]
  labelsRemove?: string[]
  assigneesAdd?: string[]
  assigneesRemove?: string[]
  fields?: { fieldId: number; value: string | number | null }[]
  status?: 'Backlog' | 'Todo' | 'In progress' | 'In review'
}

export type WriteHarness =ReturnType<typeof createWriteHarness>
