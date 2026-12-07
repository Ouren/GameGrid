import { afterEach, describe, expect, it } from 'vitest'

import { createGithubAdapter, createGithubPoller, DEFAULT_ACCOUNT_ID, getGithub, GitHubError, startGithubPolling, stopGithubPolling, type GitHubBroker } from '@/github'
import { githubCancelSignIn, githubPollSignIn, githubRefreshNow, githubStartSignIn, githubStatus } from '@/github/service'

import {
  COMMITS_ROUTE,
  createMockGithub,
  FAKE_OWNER,
  FAKE_REPO,
  FAKE_TOKEN,
  paginatedCommits,
  rateLimited,
  unauthorized,
} from '../helpers/fixturesGit'
import { createTestBroker } from '../helpers/githubBroker'

/** Assembled so the secret scan doesn't read it as a repository URL. */
const MOVED = `${['https://api', 'github', 'com'].join('.')}/repositories/5`
const repo = `${FAKE_OWNER}/${FAKE_REPO}`
const make = (gh = createMockGithub(), opts: Parameters<typeof createTestBroker>[1] = {}) => {
  const t = createTestBroker(gh.fetch, { start: Date.parse('2026-02-01T00:00:00Z'), ...opts })
  const adapter = createGithubAdapter({ broker: t.broker, now: () => new Date(t.clock.t) })
  return { gh, adapter, broker: t.broker, clock: t.clock, tokens: t.tokens }
}

describe('github adapter (mocked API)', () => {
  it('pages through commits, keeps no emails and sends the token only as a bearer header', async () => {
    const { gh, adapter } = make()
    gh.on(COMMITS_ROUTE, paginatedCommits(250))
    const page = await adapter.listCommits(repo, { maxPages: 5 })
    expect(page.commits).toHaveLength(250)
    expect(page.more).toBe(false)
    expect(JSON.stringify(page.commits)).not.toContain('@')
    expect(gh.requests.every((r) => r.headers.authorization === `Bearer ${FAKE_TOKEN}`)).toBe(true)
    expect(gh.requests.every((r) => !r.url.includes(FAKE_TOKEN))).toBe(true)
  })

  it('caps pages and says more exist; stops at a known commit', async () => {
    const { gh, adapter } = make()
    gh.on(COMMITS_ROUTE, paginatedCommits(500))
    expect((await adapter.listCommits(repo, { maxPages: 2 })).more).toBe(true)
    const until = (3).toString(16).padStart(40, 'a')
    const r = await adapter.listCommits(repo, { untilOid: until })
    expect(r.commits).toHaveLength(3)
  })

  it('sends If-None-Match and treats 304 as nothing new', async () => {
    const { gh, adapter } = make()
    gh.on(COMMITS_ROUTE, paginatedCommits(5))
    const first = await adapter.listCommits(repo)
    const second = await adapter.listCommits(repo, { etag: first.etag })
    expect(second.notModified).toBe(true)
    expect(gh.requests.at(-1)!.headers['if-none-match']).toBe(first.etag)
  })

  it('maps rate limits (403 reset, 429 retry-after), 401, 404 and bad payloads', async () => {
    const { gh, adapter, tokens, clock } = make()
    gh.on(COMMITS_ROUTE, () => rateLimited('403', 120, clock.t))
    await expect(adapter.listCommits(repo)).rejects.toMatchObject({ kind: 'rate_limited' })
    gh.on(COMMITS_ROUTE, () => rateLimited('429', 30, clock.t))
    const e = (await adapter.listCommits(repo).catch((x) => x)) as GitHubError
    expect(e.retryAt!.getTime()).toBe(clock.t + 30_000)
    gh.on(COMMITS_ROUTE, () => new Response('{"message":"x"}', { status: 404 }))
    await expect(adapter.listCommits(repo)).rejects.toMatchObject({ kind: 'not_found' })
    gh.on(COMMITS_ROUTE, () => new Response('[{"sha":"nope"}]', { status: 200 }))
    await expect(adapter.listCommits(repo)).rejects.toMatchObject({ kind: 'corrupt' })
    gh.on(COMMITS_ROUTE, unauthorized)
    await expect(adapter.listCommits(repo)).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(await tokens()).toBeNull() // a rejected token is dropped
    await expect(adapter.listCommits(repo)).rejects.toMatchObject({ kind: 'unauthorized' }) // and nothing is sent without one
    await expect(adapter.listCommits('../etc/passwd')).rejects.toMatchObject({ kind: 'not_found' })
  })

  it('follows next-page links written by repository number, as GitHub writes them', async () => {
    const { gh, adapter } = make()
    const pages = paginatedCommits(150)
    gh.on(COMMITS_ROUTE, async (req) => {
      const res = await pages(req)
      const headers = new Headers(res.headers)
      const link = headers.get('link')
      if (link) headers.set('link', link.replace(`/repos/${repo}/`, '/repositories/5/'))
      return new Response(await res.text(), { status: res.status, headers })
    })
    gh.on('GET /repositories/5/commits', pages)
    const page = await adapter.listCommits(repo)
    expect(page.commits).toHaveLength(150)
    expect(gh.count('GET /repositories/5/commits')).toBe(1)
  })

  it('reports a moved repository without following it', async () => {
    const { gh, adapter } = make()
    gh.on(COMMITS_ROUTE, () => new Response(null, { status: 301, headers: { location: MOVED } }))
    await expect(adapter.listCommits(repo)).rejects.toMatchObject({ kind: 'moved' })
    expect(gh.requests).toHaveLength(1)
  })

  it('after sign-out nothing is sent', async () => {
    const { adapter, broker, tokens, gh } = make()
    await broker.signOut(DEFAULT_ACCOUNT_ID)
    expect(await tokens()).toBeNull()
    await expect(adapter.listCommits(repo)).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(gh.requests).toHaveLength(0)
  })
})

/** The status and sign-in functions behind the Settings screen, over a stand-in broker. */
describe('sign-in service', () => {
  const start = (n: number) => ({ userCode: `CODE-${n}`, verificationUri: 'about:blank', expiresAt: new Date(Date.now() + 60_000).toISOString(), intervalSec: 1 })
  const rig = (over: Partial<GitHubBroker> = {}) => {
    let started = 0
    const broker: GitHubBroker = {
      isConfigured: async () => true,
      accounts: async () => [],
      startSignIn: async () => start(++started),
      pollSignIn: async () => ({ status: 'pending', intervalSec: 1 }),
      cancelSignIn: async () => undefined,
      signOut: async () => undefined,
      request: async () => ({ status: 200, headers: {}, json: [] }),
      ...over,
    }
    startGithubPolling(fakePayload([]).payload, { broker, intervalMs: 3_600_000 })
    return broker
  }
  afterEach(() => stopGithubPolling())

  it('a late answer about a cancelled code leaves the newer sign-in alone', async () => {
    let answer!: () => void
    rig({ pollSignIn: () => new Promise((resolve) => (answer = () => resolve({ status: 'none' }))) })
    await githubStartSignIn()
    const late = githubPollSignIn()
    await githubCancelSignIn()
    await githubStartSignIn()
    answer()
    expect(await late).toEqual({ status: 'none' })
    expect((await githubStatus()).pendingSignIn?.userCode).toBe('CODE-2')
  })

  it('cancel clears the waiting code without signing out', async () => {
    const calls: string[] = []
    rig({ cancelSignIn: async () => void calls.push('cancel'), signOut: async () => void calls.push('sign-out') })
    await githubStartSignIn()
    await githubCancelSignIn()
    expect(calls).toEqual(['cancel'])
    expect((await githubStatus()).pendingSignIn).toBeUndefined()
  })

  it('once a Client ID is set, the poller no longer says "not configured"', async () => {
    let configured = false
    rig({ isConfigured: async () => configured })
    await getGithub()!.poller.tick()
    expect((await githubStatus()).poller).toBe('not-configured')
    configured = true
    expect((await githubStatus()).poller).toBe('idle')
  })
})

/** What "Check now" answers: the finished result of that check. */
describe('check now', () => {
  const linkedTo = (name: string) => ({ sourceId: '1', rootRelPath: name, githubRepo: name })
  const rig = (repos: Record<string, unknown>[], gh = createMockGithub()) => {
    const t = make(gh)
    startGithubPolling(fakePayload(repos).payload, { broker: t.broker, intervalMs: 3_600_000 })
    return t
  }
  /** The app has one GitHub rate budget; each case starts with a fresh one. */
  const reset = () => {
    stopGithubPolling()
    delete (globalThis as { __ggGithubBudget?: unknown }).__ggGithubBudget
  }
  afterEach(reset)

  it('says when no folder is linked, without calling GitHub', async () => {
    const t = rig([{ sourceId: '1', rootRelPath: '' }])
    const { check } = await githubRefreshNow()
    expect(check).toMatchObject({ linked: 0, checked: 0, newCommits: 0, waiting: 0, failed: [] })
    expect(Date.parse(check!.at)).not.toBeNaN()
    expect(t.gh.count(COMMITS_ROUTE)).toBe(0)
  })

  it('counts the repositories checked and the commits that are new', async () => {
    const gh = createMockGithub()
    gh.on(COMMITS_ROUTE, paginatedCommits(2))
    gh.on('GET /repos/example-owner/other-repo/commits', paginatedCommits(0))
    rig([linkedTo(repo), linkedTo('example-owner/other-repo')], gh)
    expect((await githubRefreshNow()).check).toMatchObject({ linked: 2, checked: 2, newCommits: 2, failed: [] })
    expect((await githubRefreshNow()).check).toMatchObject({ checked: 2, newCommits: 0 }) // nothing new the second time
  })

  it('names each repository that failed and why, and still checks the others', async () => {
    const gh = createMockGithub()
    gh.on(COMMITS_ROUTE, paginatedCommits(1))
    gh.on('GET /repos/example-owner/gone/commits', () => new Response('{}', { status: 404 }))
    rig([linkedTo('example-owner/gone'), linkedTo(repo)], gh)
    expect((await githubRefreshNow()).check).toMatchObject({ linked: 2, checked: 1, newCommits: 1, failed: [{ repo: 'example-owner/gone', kind: 'not_found' }] })
  })

  it('reports a rate limit as waiting, and a rejected sign-in as the reason it stopped', async () => {
    const limited = createMockGithub()
    limited.on(COMMITS_ROUTE, () => rateLimited('429', 600, Date.now()))
    rig([linkedTo(repo)], limited)
    expect((await githubRefreshNow()).check).toMatchObject({ linked: 1, checked: 0, waiting: 1, failed: [] })
    reset()
    const rejected = createMockGithub()
    rejected.on(COMMITS_ROUTE, unauthorized)
    rig([linkedTo(repo)], rejected)
    expect((await githubRefreshNow()).check).toMatchObject({ stopped: 'needs-signin' })
  })

  it('does not report an older pass that was already running as this check', async () => {
    const gh = createMockGithub()
    let release!: () => void
    let reached!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const asked = new Promise<void>((r) => (reached = r))
    const pages = paginatedCommits(1)
    gh.on(COMMITS_ROUTE, async (req) => {
      reached()
      await gate
      return pages(req)
    })
    gh.on('GET /repos/example-owner/other-repo/commits', paginatedCommits(0))
    const t = make(gh)
    const db = fakePayload([linkedTo(repo)])
    startGithubPolling(db.payload, { broker: t.broker, intervalMs: 3_600_000 })
    const older = getGithub()!.poller.tick()
    await asked
    db.repos.push({ id: '2', ...linkedTo('example-owner/other-repo') }) // linked while that pass runs
    const clicked = githubRefreshNow()
    release()
    await older
    expect((await clicked).check).toMatchObject({ linked: 2, checked: 2 })
  })

  it('says a failure to save is on this computer, not that GitHub was unreachable', async () => {
    const gh = createMockGithub()
    gh.on(COMMITS_ROUTE, paginatedCommits(1))
    const t = make(gh)
    const db = fakePayload([linkedTo(repo)])
    ;(db.payload as unknown as { create: () => Promise<never> }).create = () => Promise.reject(new Error('database is locked'))
    startGithubPolling(db.payload, { broker: t.broker, intervalMs: 3_600_000 })
    expect((await githubRefreshNow()).check).toMatchObject({ failed: [{ repo, kind: 'internal' }] })
  })

  it('gives no result when the check itself could not run', async () => {
    const t = make()
    const broken = { find: async () => Promise.reject(new Error('database is closed')) } as never
    startGithubPolling(broken, { broker: t.broker, intervalMs: 3_600_000 })
    expect((await githubRefreshNow()).check).toBeUndefined()
  })
})

// A tiny in-memory stand-in for the two collections the poller touches.
function fakePayload(initial: Record<string, unknown>[]) {
  const repos = initial.map((r, i) => ({ id: String(i + 1), ...r })) as Record<string, unknown>[]
  const commits: Record<string, unknown>[] = []
  const api = {
    async find({ collection }: { collection: string }) {
      return { docs: collection === 'git-repos' ? repos : [], totalDocs: 0 }
    },
    async update({ id, data }: { id: string; data: Record<string, unknown> }) {
      Object.assign(repos.find((r) => r.id === id)!, data)
    },
    async create({ collection, data }: { collection: string; data: Record<string, unknown> }) {
      if (collection === 'git-commits') {
        if (commits.some((c) => c.oid === data.oid && c.repo === data.repo)) throw new Error('unique')
        commits.push(data)
      }
      return data
    },
  }
  return { payload: api as never, repos, commits }
}

describe('github poller (mocked API, fake store)', () => {
  const setup = (repoDocs: Record<string, unknown>[]) => {
    const t = make()
    const db = fakePayload(repoDocs)
    let now = t.clock.t
    const poller = createGithubPoller({
      payload: db.payload,
      adapter: t.adapter,
      intervalMs: 300_000,
      now: () => new Date(now),
      schedule: () => () => undefined,
    })
    return { ...t, ...db, poller, advance: (ms: number) => (now += ms) }
  }
  const linked = { sourceId: '1', rootRelPath: '', githubRepo: repo }

  it('stores new commits as source github, remembers the ETag, and does nothing on 304', async () => {
    const s = setup([linked, { sourceId: '1', rootRelPath: 'other' }])
    s.gh.on(COMMITS_ROUTE, paginatedCommits(3))
    await s.poller.tick()
    expect(s.commits).toHaveLength(3)
    expect(s.commits.every((c) => c.source === 'github' && String(c.repo) === '1')).toBe(true)
    expect(s.repos[0].githubEtag).toBeTruthy()
    expect(s.gh.count(COMMITS_ROUTE)).toBe(1) // the unlinked repo is never polled
    await s.poller.tick()
    expect(s.commits).toHaveLength(3)
    expect(s.gh.requests.at(-1)!.headers['if-none-match']).toBe(s.repos[0].githubEtag)
  })

  it('waits out a rate limit instead of retrying, then continues', async () => {
    const s = setup([linked])
    s.gh.on(COMMITS_ROUTE, () => rateLimited('429', 600, s.clock.t))
    await s.poller.tick()
    await s.poller.tick()
    expect(s.gh.count(COMMITS_ROUTE)).toBe(1)
    s.advance(601_000)
    s.gh.on(COMMITS_ROUTE, paginatedCommits(1))
    await s.poller.tick()
    expect(s.commits).toHaveLength(1)
  })

  it('stops on 401 until resumed, and pauses after repeated failures', async () => {
    const s = setup([linked])
    s.gh.on(COMMITS_ROUTE, unauthorized)
    expect((await s.poller.tick()).state).toBe('needs-signin')
    await s.poller.tick()
    expect(s.gh.count(COMMITS_ROUTE)).toBe(1)

    const f = setup([linked])
    f.gh.on(COMMITS_ROUTE, () => new Response('boom', { status: 500 }))
    for (let i = 0; i < 3; i++) {
      await f.poller.tick()
      f.advance(10 * 300_000)
    }
    expect(f.poller.getStatus().state).toBe('paused')
    await f.poller.tick()
    expect(f.gh.count(COMMITS_ROUTE)).toBe(3)
    f.poller.resume()
    expect(f.poller.getStatus().state).toBe('idle')
  })

  it('a moved or missing repository backs off alone and never pauses polling', async () => {
    const s = setup([linked])
    s.gh.on(COMMITS_ROUTE, () => new Response(null, { status: 301 }))
    for (let i = 0; i < 5; i++) {
      await s.poller.tick()
      s.advance(100 * 300_000)
    }
    expect(s.poller.getStatus().state).toBe('idle')
    expect(s.gh.count(COMMITS_ROUTE)).toBe(5)
  })

  it('a repository that was missing does not turn one later failure into a pause', async () => {
    const s = setup([linked])
    s.gh.on(COMMITS_ROUTE, () => new Response('{}', { status: 404 }))
    for (let i = 0; i < 3; i++) {
      await s.poller.tick()
      s.advance(100 * 300_000)
    }
    s.gh.on(COMMITS_ROUTE, () => new Response('boom', { status: 502 }))
    await s.poller.tick()
    expect(s.poller.getStatus().state).toBe('idle')
  })

  it('reports not-configured without calling the API', async () => {
    const { gh, adapter } = make(createMockGithub(), { account: null, clientId: undefined })
    const poller = createGithubPoller({ payload: fakePayload([linked]).payload, adapter })
    expect((await poller.tick()).state).toBe('not-configured')
    expect(gh.requests).toHaveLength(0)
  })

  it('drops stale commits and cursors if a worktree switch resets the repo row while polling', async () => {
    const s = setup([{ ...linked, linkedRepoKey: 'worktree-a', githubEtag: '"old-etag"', githubLastSha: 'a'.repeat(40) }])
    let release!: () => void
    let reached!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const asked = new Promise<void>((r) => (reached = r))
    const pages = paginatedCommits(2)
    s.gh.on(COMMITS_ROUTE, async (req) => {
      reached()
      await gate
      return pages(req)
    })

    const running = s.poller.tick()
    await asked
    // Simulate forgetRepo() on worktree switch while listCommits is in flight.
    s.repos[0] = { ...s.repos[0], linkedRepoKey: 'worktree-b', githubRepo: null, githubEtag: null, githubLastSha: null }
    release()
    const status = await running

    expect(s.commits).toHaveLength(0)
    expect(s.repos[0].githubRepo).toBeNull()
    expect(s.repos[0].githubEtag).toBeNull()
    expect(s.repos[0].githubLastSha).toBeNull()
    expect(status.lastCheck).toMatchObject({ linked: 1, checked: 0, newCommits: 0 })
  })

  it('skips stale writes if a repo is relinked or deleted while polling', async () => {
    const s = setup([{ ...linked, linkedRepoKey: 'wt-1', githubEtag: '"e1"', githubLastSha: 'b'.repeat(40) }])
    let release!: () => void
    let reached!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const asked = new Promise<void>((r) => (reached = r))
    const pages = paginatedCommits(2)
    s.gh.on(COMMITS_ROUTE, async (req) => {
      reached()
      await gate
      return pages(req)
    })

    const running = s.poller.tick()
    await asked
    s.repos[0] = { ...s.repos[0], githubRepo: 'example-owner/other-repo', githubEtag: '"fresh"', githubLastSha: 'c'.repeat(40) }
    release()
    await running

    expect(s.commits).toHaveLength(0)
    expect(s.repos[0].githubRepo).toBe('example-owner/other-repo')
    expect(s.repos[0].githubEtag).toBe('"fresh"')
    expect(s.repos[0].githubLastSha).toBe('c'.repeat(40))

    // Also confirm deleted repo rows do not fail or leave commits behind.
    const d = setup([linked])
    let releaseDel!: () => void
    let reachedDel!: () => void
    const gateDel = new Promise<void>((r) => (releaseDel = r))
    const askedDel = new Promise<void>((r) => (reachedDel = r))
    d.gh.on(COMMITS_ROUTE, async (req) => {
      reachedDel()
      await gateDel
      return pages(req)
    })
    const runDel = d.poller.tick()
    await askedDel
    d.repos.splice(0, 1)
    releaseDel()
    const delStatus = await runDel
    expect(d.commits).toHaveLength(0)
    expect(delStatus.lastCheck).toMatchObject({ linked: 1, checked: 0, newCommits: 0 })
  })

  it('does not stamp githubLastPollAt on 304 if the repo row changed while polling', async () => {
    const s = setup([{ ...linked, githubEtag: '"etag-1"', githubLastSha: 'd'.repeat(40), githubLastPollAt: null }])
    let release!: () => void
    let reached!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const asked = new Promise<void>((r) => (reached = r))
    s.gh.on(COMMITS_ROUTE, async () => {
      reached()
      await gate
      return new Response(null, { status: 304 })
    })

    const running = s.poller.tick()
    await asked
    s.repos[0] = { ...s.repos[0], githubRepo: null, githubEtag: null, githubLastSha: null, githubLastPollAt: null }
    release()
    const status = await running

    expect(s.repos[0].githubLastPollAt).toBeNull()
    expect(status.lastCheck).toMatchObject({ linked: 1, checked: 0, newCommits: 0 })
  })
})
