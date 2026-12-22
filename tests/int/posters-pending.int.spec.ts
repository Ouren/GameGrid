import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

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
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  pending = (await import('@/app/(frontend)/runtime/posters/pending/route')).GET as Get
  focus = (await import('@/app/(frontend)/runtime/focus/route')).POST as Post
  jobs = await import('@/jobs')
  const mappings = { [currentOs()]: root }
  const src = await payload.create({ collection: 'folder-sources', data: { name: 'p', mappings, caseSensitive: 'auto' } })
  const indexer = createIndexer({ payload, adapter: localAdapter, source: { id: String(src.id), name: 'p', caseSensitive: 'auto', mappings }, watchMode: 'off' })
  // One scan per file, so ids rise in this order and the last one is "most recently added". A single scan of all of
  // them would give ids in folder-listing order, which is sorted on Windows but not on Linux or macOS.
  for (const name of ['a.glb', 'b.gltf', 'c.fbx', 'd.glb', 'e.glb', 'huge.fbx', 'picture.png', 'script.gd', 'f.glb']) {
    fs.writeFileSync(path.join(root, name), `content of ${name}`)
    await indexer.reconcile()
  }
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

describe('obj, stl and ply get posters too (the same 128 MiB rule as fbx)', () => {
  const newFile = (name: string, size = 100) =>
    payload.create({
      collection: 'files',
      data: {
        sourceId: 'extra', relPath: `extra/${name}`, identityKey: `extra/${name}`, name, ext: name.split('.').pop() ?? '', kind: 'file', class: 'asset',
        assetType: 'other', size, mtimeMs: 1, checksum: `sha256:${Buffer.from(name).toString('hex').padEnd(64, '0').slice(0, 64)}`, status: 'present',
        firstSeenAt: 'x', lastSeenAt: 'x',
      } as never,
    })

  it('are offered next to glb, gltf and fbx, newest first', async () => {
    const obj = await newFile('chair.obj')
    const stl = await newFile('part.stl')
    const ply = await newFile('scan.ply')
    const head = (await list('?limit=3')).map(Number)
    expect(head).toEqual([ply.id, stl.id, obj.id])
  })

  it('at 128 MiB are still offered, over it are not (too large to preview), and other mesh-like names are not', async () => {
    const MiB = 1024 * 1024
    const edge = await newFile('edge.ply', 128 * MiB)
    const over = await newFile('over.obj', 128 * MiB + 1)
    const overStl = await newFile('over.stl', 500 * MiB)
    const nope = await newFile('thing.3ds')
    const nope2 = await newFile('thing.usdz')
    const dae = await newFile('thing.dae')
    const overDae = await newFile('over.dae', 128 * MiB + 1)
    const all = (await list('?limit=20')).map(Number)
    expect(all).toContain(edge.id)
    expect(all).toContain(dae.id) // COLLADA is drawn by the 3D viewer, under the same 128 MiB rule
    for (const bad of [over, overStl, nope, nope2, overDae]) expect(all).not.toContain(bad.id)
  })

  it('a glb may be up to 512 MiB, an obj/stl/ply only 128 MiB', async () => {
    const MiB = 1024 * 1024
    const bigGlb = await newFile('big.glb', 512 * MiB)
    const tooBigGlb = await newFile('toobig.glb', 512 * MiB + 1)
    const all = (await list('?limit=20')).map(Number)
    expect(all).toContain(bigGlb.id)
    expect(all).not.toContain(tooBigGlb.id)
  })
})

describe('a poster that fails is not offered for ever', () => {
  const report = async (body: unknown, headers: Record<string, string> = { origin: 'http://localhost:3000' }) => {
    const { POST } = await import('@/app/(frontend)/runtime/posters/failed/route')
    return POST(new Request('http://localhost:3000/runtime/posters/failed', { method: 'POST', headers: { host: 'localhost:3000', ...headers }, body: JSON.stringify(body) }))
  }
  const head = async () => (await list('?limit=1')).map(Number)[0]

  it('waits after each failure, gives up after three, and tries again when the file changes', async () => {
    const hex = (c: string) => `sha256:${c.repeat(64)}`
    const doc = await payload.create({
      collection: 'files',
      data: { sourceId: 'extra', relPath: 'extra/broken.glb', identityKey: 'extra/broken.glb', name: 'broken.glb', ext: 'glb', kind: 'file', class: 'asset', assetType: 'gltf', size: 100, mtimeMs: 1, checksum: hex('b'), status: 'present', firstSeenAt: 'x', lastSeenAt: 'x' } as never,
    })
    expect(await head()).toBe(doc.id)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      for (const [attempt, wait] of [[1, 60_000], [2, 600_000]]) {
        expect((await report({ fileRecordId: doc.id, reason: 'poster:failed:timeout' })).status, `try ${attempt}`).toBe(204)
        expect(await head(), 'held back, so other files get their turn').not.toBe(doc.id)
        vi.setSystemTime(Date.now() + wait + 1000)
        expect(await head(), 'offered again after the wait').toBe(doc.id)
      }
      await report({ fileRecordId: String(doc.id), reason: 'poster:failed:load' })
      vi.setSystemTime(Date.now() + 365 * 24 * 3600_000)
      expect(await head(), 'skipped after the third failure').not.toBe(doc.id)
      await payload.update({ collection: 'files', id: doc.id, data: { checksum: hex('c') } })
      expect(await head(), 'a changed file is tried again').toBe(doc.id)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the report route is same-origin only and checks what it is given', async () => {
    const ok = { fileRecordId: ids['c.fbx'], reason: 'poster:failed:x' }
    expect((await report(ok, {})).status).toBe(403)
    expect((await report(ok, { origin: 'https://evil.example' })).status).toBe(403)
    for (const bad of [null, {}, { fileRecordId: 'abc', reason: 'poster:failed:x' }, { fileRecordId: 1, reason: 'poster:done' }, { fileRecordId: 1, reason: `poster:failed:${'x'.repeat(300)}` }]) {
      expect((await report(bad)).status, JSON.stringify(bad)).toBe(400)
    }
    expect((await report({ fileRecordId: 999999, reason: 'poster:failed:x' })).status).toBe(404)
    expect((await report({ fileRecordId: ids['picture.png'], reason: 'poster:failed:x' })).status).toBe(404)
  })
})

describe('cursor-based full-library sweep and poster upload events', () => {
  it('sweeps past maxPages with more:true, preempts on newly added higher-id files, and resets cleanly', async () => {
    const { clearPosterRuntimeState, createPosterRuntimeState, handlePostersPending } = await import('@/runtime/posters')
    const state = createPosterRuntimeState()
    const mkReq = (qs = '') => new Request(`http://localhost:3000/runtime/posters/pending${qs}`, { headers: { host: 'localhost:3000' } })
    const makeDoc = (name: string) =>
      payload.create({
        collection: 'files',
        data: {
          sourceId: 'sweep',
          relPath: `sweep/${name}`,
          identityKey: `sweep/${name}`,
          name,
          ext: 'glb',
          kind: 'file',
          class: 'asset',
          assetType: 'gltf',
          size: 100,
          mtimeMs: 1,
          checksum: `sha256:${Buffer.from(`sweep-${name}`).toString('hex').padEnd(64, '0').slice(0, 64)}`,
          status: 'present',
          firstSeenAt: 'x',
          lastSeenAt: 'x',
        } as never,
      })
    const oldest = await makeDoc('oldest.glb')
    const mid = await makeDoc('mid.glb')
    const newest = await makeDoc('newest.glb')
    const cache = createCacheStore({ dir: cacheDir })
    // Cache newest and mid so page 1 returns empty items and advances cursor past them.
    await cache.put(posterCacheKey(String(newest.checksum).replace('sha256:', ''))!, new Uint8Array([1]))
    await cache.put(posterCacheKey(String(mid.checksum).replace('sha256:', ''))!, new Uint8Array([1]))

    const r1 = (await (await handlePostersPending(payload, mkReq('?limit=1'), state, { pageSize: 2, maxPages: 1 })).json()) as {
      items: { fileRecordId: number }[]
      more?: boolean
    }
    expect(r1.items).toEqual([])
    expect(r1.more).toBe(true)
    expect(state.scanBeforeId).not.toBeNull()

    // Adding a brand-new higher-id file preempts the cursor immediately.
    const arrived = await makeDoc('arrived.glb')
    const r2 = (await (await handlePostersPending(payload, mkReq('?limit=1'), state, { pageSize: 2, maxPages: 1 })).json()) as {
      items: { fileRecordId: number }[]
      more?: boolean
    }
    expect(r2.items.map((i) => Number(i.fileRecordId))).toEqual([Number(arrived.id)])
    await cache.put(posterCacheKey(String(arrived.checksum).replace('sha256:', ''))!, new Uint8Array([1]))

    // Next sweep call reaches the older file past the initial pageSize*maxPages ceiling.
    const r3 = (await (await handlePostersPending(payload, mkReq('?limit=1'), state, { pageSize: 2, maxPages: 1 })).json()) as {
      items: { fileRecordId: number }[]
    }
    expect(r3.items.map((i) => Number(i.fileRecordId))).toEqual([Number(oldest.id)])

    // clearPosterRuntimeState clears done, failures, and cursor state.
    clearPosterRuntimeState(state)
    expect(state.done.size).toBe(0)
    expect(state.failures.size).toBe(0)
    expect(state.scanBeforeId).toBeNull()
    expect(state.highWaterId).toBe(0)
  })

  it('POST /files/:id/poster emits analysisDone and marks the poster done', async () => {
    const sharp = (await import('sharp')).default
    const { subscribeRuntimeEvents } = await import('@/runtime/events')
    const { handlePoster } = await import('@/runtime/poster')
    const events: { name: string; data: Record<string, unknown> }[] = []
    const unsub = subscribeRuntimeEvents((e) => events.push(e))
    try {
      const hex = `sha256:${'d'.repeat(64)}`
      const doc = await payload.create({
        collection: 'files',
        data: {
          sourceId: 'sweep',
          relPath: 'sweep/event.glb',
          identityKey: 'sweep/event.glb',
          name: 'event.glb',
          ext: 'glb',
          kind: 'file',
          class: 'asset',
          assetType: 'gltf',
          size: 100,
          mtimeMs: 1,
          checksum: hex,
          status: 'present',
          firstSeenAt: 'x',
          lastSeenAt: 'x',
        } as never,
      })
      const webp = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#336699' } }).webp().toBuffer()
      const res = await handlePoster(
        payload,
        String(doc.id),
        new Request(`http://localhost:3000/files/${doc.id}/poster`, {
          method: 'POST',
          headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'image/webp' },
          body: new Uint8Array(webp),
        }),
      )
      expect(res.status).toBe(204)
      expect(events.some((e) => e.name === 'analysisDone' && Number(e.data.fileId) === Number(doc.id))).toBe(true)
      expect((await list('?limit=20')).map(Number)).not.toContain(Number(doc.id))
    } finally {
      unsub()
    }
  })
})
