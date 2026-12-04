/**
 * The Assignees column (src/tasks/people.ts): profiles, the linked issue's assignees by login or matched name,
 * and the person using GameGrid as the signed-in tracker account. Avatars come only from GitHub's avatar host,
 * through main's fixed operation with no token (src/desktop/githubAvatar.ts), re-encoded to a small WebP in the
 * app-data cache, never while signed out. Fake GitHub and a fake fetch: no network.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { githubAvatarFetchUrl } from '@/github/avatarUrl'
import { createCacheStore, type CacheStore } from '@/storage'

import { FakeGithubBroker } from '../helpers/fakeGithubBroker'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-assignees-')
let payload: Payload
let People: typeof import('@/tasks/people')
let A: typeof import('@/desktop/githubAvatar')
let E: typeof import('@/tasks/sync/engine')
let P: typeof import('@/tasks/providers/github')
beforeAll(async () => {
  payload = await boot()
  People = await import('@/tasks/people')
  A = await import('@/desktop/githubAvatar')
  E = await import('@/tasks/sync/engine')
  P = await import('@/tasks/providers/github')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) => (await payload.create({ collection, data, depth: 0, overrideAccess: true } as never)) as unknown as Doc
const tmpCache = (): CacheStore => createCacheStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'gg-avatars-')) })
const png = (color: string) => sharp({ create: { width: 120, height: 120, channels: 3, background: color } }).png().toBuffer().then((b) => new Uint8Array(b))
/** Profile names are unique: one "Default" and one "Lee" for the whole file. */
const named = new Map<string, Doc>()
const profile = async (name: string) => named.get(name) ?? named.set(name, await create('profiles', { name })).get(name)!
const AV = (id: number) => `https://avatars.githubusercontent.com/u/${id}?v=4`
const signedIn = [{ accountId: 'github-app:default', kind: 'github-app' as const, login: 'tester', label: 'Test account', userId: 1001, state: 'signed-in' as const }]

describe('the avatar address', () => {
  it.each([
    [AV(9), 'https://avatars.githubusercontent.com/u/9?v=4&s=64'],
    ['https://avatars.githubusercontent.com/in/15368?v=4', 'https://avatars.githubusercontent.com/in/15368?v=4&s=64'],
    ['https://avatars.githubusercontent.com/u/9', 'https://avatars.githubusercontent.com/u/9?v=4&s=64'],
  ])('keeps GitHub’s avatar host: %s', (raw, fetched) => expect(githubAvatarFetchUrl(raw)).toBe(fetched))

  it.each([
    'http://avatars.githubusercontent.com/u/9?v=4',
    'https://avatars.githubusercontent.com.evil.test/u/9',
    'https://evil.test/u/9?v=4',
    'https://avatars.githubusercontent.com:444/u/9',
    'https://user:pw@avatars.githubusercontent.com/u/9',
    'https://avatars.githubusercontent.com/u/9/../../x',
    'https://avatars.githubusercontent.com/someone',
    'https://avatars.githubusercontent.com/u/9?v=4&token=x',
    'https://avatars.githubusercontent.com/u/9#x',
    'https://api.github.com/user',
    42,
    null,
  ])('refuses anything else: %s', (raw) => expect(githubAvatarFetchUrl(raw)).toBeNull())
})

describe('main’s avatar fetch', () => {
  const ok = (bytes: Uint8Array, type = 'image/png', extra: Record<string, string> = {}) => new Response(bytes as BodyInit, { status: 200, headers: { 'content-type': type, ...extra } })
  const deps = (respond: () => Response | Promise<Response>, accounts = signedIn) => {
    const calls: { url: string; init: RequestInit }[] = []
    return {
      calls,
      deps: {
        fetch: (async (url: string, init: RequestInit) => {
          calls.push({ url, init })
          return respond()
        }) as unknown as typeof fetch,
        accounts: async () => accounts,
      },
    }
  }

  it('fetches only the fixed address, with no token, cookie or redirect', async () => {
    const bytes = await png('#123456')
    const d = deps(() => ok(bytes))
    expect(await A.fetchAvatar(d.deps, { accountId: 'github-app:default', url: AV(7) })).toEqual(bytes)
    expect(d.calls).toHaveLength(1)
    expect(d.calls[0]!.url).toBe('https://avatars.githubusercontent.com/u/7?v=4&s=64')
    const init = d.calls[0]!.init
    expect(init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization|cookie|token/i)
  })

  it('fetches nothing while signed out, or for an address that isn’t GitHub’s avatar host', async () => {
    const d = deps(() => ok(new Uint8Array([1])), [{ ...signedIn[0]!, state: 'needs-signin' as never }])
    expect(await A.fetchAvatar(d.deps, { accountId: 'github-app:default', url: AV(7) })).toBeNull()
    const e = deps(() => ok(new Uint8Array([1])))
    expect(await A.fetchAvatar(e.deps, { accountId: 'github-app:default', url: 'https://evil.test/u/7' })).toBeNull()
    expect(await A.fetchAvatar(e.deps, { accountId: 'other', url: AV(7) })).toBeNull()
    expect(await A.fetchAvatar(e.deps, 'nonsense')).toBeNull()
    expect([...d.calls, ...e.calls]).toHaveLength(0)
  })

  it('refuses a wrong type, a size over the limit, a failure and being offline: all null', async () => {
    const big = new Uint8Array(A.AVATAR_MAX_BYTES + 1)
    for (const respond of [
      () => ok(new Uint8Array([1, 2]), 'text/html'),
      () => ok(new Uint8Array([1, 2]), 'image/svg+xml'),
      () => ok(big),
      () => ok(new Uint8Array([1]), 'image/png', { 'content-length': String(A.AVATAR_MAX_BYTES + 1) }),
      () => new Response(null, { status: 404 }),
      () => Promise.reject(new TypeError('fetch failed')),
    ]) {
      expect(await A.fetchAvatar(deps(respond).deps, { accountId: 'github-app:default', url: AV(7) })).toBeNull()
    }
  })
})

describe('re-encoding', () => {
  it('turns an image into a small square WebP, and refuses what isn’t one', async () => {
    const out = (await People.reencodeAvatar(await png('#ff0000')))!
    const meta = await sharp(Buffer.from(out)).metadata()
    expect(meta).toMatchObject({ format: 'webp', width: People.AVATAR_PX, height: People.AVATAR_PX })
    expect(await People.reencodeAvatar(new TextEncoder().encode('<svg onload="x()"/>'))).toBeNull()
    expect(await People.reencodeAvatar(new Uint8Array(0))).toBeNull()
  })
})

/** A project connected to a fake GitHub: issue #1 assigned to "tester" (the signed-in account) and "artist-1". */
async function world(k: string, opts: { loginMap?: (profiles: { me: Doc; lee: Doc }) => { login: string; profile: number }[] } = {}) {
  const broker = new FakeGithubBroker()
  const repoName = `fake-org/people-${k}`
  broker.addRepo(repoName, 9600 + k.length, [{ number: 1, title: 'Paint the hero', body: '', labels: [], assignees: ['tester', 'artist-1'], updated_at: '2026-12-07T10:00:00Z' }])
  const project = await create('projects', { name: `People ${k}` })
  const me = await profile('Default')
  const lee = await profile('Lee')
  const conn = await create('task-connections', { project: project.id, provider: 'github', accountId: 'github-app:default', mode: 'two-way', repos: [{ fullName: repoName, repoId: 9600 + k.length }], loginMap: opts.loginMap?.({ me, lee }) ?? [] })
  const linked = await create('tasks', { project: project.id, title: 'Paint the hero', assignees: [me.id] })
  const local = await create('tasks', { project: project.id, title: 'Local only', assignees: [lee.id] })
  const deps = { payload, provider: P.createGithubProvider({ broker }), accounts: () => broker.accounts() }
  expect((await E.linkTask(deps, { connectionId: conn.id, taskId: linked.id, ref: '#1', dryRun: false })).linked).toBe(true)
  const rows = [linked, local].map((t) => ({ id: t.id, project: project.id, assignees: (t.assignees as number[]) ?? [] }))
  return { broker, project, me, lee, conn, linked, local, deps, rows }
}

const fakeProvider = (over: Partial<import('@/tasks/providers/types').TaskProvider> = {}) => {
  const avatarCalls: string[] = []
  return {
    avatarCalls,
    provider: {
      people: async () => [
        { login: 'artist-1', avatarUrl: AV(2) },
        { login: 'stranger', avatarUrl: AV(3) },
      ],
      me: async () => ({ login: 'tester', name: 'Test Person', avatarUrl: AV(1) }),
      avatar: async (_a: string, url: string) => {
        avatarCalls.push(url)
        return png('#00aa00')
      },
      ...over,
    } as unknown as import('@/tasks/providers/types').TaskProvider,
  }
}

describe('the column', () => {
  beforeEach(() => People.resetPeopleRefresh())

  it('shows “Default” as the signed-in account, and the issue’s other assignee by login, with initials until avatars come', async () => {
    const w = await world('a')
    const cache = tmpCache()
    // Before any refresh: nobody knows who "me" is on GitHub yet; the issue's logins still show.
    let out = await People.peopleForRows(payload, w.rows, w.me.id, async () => signedIn, cache)
    expect(out.get(w.linked.id)!.map((p) => [p.name, p.login, p.avatar])).toEqual([
      ['Default', null, null],
      ['tester', 'tester', null],
      ['artist-1', 'artist-1', null],
    ])
    expect(out.get(w.local.id)!.map((p) => p.name)).toEqual(['Lee'])

    const f = fakeProvider()
    expect(await People.refreshPeople({ payload, provider: f.provider, accounts: async () => signedIn, cache }, w.conn)).toEqual({ fetched: 2 })
    // Only the people this connection has: "stranger" is in the repo but on no issue.
    expect(f.avatarCalls.sort()).toEqual([AV(1), AV(2)])
    out = await People.peopleForRows(payload, w.rows, w.me.id, async () => signedIn, cache)
    expect(out.get(w.linked.id)).toEqual([
      { key: 'me:tester', name: 'Test Person', login: 'tester', avatar: '/runtime/avatars/github/tester', me: true },
      { key: 'login:artist-1', name: 'artist-1', login: 'artist-1', avatar: '/runtime/avatars/github/artist-1', me: false },
    ])
    // Signed out: "Default" is just the profile again.
    out = await People.peopleForRows(payload, w.rows, w.me.id, async () => [{ ...signedIn[0]!, state: 'needs-signin' as const }], cache)
    expect(out.get(w.linked.id)!.map((p) => [p.name, p.me])).toEqual([
      ['Default', false],
      ['tester', false],
      ['artist-1', false],
    ])
  })

  it('a login matched in Settings shows the profile’s name, once', async () => {
    const w = await world('bb', { loginMap: ({ me, lee }) => [{ login: 'tester', profile: me.id }, { login: 'artist-1', profile: lee.id }] })
    const out = await People.peopleForRows(payload, w.rows, w.me.id, async () => signedIn, tmpCache())
    expect(out.get(w.linked.id)!.map((p) => [p.name, p.login])).toEqual([
      ['Default', 'tester'],
      ['Lee', 'artist-1'],
    ])
  })

  it('a project with no tracker connected shows its profiles as they are', async () => {
    const project = await create('projects', { name: 'Offline' })
    const me = await profile('Default')
    const task = await create('tasks', { project: project.id, title: 'Plain', assignees: [me.id] })
    const out = await People.peopleForRows(payload, [{ id: task.id, project: project.id, assignees: [me.id] }], me.id, async () => signedIn, tmpCache())
    expect(out.get(task.id)).toEqual([{ key: `profile:${me.id}`, name: 'Default', login: null, avatar: null, me: false }])
  })
})

describe('refreshing people', () => {
  beforeEach(() => People.resetPeopleRefresh())

  it('fetches nothing while signed out, and forgets who “me” was', async () => {
    const w = await world('ccc')
    const cache = tmpCache()
    const f = fakeProvider()
    await People.refreshPeople({ payload, provider: f.provider, accounts: async () => signedIn, cache }, w.conn)
    People.resetPeopleRefresh()
    const g = fakeProvider()
    expect(await People.refreshPeople({ payload, provider: g.provider, accounts: async () => [], cache }, w.conn)).toEqual({ fetched: 0 })
    expect(g.avatarCalls).toEqual([])
    const out = await People.peopleForRows(payload, w.rows, w.me.id, async () => signedIn, cache)
    expect(out.get(w.linked.id)![0]).toMatchObject({ name: 'Default', me: false })
  })

  it('runs at most every few hours, keeps a fresh avatar, and refetches one whose address changed', async () => {
    const w = await world('dddd')
    const cache = tmpCache()
    let t = Date.parse('2026-12-07T10:00:00Z')
    const now = () => new Date(t)
    const f = fakeProvider()
    const deps = { payload, provider: f.provider, accounts: async () => signedIn, cache, now }
    expect((await People.refreshPeople(deps, w.conn)).fetched).toBe(2)
    t += 60_000
    expect((await People.refreshPeople(deps, w.conn)).fetched).toBe(0)
    t += People.PEOPLE_REFRESH_MS
    expect((await People.refreshPeople(deps, w.conn)).fetched).toBe(0) // nothing changed: the cached ones stay
    const g = fakeProvider({ people: async () => [{ login: 'artist-1', avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=5' }] })
    t += People.PEOPLE_REFRESH_MS
    expect(await People.refreshPeople({ ...deps, provider: g.provider }, w.conn)).toEqual({ fetched: 1 })
    expect(g.avatarCalls).toEqual(['https://avatars.githubusercontent.com/u/2?v=5'])
  })

  it('an image that isn’t one is never cached', async () => {
    const w = await world('eeeee')
    const cache = tmpCache()
    const f = fakeProvider({ avatar: async () => new TextEncoder().encode('<html>not an image</html>') })
    expect(await People.refreshPeople({ payload, provider: f.provider, accounts: async () => signedIn, cache }, w.conn)).toEqual({ fetched: 0 })
    expect(await cache.has('avatars/github/tester.webp')).toBe(false)
  })
})

describe('the avatar route', () => {
  it('serves the cached WebP with a tight policy, and 404 for anything else', async () => {
    const cache = tmpCache()
    const webp = (await People.reencodeAvatar(await png('#0000ff')))!
    await cache.put('avatars/github/artist-1.webp', webp)
    const res = await People.handleAvatar('github', 'artist-1', new Request('http://localhost/x'), cache)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const etag = res.headers.get('etag')!
    expect((await People.handleAvatar('github', 'Artist-1', new Request('http://localhost/x', { headers: { 'if-none-match': etag } }), cache)).status).toBe(304)
    for (const [provider, login] of [
      ['github', 'nobody'],
      ['github', '..%2F..%2Fpeople'],
      ['github', '%2E%2E'],
      ['../x', 'artist-1'],
      ['github', 'a%5Cb'],
    ]) {
      expect((await People.handleAvatar(provider!, login!, new Request('http://localhost/x'), cache)).status).toBe(404)
    }
  })
})
