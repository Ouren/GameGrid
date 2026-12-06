import { NextResponse, type NextRequest } from 'next/server'

import { checkRequestGuard } from '@/lib/requestGuard'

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
export function proxy(req: NextRequest) {
  const refused = checkRequestGuard(
    req.method,
    req.nextUrl.pathname,
    req.headers.get('host') ?? '',
    req.headers.get('origin'),
  )
  if (refused) {
    return NextResponse.json({ error: refused.error }, { status: refused.status, headers: { 'cache-control': 'no-store' } })
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
