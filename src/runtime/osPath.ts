/**
 * GET /files/:id/os-path?purpose=open|reveal (contract §6): the one place a real OS path leaves the
 * storage layer, and only for the Electron main process, which then opens the file with the OS's own
 * association or shows it in its folder. Pages never see paths.
 *
 *  - The caller must send `x-gg-main-token` equal to GG_MAIN_TOKEN (a per-launch random value that
 *    only Electron main knows). Anything else is a plain 404, so the route does not even reveal
 *    that it exists. With no token configured the route is off.
 *  - The path is returned only for a present, regular file whose real path is inside its root.
 *  - A code file may be revealed but never opened (opening a script can run it): 403 for open.
 *  - The path is never logged, and no error text from the OS is passed on.
 */
import { createHash, timingSafeEqual } from 'node:crypto'

import type { Payload } from 'payload'

import { parseId } from './fileResponse'
import { sharedFileAccess } from './shared'

const headers = { 'Cache-Control': 'no-store' }
const notFound = () => Response.json({ error: 'not found' }, { status: 404, headers })

/** Constant-time string comparison (digests first, so lengths do not leak). */
export function tokensMatch(given: string | null, expected: string | undefined): boolean {
  if (!expected || given === null) return false
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export async function handleOsPath(payload: Payload, rawId: string, req: Request): Promise<Response> {
  if (!tokensMatch(req.headers.get('x-gg-main-token'), process.env.GG_MAIN_TOKEN)) return notFound()
  const id = parseId(rawId)
  if (id === null) return notFound()
  const purpose = new URL(req.url).searchParams.get('purpose') ?? 'open' // the stricter one if unsaid
  if (purpose !== 'open' && purpose !== 'reveal') return Response.json({ error: 'purpose must be open or reveal' }, { status: 400, headers })
  try {
    const found = await sharedFileAccess(payload).osPath(id)
    if (!found) return notFound()
    if (found.isCode && purpose === 'open') {
      return Response.json({ error: 'code files can be shown in their folder but not opened' }, { status: 403, headers })
    }
    return Response.json({ path: found.path }, { headers })
  } catch (e) {
    console.error('[os-path] unexpected error:', e instanceof Error ? e.name : 'unknown') // the name only, never a path
    return notFound()
  }
}
