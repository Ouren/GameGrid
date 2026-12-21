/**
 * GET /runtime/posters/pending?limit=N (backlog B5): which 3D files still need a poster, for the
 * hidden render window in the desktop app. Cheap by design: each call reads at most a few small
 * pages of the `files` index (newest first), asks the cache only "does this key exist", and stops
 * as soon as it has `limit` items. Nothing here walks the whole table or lists the cache folder.
 */
import type { Payload, Where } from 'payload'

import { getJobQueue } from '../jobs'
import { posterCacheKey } from '../preview/poster'
import {
  eligibleBaseHex,
  POSTER_MAX_BYTES,
  posterHexForCandidate,
  resolvePosterPage,
  type PosterCandidate,
  type ResolvedPosterCandidate,
} from '../preview/posterPolicy'
import type { CacheStore } from '../storage'
import { parseId } from './fileResponse'
import { getFocus } from './focusState'
import { assertSameOrigin, assertSameOriginIfPresent } from './http'
import { HttpError, NO_STORE_HEADERS, readTextBody } from './jsonRoute'
import { debugLog } from './logs'
import { sharedCache } from './shared'

export { POSTER_MAX_BYTES }
const PAGE = 100
const MAX_PAGES = 10 // up to 1000 newest candidates per call, however big the library is
export const MAX_LIMIT = 20

const headers = NO_STORE_HEADERS

type Candidate = PosterCandidate

const eligible = eligibleBaseHex

/** Checksums seen with a poster in the last minute, so repeat calls skip the cache lookup but a cleared cache is noticed. */
export const DONE_TTL_MS = 60_000
/** Raise this when the renderer changes, so files that failed before are tried again. */
export const POSTER_RENDERER_VERSION = 3
/** After a failure a file is not offered again for this long; after the last try, not until it changes. */
export const POSTER_RETRY_DELAYS_MS: readonly number[] = [60_000, 10 * 60_000]
export const POSTER_MAX_TRIES = POSTER_RETRY_DELAYS_MS.length + 1

export interface PosterFailureEntry {
  tries: number
  retryAt: number
}

export interface PosterRuntimeState {
  done: Map<string, number>
  failures: Map<string, PosterFailureEntry>
  now: () => number
}

/** Creates an isolated poster queue/backoff state with an injectable clock (for deterministic tests). */
export function createPosterRuntimeState(opts?: {
  now?: () => number
  done?: Map<string, number>
  failures?: Map<string, PosterFailureEntry>
}): PosterRuntimeState {
  return {
    done: opts?.done ?? new Map(),
    failures: opts?.failures ?? new Map(),
    now: opts?.now ?? Date.now,
  }
}

const G = globalThis as unknown as {
  __ggPosterDone?: Map<string, number>
  __ggPosterFailures?: Map<string, PosterFailureEntry>
}

function defaultState(): PosterRuntimeState {
  return createPosterRuntimeState({
    done: (G.__ggPosterDone ??= new Map()),
    failures: (G.__ggPosterFailures ??= new Map()),
  })
}

const failureKey = (hex: string) => `${hex}:${POSTER_RENDERER_VERSION}`

const isDone = (state: PosterRuntimeState, hex: string): boolean => {
  const at = state.done.get(hex)
  return at !== undefined && state.now() - at < DONE_TTL_MS
}

const isHeldBack = (state: PosterRuntimeState, hex: string): boolean => {
  const f = state.failures.get(failureKey(hex))
  return f !== undefined && (f.tries >= POSTER_MAX_TRIES || state.now() < f.retryAt)
}

export function clearPosterFailure(hex: string, state: PosterRuntimeState = defaultState()): void {
  state.failures.delete(failureKey(hex))
}

function recordPosterFailure(state: PosterRuntimeState, hex: string): void {
  const tries = (state.failures.get(failureKey(hex))?.tries ?? 0) + 1
  if (state.failures.size > 50_000) state.failures.clear()
  state.failures.set(failureKey(hex), { tries, retryAt: state.now() + (POSTER_RETRY_DELAYS_MS[tries - 1] ?? 0) })
  debugLog(
    'jobs',
    tries >= POSTER_MAX_TRIES
      ? `poster failed ${tries} times; no more retries`
      : `poster failed (try ${tries}); retry in ${POSTER_RETRY_DELAYS_MS[tries - 1]} ms`,
  )
}

const REASON = /^poster:failed(:[^]{0,200})?$/
const MAX_FAILED_BODY_BYTES = 2000

/**
 * POST /runtime/posters/failed  { fileRecordId, reason: "poster:failed:<reason>" }
 * The desktop app reports a render that did not work, so the same file is not offered forever.
 */
export async function handlePosterFailed(
  payload: Payload,
  req: Request,
  state: PosterRuntimeState = defaultState(),
): Promise<Response> {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const bad = () => Response.json({ error: 'expected { fileRecordId, reason: "poster:failed:..." }' }, { status: 400, headers })
  let body: { fileRecordId?: unknown; reason?: unknown } | null
  try {
    const text = await readTextBody(req, MAX_FAILED_BODY_BYTES)
    body = JSON.parse(text) as typeof body
  } catch (e) {
    if (e instanceof HttpError && e.status === 413) {
      return Response.json({ error: e.message }, { status: 413, headers })
    }
    return bad()
  }
  const id = parseId(String(body?.fileRecordId ?? ''))
  if (id === null || typeof body?.reason !== 'string' || !REASON.test(body.reason)) return bad()
  try {
    const doc = await payload.findByID({ collection: 'files', id, depth: 0, disableErrors: true })
    const hex = doc ? await posterHexFor(payload, doc) : null
    if (!hex) return Response.json({ error: 'not found' }, { status: 404, headers })
    recordPosterFailure(state, hex)
    return new Response(null, { status: 204, headers })
  } catch {
    return Response.json({ error: 'could not record the failure' }, { status: 500, headers })
  }
}

export const posterHexFor = posterHexForCandidate

async function needsPoster(
  state: PosterRuntimeState,
  cache: CacheStore,
  resolved: ResolvedPosterCandidate | undefined,
): Promise<boolean> {
  if (!resolved || !resolved.posterable || !resolved.hex) return false
  const hex = resolved.hex
  if (isDone(state, hex) || isHeldBack(state, hex)) return false
  const key = posterCacheKey(hex)
  if (!key) return false
  if (await cache.has(key)) {
    if (state.done.size > 50_000) state.done.clear()
    state.done.set(hex, state.now())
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

export async function handlePostersPending(
  payload: Payload,
  req: Request,
  state: PosterRuntimeState = defaultState(),
): Promise<Response> {
  const refused = assertSameOriginIfPresent(req)
  if (refused) return refused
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
  const takeBatch = async (docs: readonly Candidate[]): Promise<boolean> => {
    const fresh = docs.filter((d) => {
      const k = String(d.id)
      if (seen.has(k)) return false
      seen.add(k)
      return eligible(d) !== null
    })
    if (fresh.length === 0) return items.length >= limit
    const resolvedMap = await resolvePosterPage(payload, fresh)
    for (const d of fresh) {
      if (await needsPoster(state, cache, resolvedMap.get(String(d.id)))) {
        items.push({ fileRecordId: d.id })
        if (items.length >= limit) return true
      }
    }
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
      const ordered = priority.map((id) => byId.get(id)).filter((d): d is NonNullable<typeof d> => Boolean(d))
      if (await takeBatch(ordered)) return Response.json({ items }, { headers })
    }
    // 2. Everything else, most recently added first, stopping as soon as there are enough.
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await payload.find({ collection: 'files', where: BASE, sort: '-id', limit: PAGE, page, depth: 0, pagination: true })
      if (await takeBatch(r.docs)) return Response.json({ items }, { headers })
      if (!r.hasNextPage) break
    }
  } catch {
    return Response.json({ error: 'could not list posters' }, { status: 500, headers })
  }
  return Response.json({ items }, { headers })
}
