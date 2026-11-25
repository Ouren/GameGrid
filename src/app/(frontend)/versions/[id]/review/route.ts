import { getPayload } from 'payload'

import config from '@/payload.config'
import { ReviewError, setReviewStatus } from '@/model'
import { getCurrentProfile } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/**
 * POST /versions/:id/review { status: 'pending' | 'needs-changes' | 'approved', note?: string, createTask?: boolean }.
 * 200 { changed, status, taskId?, openLinkedTasks? } (changed: false means nothing was written), 400 bad input,
 * 404 no such version. `createTask` creates a task for a new needs-changes review (docs/contracts/tasks-t1.md, A).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const { id } = await ctx.params
  if (!/^\d{1,15}$/.test(id)) return Response.json({ error: 'not found' }, { status: 404, headers })
  let body: { status?: unknown; note?: unknown; createTask?: unknown }
  try {
    body = (await req.json()) as typeof body
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('bad')
  } catch {
    return Response.json({ error: 'expected JSON like { "status": "approved", "note": "..." }' }, { status: 400, headers })
  }
  if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
    return Response.json({ error: 'note must be text' }, { status: 400, headers })
  }
  if (body.createTask !== undefined && typeof body.createTask !== 'boolean') {
    return Response.json({ error: 'createTask must be true or false' }, { status: 400, headers })
  }
  try {
    const payload = await getPayload({ config: await config })
    const profile = await getCurrentProfile(req, payload)
    const result = await setReviewStatus(payload, id, body.status as never, { note: body.note as string | undefined, profileId: profile.id, createTask: body.createTask === true })
    return Response.json(result, { headers })
  } catch (e) {
    if (e instanceof ReviewError) {
      return Response.json({ error: e.message }, { status: e.message === 'no such version' ? 404 : 400, headers })
    }
    console.error('[review] unexpected error:', e instanceof Error ? e.name : 'unknown')
    return Response.json({ error: 'could not save the review' }, { status: 500, headers })
  }
}
