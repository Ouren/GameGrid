import { getJobQueue } from '@/jobs'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/**
 * POST /runtime/activity { modal?: boolean, active?: true } (backlog B9). The UI tells the
 * background queue when it is busy: `modal: true` pauses all background work while a dialog is
 * open and `modal: false` resumes it; `active: true` says the user is interacting right now, which
 * holds back everything except the file they have open for a moment.
 */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  let body: { modal?: unknown; active?: unknown }
  try {
    body = (await req.json()) as typeof body
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('bad')
  } catch {
    return Response.json({ error: 'expected JSON like { "modal": true } or { "active": true }' }, { status: 400, headers })
  }
  if (('modal' in body && typeof body.modal !== 'boolean') || ('active' in body && body.active !== true) || !('modal' in body || 'active' in body)) {
    return Response.json({ error: 'modal must be true or false, active must be true' }, { status: 400, headers })
  }
  const queue = getJobQueue()
  if (typeof body.modal === 'boolean') {
    if (body.modal) queue.pause('modal')
    else queue.resume('modal')
  }
  if (body.active === true) queue.noteUserActivity()
  return new Response(null, { status: 204, headers })
}
