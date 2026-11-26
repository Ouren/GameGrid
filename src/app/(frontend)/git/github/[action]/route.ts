import { assertSameOrigin } from '@/runtime/http'
import { githubCancelSignIn, githubPollSignIn, githubRefreshNow, githubSignOut, githubStartSignIn, githubStatus } from '@/github/service'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'no-store' }
type Ctx = { params: Promise<{ action: string }> }

/** GET /git/github/status */
export async function GET(_req: Request, { params }: Ctx) {
  if ((await params).action !== 'status') return Response.json({ error: 'not found' }, { status: 404, headers })
  return Response.json(await githubStatus(), { headers })
}

/** POST /git/github/{sign-in | sign-in-poll | sign-in-cancel | sign-out | refresh} */
export async function POST(req: Request, { params }: Ctx) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  switch ((await params).action) {
    case 'sign-in':
      return Response.json(await githubStartSignIn(), { headers })
    case 'sign-in-poll':
      return Response.json(await githubPollSignIn(), { headers })
    case 'sign-in-cancel':
      await githubCancelSignIn()
      return Response.json(await githubStatus(), { headers })
    case 'sign-out':
      await githubSignOut()
      return Response.json(await githubStatus(), { headers })
    case 'refresh':
      return Response.json(await githubRefreshNow(), { headers })
    default:
      return Response.json({ error: 'not found' }, { status: 404, headers })
  }
}
