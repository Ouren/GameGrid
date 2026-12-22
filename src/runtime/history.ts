/**
 * Change history (docs/contracts/integrations-top5.md §5): read-only views of `file-events`.
 *
 * Pages run newest first: by time, then by id, which the (fileRecordId, at) and (sourceId, at)
 * indexes serve. Many events share one timestamp (a scan stamps all of its own), so the cursor
 * names an event: pass `nextBefore` back as `before`.
 */
import type { Payload, Where } from 'payload'

import { withoutFolding } from '../lib/engineFiles'
import { engineHiddenIds, loadEngineClassifier, loadProtectedFileIds } from '../model/engineFiles'

export const HISTORY_TYPES = ['added', 'changed', 'moved', 'removed', 'restored'] as const
export type HistoryType = (typeof HISTORY_TYPES)[number]
export const HISTORY_DEFAULT_LIMIT = 50
export const HISTORY_MAX_LIMIT = 200
/** With engine files hidden, how many pages one request looks through to fill a page. */
const MAX_HIDE_ROUNDS = 20

export interface HistoryEvent {
  id: number
  fileId: number
  type: HistoryType
  /** ISO time, UTC. */
  at: string
  fromPath: string | null
  toPath: string | null
  /** Bytes before and after. Null when unknown (older events) or there is none (added, removed). */
  prevSize: number | null
  size: number | null
  prevChecksum: string | null
  checksum: string | null
  /** Null unless both checksums are known. */
  checksumChanged: boolean | null
}
export interface HistoryPage {
  events: HistoryEvent[]
  /** Pass as `before` for the next (older) page; null on the last page. */
  nextBefore: number | null
}
export interface RecentEvent extends HistoryEvent {
  sourceId: string | null
  /** The file as it is now; null if its record is gone. */
  file: { name: string; relPath: string; status: string } | null
}
export interface RecentPage {
  events: RecentEvent[]
  nextBefore: number | null
}

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
const ID = /^\d{1,15}$/
/** Stored as text in `files` and `file-events`. */
const SOURCE_ID = /^[\w-]{1,100}$/

class BadQuery extends Error {}

function pageParams(q: URLSearchParams): { limit: number; before: number | null } {
  const limit = q.get('limit')
  if (limit !== null && (!ID.test(limit) || Number(limit) < 1)) throw new BadQuery('limit must be a whole number from 1')
  const before = q.get('before')
  if (before !== null && !ID.test(before)) throw new BadQuery('before must be an event id')
  return {
    limit: Math.min(limit === null ? HISTORY_DEFAULT_LIMIT : Number(limit), HISTORY_MAX_LIMIT),
    before: before === null ? null : Number(before),
  }
}

/** Everything older than the cursor event. The first clause is the range the index can seek to. */
async function olderThan(payload: Payload, before: number | null): Promise<Where[]> {
  if (before === null) return []
  const found = await payload.find({ collection: 'file-events', where: { id: { equals: before } }, select: { at: true }, limit: 1, pagination: false, depth: 0 })
  const at = found.docs[0]?.at
  if (!at) throw new BadQuery('before must be an event id')
  return [{ at: { less_than_equal: at } }, { or: [{ at: { less_than: at } }, { id: { less_than: before } }] }]
}

async function findPage(payload: Payload, where: Where[], limit: number) {
  const found = await payload.find({
    collection: 'file-events',
    ...(where.length ? { where: { and: where } } : {}),
    sort: ['-at', '-id'],
    limit: limit + 1, // one extra says whether there is an older page
    pagination: false,
    depth: 0,
  })
  const docs = found.docs.slice(0, limit)
  return { docs, nextBefore: found.docs.length > limit ? Number(docs[docs.length - 1].id) : null }
}

type EventDoc = Awaited<ReturnType<typeof findPage>>['docs'][number]

const toEvent = (d: EventDoc): HistoryEvent => ({
  id: Number(d.id),
  fileId: Number(d.fileRecordId),
  type: d.type as HistoryType,
  at: d.at,
  fromPath: d.fromPath ?? null,
  toPath: d.toPath ?? null,
  prevSize: d.prevSize ?? null,
  size: d.size ?? null,
  prevChecksum: d.prevChecksum ?? null,
  checksum: d.checksum ?? null,
  checksumChanged: d.prevChecksum && d.checksum ? d.prevChecksum !== d.checksum : null,
})

async function guarded(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof BadQuery) return json({ error: e.message }, 400)
    console.error('[history] unexpected error:', e instanceof Error ? e.name : 'unknown')
    return json({ error: 'could not read the history' }, 500)
  }
}

/** GET /files/:id/history?limit=&before= */
export function handleFileHistory(payload: Payload, rawId: string, req: Request): Promise<Response> {
  return guarded(async () => {
    if (!ID.test(rawId)) return json({ error: 'not found' }, 404)
    const { limit, before } = pageParams(new URL(req.url).searchParams)
    const exists = await payload.count({ collection: 'files', where: { id: { equals: Number(rawId) } } })
    if (!exists.totalDocs) return json({ error: 'not found' }, 404)
    const { docs, nextBefore } = await findPage(payload, [{ fileRecordId: { equals: String(Number(rawId)) } }, ...(await olderThan(payload, before))], limit)
    return json({ events: docs.map(toEvent), nextBefore } satisfies HistoryPage)
  })
}

/** GET /runtime/history?source=&type=&since=&limit=&before= */
export function handleRecentHistory(payload: Payload, req: Request): Promise<Response> {
  return guarded(async () => {
    const q = new URL(req.url).searchParams
    const { limit, before } = pageParams(q)
    const where: Where[] = []
    const source = q.get('source')
    if (source) {
      if (!SOURCE_ID.test(source)) throw new BadQuery('source must be a folder source id')
      where.push({ sourceId: { equals: source } })
    }
    const type = q.get('type')
    if (type) {
      const types = type.split(',')
      if (!types.every((t) => (HISTORY_TYPES as readonly string[]).includes(t))) throw new BadQuery(`type must be one of ${HISTORY_TYPES.join(', ')}`)
      where.push({ type: { in: types } })
    }
    const since = q.get('since')
    if (since) {
      const ms = Date.parse(since)
      if (!Number.isFinite(ms)) throw new BadQuery('since must be an ISO date or time')
      where.push({ at: { greater_than_equal: new Date(ms).toISOString() } })
    }
    // engine=hide leaves out the events of files an engine writes by itself (src/lib/engineFiles.ts).
    // Without it every event is returned, so a client that does not know the switch sees no change.
    const engine = q.get('engine')
    if (engine !== null && engine !== 'hide' && engine !== 'show') throw new BadQuery('engine must be hide or show')
    // A sprite's frame images are folded into the sprite in the Files list; a change to one still shows here.
    const classifier = engine === 'hide' ? withoutFolding(await loadEngineClassifier(payload)) : null
    const protectedIds = classifier?.any ? await loadProtectedFileIds(payload) : undefined

    const out: RecentEvent[] = []
    let cursor = before
    let nextBefore: number | null = null
    // A page that is mostly hidden events would come back short, so look further back, a few pages at most.
    for (let round = 0; round < MAX_HIDE_ROUNDS; round++) {
      const page = await findPage(payload, [...where, ...(await olderThan(payload, cursor))], limit)
      const ids = [...new Set(page.docs.map((d) => Number(d.fileRecordId)).filter(Number.isFinite))]
      const files = ids.length
        ? (await payload.find({ collection: 'files', where: { id: { in: ids } }, select: { name: true, relPath: true, status: true, sourceId: true }, limit: 0, pagination: false, depth: 0 })).docs
        : []
      const byId = new Map(files.map((f) => [Number(f.id), { name: f.name!, relPath: f.relPath!, status: f.status! }]))
      const hidden = classifier?.any
        ? await engineHiddenIds(
            payload,
            files.map((f) => ({ id: f.id, sourceId: String(f.sourceId), relPath: String(f.relPath) })),
            { classifier, protectedIds },
          )
        : new Set<string>()
      for (const d of page.docs) {
        if (hidden.has(String(d.fileRecordId))) continue
        out.push({ ...toEvent(d), sourceId: d.sourceId ?? null, file: byId.get(Number(d.fileRecordId)) ?? null })
      }
      nextBefore = page.nextBefore
      if (!classifier?.any || out.length >= limit || nextBefore === null) break
      cursor = nextBefore
    }
    if (out.length > limit) {
      out.length = limit
      nextBefore = out[limit - 1].id // more events lie after the last one kept
    }
    return json({ events: out, nextBefore } satisfies RecentPage)
  })
}
