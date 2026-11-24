import { describe, expect, it } from 'vitest'

import { createGithubAdapter, createGithubPoller, GitHubError, MemoryTokenStore } from '@/github'

import {
  ACCESS_TOKEN_ROUTE,
  COMMITS_ROUTE,
  createMockGithub,
  DEVICE_CODE_ROUTE,
  deviceScript,
  deviceStart,
  FAKE_CLIENT_ID,
  FAKE_OWNER,
  FAKE_REPO,
  FAKE_TOKEN,
  paginatedCommits,
  rateLimited,
  unauthorized,
} from '../helpers/fixturesGit'

const repo = `${FAKE_OWNER}/${FAKE_REPO}`
const make = (
  gh = createMockGithub(),
  tokens = new MemoryTokenStore({ accessToken: FAKE_TOKEN }),
  clientId: string | undefined = FAKE_CLIENT_ID,
) => {
  const clock = { t: Date.parse('2026-02-01T00:00:00Z') }
  const adapter = createGithubAdapter({
    fetch: gh.fetch,
    tokens,
    getClientId: () => clientId,
    now: () => new Date(clock.t),
    sleep: async () => {
      clock.t += 1000
    },
  })
  return { gh, tokens, adapter, clock }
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
    expect(await tokens.get()).toBeNull() // a rejected token is dropped
    await expect(adapter.listCommits(repo)).rejects.toMatchObject({ kind: 'unauthorized' }) // and nothing is sent without one
    await expect(adapter.listCommits('../etc/passwd')).rejects.toMatchObject({ kind: 'not_found' })
  })

  it('device flow: success, slow_down, expiry, denial, and no client id', async () => {
    const run = async (steps: Parameters<typeof deviceScript>[0]) => {
      const t = make(createMockGithub(), new MemoryTokenStore())
      t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
      t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(steps))
      const flow = await t.adapter.startDeviceFlow()
      expect(flow.userCode).toBe('TEST-0000')
      return { t, flow }
    }
    const ok = await run(['pending', 'slow_down', 'success'])
    await ok.t.adapter.completeDeviceFlow(ok.flow)
    expect((await ok.t.tokens.get())?.accessToken).toBe(FAKE_TOKEN)
    expect(ok.t.gh.requests.find((r) => r.url.endsWith('/device/code'))!.body).toContain(`client_id=${FAKE_CLIENT_ID}`)

    const exp = await run(['pending', 'expired'])
    await expect(exp.t.adapter.completeDeviceFlow(exp.flow)).rejects.toMatchObject({ kind: 'device_expired' })
    const den = await run(['denied'])
    await expect(den.t.adapter.completeDeviceFlow(den.flow)).rejects.toMatchObject({ kind: 'device_denied' })
    expect(await den.t.tokens.get()).toBeNull()

    const none = make(createMockGithub(), new MemoryTokenStore(), '')
    expect(await none.adapter.isConfigured()).toBe(false)
    await expect(none.adapter.startDeviceFlow()).rejects.toMatchObject({ kind: 'not_configured' })
  })

  it('signOut clears the token store', async () => {
    const { adapter, tokens } = make()
    await adapter.signOut()
    expect(await tokens.get()).toBeNull()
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

  it('reports not-configured without calling the API', async () => {
    const gh = createMockGithub()
    const adapter = createGithubAdapter({ fetch: gh.fetch, tokens: new MemoryTokenStore(), getClientId: () => undefined })
    const poller = createGithubPoller({ payload: fakePayload([linked]).payload, adapter })
    expect((await poller.tick()).state).toBe('not-configured')
    expect(gh.requests).toHaveLength(0)
  })
})
