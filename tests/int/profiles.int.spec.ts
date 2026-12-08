import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-profiles-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'

let payload: Payload
let profiles: typeof import('@/profiles')
let route: { GET: (r: Request) => Promise<Response>; POST: (r: Request) => Promise<Response> }

const withCookie = (cookie?: string) => new Request('http://localhost:3000/profiles/current', { headers: cookie ? { cookie } : {} })
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost:3000/profiles/current', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: 'localhost:3000', origin: 'http://localhost:3000', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

beforeAll(async () => {
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  profiles = await import('@/profiles')
  route = (await import('@/app/(frontend)/profiles/current/route')) as typeof route
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('first run', () => {
  it('creates a Default profile when there is none, once', async () => {
    expect((await payload.count({ collection: 'profiles' })).totalDocs).toBe(0)
    const [a, b] = await Promise.all([profiles.getCurrentProfile(withCookie(), payload), profiles.getCurrentProfile(withCookie(), payload)])
    expect(a.name).toBe('Default')
    expect(b.id).toBe(a.id)
    expect((await payload.count({ collection: 'profiles' })).totalDocs).toBe(1)
    expect(typeof a.preferences).toBe('object')
    expect(a.recentItems).toEqual([])
    expect(a.color).toMatch(/^#[0-9a-f]{6}$/i)
  })
})

describe('current profile and the cookie', () => {
  let second: { id: number | string }
  beforeAll(async () => {
    second = await payload.create({ collection: 'profiles', data: { name: 'Second', color: '#12ab34' } })
  })

  it('GET pins a cookie for the first profile and lists everyone', async () => {
    const r = await route.GET(withCookie())
    const j = await r.json()
    expect(j.profile.name).toBe('Default')
    expect(j.profiles.map((p: { name: string }) => p.name)).toEqual(['Default', 'Second'])
    expect(j.profiles[0]).not.toHaveProperty('preferences') // the list is light
    const cookie = r.headers.get('set-cookie')!
    expect(cookie).toMatch(/gg_profile=\d+/)
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
    expect(r.headers.get('cache-control')).toBe('no-store')
  })

  it('POST switches, and the cookie then selects that profile', async () => {
    const r = await route.POST(post({ id: second.id }))
    expect(r.status).toBe(200)
    const set = r.headers.get('set-cookie')!
    expect(set).toContain(`gg_profile=${second.id}`)
    const cur = await profiles.getCurrentProfile(withCookie(`theme=dark; gg_profile=${second.id}; other=1`), payload)
    expect(cur.name).toBe('Second')
    expect((await (await route.GET(withCookie(`gg_profile=${second.id}`))).json()).profile.name).toBe('Second')
  })

  it('GET omits Set-Cookie when gg_profile already matches, and sets it on missing or stale cookies', async () => {
    const matching = await route.GET(withCookie(`gg_profile=${second.id}`))
    expect(matching.headers.get('set-cookie')).toBeNull()
    expect((await matching.json()).profile.name).toBe('Second')

    const missing = await route.GET(withCookie())
    const missingBody = await missing.json()
    expect(missingBody.profile.name).toBe('Default')
    expect(missing.headers.get('set-cookie')).toContain(`gg_profile=${missingBody.profile.id}`)

    const stale = await route.GET(withCookie('gg_profile=99999'))
    const staleBody = await stale.json()
    expect(staleBody.profile.name).toBe('Default')
    expect(stale.headers.get('set-cookie')).toContain(`gg_profile=${staleBody.profile.id}`)
  })

  it('a stale, malformed or hostile cookie falls back to the first profile', async () => {
    for (const c of ['gg_profile=99999', 'gg_profile=abc', 'gg_profile=1;2', 'gg_profile=', 'gg_profile=-1', 'gg_profile=1%00']) {
      expect((await profiles.getCurrentProfile(withCookie(c), payload)).name, c).toBe('Default')
    }
  })

  it('POST refuses bad input and unknown profiles', async () => {
    expect((await route.POST(post('not json'))).status).toBe(400)
    expect((await route.POST(post({}))).status).toBe(400)
    expect((await route.POST(post({ id: 'abc' }))).status).toBe(400)
    expect((await route.POST(post({ id: 424242 }))).status).toBe(404)
  })

  it('POST refuses a request from another origin', async () => {
    const r = await route.POST(post({ id: second.id }, { origin: 'https://evil.example' }))
    expect(r.status).toBe(403)
    expect(r.headers.get('set-cookie')).toBeNull()
    expect((await route.POST(post({ id: second.id }, { origin: '' }))).status).toBe(403) // no Origin at all
    expect((await route.POST(post({ id: second.id }, { origin: 'http://localhost:3000' }))).status).toBe(200)
  })
})

describe('profile data', () => {
  it('stores preferences and keeps only the 50 most recent items', async () => {
    const items = Array.from({ length: 80 }, (_, i) => ({ kind: 'file', id: i, at: new Date(i * 1000).toISOString() }))
    const p = await payload.create({ collection: 'profiles', data: { name: 'Busy', preferences: { theme: 'dark', density: 'compact' }, recentItems: items } })
    expect(p.recentItems).toHaveLength(50)
    expect((p.recentItems as { id: number }[])[0].id).toBe(0) // most-recent-first: the head is kept
    // normalized by UX/UI's schema: the fields sent are kept, defaults are filled in, unknown keys are dropped
    expect(p.preferences).toMatchObject({ version: expect.anything() }) // the schema's own document, not our input verbatim
    const upd = await payload.update({ collection: 'profiles', id: p.id, data: { recentItems: [...items, ...items] } })
    expect(upd.recentItems).toHaveLength(50)
  })

  it('validates names, colours, preferences and recent items', async () => {
    const bad = (data: Record<string, unknown>) => payload.create({ collection: 'profiles', data: { name: 'X' + Math.random(), ...data } as never })
    await expect(bad({ name: '   ' })).rejects.toBeTruthy()
    await expect(bad({ name: 'n'.repeat(61) })).rejects.toBeTruthy()
    await expect(bad({ color: 'red' })).rejects.toBeTruthy()
    await expect(bad({ preferences: [1, 2] })).rejects.toBeTruthy()
    await expect(bad({ preferences: 'dark' })).rejects.toBeTruthy()
    await expect(bad({ preferences: { big: 'x'.repeat(70000) } })).rejects.toBeTruthy()
    await expect(bad({ recentItems: 'no' })).rejects.toBeTruthy()
    await expect(bad({ recentItems: [1, 2] })).rejects.toBeTruthy()
  })

  it('trims names and keeps them unique', async () => {
    const p = await payload.create({ collection: 'profiles', data: { name: '  Trimmed  ' } })
    expect(p.name).toBe('Trimmed')
    await expect(payload.create({ collection: 'profiles', data: { name: 'Trimmed' } })).rejects.toBeTruthy()
  })

  it('never deletes the last profile', async () => {
    const all = (await payload.find({ collection: 'profiles', limit: 0, pagination: false, depth: 0 })).docs
    for (const p of all.slice(0, -1)) await payload.delete({ collection: 'profiles', id: p.id })
    const last = all[all.length - 1]
    await expect(payload.delete({ collection: 'profiles', id: last.id })).rejects.toBeTruthy()
    expect((await payload.count({ collection: 'profiles' })).totalDocs).toBe(1)
  })
})
