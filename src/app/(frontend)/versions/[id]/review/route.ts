import { getAppPayload } from '@/lib/getAppPayload'
import { ReviewError, setReviewStatus } from '@/model'
import { getCurrentProfile } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, json, queryError, readBody } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

/**
 * POST /versions/:id/review { status: 'pending' | 'needs-changes' | 'approved', note?: string, createTask?: boolean }.
 * 200 { changed, status, taskId?, openLinkedTasks? } (changed: false means nothing was written), 400 bad input,
 * 404 no such version. `createTask` creates a task for a new needs-changes review (docs/contracts/tasks-t1.md, A).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const { id } = await ctx.params
  if (!/^\d{1,15}$/.test(id)) return json({ error: 'not found' }, 404)
  return queryError('review', async () => {
    let raw: unknown
    try {
      raw = await readBody(req)
    } catch (e) {
      if (e instanceof HttpError && e.status === 413) throw e
      throw new HttpError('expected JSON like { "status": "approved", "note": "..." }', 400)
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError('expected JSON like { "status": "approved", "note": "..." }', 400)
    }
    const body = raw as { status?: unknown; note?: unknown; createTask?: unknown }
    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
      throw new HttpError('note must be text', 400)
    }
    if (body.createTask !== undefined && typeof body.createTask !== 'boolean') {
      throw new HttpError('createTask must be true or false', 400)
    }
    try {
      const payload = await getAppPayload()
      const profile = await getCurrentProfile(req, payload)
      const result = await setReviewStatus(payload, id, body.status as never, {
        note: body.note as string | undefined,
        profileId: profile.id,
        createTask: body.createTask === true,
      })
      return json(result)
    } catch (e) {
      if (e instanceof ReviewError) {
        throw new HttpError(e.message, e.message === 'no such version' ? 404 : 400)
      }
      throw e
    }
  })
}
