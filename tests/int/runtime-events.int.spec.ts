import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { currentOs } from '@/storage'

import { simpleMap } from '../helpers/fixturesQuake'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-events-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
process.env.GG_CACHE_DIR = path.join(tmp, 'cache')
delete process.env.GG_AUTOSTART

let payload: Payload
let rt: typeof import('@/runtime')
let eventsGET: (req: Request) => Promise<Response>
const root = path.join(tmp, 'root')
let sourceId: string

interface Parsed {
  name: string
  data: Record<string, unknown>
}
/** Reads an SSE response in the background, keeping every frame and the raw text. */
function listen(res: Response) {
  const frames: Parsed[] = []
  let raw = ''
  let done = false
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done: d } = await reader.read()
        if (d) break
        const text = dec.decode(value, { stream: true })
        raw += text
        buf += text
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i)
          buf = buf.slice(i + 2)
          const ev = /^event: (.+)$/m.exec(block)
          const data = /^data: (.+)$/m.exec(block)
          if (ev && data) frames.push({ name: ev[1], data: JSON.parse(data[1]) })
        }
      }
    } catch {
      // aborted
    }
    done = true
  })()
  return { frames, raw: () => raw, isDone: () => done, pump }
}

async function waitFor(fn: () => boolean | Promise<boolean>, what: string, ms = 30000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`timed out waiting for ${what}`)
}
const png = (c: string) => sharp({ create: { width: 4, height: 4, channels: 3, background: c } }).png().toBuffer()
const connect = (signal?: AbortSignal) => eventsGET(new Request('http://localhost/runtime/events', { signal }))

beforeAll(async () => {
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'first.png'), await png('#f00'))
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  rt = await import('@/runtime')
  eventsGET = (await import('@/app/(frontend)/runtime/events/route')).GET as typeof eventsGET
  const src = await payload.create({ collection: 'folder-sources', data: { name: 'ev', mappings: { [currentOs()]: root }, caseSensitive: 'auto' } })
  sourceId = String(src.id)
  await rt.startRuntime(payload)
  await waitFor(() => {
    const s = rt.getRuntimeStatus().sources[0]
    return !!s?.lastReconcile && s.state === 'watching' && s.pendingAnalysis === 0
  }, 'the first scan')
})
afterAll(async () => {
  await rt?.stopRuntime()
  await payload?.destroy?.()
})

describe('GET /runtime/events', () => {
  it('opens a stream, says where every source stands, and closes cleanly when the client leaves', async () => {
    const base = rt.runtimeSubscriberCount()
    const ac = new AbortController()
    const res = await connect(ac.signal)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/)
    expect(res.headers.get('cache-control')).toMatch(/no-cache/)
    const l = listen(res)
    await waitFor(() => l.frames.some((f) => f.name === 'sourceStatus'), 'the initial status')
    const first = l.frames.find((f) => f.name === 'sourceStatus')!
    expect(first.data).toMatchObject({ sourceId, state: 'watching', phase: expect.any(String), pendingAnalysis: expect.any(Number) })
    expect(l.raw()).toMatch(/^retry: 3000/)
    expect(rt.runtimeSubscriberCount()).toBe(base + 1)
    ac.abort()
    await waitFor(() => l.isDone(), 'the stream to end')
    await waitFor(() => rt.runtimeSubscriberCount() === base, 'the subscriber to be released')
  })

  it('says analysisDone when a run only removes an old result: a map overwritten by a web source map', async () => {
    const ac = new AbortController()
    const l = listen(await connect(ac.signal))
    await waitFor(() => l.raw().includes('connected'), 'the stream to open')
    fs.writeFileSync(path.join(root, 'level.map'), simpleMap())
    await waitFor(() => l.frames.some((f) => f.name === 'fileAdded' && f.data.relPath === 'level.map'), 'fileAdded')
    const id = l.frames.find((f) => f.name === 'fileAdded' && f.data.relPath === 'level.map')!.data.fileId
    const done = () => l.frames.filter((f) => f.name === 'analysisDone' && f.data.fileId === id).length
    const mapRows = async () =>
      (await payload.count({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: 'quake-map' } }] } })).totalDocs
    const idle = () => rt.getRuntimeStatus().sources[0]!.pendingAnalysis === 0
    await waitFor(async () => done() >= 1 && (await mapRows()) === 1 && idle(), 'analysisDone for the map')
    // Let every event of the first write arrive, so that only the removal can add one.
    await new Promise((r) => setTimeout(r, 3000))
    const before = done()

    fs.writeFileSync(path.join(root, 'level.map'), JSON.stringify({ version: 3, sources: [], mappings: '' }))
    await waitFor(async () => (await mapRows()) === 0, 'the old row to be removed')
    await waitFor(() => done() > before, 'analysisDone after the row was removed', 15000)
    ac.abort()
    await waitFor(() => l.isDone(), 'the stream to end')
  }, 90000)

  it('reports a new file as fileAdded, then analysisDone, with ids and relative paths only', async () => {
    const ac = new AbortController()
    const l = listen(await connect(ac.signal))
    await waitFor(() => l.raw().includes('connected'), 'the stream to open')
    fs.writeFileSync(path.join(root, 'second.png'), await png('#0f0'))
    await waitFor(() => l.frames.some((f) => f.name === 'fileAdded' && f.data.relPath === 'second.png'), 'fileAdded')
    const added = l.frames.find((f) => f.name === 'fileAdded' && f.data.relPath === 'second.png')!
    expect(added.data).toMatchObject({ sourceId, relPath: 'second.png' })
    expect(typeof added.data.fileId).toBe('number')
    await waitFor(() => l.frames.some((f) => f.name === 'analysisDone' && f.data.fileId === added.data.fileId), 'analysisDone')

    fs.renameSync(path.join(root, 'second.png'), path.join(root, 'renamed.png'))
    await waitFor(() => l.frames.some((f) => f.name === 'fileMoved'), 'fileMoved')
    expect(l.frames.find((f) => f.name === 'fileMoved')!.data).toMatchObject({ fromPath: 'second.png', relPath: 'renamed.png' })

    fs.writeFileSync(path.join(root, 'renamed.png'), await png('#00f'))
    await waitFor(() => l.frames.some((f) => f.name === 'fileChanged'), 'fileChanged')

    fs.rmSync(path.join(root, 'renamed.png'))
    await waitFor(() => l.frames.some((f) => f.name === 'fileRemoved'), 'fileRemoved')

    // Nothing that was sent contains an absolute path or the temp folder.
    const text = l.raw()
    for (const bad of [tmp, root, path.basename(tmp), 'C:\\', '/tmp/']) expect(text.includes(bad), bad).toBe(false)
    ac.abort()
    await waitFor(() => l.isDone(), 'the stream to end')
  }, 90000)

  it('turns a big burst into one summary event instead of hundreds of frames', async () => {
    const ac = new AbortController()
    const l = listen(await connect(ac.signal))
    await waitFor(() => l.raw().includes('connected'), 'the stream to open')
    const dir = path.join(root, 'bulk')
    fs.mkdirSync(dir)
    for (let i = 0; i < 260; i++) fs.writeFileSync(path.join(dir, `f${i}.dat`), `x${i}`)
    await waitFor(() => l.frames.some((f) => f.name === 'fileAdded' && f.data.overflow === true), 'a summary event', 60000)
    const summary = l.frames.find((f) => f.name === 'fileAdded' && f.data.overflow === true)!
    expect(summary.data).toMatchObject({ sourceId, overflow: true })
    expect(summary.data.count).toBeGreaterThan(200)
    expect(l.frames.filter((f) => f.name === 'fileAdded').length).toBeLessThan(30)
    ac.abort()
    await waitFor(() => l.isDone(), 'the stream to end')
  }, 120000)

  it('sends heartbeat comments', async () => {
    process.env.GG_SSE_HEARTBEAT_MS = '60'
    try {
      const ac = new AbortController()
      const l = listen(await connect(ac.signal))
      await waitFor(() => (l.raw().match(/: ping/g) ?? []).length >= 2, 'two heartbeats')
      ac.abort()
      await waitFor(() => l.isDone(), 'the stream to end')
    } finally {
      delete process.env.GG_SSE_HEARTBEAT_MS
    }
  })

  it('coalesces a flood of status events', async () => {
    const ac = new AbortController()
    const l = listen(await connect(ac.signal))
    await waitFor(() => l.raw().includes('connected'), 'the stream to open')
    for (let i = 0; i < 100; i++) rt.publishRuntimeEvent({ name: 'sourceStatus', data: { sourceId: 'flood', state: 'watching', phase: 'idle', pendingAnalysis: i } })
    await waitFor(() => l.frames.some((f) => f.data.sourceId === 'flood'), 'the status to arrive')
    await new Promise((r) => setTimeout(r, 700))
    const got = l.frames.filter((f) => f.data.sourceId === 'flood')
    expect(got.length).toBeLessThanOrEqual(2)
    expect(got[got.length - 1].data.pendingAnalysis).toBe(99) // the latest wins
    ac.abort()
    await waitFor(() => l.isDone(), 'the stream to end')
  })

  it('refuses more than 16 streams at once and frees the slots when they close', async () => {
    const base = rt.runtimeSubscriberCount()
    const acs = Array.from({ length: 20 }, () => new AbortController())
    const opened: Response[] = []
    let refused = 0
    for (const ac of acs) {
      const r = await connect(ac.signal)
      if (r.status === 503) refused++
      else opened.push(r)
    }
    expect(opened.length).toBe(16 - base)
    expect(refused).toBe(20 - (16 - base))
    for (const ac of acs) ac.abort()
    await waitFor(() => rt.runtimeSubscriberCount() === base, 'all subscribers to be released')
  })

  it('a client that never reads cannot make the server buffer forever', async () => {
    const base = rt.runtimeSubscriberCount()
    const res = await connect() // never read
    expect(res.status).toBe(200)
    for (let round = 0; round < 40; round++) {
      for (let i = 0; i < 100; i++) rt.publishRuntimeEvent({ name: 'analysisDone', data: { sourceId: `slow${i}`, fileId: round * 100 + i } })
      await new Promise((r) => setTimeout(r, 300))
      if (rt.runtimeSubscriberCount() === base) break
    }
    expect(rt.runtimeSubscriberCount()).toBe(base)
    await res.body!.cancel().catch(() => undefined)
  }, 60000)
})
