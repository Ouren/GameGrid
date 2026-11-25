/**
 * POST /files/:id/poster (backlog B5): the poster renderer in the browser uploads a 512px WebP of a
 * 3D file; we cache it (never inside a user folder) and make a 256px copy at the key the thumbnail
 * route already serves. Same-origin only, size-capped, and the bytes must really be WebP.
 */
import type { Payload } from 'payload'
import sharp from 'sharp'

import { posterCacheKey } from '../preview/poster'
import { sharedCache, sharedFileAccess } from './shared'
import { errorResponse, parseId, thumbnailKeyFor } from './fileResponse'
import { assertSameOrigin } from './http'
import { clearPosterFailure, POSTER_MAX_BYTES } from './posters'

export const MAX_POSTER_BYTES = 2 * 1024 * 1024
/** The same list, and the same size limits, as /runtime/posters/pending: one source of truth. */
const POSTER_EXTENSIONS = new Set(Object.keys(POSTER_MAX_BYTES))
const headers = { 'Cache-Control': 'no-store' }

const fail = (status: number, error: string) => Response.json({ error }, { status, headers })

/** RIFF....WEBP */
export const looksLikeWebp = (b: Uint8Array): boolean =>
  b.length >= 12 &&
  b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
  b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50

/** Reads the request body, giving up past `max` bytes without buffering the rest. */
async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) return null
  if (!req.body) return new Uint8Array(0)
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    total += value.length
    if (total > max) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

export async function handlePoster(payload: Payload, rawId: string, req: Request): Promise<Response> {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const id = parseId(rawId)
  if (id === null) return fail(404, 'not found')
  try {
    const doc = await sharedFileAccess(payload).get(id) // 403 for code, 404 for missing or not present
    if (!doc) return fail(404, 'not found')
    const ext = (doc.ext ?? '').toLowerCase()
    if (!POSTER_EXTENSIONS.has(ext)) return fail(400, 'this file type has no poster')
    if (doc.size > POSTER_MAX_BYTES[ext]) return fail(400, 'this file is too large to preview')
    const hex = /^sha256:([0-9a-f]{64})$/.exec(doc.checksum ?? '')?.[1]
    const cache = sharedCache()
    if (!hex || !cache) return fail(404, 'no cache available for this file')
    const body = await readCapped(req, MAX_POSTER_BYTES)
    if (!body) return fail(413, 'the poster is too large')
    if (!looksLikeWebp(body)) return fail(400, 'expected a WebP image')
    // Decode once: also proves the file is a real image, not just a header.
    let small: Uint8Array
    try {
      small = await sharp(body, { limitInputPixels: 4096 * 4096 })
        .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer()
    } catch {
      return fail(400, 'expected a valid WebP image')
    }
    const bigKey = posterCacheKey(hex)
    const smallKey = thumbnailKeyFor(doc.checksum!)
    if (!bigKey || !smallKey) return fail(400, 'cannot cache this file')
    await cache.put(bigKey, body)
    await cache.put(smallKey, small)
    clearPosterFailure(hex)
    return new Response(null, { status: 204, headers })
  } catch (e) {
    return errorResponse(e)
  }
}
