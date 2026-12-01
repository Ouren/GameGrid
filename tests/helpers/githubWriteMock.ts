/**
 * A mock GitHub for main's write HTTP (src/desktop/githubWrites.ts), as a `fetch` replacement, plus
 * a harness that puts the real broker and writer on it. No network, no real tokens or repositories.
 */
import fs from 'node:fs'

import { createWriteAudit, type AuditFs } from '../../src/desktop/githubWriteAudit'
import { createWriteStore, type WriteFs } from '../../src/desktop/githubWriteStore'
import { createGithubWriter, type GithubWriter, type GithubWriterDeps } from '../../src/desktop/githubWrites'
import { writerPortOf } from '../../src/desktop/githubBroker'
import { DEFAULT_ACCOUNT_ID } from '../../src/github/broker'
import { fieldOf, normalState, type FieldValue, type WriteOp, type WriteRequest } from '../../src/github/writeOps'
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
}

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
    milestones: [3, 4],
    issues: [] as WIssue[],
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
  const seen: Seen[] = []
  const intercepts: Intercept[] = []

  const shape = (i: WIssue) => ({
    number: i.number,
    title: i.title,
    body: i.body,
    state: i.state,
    state_reason: i.state_reason,
    locked: i.locked ?? false,
    milestone: i.milestone === null ? null : { number: i.milestone },
    labels: i.labels.map((name) => ({ name })),
    assignees: i.assignees.map((login) => ({ login })),
    ...(i.pull ? { pull_request: {} } : {}),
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
    const url = new URL(r.url)
    const page = Number(url.searchParams.get('page') ?? 1)
    const list = <T>(all: T[]) => json(all.slice((page - 1) * 100, page * 100))
    if (r.path === '/user') return json(user)
    if (r.path === '/user/installations') return json({ installations: [{ account: { login: repo.fullName.split('/')[0] }, permissions: { issues: 'write' } }] })
    if (r.path === `/repositories/${repo.id}`) return json(repoShape())
    const base = `/repos/${repo.fullName}`
    if (r.path === base) return json(repoShape())
    if (!r.path.startsWith(`${base}/`)) return notFound()
    const rest = r.path.slice(base.length + 1)
    if (r.method === 'GET' && rest === 'labels') return list(repo.labels.map((name) => ({ name })))
    if (r.method === 'GET' && rest === 'assignees') return list(repo.assignees.map((login) => ({ login })))
    if (r.method === 'GET' && rest === 'milestones') return list(repo.milestones.map((number) => ({ number, state: 'open' })))
    const sent = r.body ? (JSON.parse(r.body) as Record<string, unknown>) : {}
    if (r.method === 'POST' && rest === 'issues') {
      const made = issue(Math.max(...repo.issues.map((i) => i.number)) + 1, {
        title: sent.title as string,
        body: sent.body as string,
        labels: repo.push ? ((sent.labels as string[]) ?? []) : [],
        assignees: repo.push ? ((sent.assignees as string[]) ?? []) : [],
        milestone: repo.push ? ((sent.milestone as number) ?? null) : null,
      })
      repo.issues.push(made)
      return json(shape(made), { status: 201 })
    }
    const m = /^issues\/(\d+)(?:\/(labels|assignees)(?:\/([^/]+))?)?$/.exec(rest)
    const found = m && repo.issues.find((i) => i.number === Number(m[1]))
    if (!m || !found) return notFound()
    const [, , kind, name] = m
    if (!kind) {
      if (r.method === 'PATCH') {
        const { milestone, ...other } = sent
        Object.assign(found, other)
        if (milestone !== undefined && repo.push) found.milestone = milestone as number | null
      }
      return json(shape(found))
    }
    if (kind === 'labels') {
      if (r.method === 'POST' && repo.push) found.labels = [...new Set([...found.labels, ...(sent.labels as string[])])]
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

export function createWriteHarness(gh: WriteGithub = createWriteGithub(), opts: HarnessOptions = {}) {
  const t = createTestBroker(gh.fetch, opts)
  const store = createWriteStore(t.dir, testCipher, opts.writeFs ?? fs)
  const audit = createWriteAudit(t.dir, opts.auditFs ?? fs, { maxBytes: opts.auditMaxBytes })
  /** A second call is a restart over the same files. */
  const makeWriter = (extra: Partial<GithubWriterDeps> = {}) =>
    createGithubWriter({
      fetch: gh.fetch,
      port: writerPortOf(t.broker),
      store,
      audit,
      e2e: false,
      now: () => t.clock.t,
      sleep: async (ms) => void (t.clock.t += ms),
      ...(opts.allowText === false ? {} : { contentCheck: async () => ({ ok: true as const }) }),
      ...opts.writer,
      ...extra,
    })
  const writer = makeWriter()
  let n = 0
  const key = () => `key-${String(++n).padStart(8, '0')}`
  /** GameGrid's read just before sending: the op's field as the mock holds it now. */
  const expectedFor = (op: WriteOp, number: unknown): FieldValue | null => {
    const field = fieldOf(op)
    if (field === null) return null
    const i = gh.repo.issues.find((x) => x.number === number) ?? gh.repo.issues[0]!
    if (field === 'state') return normalState(i.state, i.state_reason)
    return structuredClone({ [field]: i[field] }) as FieldValue
  }
  const req = (op: WriteOp, args: Record<string, unknown>, k = key()): WriteRequest =>
    ({ accountId: ID, key: k, op, args: { repoId: REPO_ID, ...args }, expected: expectedFor(op, args.number) }) as WriteRequest
  /** The same change under a new key, as the sender retries it: read again just before sending. */
  const again = (r: WriteRequest): WriteRequest => ({ ...r, key: key(), expected: expectedFor(r.op, (r.args as { number?: number }).number) })
  /** As main's standing-approval window would: shown, then confirmed. */
  async function standing(op: WriteOp, w: GithubWriter = writer) {
    await w.confirmStanding((await w.prepareStanding(ID, REPO_ID, op)).preparedId)
  }

  /** As main's grant and Link windows would: shown, then confirmed. */
  async function grant(w: GithubWriter = writer) {
    return w.confirmGrant((await w.prepareGrant(ID, REPO_ID)).preparedId)
  }
  async function link(numbers: number[], w: GithubWriter = writer) {
    await w.confirmLinkedIssues((await w.prepareLinkedIssues(ID, REPO_ID, numbers)).preparedId)
  }
  async function setup(linked = [1, 2]) {
    await grant()
    await link(linked)
  }
  /** prepare + approve, as main's window would; throws if either refuses. */
  async function approve(r: WriteRequest, flags: { confirmDuplicate?: boolean } = {}) {
    const [p] = await writer.prepare([r])
    if (!p!.ok) throw new Error(`prepare refused: ${p!.reason}`)
    const a = writer.approve(p!.preparedId, flags)
    if (!a.ok) throw new Error(`approve refused: ${a.reason}`)
    return r
  }
  const auditLines = () => {
    const file = audit.file
    return fs.existsSync(file)
      ? fs
          .readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : []
  }
  return { ...t, gh, writer, makeWriter, writeStore: store, audit, auditLines, req, again, standing, key, grant, link, setup, approve }
}

export type WriteHarness = ReturnType<typeof createWriteHarness>
