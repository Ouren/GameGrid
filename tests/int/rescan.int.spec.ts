import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { currentOs } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-rescan-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
process.env.GG_CACHE_DIR = path.join(tmp, 'cache')
delete process.env.GG_AUTOSTART

type Post = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>
let payload: Payload
let rt: typeof import('@/runtime')
let rescan: Post
let statusGET: () => Promise<Response>
const root = path.join(tmp, 'root')
let sourceId: string

const status = () => rt.getRuntimeStatus().sources.find((s) => s.id === sourceId)!
const post = (id: string, headers: Record<string, string> = {}) =>
  rescan(new Request(`http://localhost:3000/runtime/sources/${id}/rescan`, { method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', ...headers } }), {
    params: Promise.resolve({ id }),
  })
async function waitFor(fn: () => boolean | Promise<boolean>, what: string, ms = 30000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`timed out waiting for ${what}`)
}
const idle = () => status().state === 'watching' && status().phase === 'idle' && status().pendingAnalysis === 0 && !!status().lastReconcile

beforeAll(async () => {
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'a.png'), await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer())
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  rt = await import('@/runtime')
  rescan = (await import('@/app/(frontend)/runtime/sources/[id]/rescan/route')).POST as Post
  statusGET = (await import('@/app/(frontend)/runtime/status/route')).GET as typeof statusGET
  const src = await payload.create({ collection: 'folder-sources', data: { name: 'rs', mappings: { [currentOs()]: root }, caseSensitive: 'auto' } })
  sourceId = String(src.id)
  await rt.startRuntime(payload)
  await waitFor(idle, 'the first scan and analysis')
})
afterAll(async () => {
  await rt?.stopRuntime()
  await payload?.destroy?.()
})

describe('progress in /runtime/status', () => {
  it('has the documented fields after a first scan', async () => {
    const s = status()
    expect(s).toMatchObject({ id: sourceId, state: 'watching', phase: 'idle', pendingAnalysis: 0, filesSeen: 1, analysisDone: 1, analysisTotal: 1 })
    expect(s.filesTotal).toBeNull() // a first scan has no earlier count to compare with
    const j = await (await statusGET()).json()
    expect(Object.keys(j.sources[0]).sort()).toEqual(
      ['analysisDone', 'analysisTotal', 'filesSeen', 'filesTotal', 'git', 'id', 'lastReconcile', 'pendingAnalysis', 'phase', 'revision', 'state'].sort(),
    )
    expect(JSON.stringify(j)).not.toContain(tmp)
  })
})

describe('git state and the job queue', () => {
  it('reports git state per source (no repo here) after the post-scan sync', async () => {
    await waitFor(() => status().git.lastScanAt !== undefined, 'the git sync')
    expect(status().git.repo).toBe(false)
    expect(status().git.error).toBeUndefined()
  })

  it('POST /runtime/focus tells the queue what the user is looking at, and validates input', async () => {
    const { getJobQueue } = await import('@/jobs')
    const focus = (await import('@/app/(frontend)/runtime/focus/route')).POST as (r: Request) => Promise<Response>
    const send = (body: unknown, headers: Record<string, string> = {}) =>
      focus(new Request('http://localhost:3000/runtime/focus', { method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }))
    expect((await send({ fileId: 5, visible: [5, 6, '7'] })).status).toBe(204)
    expect((await send({ fileId: null, visible: [] })).status).toBe(204)
    for (const bad of ['nope', '[]', { fileId: 'abc' }, { fileId: -1 }, { visible: 'x' }, { visible: [1, 'a'] }, { visible: Array.from({ length: 2001 }, (_, i) => i) }]) {
      expect((await send(bad)).status, JSON.stringify(bad).slice(0, 40)).toBe(400)
    }
    expect((await send({ fileId: 1 }, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await send({ fileId: 1 }, { origin: '' })).status).toBe(403) // no Origin at all
    expect(getJobQueue().status().queued).toBeGreaterThanOrEqual(0)
  })
})

describe('POST /runtime/activity', () => {
  const send = async (body: unknown, headers: Record<string, string> = {}) =>
    ((await import('@/app/(frontend)/runtime/activity/route')).POST as (r: Request) => Promise<Response>)(
      new Request('http://localhost:3000/runtime/activity', { method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
    )

  it('modal true pauses the queue, modal false resumes it, active marks the user busy', async () => {
    const { getJobQueue } = await import('@/jobs')
    const q = getJobQueue()
    expect((await send({ modal: true })).status).toBe(204)
    expect(q.status().paused).toContain('modal')
    expect((await send({ modal: false })).status).toBe(204)
    expect(q.status().paused).not.toContain('modal')
    expect((await send({ active: true })).status).toBe(204)
    expect(q.status().paused).toContain('busy') // clears itself after a short quiet period
    await waitFor(() => !q.status().paused.includes('busy'), 'the busy pause to clear', 5000)
  })

  it('400 for a bad body, 403 from another origin', async () => {
    for (const bad of ['nope', '[]', {}, { modal: 'yes' }, { modal: 1 }, { active: false }, { active: 'true' }]) {
      expect((await send(bad)).status, JSON.stringify(bad)).toBe(400)
    }
    expect((await send({ modal: true }, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await send({ modal: true }, { origin: '' })).status).toBe(403) // no Origin at all
    const { getJobQueue } = await import('@/jobs')
    expect(getJobQueue().status().paused).not.toContain('modal')
  })
})

describe('POST /runtime/sources/:id/rescan', () => {
  it('starts a scan and answers 202; a second request while it runs is not started', async () => {
    const before = status().lastReconcile
    const [a, b] = await Promise.all([post(sourceId), post(sourceId)])
    expect(a.status).toBe(202)
    expect(b.status).toBe(202)
    expect([await a.json(), await b.json()]).toEqual([{ started: true }, { started: false }])
    expect(status().phase).not.toBe('idle') // it is scanning (or analyzing) right now
    await waitFor(() => idle() && status().lastReconcile !== before, 'the rescan to finish')
  })

  it('a rescan finds changes made while nothing was watching them, and reports progress with a known total', async () => {
    const dir = path.join(root, 'bulk')
    fs.mkdirSync(dir)
    for (let i = 0; i < 600; i++) fs.writeFileSync(path.join(dir, `f${i}.dat`), `x${i}`)
    const seenPhases = new Set<string>()
    const unsub = rt.subscribeRuntimeEvents((e) => {
      if (e.name === 'sourceStatus') seenPhases.add(String(e.data.phase))
    })
    await post(sourceId)
    let n = 0
    // A shared 2-core CI runner needs far longer than a developer machine to write, scan and analyse 600 files.
    await waitFor(
      async () => {
        n = (await payload.count({ collection: 'files', where: { sourceId: { equals: sourceId } } })).totalDocs
        return n === 601 && idle() && status().filesSeen === 601
      },
      'all 601 files to be indexed and the scan to settle',
      process.env.CI ? 180_000 : 60_000,
    ).catch((e: Error) => {
      const now = status()
      throw new Error(`${e.message} (records ${n}, filesSeen ${now.filesSeen}, state ${now.state}, phase ${now.phase}, pending analysis ${now.pendingAnalysis})`)
    })
    unsub()
    const s = status()
    expect(s.filesSeen).toBe(601)
    expect(s.filesTotal).toBeGreaterThan(0) // known from the earlier scan
    expect(seenPhases.has('scanning') || seenPhases.has('analyzing')).toBe(true)
    expect(s.analysisTotal).toBeGreaterThanOrEqual(1)
    expect(s.analysisDone).toBe(s.analysisTotal)
  }, 240000)

  /**
   * Rescans, and returns the file ids of the analysis jobs queued (a watcher scan may add its own). `change` runs after
   * the spy is in place. With `owed`, it waits for a pass to be queued: the scan reports idle just before its pass is
   * queued, so a slow machine can show idle with the pass still to come. A pass that must not happen can only be
   * waited for in time.
   */
  async function analysisQueuedByARescan(opts: { change?: () => void; owed?: boolean } = {}): Promise<string[]> {
    const { getJobQueue } = await import('@/jobs')
    const spy = vi.spyOn(getJobQueue(), 'enqueue')
    const queued = () => spy.mock.calls.filter(([kind]) => kind.startsWith('analysis')).map(([, o]) => o.key)
    try {
      opts.change?.()
      const before = status().lastReconcile
      await post(sourceId)
      await waitFor(() => idle() && status().lastReconcile !== before, 'the rescan to finish')
      if (opts.owed) await waitFor(() => queued().length > 0, 'the analysis the scan owes to be queued', 60_000)
      // A pass is queued just after the scan reports; give a wrong one time to show itself.
      await new Promise((r) => setTimeout(r, 1000))
      await waitFor(idle, 'analysis to finish')
      return queued()
    } finally {
      spy.mockRestore()
    }
  }

  it('a rescan that changes nothing queues no analysis', async () => {
    expect(await analysisQueuedByARescan()).toEqual([])
  })

  it('the revision moves for a scan that changed the index, and not for one that changed nothing', async () => {
    const rescan = async () => {
      const before = status().lastReconcile
      await post(sourceId)
      await waitFor(() => idle() && status().lastReconcile !== before, 'the rescan to finish')
      return status().revision
    }
    const start = await rescan()
    expect(await rescan()).toBe(start)
    fs.writeFileSync(path.join(root, 'revision.dat'), 'new')
    await waitFor(() => status().revision > start, 'the new file to move the revision')
    const added = status().revision
    expect(await rescan()).toBe(added)
    fs.rmSync(path.join(root, 'revision.dat'))
    await waitFor(() => status().revision > added, 'the removal to move the revision')
  }, 120_000)

  it('after a failed analysis, the next scan tries again even when nothing changed', async () => {
    const broken = path.join(root, 'broken.png')
    expect((await analysisQueuedByARescan({ change: () => fs.writeFileSync(broken, 'not a png'), owed: true })).length).toBeGreaterThan(0) // the new file
    const rec = (await payload.find({ collection: 'files', where: { and: [{ sourceId: { equals: sourceId } }, { name: { equals: 'broken.png' } }] }, depth: 0 })).docs[0]!
    expect([...new Set(await analysisQueuedByARescan({ owed: true }))]).toEqual([String(rec.id)]) // it failed, so it alone is tried again
    fs.rmSync(broken)
    await analysisQueuedByARescan() // lets the removal settle: nothing is left to retry
    expect(await analysisQueuedByARescan()).toEqual([])
  })

  it('404 for an unknown source or a malformed id, 403 from another origin', async () => {
    for (const id of ['99999', 'abc', '-1', '1e3', '']) expect((await post(id)).status, id).toBe(404)
    const r = await post(sourceId, { origin: 'https://evil.example' })
    expect(r.status).toBe(403)
    expect((await post(sourceId, { origin: '' })).status).toBe(403) // no Origin at all
    expect((await post(sourceId, { origin: 'http://localhost:3000' })).status).toBe(202)
    await waitFor(idle, 'the scan to finish')
  })

  it('answers 404 with no body details when the runtime is not running, and never throws', async () => {
    await rt.stopRuntime()
    const r = await post(sourceId)
    expect(r.status).toBe(404)
    expect(JSON.stringify(await r.json())).not.toContain(tmp)
  })
})
