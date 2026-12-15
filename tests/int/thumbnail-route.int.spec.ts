import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import sharp from 'sharp'

import { createIndexer } from '@/indexer'
import { createCacheStore, currentOs, localAdapter } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-thumb-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
const cacheDir = path.join(tmp, 'cache')
process.env.GG_CACHE_DIR = cacheDir

type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>
let payload: Payload
let thumb: Handler
let poster: Handler
let root: string
const ids: Record<string, number> = {}
const checksums: Record<string, string> = {}
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]) // looks like a RIFF/WEBP header

const get = (id: string | number, headers: Record<string, string> = {}) =>
  thumb(new Request(`http://localhost/files/${id}/thumbnail`, { headers }), { params: Promise.resolve({ id: String(id) }) })
const keyFor = (checksum: string) => `thumbnails/${checksum.replace('sha256:', '')}-256.webp`
const listCache = (): string[] => {
  const out: string[] = []
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name))
      else out.push(path.join(d, e.name))
    }
  }
  walk(cacheDir)
  return out
}
const listRoot = () => fs.readdirSync(root, { recursive: true }).map(String).sort()

beforeAll(async () => {
  root = path.join(tmp, 'root')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'with.png'), 'PNG-WITH')
  fs.writeFileSync(path.join(root, 'without.png'), 'PNG-WITHOUT')
  fs.writeFileSync(path.join(root, 'gone.png'), 'PNG-GONE')
  fs.writeFileSync(path.join(root, 'player.gd'), 'extends Node')
  fs.writeFileSync(path.join(root, 'cube.glb'), 'GLB-BYTES')
  for (const n of ['m.obj', 'm.stl', 'm.ply', 'm.3ds']) fs.writeFileSync(path.join(root, n), 'MESH-' + n)
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  thumb = (await import('@/app/(frontend)/files/[id]/thumbnail/route')).GET as Handler
  poster = (await import('@/app/(frontend)/files/[id]/poster/route')).POST as Handler
  const mappings = { [currentOs()]: root }
  const src = await payload.create({ collection: 'folder-sources', data: { name: 't', mappings, caseSensitive: 'auto' } })
  const ix = createIndexer({ payload, adapter: localAdapter, source: { id: String(src.id), name: 't', caseSensitive: 'auto', mappings }, watchMode: 'off' })
  await ix.reconcile()
  fs.rmSync(path.join(root, 'gone.png'))
  await ix.reconcile()
  for (const f of (await payload.find({ collection: 'files', limit: 0, pagination: false, depth: 0 })).docs) {
    ids[f.relPath] = f.id as number
    if (f.checksum) checksums[f.relPath] = f.checksum
  }
  await createCacheStore({ dir: cacheDir }).put(keyFor(checksums['with.png']), WEBP)
})
afterAll(async () => {
  const { resetSharedFileAccess } = await import('@/runtime/shared')
  await resetSharedFileAccess()
  await payload?.destroy?.()
})

describe('GET /files/:id/thumbnail', () => {
  it('serves the cached WebP with the same security headers as /raw', async () => {
    const r = await get(ids['with.png'])
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('image/webp')
    expect(r.headers.get('content-length')).toBe(String(WEBP.length))
    expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    expect(r.headers.get('content-disposition')).toBe('inline')
    expect(r.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate')
    expect(r.headers.get('content-security-policy')).toMatch(/sandbox/)
    expect(r.headers.get('etag')).toMatch(/^"sha256:[0-9a-f]{64}-256"$/)
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([...WEBP])
  })

  it('answers 304 when the ETag matches', async () => {
    const etag = (await get(ids['with.png'])).headers.get('etag')!
    expect((await get(ids['with.png'], { 'If-None-Match': etag })).status).toBe(304)
    expect((await get(ids['with.png'], { 'If-None-Match': '"other"' })).status).toBe(200)
  })

  it('is 404 when there is no cached thumbnail, and never generates one or touches the folder', async () => {
    const cacheBefore = listCache()
    const rootBefore = listRoot()
    for (let i = 0; i < 3; i++) {
      const r = await get(ids['without.png'])
      expect(r.status).toBe(404)
      expect(r.headers.get('content-type')).toMatch(/json/)
    }
    expect(listCache()).toEqual(cacheBefore)
    expect(listRoot()).toEqual(rootBefore)
  })

  it('is 403 for code files, 404 for missing, unknown and malformed ids', async () => {
    expect((await get(ids['player.gd'])).status).toBe(403)
    expect((await get(ids['gone.png'])).status).toBe(404)
    for (const id of ['999999', 'abc', '-1', '1e3', '']) expect((await get(id)).status, id).toBe(404)
  })

  it('reveals no paths in any answer', async () => {
    for (const r of [await get(ids['without.png']), await get(ids['player.gd']), await get('nope'), await get(ids['with.png'])]) {
      const text = [...r.headers.entries()].flat().join('\n') + (r.headers.get('content-type')?.includes('json') ? await r.text() : '')
      for (const bad of [tmp, root, cacheDir, path.basename(tmp), 'ENOENT']) expect(text.includes(bad), bad).toBe(false)
    }
  })

  it('is 404, not an error, when no cache folder is configured', async () => {
    const saved = process.env.GG_CACHE_DIR
    delete process.env.GG_CACHE_DIR
    try {
      expect((await get(ids['with.png'])).status).toBe(404)
    } finally {
      process.env.GG_CACHE_DIR = saved
    }
  })

  it('a changed file (new checksum) has no thumbnail until one is cached under its new key', async () => {
    fs.writeFileSync(path.join(root, 'with.png'), 'PNG-WITH-CHANGED')
    const src = (await payload.find({ collection: 'folder-sources', limit: 1, depth: 0 })).docs[0]
    const mappings = { [currentOs()]: root }
    const ix = createIndexer({ payload, adapter: localAdapter, source: { id: String(src.id), name: 't', caseSensitive: 'auto', mappings }, watchMode: 'off' })
    await ix.reconcile()
    expect((await get(ids['with.png'])).status).toBe(404)
  })
})

describe('POST /files/:id/poster', () => {
  const upload = (id: string | number, body: BodyInit | null, headers: Record<string, string> = {}) =>
    poster(
      new Request(`http://localhost:3000/files/${id}/poster`, {
        method: 'POST',
        headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'image/webp', ...headers },
        body,
      }),
      { params: Promise.resolve({ id: String(id) }) },
    )
  const webp = (size: number) => sharp({ create: { width: size, height: size, channels: 3, background: '#38f' } }).webp().toBuffer()

  it('stores the 512 poster and a 256 copy that /thumbnail then serves', async () => {
    const glb = ids['cube.glb']
    expect((await get(glb)).status).toBe(404)
    const r = await upload(glb, new Uint8Array(await webp(512)))
    expect(r.status).toBe(204)
    const hex = checksums['cube.glb'].replace('sha256:', '')
    const cache = createCacheStore({ dir: cacheDir })
    const big = await cache.get(`thumbnails/${hex}-poster-512.webp`)
    expect(big).not.toBeNull()
    expect((await sharp(big!).metadata()).width).toBe(512)
    const t = await get(glb)
    expect(t.status).toBe(200)
    expect(t.headers.get('content-type')).toBe('image/webp')
    const meta = await sharp(new Uint8Array(await t.arrayBuffer())).metadata()
    expect(Math.max(meta.width!, meta.height!)).toBe(256)
  })

  it('accepts obj, stl and ply posters like glb, gltf and fbx, refuses other mesh formats, and caps the file size', async () => {
    const body = new Uint8Array(await webp(64))
    for (const n of ['m.obj', 'm.stl', 'm.ply']) expect((await upload(ids[n], body)).status, n).toBe(204)
    expect((await upload(ids['m.3ds'], body)).status).toBe(400)
    // too large to preview: obj/stl/ply over 128 MiB, glb over 512 MiB (the record is edited; no giant file needed)
    const MiB = 1024 * 1024
    await payload.update({ collection: 'files', id: ids['m.obj'], data: { size: 128 * MiB + 1 } })
    const big = await upload(ids['m.obj'], body)
    expect(big.status).toBe(400)
    expect(JSON.stringify(await big.json())).toMatch(/too large to preview/)
    await payload.update({ collection: 'files', id: ids['m.obj'], data: { size: 128 * MiB } })
    expect((await upload(ids['m.obj'], body)).status).toBe(204)
    await payload.update({ collection: 'files', id: ids['cube.glb'], data: { size: 512 * MiB + 1 } })
    expect((await upload(ids['cube.glb'], body)).status).toBe(400)
    await payload.update({ collection: 'files', id: ids['cube.glb'], data: { size: 512 * MiB } })
    expect((await upload(ids['cube.glb'], body)).status).toBe(204)
  })

  it('refuses bytes that are not WebP, empty bodies and oversize bodies', async () => {
    const glb = ids['cube.glb']
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).png().toBuffer()
    expect((await upload(glb, new Uint8Array(png))).status).toBe(400)
    expect((await upload(glb, new Uint8Array(0))).status).toBe(400)
    const riffOnly = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3])
    expect((await upload(glb, riffOnly)).status).toBe(400) // right header, not an image
    const big = new Uint8Array(2 * 1024 * 1024 + 1)
    big.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
    expect((await upload(glb, big)).status).toBe(413)
  })

  it('refuses other file types, code files and missing files', async () => {
    const body = new Uint8Array(await webp(64))
    expect((await upload(ids['with.png'], body)).status).toBe(400) // images have no poster
    expect((await upload(ids['player.gd'], body)).status).toBe(403)
    expect((await upload(ids['gone.png'], body)).status).toBe(404)
    expect((await upload('999999', body)).status).toBe(404)
    expect((await upload('abc', body)).status).toBe(404)
  })

  it('refuses a request from another origin, and one with no Origin at all (curl, another program)', async () => {
    const body = new Uint8Array(await webp(64))
    const before = listCache()
    expect((await upload(ids['cube.glb'], body, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await upload(ids['cube.glb'], body, { origin: '' })).status).toBe(403)
    const noOrigin = new Request(`http://localhost:3000/files/${ids['cube.glb']}/poster`, { method: 'POST', headers: { host: 'localhost:3000' }, body })
    expect((await poster(noOrigin, { params: Promise.resolve({ id: String(ids['cube.glb']) }) })).status).toBe(403)
    expect(listCache()).toEqual(before) // nothing was written
  })

  it('writes only inside the cache folder, and reveals no paths', async () => {
    const rootBefore = listRoot()
    const r = await upload(ids['player.gd'], new Uint8Array(await webp(64)))
    expect(listRoot()).toEqual(rootBefore)
    const text = [...r.headers.entries()].flat().join('|') + (await r.text())
    for (const bad of [tmp, root, cacheDir, path.basename(tmp)]) expect(text.includes(bad), bad).toBe(false)
    for (const f of listCache()) expect(f.startsWith(cacheDir)).toBe(true)
  })
})
