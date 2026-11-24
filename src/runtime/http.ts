/**
 * Shared guard for routes that change data. The server only listens on this machine, but any web
 * page the user visits can still make their browser POST to http://localhost. Browsers always send
 * an Origin header on a POST, so: the Origin must be present and must be this server's own host.
 * A request without one (curl, another local program, a hand-built fetch) is refused too.
 */

const headers = { 'Cache-Control': 'no-store' }

/** Returns a 403 Response to send back, or null when the request is same-origin. */
export function assertSameOrigin(req: Request): Response | null {
  const origin = req.headers.get('origin')
  let ok = false
  if (origin) {
    try {
      ok = new URL(origin).host === (req.headers.get('host') ?? new URL(req.url).host)
    } catch {
      ok = false
    }
  }
  return ok ? null : Response.json({ error: 'cross-origin request refused' }, { status: 403, headers })
}
