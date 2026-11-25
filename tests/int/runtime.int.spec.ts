import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { currentOs } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-runtime-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
process.env.GG_CACHE_DIR = path.join(tmp, 'cache')
delete process.env.GG_AUTOSTART // tests start the runtime only by calling it

let payload: Payload
let rt: typeof import('@/runtime')
let statusRoute: () => Promise<Response>

const png = (color: string) => sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer()
const status = (id: string | number) => rt.getRuntimeStatus().sources.find((s) => s.id === String(id))

async function waitFor(fn: () => boolean | Promise<boolean>, what: string, ms = 40000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function makeSource(name: string, dir: string, extra: Record<string, unknown> = {}) {
  return payload.create({
    collection: 'folder-sources',
    data: { name, mappings: { [currentOs()]: dir }, caseSensitive: 'auto', ...extra },
  })
}
const idle = (id: string | number) => () => {
  const s = status(id)
  return !!s && s.state === 'watching' && !!s.lastReconcile && s.pendingAnalysis === 0
}
const fileCount = async (sourceId: string | number) =>
  (await payload.count({ collection: 'files', where: { sourceId: { equals: String(sourceId) } } })).totalDocs
const metaCount = async () => (await payload.count({ collection: 'file-metadata' })).totalDocs

beforeAll(async () => {
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  rt = await import('@/runtime')
  statusRoute = (await import('@/app/(frontend)/runtime/status/route')).GET as () => Promise<Response>
})

afterAll(async () => {
  await rt?.stopRuntime()
  await payload?.destroy?.()
})

describe('runtime', () => {
  const rootA = path.join(tmp, 'a')
  const rootB = path.join(tmp, 'b')
  let a: { id: string | number }
  let b: { id: string | number }

  it('does nothing until it is started: no sources, no autostart on import', async () => {
    expect(rt.getRuntimeStatus()).toEqual({ sources: [] })
    expect(process.env.GG_AUTOSTART).toBeUndefined()
  })

  it('startRuntime indexes and analyzes every existing folder source', async () => {
    fs.mkdirSync(rootA)
    fs.writeFileSync(path.join(rootA, 'one.png'), await png('#f00'))
    fs.writeFileSync(path.join(rootA, 'two.png'), await png('#0f0'))
    fs.writeFileSync(path.join(rootA, 'player.gd'), 'extends Node')
    a = await makeSource('A', rootA)
    await rt.startRuntime(payload)
    await waitFor(idle(a.id), 'source A to finish its first scan and analysis')
    expect(status(a.id)!.lastReconcile!.added).toBe(3)
    expect(await fileCount(a.id)).toBe(3)
    expect(await metaCount()).toBeGreaterThanOrEqual(2) // the two PNGs; the code file is never analyzed
    const code = (await payload.find({ collection: 'files', where: { class: { equals: 'code' } }, depth: 0 })).docs[0]
    const rows = await payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(code.id) } }, depth: 0 })
    expect(rows.totalDocs).toBe(0)
  })

  it('is idempotent', async () => {
    await rt.startRuntime(payload)
    await rt.startRuntime(payload)
    expect(rt.getRuntimeStatus().sources.filter((s) => s.id === String(a.id))).toHaveLength(1)
  })

  it('serves its status over the route, with nothing but ids, states and counts', async () => {
    const r = await statusRoute()
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    const text = await r.text()
    expect(JSON.parse(text).sources.find((s: { id: string }) => s.id === String(a.id)).state).toBe('watching')
    for (const bad of [tmp, rootA, 'one.png', 'ENOENT']) expect(text.includes(bad)).toBe(false)
  })

  it('picks up changes on disk without a restart', async () => {
    fs.writeFileSync(path.join(rootA, 'three.png'), await png('#00f'))
    await waitFor(async () => (await fileCount(a.id)) === 4, 'the watcher to index a new file')
    await waitFor(idle(a.id), 'analysis of the new file')
  })

  it('a source created after startRuntime starts by itself (hooks come from the config)', async () => {
    fs.mkdirSync(rootB)
    fs.writeFileSync(path.join(rootB, 'b1.png'), await png('#ff0'))
    b = await makeSource('B', rootB)
    await waitFor(() => !!status(b.id), 'the new source to appear in the runtime status')
    await waitFor(idle(b.id), 'source B to finish')
    expect(await fileCount(b.id)).toBe(1)
  })

  it('afterChange applies edited settings (a new ignore rule) without a restart', async () => {
    fs.writeFileSync(path.join(rootB, 'skip.png'), await png('#f0f'))
    await waitFor(async () => (await fileCount(b.id)) === 2, 'skip.png to be indexed')
    const edited = await payload.update({ collection: 'folder-sources', id: b.id, data: { ignore: ['skip.png'] } })
    expect(edited.ignore).toEqual(['skip.png']) // saving is enough: the config's hook restarts the source
    await waitFor(() => !!status(b.id)?.lastReconcile && status(b.id)!.state === 'watching', 'the restarted source to rescan')
    const skip = (await payload.find({ collection: 'files', where: { relPath: { equals: 'skip.png' } }, depth: 0 })).docs[0]
    await waitFor(async () => (await payload.findByID({ collection: 'files', id: skip.id, depth: 0 })).status === 'missing', 'the ignored file to leave the index')
  })

  it('a source with unusable settings shows state "error" and does not stop the others', async () => {
    const bad = await makeSource('bad', rootA)
    await rt.sourceChangesSettled()
    // Written under the hooks and validation: what an old or hand-edited database could hold.
    await payload.db.updateOne({ collection: 'folder-sources', id: bad.id, data: { mappings: { wrongos: '/x' } } })
    await rt.folderSourceHooks.afterChange({ doc: bad, operation: 'update' } as never)
    await rt.sourceChangesSettled()
    expect(status(bad.id)!.state).toBe('error')
    expect(status(a.id)!.state).toBe('watching')
    await payload.delete({ collection: 'folder-sources', id: bad.id })
    await rt.sourceChangesSettled()
    expect(status(bad.id)).toBeUndefined()
  })

  it('survives a source whose folder goes offline, and recovers when it returns', async () => {
    const gone = rootB + '-moved'
    fs.renameSync(rootB, gone)
    await waitFor(() => status(b.id)?.state === 'offline', 'source B to go offline', 60000)
    // The server is fine, other sources are unaffected, and the status stays free of paths.
    expect(status(a.id)!.state).toBe('watching')
    expect(JSON.stringify(rt.getRuntimeStatus())).not.toContain(tmp)
    fs.renameSync(gone, rootB)
    await waitFor(() => status(b.id)?.state === 'watching', 'source B to come back', 60000)
  }, 150000)

  it('afterDelete stops the source and leaves the others running', async () => {
    await payload.delete({ collection: 'folder-sources', id: b.id }) // the config's hook stops it
    await rt.sourceChangesSettled()
    expect(status(b.id)).toBeUndefined()
    expect(status(a.id)!.state).toBe('watching')
    // later changes in the deleted source's folder are no longer indexed
    const before = await fileCount(b.id)
    fs.writeFileSync(path.join(rootB, 'late.png'), await png('#fff'))
    await new Promise((r) => setTimeout(r, 1500))
    expect(await fileCount(b.id)).toBe(before)
  })

  it('stopRuntime stops everything; the hooks then do nothing and never throw', async () => {
    await rt.stopRuntime()
    expect(rt.getRuntimeStatus()).toEqual({ sources: [] })
    await expect(rt.folderSourceHooks.afterChange({ doc: a, operation: 'update' } as never)).resolves.toBeTruthy()
    await expect(rt.folderSourceHooks.afterDelete({ doc: a } as never)).resolves.toBeTruthy()
    expect(rt.getRuntimeStatus()).toEqual({ sources: [] })
    // Saving a source while no runtime is running starts nothing.
    const idle = await makeSource('while-stopped', rootA)
    expect(rt.getRuntimeStatus()).toEqual({ sources: [] })
    await payload.delete({ collection: 'folder-sources', id: idle.id })
    expect(rt.getRuntimeStatus()).toEqual({ sources: [] })
  })

  it('startRuntime without a cache folder still scans, and does not throw', async () => {
    const saved = process.env.GG_CACHE_DIR
    delete process.env.GG_CACHE_DIR
    try {
      await expect(rt.startRuntime(payload)).resolves.toBeUndefined()
      await waitFor(() => status(a.id)?.state === 'watching' && !!status(a.id)?.lastReconcile, 'a scan without analysis')
    } finally {
      process.env.GG_CACHE_DIR = saved
      await rt.stopRuntime()
    }
  })
})
