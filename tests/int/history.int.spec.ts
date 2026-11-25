/** Change history routes (docs/contracts/integrations-top5.md §5), and the video classes (§2). */
import { sql } from '@payloadcms/db-sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { createIndexer, type Indexer } from '@/indexer'
import { handleFileHistory, handleRecentHistory, type HistoryPage, type RecentPage } from '@/runtime/history'
import { classify, localAdapter } from '@/storage'

import { down, up } from '@/migrations/20261125_025109_file_events_history'

import { bootPayload, bytes, findRec, makeEnv, mv, rm, seedTree, write } from '../helpers/indexMatchesDisk'

let payload: Payload
let close: () => Promise<void>
let env: ReturnType<typeof makeEnv>
let indexer: Indexer
let fileId: number
let otherId: number

const get = (qs = '') => new Request(`http://127.0.0.1/x${qs}`)
const fileHistory = async (id: number | string, qs = '') => {
  const res = await handleFileHistory(payload, String(id), get(qs))
  return { status: res.status, cache: res.headers.get('cache-control'), body: (await res.json()) as HistoryPage & { error?: string } }
}
const recent = async (qs = '') => {
  const res = await handleRecentHistory(payload, get(qs))
  return { status: res.status, body: (await res.json()) as RecentPage & { error?: string } }
}

beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
  env = makeEnv('history')
  seedTree(env.root)
  write(env.root, 'hero.glb', bytes(1, 10))
  indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, watchMode: 'off' })
  await indexer.reconcile()
  fileId = Number((await findRec(payload, env.sourceId, 'hero.glb'))!.id)
  write(env.root, 'hero.glb', bytes(2, 25))
  await indexer.reconcile()
  mv(env.root, 'hero.glb', 'moved/hero.glb')
  await indexer.reconcile()
  rm(env.root, 'moved/hero.glb')
  await indexer.reconcile()
  write(env.root, 'late.png', bytes(3, 12))
  await indexer.reconcile()
  otherId = Number((await findRec(payload, env.sourceId, 'late.png'))!.id)
}, 120_000)

afterAll(async () => {
  await indexer?.stop()
  env?.cleanup()
  await close?.()
})

describe('video classification', () => {
  it('classifies the four container types as video, whatever the case', () => {
    for (const name of ['a.mp4', 'a.M4V', 'dir/a.webm', 'a.MoV']) expect(classify(name), name).toEqual({ class: 'asset', assetType: 'video' })
  })

  it('reclassifies an unchanged file on the next scan, without a history event', async () => {
    const before = (await fileHistory(otherId)).body.events.length
    await payload.update({ collection: 'files', id: otherId, data: { assetType: 'other' } })
    expect(await indexer.reconcile()).toMatchObject({ added: 0, changed: 0, moved: 0 })
    expect((await findRec(payload, env.sourceId, 'late.png'))!.assetType).toBe('png')
    expect((await fileHistory(otherId)).body.events).toHaveLength(before)
  })
})

describe('GET /files/:id/history', () => {
  it('lists newest first, with paths, sizes and checksum changes', async () => {
    const { status, cache, body } = await fileHistory(fileId)
    expect(status).toBe(200)
    expect(cache).toBe('no-store')
    expect(body.nextBefore).toBeNull()
    expect(body.events.map((e) => e.type)).toEqual(['removed', 'moved', 'changed', 'added'])
    const [removed, moved, changed, added] = body.events
    expect(added).toMatchObject({ toPath: 'hero.glb', prevSize: null, size: 10, prevChecksum: null, checksumChanged: null })
    expect(changed).toMatchObject({ prevSize: 10, size: 25, checksumChanged: true, prevChecksum: added.checksum })
    expect(moved).toMatchObject({ fromPath: 'hero.glb', toPath: 'moved/hero.glb', prevSize: 25, size: 25, checksumChanged: false })
    expect(removed).toMatchObject({ fromPath: 'moved/hero.glb', toPath: null, prevSize: 25, size: null, checksum: null })
    for (const e of body.events) expect(Number.isNaN(Date.parse(e.at))).toBe(false)
  })

  it('pages with before, never repeating or skipping events', async () => {
    const seen: string[] = []
    let before = ''
    for (let i = 0; i < 5; i++) {
      const { body } = await fileHistory(fileId, `?limit=1${before}`)
      seen.push(...body.events.map((e) => e.type))
      if (body.nextBefore === null) break
      before = `&before=${body.nextBefore}`
    }
    expect(seen).toEqual(['removed', 'moved', 'changed', 'added'])
  })

  it('refuses bad input and unknown files', async () => {
    for (const qs of ['?limit=0', '?limit=-1', '?limit=abc', '?before=x', '?before=1.5']) expect((await fileHistory(fileId, qs)).status, qs).toBe(400)
    for (const id of ['999999', 'abc', '1 OR 1=1', '']) expect((await fileHistory(id)).status, id).toBe(404)
  })
})

describe('GET /runtime/history', () => {
  it('filters by source, type and time, and names each file', async () => {
    const all = await recent(`?source=${env.sourceId}&limit=200`)
    expect(all.status).toBe(200)
    const ids = all.body.events.map((e) => e.id)
    expect(ids).toEqual([...ids].sort((a, b) => b - a))
    expect(all.body.events[0]).toMatchObject({ type: 'added', fileId: otherId, sourceId: String(env.sourceId), file: { name: 'late.png', relPath: 'late.png', status: 'present' } })

    const some = await recent(`?source=${env.sourceId}&type=moved,removed`)
    expect(some.body.events.map((e) => e.type)).toEqual(['removed', 'moved'])
    expect(some.body.events[0].file).toMatchObject({ status: 'missing' })

    expect((await recent(`?source=${env.sourceId}&since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)).body.events).toEqual([])
    expect((await recent(`?source=${env.sourceId}&since=2000-01-01&limit=200`)).body.events).toHaveLength(ids.length)
    expect((await recent('?source=999999')).body.events).toEqual([])
    expect((await recent(`?source=${env.sourceId}&limit=2`)).body.nextBefore).toBe(ids[1])
    expect((await recent('?limit=100000')).body.events.length).toBeLessThanOrEqual(200)
  })

  it('pages a source across events that share a time, and refuses an unknown cursor', async () => {
    const all = (await recent(`?source=${env.sourceId}&limit=200`)).body.events.map((e) => e.id)
    const paged: number[] = []
    let before: number | null = null
    do {
      const { body }: { body: RecentPage } = await recent(`?source=${env.sourceId}&limit=2${before ? `&before=${before}` : ''}`)
      paged.push(...body.events.map((e) => e.id))
      before = body.nextBefore
    } while (before !== null && paged.length <= all.length)
    expect(paged).toEqual(all)
    expect((await recent('?before=999999999')).status).toBe(400)
  })

  it('refuses bad input', async () => {
    for (const qs of ['?source=a%20b', '?source=%27--', '?type=deleted', '?type=added,x', '?since=yesterday-ish', '?limit=0', '?before=-3']) {
      expect((await recent(qs)).status, qs).toBe(400)
    }
  })
})

type Db = { run: (q: unknown) => Promise<unknown>; all: (q: unknown) => Promise<Record<string, unknown>[]> }

describe('the file_events_history migration', () => {
  const db = () => (payload.db as unknown as { drizzle: Db }).drizzle
  /** The way Payload runs a migration: inside one transaction. */
  const migrate = async (step: typeof up | typeof down) => {
    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    await step({ db: session.db, payload, req: {} } as never)
    await payload.db.commitTransaction(txId)
  }
  const indexed = async () =>
    (await db().all(sql`SELECT name FROM pragma_index_info('sourceId_at_idx') ORDER BY seqno`)).map((c) => c.name)

  it('rolls back and reapplies, keeping every event and filling in its source', async () => {
    const rows = () => db().all(sql`SELECT id, file_record_id, type, at FROM file_events ORDER BY id`)
    const before = await rows()
    expect(before.length).toBeGreaterThan(0)
    expect(await indexed()).toEqual(['source_id', 'at'])

    await migrate(down)
    expect(await rows()).toEqual(before)
    expect(await indexed()).toEqual([])
    const columns = (await db().all(sql`SELECT name FROM pragma_table_info('file_events')`)).map((c) => c.name)
    expect(columns).not.toContain('source_id')

    await migrate(up)
    expect(await rows()).toEqual(before)
    expect(await indexed()).toEqual(['source_id', 'at'])
    const sources = await db().all(sql`SELECT DISTINCT source_id FROM file_events`)
    expect(sources).toEqual([{ source_id: String(env.sourceId) }])
    expect((await recent(`?source=${env.sourceId}&limit=200`)).body.events).toHaveLength(before.length)
  })

  it('serves the source query, newest first, from the index without a sort step', async () => {
    const plan = await db().all(sql`EXPLAIN QUERY PLAN SELECT id FROM file_events WHERE source_id = 'x' ORDER BY at DESC, id DESC LIMIT 51`)
    const text = plan.map((r) => String(r.detail)).join('; ')
    expect(text).toContain('sourceId_at_idx')
    expect(text).not.toContain('TEMP B-TREE')
  })
})
