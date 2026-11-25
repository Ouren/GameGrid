import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { createIndexer } from '@/indexer'
import { currentOs, localAdapter } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-ospath-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replaceAll(path.sep, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
const TOKEN = 'main-token-0123456789abcdef'
process.env.GG_MAIN_TOKEN = TOKEN

type Get = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>
let payload: Payload
let route: Get
let handlers: typeof import('@/runtime/osPath')
let root: string
let outside: string
let realRoot: string
const ids: Record<string, number> = {}
let hasLink = false

const call = (id: string | number, opts: { token?: string | null; purpose?: string } = {}) => {
  const headers: Record<string, string> = {}
  if (opts.token !== null) headers['x-gg-main-token'] = opts.token ?? TOKEN
  const qs = opts.purpose === undefined ? '' : `?purpose=${opts.purpose}`
  return route(new Request(`http://localhost:3000/files/${id}/os-path${qs}`, { headers }), { params: Promise.resolve({ id: String(id) }) })
}

beforeAll(async () => {
  root = path.join(tmp, 'root')
  outside = path.join(tmp, 'outside')
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true })
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(root, 'pic.png'), 'PNG')
  fs.writeFileSync(path.join(root, 'sub', 'ok.glb'), 'GLB')
  fs.writeFileSync(path.join(root, 'player.gd'), 'extends Node')
  fs.writeFileSync(path.join(root, 'later-gone.png'), 'GONE')
  fs.writeFileSync(path.join(outside, 'secret.png'), 'SECRET')
  try {
    fs.symlinkSync(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    hasLink = true
  } catch {
    hasLink = false
  }
  // The native form also expands Windows 8.3 short names (a CI temp folder can be one), as the app's own realpath does.
  realRoot = fs.realpathSync.native(root)

  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  route = (await import('@/app/(frontend)/files/[id]/os-path/route')).GET as Get
  handlers = await import('@/runtime/osPath')
  const mappings = { [currentOs()]: root }
  const src = await payload.create({ collection: 'folder-sources', data: { name: 'osp', mappings, caseSensitive: 'auto' } })
  const ix = createIndexer({ payload, adapter: localAdapter, source: { id: String(src.id), name: 'osp', caseSensitive: 'auto', mappings }, watchMode: 'off' })
  await ix.reconcile()
  fs.rmSync(path.join(root, 'later-gone.png'))
  await ix.reconcile() // now 'missing'
  for (const f of (await payload.find({ collection: 'files', limit: 0, pagination: false, depth: 0 })).docs) ids[f.relPath] = f.id as number
  if (hasLink) {
    // A record that points through the junction to a file outside the root (the indexer would never make one).
    const rec = await payload.create({
      collection: 'files',
      data: {
        sourceId: String(src.id), relPath: 'escape/secret.png', identityKey: 'escape/secret.png', name: 'secret.png', ext: 'png', kind: 'file',
        class: 'asset', assetType: 'png', size: 6, mtimeMs: 1, checksum: `sha256:${'1'.repeat(64)}`, status: 'present', firstSeenAt: 'x', lastSeenAt: 'x',
      } as never,
    })
    ids['escape/secret.png'] = rec.id as number
  }
})
afterAll(async () => {
  const { resetSharedFileAccess } = await import('@/runtime/shared')
  await resetSharedFileAccess()
  await payload?.destroy?.()
})
afterEach(() => {
  process.env.GG_MAIN_TOKEN = TOKEN
  vi.restoreAllMocks()
})

describe('the main-process token', () => {
  it('a missing, empty or wrong token is a plain 404, identical for all of them', async () => {
    const bodies: string[] = []
    for (const token of [null, '', 'wrong', TOKEN.slice(0, -1), TOKEN + 'x', TOKEN.toUpperCase(), 'x' + TOKEN]) {
      const r = await call(ids['pic.png'], { token })
      expect(r.status, JSON.stringify(token)).toBe(404)
      bodies.push(await r.text())
    }
    expect(new Set(bodies).size).toBe(1)
    expect(bodies[0]).not.toMatch(/token|forbidden|unauthori/i) // the route does not admit it exists
  })

  it('with no token configured on the server the route is off, even for a matching empty header', async () => {
    delete process.env.GG_MAIN_TOKEN
    expect((await call(ids['pic.png'], { token: TOKEN })).status).toBe(404)
    expect((await call(ids['pic.png'], { token: '' })).status).toBe(404)
    expect((await call(ids['pic.png'], { token: null })).status).toBe(404)
    process.env.GG_MAIN_TOKEN = ''
    expect((await call(ids['pic.png'], { token: '' })).status).toBe(404)
  })

  it('a bad purpose or id does not reveal anything without the token', async () => {
    expect((await call(ids['pic.png'], { token: 'wrong', purpose: 'nonsense' })).status).toBe(404)
    expect((await call('abc', { token: 'wrong' })).status).toBe(404)
  })

  it('tokensMatch compares in constant time over digests: only an exact match is true', () => {
    const { tokensMatch } = handlers
    expect(tokensMatch(TOKEN, TOKEN)).toBe(true)
    for (const [given, expected] of [[null, TOKEN], ['', TOKEN], [TOKEN, ''], [TOKEN, undefined], ['a', 'abcdef'], ['abcdef', 'a'], [TOKEN + '\0', TOKEN]] as const) {
      expect(tokensMatch(given as string | null, expected), JSON.stringify([given, expected])).toBe(false)
    }
  })
})

describe('with the right token', () => {
  it('returns the real path of a present file inside its root, for open and for reveal', async () => {
    for (const purpose of ['open', 'reveal', undefined]) {
      const r = await call(ids['sub/ok.glb'], { purpose })
      expect(r.status, String(purpose)).toBe(200)
      const { path: p } = (await r.json()) as { path: string }
      expect(p).toBe(path.join(realRoot, 'sub', 'ok.glb'))
      expect(fs.existsSync(p)).toBe(true)
      expect(r.headers.get('cache-control')).toBe('no-store')
    }
  })

  it('code files can be revealed but never opened (and "open" is the default)', async () => {
    const reveal = await call(ids['player.gd'], { purpose: 'reveal' })
    expect(reveal.status).toBe(200)
    expect(((await reveal.json()) as { path: string }).path).toBe(path.join(realRoot, 'player.gd'))
    const open = await call(ids['player.gd'], { purpose: 'open' })
    expect(open.status).toBe(403)
    expect(JSON.stringify(await open.json())).not.toContain('player.gd')
    expect((await call(ids['player.gd'])).status).toBe(403)
  })

  it('refuses a purpose it does not know', async () => {
    for (const purpose of ['run', 'edit', 'OPEN', '', 'open%20x']) expect((await call(ids['pic.png'], { purpose })).status, purpose).toBe(400)
  })

  it('files that are missing, unknown or malformed are 404', async () => {
    expect((await call(ids['later-gone.png'])).status).toBe(404) // indexed, but gone from disk
    for (const id of ['999999', 'abc', '-1', '1e3', '0x1', '']) expect((await call(id)).status, id).toBe(404)
  })

  it('a file that resolves outside its root through a link is refused', async () => {
    if (!hasLink) return
    expect(fs.existsSync(path.join(outside, 'secret.png'))).toBe(true)
    for (const purpose of ['open', 'reveal']) {
      const r = await call(ids['escape/secret.png'], { purpose })
      expect(r.status, purpose).toBe(404)
      expect(await r.text()).not.toContain('secret')
    }
  })
})

describe('the path never leaks', () => {
  it('is not written to any log, not even when something fails', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined))
    await call(ids['sub/ok.glb'])
    await call(ids['player.gd'], { purpose: 'open' })
    await call(ids['later-gone.png'])
    if (hasLink) await call(ids['escape/secret.png'])
    await call('abc')
    await call(ids['pic.png'], { token: 'wrong' })
    const logged = spies.flatMap((s) => s.mock.calls).flat().map((x) => (x instanceof Error ? `${x.name} ${x.message}` : String(x))).join('\n')
    for (const bad of [tmp, root, realRoot, outside, path.basename(tmp), 'ok.glb', 'player.gd', 'secret.png']) expect(logged.includes(bad), bad).toBe(false)
  })

  it('is only ever in the body of a successful answer, never in headers or any error', async () => {
    const answers = [
      await call(ids['player.gd'], { purpose: 'open' }),
      await call(ids['later-gone.png']),
      await call(ids['pic.png'], { token: 'wrong' }),
      await call(ids['pic.png'], { purpose: 'bogus' }),
      await call('abc'),
    ]
    for (const r of answers) {
      const text = [...r.headers.entries()].flat().join('\n') + (await r.text())
      for (const bad of [tmp, root, realRoot, path.basename(tmp)]) expect(text.includes(bad), bad).toBe(false)
    }
    const ok = await call(ids['pic.png'])
    expect([...ok.headers.entries()].flat().join('\n').includes(realRoot)).toBe(false)
  })
})
