import { NextResponse, type NextRequest } from 'next/server'

/**
 * Request guard in front of every route, Payload's own /api REST included (GraphQL is switched off).
 *
 * 1. Host allowlist: the server only binds 127.0.0.1, but a web page can still reach it through
 *    DNS rebinding (an attacker's hostname re-pointed at 127.0.0.1). Such a request carries the
 *    attacker's hostname in Host, so anything other than a loopback name is refused.
 * 2. Same-origin writes on /api: Payload's REST routes have open access (single user, no
 *    login) and no origin check of their own, so a write must carry an Origin equal to the Host.
 *    The app's own pages send it; main-process callers set it explicitly. Our own non-/api routes
 *    already call assertSameOrigin (src/runtime/http.ts).
 */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

function hostname(hostHeader: string): string {
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1).toLowerCase()
  return hostHeader.split(':')[0].toLowerCase()
}

const refuse = (error: string) => NextResponse.json({ error }, { status: 403, headers: { 'cache-control': 'no-store' } })

export function proxy(req: NextRequest) {
  const host = req.headers.get('host') ?? ''
  if (!LOOPBACK.has(hostname(host))) return refuse('host not allowed')

  if (!SAFE.has(req.method) && req.nextUrl.pathname.startsWith('/api')) {
    const origin = req.headers.get('origin')
    let ok = false
    if (origin) {
      try {
        ok = new URL(origin).host === host
      } catch {
        ok = false
      }
    }
    if (!ok) return refuse('cross-origin request refused')
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
