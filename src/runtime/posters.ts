/**
 * GET /runtime/posters/pending?limit=N (backlog B5): which 3D files still need a poster, for the
 * hidden render window in the desktop app. Cheap by design: each call reads at most a few small
 * pages of the `files` index (newest first), asks the cache only "does this key exist", and stops
 * as soon as it has `limit` items. Nothing here walks the whole table or lists the cache folder.
 */
import type { Payload, Where } from 'payload'

import { getJobQueue } from '../jobs'
import { posterCacheKey } from '../preview/poster'
import type { CacheStore } from '../storage'
import { getFocus } from './focusState'
import { sharedCache } from './shared'

const MB = 1024 * 1024
/** Same caps the previews use. */
export const POSTER_MAX_BYTES: Record<string, number> = { glb: 512 * MB, gltf: 512 * MB, fbx: 128 * MB }
const PAGE = 100
const MAX_PAGES = 10 // up to 1000 newest candidates per call, however big the library is
export const MAX_LIMIT = 20

const headers = { 'Cache-Control': 'no-store' }

interface Candidate {
  id: number | string
  ext?: string | null
  size: number
  checksum?: string | null
}

const eligible = (f: Candidate): string | null => {
  const ext = (f.ext ?? '').toLowerCase()
  const cap = POSTER_MAX_BYTES[ext]
  if (cap === undefined || f.size > cap) return null
  return /^sha256:([0-9a-f]{64})$/.exec(f.checksum ?? '')?.[1] ?? null
}

/** Checksums seen with a poster in the last minute, so repeat calls skip the cache lookup but a cleared cache is noticed. */
const DONE_TTL_MS = 60_000
const G = globalThis as unknown as { __ggPosterDone?: Map<string, number> }
const done = (): Map<string, number> => (G.__ggPosterDone ??= new Map())
const isDone = (hex: string): boolean => {
  const at = done().get(hex)
  return at !== undefined && Date.now() - at < DONE_TTL_MS
}

async function needsPoster(cache: CacheStore, f: Candidate): Promise<boolean> {
  const hex = eligible(f)
  if (!hex || isDone(hex)) return false
  const key = posterCacheKey(hex)
  if (!key) return false
  if (await cache.has(key)) {
    if (done().size > 50_000) done().clear()
    done().set(hex, Date.now())
    return false
  }
  return true
}

const BASE: Where = {
  and: [
    { status: { equals: 'present' } },
    { class: { not_equals: 'code' } },
    { ext: { in: Object.keys(POSTER_MAX_BYTES) } },
    { checksum: { exists: true } },
  ],
}

export async function handlePostersPending(payload: Payload, req: Request): Promise<Response> {
  const origin = req.headers.get('origin')
  if (origin) {
    let ok = false
    try {
      ok = new URL(origin).host === (req.headers.get('host') ?? new URL(req.url).host)
    } catch {
      ok = false
    }
    if (!ok) return Response.json({ error: 'cross-origin request refused' }, { status: 403, headers })
  }
  const raw = new URL(req.url).searchParams.get('limit')
  const limit = raw === null ? 1 : /^\d{1,3}$/.test(raw) ? Number(raw) : NaN
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return Response.json({ error: `limit must be a whole number from 1 to ${MAX_LIMIT}` }, { status: 400, headers })
  }
  // User busy or a modal open: tell the window to back off.
  if (getJobQueue().status().paused.length > 0) return Response.json({ items: [], paused: true }, { headers })

  const cache = sharedCache()
  if (!cache) return Response.json({ items: [] }, { headers })
  const items: { fileRecordId: number | string }[] = []
  const seen = new Set<string>()
  const take = async (f: Candidate): Promise<boolean> => {
    const key = String(f.id)
    if (seen.has(key)) return items.length >= limit
    seen.add(key)
    if (await needsPoster(cache, f)) items.push({ fileRecordId: f.id })
    return items.length >= limit
  }

  try {
    // 1. What the user has open, then what is on screen.
    const focus = getFocus()
    const priority = [...(focus.fileId ? [focus.fileId] : []), ...focus.visible.filter((v) => v !== focus.fileId).slice(0, 500)]
    if (priority.length) {
      const found = await payload.find({
        collection: 'files',
        where: { and: [...(BASE.and as Where[]), { id: { in: priority } }] },
        limit: priority.length,
        pagination: false,
        depth: 0,
      })
      const byId = new Map(found.docs.map((d) => [String(d.id), d]))
      for (const id of priority) {
        const d = byId.get(id)
        if (d && (await take(d))) return Response.json({ items }, { headers })
      }
    }
    // 2. Everything else, most recently added first, stopping as soon as there are enough.
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await payload.find({ collection: 'files', where: BASE, sort: '-id', limit: PAGE, page, depth: 0, pagination: true })
      for (const d of r.docs) if (await take(d)) return Response.json({ items }, { headers })
      if (!r.hasNextPage) break
    }
  } catch {
    return Response.json({ error: 'could not list posters' }, { status: 500, headers })
  }
  return Response.json({ items }, { headers })
}
