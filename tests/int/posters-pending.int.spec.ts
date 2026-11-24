import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import { posterCacheKey } from '@/preview/poster'
import { createCacheStore, currentOs, localAdapter } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-posters-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replaceAll(path.sep, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
const cacheDir = path.join(tmp, 'cache')
process.env.GG_CACHE_DIR = cacheDir

type Get = (req: Request) => Promise<Response>
type Post = (req: Request) => Promise<Response>
let payload: Payload
let pending: Get
let focus: Post
let root: string
const ids: Record<string, number> = {}
const checksum: Record<string, string> = {}
let jobs: typeof import('@/jobs')

const call = async (qs = '', headers: Record<string, string> = {}) =>
  pending(new Request(`http://localhost:3000/runtime/posters/pending${qs}`, { headers: { host: 'localhost:3000', ...headers } }))
const list = async (qs = '') => ((await (await call(qs)).json()) as { items: { fileRecordId: number }[]; paused?: boolean }).items.map((i) => i.fileRecordId)
const sendFocus = (body: unknown) =>
  focus(new Request('http://localhost:3000/runtime/focus', { method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }, body: JSON.stringify(body) }))
const hasPoster = (name: string) => createCacheStore({ dir: cacheDir }).put(posterCacheKey(checksum[name].replace('sha256:', ''))!, new Uint8Array([1]))

beforeAll(async () => {
  root = path.join(tmp, 'root')
  fs.mkdirSync(root)
  // Written in this order, so ids rise with it: the last one is "most recently added".
  for (const name of ['a.glb', 'b.gltf', 'c.fbx', 'd.glb', 'e.glb', 'huge.fbx', 'picture.png', 'script.gd', 'f.glb']) {
    fs.writeFileSync(path.join(root, name), `content of ${name}`)
  }
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  pending = (await import('@/app/(frontend)/runtime/posters/pending/route')).GET as Get
  focus = (await import('@/app/(frontend)/runtime/focus/route')).POST as Post
  jobs = await import('@/jobs')
  const mappings = { [currentOs()]: root }
  const src = await payload.create({ collection: 'folder-sources', data: { name: 'p', mappings, caseSensitive: 'auto' } })
  await createIndexer({ payload, adapter: localAdapter, source: { id: String(src.id), name: 'p', caseSensitive: 'auto', mappings }, watchMode: 'off' }).reconcile()
  for (const f of (await payload.find({ collection: 'files', limit: 0, pagination: false, depth: 0 })).docs) {
    ids[f.relPath] = f.id as number
    checksum[f.relPath] = f.checksum ?? ''
  }
  // huge.fbx claims to be over the 128 MiB cap (the record is edited; no giant file needed)
  await payload.update({ collection: 'files', id: ids['huge.fbx'], data: { size: 129 * 1024 * 1024 } })
})
afterAll(async () => {
  jobs.getJobQueue().resume('modal')
  await sendFocus({ fileId: null, visible: [] })
  await payload?.destroy?.()
})

describe('GET /runtime/posters/pending', () => {
  it('returns the newest eligible 3D file first, and only glb, gltf and fbx within the caps', async () => {
    expect(await list()).toEqual([ids['f.glb']]) // default limit 1
    const all = await list('?limit=20')
    expect(all).toEqual(['f.glb', 'e.glb', 'd.glb', 'c.fbx', 'b.gltf', 'a.glb'].map((n) => ids[n]))
    for (const never of ['picture.png', 'script.gd', 'huge.fbx']) expect(all).not.toContain(ids[never])
  })

  it('respects limit and rejects bad values', async () => {
    expect(await list('?limit=3')).toHaveLength(3)
    for (const bad of ['?limit=0', '?limit=21', '?limit=-1', '?limit=abc', '?limit=1.5', '?limit=']) {
      expect((await call(bad)).status, bad).toBe(400)
    }
  })

  it('skips files that already have a poster', async () => {
    await hasPoster('f.glb')
    const all = await list('?limit=20')
    expect(all[0]).toBe(ids['e.glb'])
    expect(all).not.toContain(ids['f.glb'])
  })

  it('puts the open file first, then the visible ones, then the rest by recency', async () => {
    expect((await sendFocus({ fileId: ids['a.glb'], visible: [ids['c.fbx'], ids['b.gltf']] })).status).toBe(204)
    expect(await list('?limit=20')).toEqual(['a.glb', 'c.fbx', 'b.gltf', 'e.glb', 'd.glb'].map((n) => ids[n]))
    // a focused file that needs no poster, or is not eligible, is not offered
    expect((await sendFocus({ fileId: ids['picture.png'], visible: [ids['huge.fbx'], ids['script.gd']] })).status).toBe(204)
    expect(await list('?limit=20')).toEqual(['e.glb', 'd.glb', 'c.fbx', 'b.gltf', 'a.glb'].map((n) => ids[n]))
    await sendFocus({ fileId: null, visible: [] })
  })

  it('backs off with paused: true while the queue is paused', async () => {
    jobs.getJobQueue().pause('modal')
    try {
      expect(await (await call('?limit=5')).json()).toEqual({ items: [], paused: true })
    } finally {
      jobs.getJobQueue().resume('modal')
    }
    expect((await list('?limit=5')).length).toBe(5)
  })

  it('does not offer a file that is gone or has no checksum yet', async () => {
    await payload.update({ collection: 'files', id: ids['e.glb'], data: { status: 'missing' } })
    await payload.update({ collection: 'files', id: ids['d.glb'], data: { checksum: null } })
    const all = await list('?limit=20')
    expect(all).not.toContain(ids['e.glb'])
    expect(all).not.toContain(ids['d.glb'])
    expect(all).toContain(ids['c.fbx'])
  })

  it('is same-origin only, and says nothing about paths', async () => {
    expect((await call('', { origin: 'https://evil.example' })).status).toBe(403)
    expect((await call('', { origin: 'http://localhost:3000' })).status).toBe(200)
    const text = JSON.stringify(await (await call('?limit=20')).json())
    for (const bad of [tmp, root, 'a.glb', 'relPath', 'checksum', 'sha256']) expect(text.includes(bad), bad).toBe(false)
  })

  it('answers with an empty list when no cache folder is configured', async () => {
    const saved = process.env.GG_CACHE_DIR
    delete process.env.GG_CACHE_DIR
    try {
      expect(await (await call('?limit=5')).json()).toEqual({ items: [] })
    } finally {
      process.env.GG_CACHE_DIR = saved
    }
  })
})
