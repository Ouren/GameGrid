/**
 * Shared guard for routes that change data. The server only listens on this machine, but any web
 * page the user visits can still make their browser POST to http://localhost. Browsers always send
 * an Origin header on a POST, so: the Origin must be present and must match this server's own host
 * (normalized via `isCrossOrigin` in `src/lib/requestGuard.ts`).
 * A request without one (curl, another local program, a hand-built fetch) is refused too.
 */
import { isCrossOrigin } from '@/lib/requestGuard'

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

/** Returns a 403 Response to send back, or null when the request is same-origin. */
export function assertSameOrigin(req: Request): Response | null {
  const origin = req.headers.get('origin')
  if (!origin) {
    return Response.json({ error: 'cross-origin request refused' }, { status: 403, headers })
  }
  return assertSameOriginIfPresent(req)
}

/** Checks Origin against Host only when an Origin header is sent (for same-origin GET endpoints). */
export function assertSameOriginIfPresent(req: Request): Response | null {
  const origin = req.headers.get('origin')
  if (!origin) return null
  let host: string
  try {
    host = req.headers.get('host') ?? new URL(req.url).host
  } catch {
    return Response.json({ error: 'cross-origin request refused' }, { status: 403, headers })
  }
  if (isCrossOrigin(origin, host)) {
    return Response.json({ error: 'cross-origin request refused' }, { status: 403, headers })
  }
  return null
}
