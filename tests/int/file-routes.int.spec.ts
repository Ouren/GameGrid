import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import { currentOs, localAdapter } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-routes-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'

type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>

let payload: Payload
let raw: Handler
let sibling: Handler
let decodedImg: Handler
let root: string
const ids: Record<string, number> = {}
const content: Record<string, Buffer> = {}

const bytes = (n: number, seed: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + seed) & 255))
const write = (rel: string, b: Buffer) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), b)
  content[rel] = b
}
const getRaw = (id: string | number, headers: Record<string, string> = {}) =>
  raw(new Request(`http://localhost/files/${id}/raw`, { headers }), { params: Promise.resolve({ id: String(id) }) })
const getDecodedImage = (id: string | number, headers: Record<string, string> = {}) =>
  decodedImg(new Request(`http://localhost/files/${id}/image`, { headers }), { params: Promise.resolve({ id: String(id) }) })
const getSibling = (id: string | number, ref?: string, headers: Record<string, string> = {}) =>
  sibling(new Request(`http://localhost/files/${id}/sibling${ref === undefined ? '' : `?ref=${encodeURIComponent(ref)}`}`, { headers }), {
    params: Promise.resolve({ id: String(id) }),
  })
const body = async (r: Response) => Buffer.from(await r.arrayBuffer())

/** Nothing in a response may reveal where files live or what the OS said. */
async function expectNoLeaks(r: Response) {
  const text = [...r.headers.entries()].flat().join('\n') + '\n' + (await r.clone().text())
  for (const bad of [tmp, root, path.basename(tmp), 'ENOENT', 'EACCES', 'EPERM', 'errno', 'C:\\', 'node_modules']) {
    expect(text.includes(bad), `response leaked ${bad}`).toBe(false)
  }
}

beforeAll(async () => {
  root = path.join(tmp, 'root')
  fs.mkdirSync(root)
  write('pic.png', bytes(1000, 1))
  write('models/cube.glb', bytes(300, 2))
  write('models/hero.gltf', Buffer.from('{"asset":{"version":"2.0"}}'))
  write('models/hero.bin', bytes(64, 3))
  write('models/vector.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#228be6"/><script>alert(1)</script></svg>'))
  write('fonts/body.ttf', bytes(32, 9))
  write('fonts/ui.woff2', bytes(32, 10))
  write('models/script.hlsl', Buffer.from('float4 main() : SV_Target { return 0; }'))
  write('player.gd', Buffer.from('extends Node'))
  write('later-gone.png', bytes(50, 4))
  write('empty.png', Buffer.alloc(0))
  for (const [i, name] of ['clip.mp4', 'clip.m4v', 'clip.webm', 'clip.MOV'].entries()) write(`video/${name}`, bytes(500, 5 + i))

  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  raw = (await import('@/app/(frontend)/files/[id]/raw/route')).GET as Handler
  sibling = (await import('@/app/(frontend)/files/[id]/sibling/route')).GET as Handler
  decodedImg = (await import('@/app/(frontend)/files/[id]/image/route')).GET as Handler

  const mappings = { [currentOs()]: root }
  const src = await payload.create({ collection: 'folder-sources', data: { name: 'routes', mappings, caseSensitive: 'auto' } })
  const ix = createIndexer({
    payload,
    adapter: localAdapter,
    source: { id: String(src.id), name: 'routes', caseSensitive: 'auto', mappings },
    watchMode: 'off',
  })
  await ix.reconcile()
  fs.rmSync(path.join(root, 'later-gone.png')) // indexed as present, then removed behind the index's back
  for (const f of (await payload.find({ collection: 'files', limit: 0, pagination: false, depth: 0 })).docs) ids[f.relPath] = f.id as number
})

afterAll(async () => {
  const { resetSharedFileAccess } = await import('@/runtime/shared')
  await resetSharedFileAccess()
  await payload?.destroy?.()
})

describe('GET /files/:id/raw', () => {
  it('serves video with its own type, whole and by range, so the player can seek', async () => {
    const expected = { 'clip.mp4': 'video/mp4', 'clip.m4v': 'video/mp4', 'clip.webm': 'video/webm', 'clip.MOV': 'video/quicktime' }
    for (const [name, type] of Object.entries(expected)) {
      const rel = `video/${name}`
      const whole = await getRaw(ids[rel])
      expect(whole.status, name).toBe(200)
      expect(whole.headers.get('content-type'), name).toBe(type)
      expect(whole.headers.get('accept-ranges'), name).toBe('bytes')
      expect((await body(whole)).equals(content[rel]), name).toBe(true)

      const part = await getRaw(ids[rel], { range: 'bytes=100-199' })
      expect(part.status, name).toBe(206)
      expect(part.headers.get('content-type'), name).toBe(type)
      expect(part.headers.get('content-range'), name).toBe('bytes 100-199/500')
      expect(part.headers.get('x-content-type-options'), name).toBe('nosniff')
      expect((await body(part)).equals(content[rel].subarray(100, 200)), name).toBe(true)

      const open = await getRaw(ids[rel], { range: 'bytes=450-' })
      expect(open.headers.get('content-range'), name).toBe('bytes 450-499/500')
      expect((await body(open)).equals(content[rel].subarray(450)), name).toBe(true)
    }
  })

  it('streams the file with the right headers', async () => {
    const r = await getRaw(ids['pic.png'])
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('image/png')
    expect(r.headers.get('content-length')).toBe('1000')
    expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    expect(r.headers.get('content-disposition')).toBe('inline')
    expect(r.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate')
    expect(r.headers.get('accept-ranges')).toBe('bytes')
    expect(r.headers.get('etag')).toMatch(/^"sha256:[0-9a-f]{64}"$/)
    expect((await body(r)).equals(content['pic.png'])).toBe(true)
  })

  it('maps glb and gltf content types', async () => {
    expect((await getRaw(ids['models/cube.glb'])).headers.get('content-type')).toBe('model/gltf-binary')
    expect((await getRaw(ids['models/hero.gltf'])).headers.get('content-type')).toBe('model/gltf+json')
    expect((await getRaw(ids['models/hero.bin'])).headers.get('content-type')).toBe('application/octet-stream')
  })

  it('never serves svg as image/svg+xml on /raw, rasterizes svg as PNG on /image, and serves font MIME types', async () => {
    const r = await getRaw(ids['models/vector.svg'])
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('application/octet-stream')
    expect(r.headers.get('content-type')).not.toMatch(/svg/)
    expect(r.headers.get('content-security-policy')).toMatch(/sandbox/)

    const img = await getDecodedImage(ids['models/vector.svg'])
    expect(img.status).toBe(200)
    expect(img.headers.get('content-type')).toBe('image/png')
    const pngBytes = await body(img)
    expect(pngBytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    expect((await getRaw(ids['fonts/body.ttf'])).headers.get('content-type')).toBe('font/ttf')
    expect((await getRaw(ids['fonts/ui.woff2'])).headers.get('content-type')).toBe('font/woff2')
  })

  it('refuses code files with 403 and says nothing about them', async () => {
    for (const rel of ['player.gd', 'models/script.hlsl']) {
      const r = await getRaw(ids[rel])
      expect(r.status).toBe(403)
      await expectNoLeaks(r)
      expect(await r.clone().text()).not.toMatch(/player|script|SV_Target|extends/)
    }
  })

  it('returns 404 for unknown and malformed ids', async () => {
    for (const id of ['999999', 'abc', '1e3', '-1', '0x10', '1.5', '']) {
      const r = await getRaw(id)
      expect(r.status, id).toBe(404)
      await expectNoLeaks(r)
    }
  })

  it('answers generically when a file vanished after indexing', async () => {
    const r = await getRaw(ids['later-gone.png'])
    expect(r.status).toBeGreaterThanOrEqual(400)
    await expectNoLeaks(r)
  })

  it('serves an empty file', async () => {
    const r = await getRaw(ids['empty.png'])
    expect(r.status).toBe(200)
    expect(r.headers.get('content-length')).toBe('0')
    expect((await body(r)).length).toBe(0)
  })

  describe('ranges', () => {
    const full = () => content['pic.png']
    it('bytes=a-b', async () => {
      const r = await getRaw(ids['pic.png'], { Range: 'bytes=10-19' })
      expect(r.status).toBe(206)
      expect(r.headers.get('content-range')).toBe('bytes 10-19/1000')
      expect(r.headers.get('content-length')).toBe('10')
      expect((await body(r)).equals(full().subarray(10, 20))).toBe(true)
    })
    it('bytes=a- and bytes=-n', async () => {
      const open = await getRaw(ids['pic.png'], { Range: 'bytes=990-' })
      expect(open.status).toBe(206)
      expect((await body(open)).equals(full().subarray(990))).toBe(true)
      const suffix = await getRaw(ids['pic.png'], { Range: 'bytes=-5' })
      expect(suffix.headers.get('content-range')).toBe('bytes 995-999/1000')
      expect((await body(suffix)).equals(full().subarray(995))).toBe(true)
    })
    it('clamps an end past the file', async () => {
      const r = await getRaw(ids['pic.png'], { Range: 'bytes=900-5000' })
      expect(r.status).toBe(206)
      expect(r.headers.get('content-range')).toBe('bytes 900-999/1000')
    })
    it('416 for unsatisfiable ranges', async () => {
      for (const range of ['bytes=1000-', 'bytes=5000-6000', 'bytes=20-10', 'bytes=-0', 'bytes=-']) {
        const r = await getRaw(ids['pic.png'], { Range: range })
        expect(r.status, range).toBe(416)
        expect(r.headers.get('content-range')).toBe('bytes */1000')
      }
    })
    it('ignores ranges it does not support and sends the whole file', async () => {
      for (const range of ['items=0-5', 'bytes=0-5,10-15', 'garbage']) {
        const r = await getRaw(ids['pic.png'], { Range: range })
        expect(r.status, range).toBe(200)
        expect((await body(r)).length).toBe(1000)
      }
    })
  })

  it('answers 304 when the ETag matches', async () => {
    const etag = (await getRaw(ids['pic.png'])).headers.get('etag')!
    const r = await getRaw(ids['pic.png'], { 'If-None-Match': etag })
    expect(r.status).toBe(304)
  })
})

describe('GET /files/:id/sibling', () => {
  const hero = () => ids['models/hero.gltf']

  it('serves an indexed sibling', async () => {
    const r = await getSibling(hero(), 'hero.bin')
    expect(r.status).toBe(200)
    expect((await body(r)).equals(content['models/hero.bin'])).toBe(true)
    const part = await getSibling(hero(), 'hero.bin', { Range: 'bytes=0-3' })
    expect(part.status).toBe(206)
    expect((await body(part)).equals(content['models/hero.bin'].subarray(0, 4))).toBe(true)
  })

  it('decodes the ref and can reach a parent folder inside the root', async () => {
    expect((await getSibling(hero(), '../pic.png')).status).toBe(200)
    expect((await getSibling(hero(), '%2e%2e/pic.png')).status).toBe(200)
  })

  it('400 for refs that are not allowed', async () => {
    for (const ref of ['../../outside.png', '/etc/passwd', 'file:///etc/passwd', 'https://evil.example/a.png', 'data:text/plain,hi', 'C:\\x.png', 'a\\b.png', 'x.png?y=1']) {
      const r = await getSibling(hero(), ref)
      expect(r.status, ref).toBe(400)
      await expectNoLeaks(r)
    }
  })

  it('400 with no ref, 404 for something not indexed', async () => {
    expect((await getSibling(hero())).status).toBe(400)
    expect((await getSibling(hero(), '')).status).toBe(400)
    const r = await getSibling(hero(), 'nope.bin')
    expect(r.status).toBe(404)
    await expectNoLeaks(r)
  })

  it('403 for a code file sibling, and svg siblings are still opaque', async () => {
    expect((await getSibling(hero(), 'script.hlsl')).status).toBe(403)
    const svg = await getSibling(hero(), 'vector.svg')
    expect(svg.headers.get('content-type')).toBe('application/octet-stream')
  })

  it('404 for a bad base id, 403 when the base is code', async () => {
    expect((await getSibling('nope', 'hero.bin')).status).toBe(404)
    expect((await getSibling(999999, 'hero.bin')).status).toBe(404)
    expect((await getSibling(ids['player.gd'], 'hero.bin')).status).toBe(403)
  })
})
