/**
 * Fixtures for the step-8 gate (docs/contracts/step-8-git.md §3), written independently of the
 * Connections/Online code: a fixture git repository built with isomorphic-git (plus a hand-made
 * linked worktree, which isomorphic-git cannot create), and a scripted GitHub API server that
 * plugs into a `fetch` replacement. No network, no real tokens, no real repositories: every name,
 * email and token here is invented ("example-owner/example-repo", "test-token-...").
 */
import fs from 'fs'
import git from 'isomorphic-git'
import os from 'os'
import path from 'path'

// ------------------------------------------------------------------ the fixture repository

export const AUTHOR_NAME = 'Test Author'
const AUTHOR_EMAIL = 'author@example.invalid'
/** 2026-01-01T00:00:00Z, one hour apart per commit, so ordering is deterministic. */
const T0 = 1767225600

export interface FixtureCommit {
  oid: string
  message: string
  /** Seconds since the epoch. */
  time: number
  parents: string[]
  /** Paths touched relative to the first parent (all paths for the root commit), sorted. */
  changedPaths: string[]
}

export interface GitFixture {
  /** The repo root (its .git folder is inside). */
  dir: string
  /** A linked worktree of the same repo, checked out on `feature`. */
  worktreeDir: string
  /** Remove everything. */
  cleanup(): void
  commits: {
    root: FixtureCommit
    second: FixtureCommit
    featureTip: FixtureCommit
    mainTip: FixtureCommit
    merge: FixtureCommit
  }
  /** Newest first along the first-parent line of main: merge, mainTip, second, root. */
  mainFirstParentLog: string[]
  branches: string[]
  tags: { lightweight: string; annotated: string }
  /** Explicit reference ids written into commit messages, by oid. */
  explicitRefs: Record<string, string[]>
}

const sig = (n: number) => ({ name: AUTHOR_NAME, email: AUTHOR_EMAIL, timestamp: T0 + n * 3600, timezoneOffset: 0 })

function write(dir: string, rel: string, content: string | Uint8Array) {
  const abs = path.join(dir, ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
}

async function commitAll(dir: string, n: number, message: string): Promise<string> {
  const matrix = await git.statusMatrix({ fs, dir })
  for (const [filepath, , workdir] of matrix) {
    if (workdir === 0) await git.remove({ fs, dir, filepath })
    else await git.add({ fs, dir, filepath })
  }
  return git.commit({ fs, dir, message, author: sig(n), committer: sig(n) })
}

/** Paths that differ between two commits (all file paths of `b` when `a` is absent), sorted. */
export async function diffPaths(dir: string, a: string | undefined, b: string): Promise<string[]> {
  const out = new Set<string>()
  await git.walk({
    fs,
    dir,
    trees: [a ? git.TREE({ ref: a }) : git.TREE({ ref: b }), git.TREE({ ref: b })],
    map: async (filepath, [x, y]) => {
      if (filepath === '.') return
      const tx = x ? await x.type() : null
      const ty = y ? await y.type() : null
      if (tx === 'tree' || ty === 'tree') return
      const ox = x ? await x.oid() : null
      const oy = y ? await y.oid() : null
      if (!a || ox !== oy) out.add(filepath)
    },
  })
  return [...out].sort()
}

/**
 * root --- second --- mainTip ----- merge   (main)
 *             \                    /
 *              ---- featureTip ----          (feature)
 * tags: v1 (lightweight, on second), v1-annotated (annotated, on second). A linked worktree
 * on `feature`. Messages carry GG-101 / GG-202 reference ids.
 */
export async function buildGitFixture(): Promise<GitFixture> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-git-'))
  const dir = path.join(base, 'repo')
  const worktreeDir = path.join(base, 'repo-feature')
  fs.mkdirSync(dir)
  await git.init({ fs, dir, defaultBranch: 'main' })

  write(dir, 'README.md', 'fixture repo\n')
  write(dir, 'art/hero.png', 'hero v1')
  write(dir, 'models/crate.glb', 'crate v1')
  const root = await commitAll(dir, 0, 'Add hero and crate (GG-101)')

  write(dir, 'art/hero.png', 'hero v2')
  write(dir, 'sprites/spr_new/spr_new.yy', '{}')
  const second = await commitAll(dir, 1, 'Repaint hero, add sprite')
  await git.tag({ fs, dir, ref: 'v1', object: second })
  await git.annotatedTag({ fs, dir, ref: 'v1-annotated', object: second, message: 'first release', tagger: sig(1) })

  await git.branch({ fs, dir, ref: 'feature', checkout: true })
  write(dir, 'docs/notes.md', 'notes\n')
  const featureTip = await commitAll(dir, 2, 'Add notes (GG-202)')

  await git.checkout({ fs, dir, ref: 'main' })
  write(dir, 'models/crate.glb', 'crate v2')
  const mainTip = await commitAll(dir, 3, 'Update crate')

  const merged = await git.merge({
    fs, dir, ours: 'main', theirs: 'feature', author: sig(4), committer: sig(4),
    message: 'Merge feature into main (GG-202)', abortOnConflict: true,
  })
  await git.checkout({ fs, dir, ref: 'main' })
  const merge = merged.oid as string

  // A linked worktree: isomorphic-git cannot create one, so lay it out by hand the way git does.
  fs.mkdirSync(worktreeDir)
  const wtMeta = path.join(dir, '.git', 'worktrees', 'repo-feature')
  fs.mkdirSync(wtMeta, { recursive: true })
  fs.writeFileSync(path.join(wtMeta, 'HEAD'), 'ref: refs/heads/feature\n')
  fs.writeFileSync(path.join(wtMeta, 'commondir'), '../..\n')
  fs.writeFileSync(path.join(wtMeta, 'gitdir'), path.join(worktreeDir, '.git').replace(/\\/g, '/') + '\n')
  fs.writeFileSync(path.join(worktreeDir, '.git'), `gitdir: ${wtMeta.replace(/\\/g, '/')}\n`)

  const mk = async (oid: string, message: string, n: number, parents: string[]): Promise<FixtureCommit> => ({
    oid,
    message,
    time: T0 + n * 3600,
    parents,
    changedPaths: await diffPaths(dir, parents[0], oid),
  })

  return {
    dir,
    worktreeDir,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    commits: {
      root: await mk(root, 'Add hero and crate (GG-101)', 0, []),
      second: await mk(second, 'Repaint hero, add sprite', 1, [root]),
      featureTip: await mk(featureTip, 'Add notes (GG-202)', 2, [second]),
      mainTip: await mk(mainTip, 'Update crate', 3, [second]),
      merge: await mk(merge, 'Merge feature into main (GG-202)', 4, [mainTip, featureTip]),
    },
    mainFirstParentLog: [merge, mainTip, second, root],
    branches: ['feature', 'main'],
    tags: { lightweight: 'v1', annotated: 'v1-annotated' },
    explicitRefs: { [root]: ['GG-101'], [featureTip]: ['GG-202'], [merge]: ['GG-202'] },
  }
}

/** Adds one more commit on the current branch (to test "rescan when HEAD moved"). Returns its oid. */
export async function addCommit(dir: string, rel: string, content: string, message: string, n = 10): Promise<string> {
  write(dir, rel, content)
  return commitAll(dir, n, message)
}

// ------------------------------------------------------------------ the scripted GitHub API

export const FAKE_OWNER = 'example-owner'
export const FAKE_REPO = 'example-repo'
export const FAKE_TOKEN = 'test-token-0000000000'
export const FAKE_CLIENT_ID = 'test-client-id'

export interface FakeCommit {
  sha: string
  commit: { message: string; author: { name: string; date: string } }
  parents: { sha: string }[]
}

/** `n` fake GitHub commits, newest first, with 40-char shas derived from the index. */
export function fakeCommits(n: number, startIndex = 0): FakeCommit[] {
  return Array.from({ length: n }, (_, i) => {
    const idx = startIndex + i
    return {
      sha: idx.toString(16).padStart(40, 'a'),
      commit: { message: `Commit ${idx} (GG-${1000 + idx})`, author: { name: 'Remote Author', date: new Date((T0 + (1000 - idx) * 60) * 1000).toISOString() } },
      parents: idx > 0 ? [{ sha: (idx - 1).toString(16).padStart(40, 'a') }] : [],
    }
  })
}

export interface RecordedRequest {
  method: string
  url: string
  headers: Record<string, string>
  body?: string
}

export type Responder = (req: RecordedRequest) => Response | Promise<Response>

export interface MockGithub {
  /** Drop-in for global fetch. */
  fetch: typeof fetch
  requests: RecordedRequest[]
  /** Set the handler for one route. Key: "GET /repos/o/r/commits" (method and path, no query). */
  on(route: string, responder: Responder): void
  /** Number of calls seen for a route key. */
  count(route: string): number
}

export const json = (body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) =>
  new Response(JSON.stringify(body), { status: init.status ?? 200, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } })

/** A fetch replacement with scripted routes. Unknown routes answer 404. No socket is ever opened. */
export function createMockGithub(): MockGithub {
  const routes = new Map<string, Responder>()
  const requests: RecordedRequest[] = []
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url)
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => { headers[k.toLowerCase()] = v })
    const req: RecordedRequest = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url: url.href,
      headers,
      body: typeof init?.body === 'string' ? init.body : init?.body ? String(init.body) : undefined,
    }
    requests.push(req)
    const handler = routes.get(`${req.method} ${url.pathname}`)
    return handler ? handler(req) : json({ message: 'Not Found' }, { status: 404 })
  }) as typeof fetch
  return {
    fetch: mockFetch,
    requests,
    on: (route, responder) => void routes.set(route, responder),
    count: (route) => requests.filter((r) => `${r.method} ${new URL(r.url).pathname}` === route).length,
  }
}

/** Paginated commits endpoint: `total` commits, `perPage` per page, Link headers, a stable ETag per page. */
export function paginatedCommits(total: number, baseUrl = 'https://api.github.com'): Responder {
  return (req) => {
    const u = new URL(req.url)
    const perPage = Number(u.searchParams.get('per_page') ?? 30)
    const page = Number(u.searchParams.get('page') ?? 1)
    const etag = `"etag-page-${page}-${perPage}-${total}"`
    if (req.headers['if-none-match'] === etag) return new Response(null, { status: 304, headers: { etag } })
    const start = (page - 1) * perPage
    const items = fakeCommits(Math.max(0, Math.min(perPage, total - start)), start)
    const last = Math.max(1, Math.ceil(total / perPage))
    const link = [
      page < last ? `<${baseUrl}${u.pathname}?per_page=${perPage}&page=${page + 1}>; rel="next"` : '',
      `<${baseUrl}${u.pathname}?per_page=${perPage}&page=${last}>; rel="last"`,
    ].filter(Boolean).join(', ')
    return json(items, { headers: { etag, link, 'x-ratelimit-remaining': '4000', 'x-ratelimit-limit': '5000' } })
  }
}

export const COMMITS_ROUTE = `GET /repos/${FAKE_OWNER}/${FAKE_REPO}/commits`
export const DEVICE_CODE_ROUTE = 'POST /login/device/code'
export const ACCESS_TOKEN_ROUTE = 'POST /login/oauth/access_token'

/** A rate-limited reply: 403 with X-RateLimit-Remaining 0 and a reset time, or 429 with Retry-After. */
export const rateLimited = (kind: '403' | '429', seconds: number, nowMs = Date.now()) =>
  kind === '429'
    ? json({ message: 'You have exceeded a secondary rate limit.' }, { status: 429, headers: { 'retry-after': String(seconds), 'x-ratelimit-remaining': '0' } })
    : json({ message: 'API rate limit exceeded' }, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(nowMs / 1000) + seconds) } })

export const unauthorized = () => json({ message: 'Bad credentials' }, { status: 401 })

/** Device flow start reply. */
export const deviceStart = (interval = 5, expiresIn = 900) =>
  json({ device_code: 'test-device-code', user_code: 'TEST-0000', verification_uri: 'https://github.com/login/device', expires_in: expiresIn, interval })

/** Device flow token endpoint: plays a script of replies, repeating the last one. */
export function deviceScript(steps: ('pending' | 'slow_down' | 'success' | 'expired' | 'denied')[]): Responder {
  let i = 0
  return () => {
    const step = steps[Math.min(i++, steps.length - 1)]
    switch (step) {
      case 'pending': return json({ error: 'authorization_pending' })
      case 'slow_down': return json({ error: 'slow_down', interval: 10 })
      case 'expired': return json({ error: 'expired_token' })
      case 'denied': return json({ error: 'access_denied' })
      default: return json({ access_token: FAKE_TOKEN, token_type: 'bearer', scope: 'repo' })
    }
  }
}

// ------------------------------------------------------------------ secret search

export interface SecretFinding {
  file: string
  line: number
  kind: string
  excerpt: string
}

const PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: 'github token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { kind: 'github fine-grained token', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { kind: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { kind: 'aws access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: 'slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: 'client secret literal', re: /client_?secret['"]?\s*[:=]\s*['"][A-Za-z0-9_-]{16,}['"]/i },
  { kind: 'bearer literal', re: /Bearer\s+[A-Za-z0-9_.-]{30,}/ },
  { kind: 'hardcoded client id', re: /client_?id['"]?\s*[:=]\s*['"](?:Iv1\.|Ov23)[A-Za-z0-9]{10,}['"]/i },
  // A real repository URL: github.com/<owner>/<repo>, except the invented example-owner and the
  // non-repository paths GitHub itself serves (login device flow, apps, settings).
  { kind: 'real repo url', re: /github\.com\/(?!login\b|apps\b|settings\b|example-owner\b|owner\b|OWNER\b|<)[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+/ },
]

/** Searches text files under `roots` (relative to cwd) for committed secrets and real repo URLs. */
export function findSecrets(roots: string[], allow: (file: string, line: string) => boolean = () => false): SecretFinding[] {
  const out: SecretFinding[] = []
  const skip = new Set(['node_modules', '.next', 'dist', 'dist-electron', 'release', 'test-results', '.git', 'coverage'])
  const textExt = /\.(ts|tsx|js|mjs|cjs|json|md|mdx|css|html|yml|yaml|txt|env|sql|toml)$/i
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(e.name)) continue
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) walk(abs)
      else if (textExt.test(e.name) && fs.statSync(abs).size < 2_000_000) {
        fs.readFileSync(abs, 'utf8').split(/\r?\n/).forEach((text, i) => {
          for (const { kind, re } of PATTERNS) {
            const m = re.exec(text)
            if (m && !allow(abs, text)) out.push({ file: path.relative(process.cwd(), abs).replace(/\\/g, '/'), line: i + 1, kind, excerpt: m[0].slice(0, 60) })
          }
        })
      }
    }
  }
  for (const r of roots) if (fs.existsSync(r)) walk(path.resolve(r))
  return out
}
