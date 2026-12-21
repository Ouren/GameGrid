import { getAppPayload } from '@/lib/getAppPayload'
import { clipMatchesFor, parseChoiceBody, saveClipChoice } from '@/preview/clipMatches'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, json, queryError, readBody } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

const parseId = (raw: string): number | null => (/^\d{1,15}$/.test(raw) ? Number(raw) : null)

/** GET /files/:id/clip-matches : other files' clips that fit this model, and what the user chose. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id)
  if (id === null) return json({ error: 'not found' }, 404)
  return queryError('clip-matches', async () => {
    const payload = await getAppPayload()
    return json(await clipMatchesFor(payload, id))
  })
}

/** POST /files/:id/clip-matches : `{ clipFileId, state: 'use' | 'reject' | 'clear' }` or `{ autoUse }`. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const id = parseId((await ctx.params).id)
  if (id === null) return json({ error: 'not found' }, 404)
  return queryError('clip-matches', async () => {
    let raw: unknown
    try {
      raw = await readBody(req)
    } catch (e) {
      if (e instanceof HttpError && e.status === 413) throw e
      throw new HttpError('a JSON body is required', 400)
    }
    const body = parseChoiceBody(raw)
    if (!body) throw new HttpError('not a clip choice', 400)
    const payload = await getAppPayload()
    return (await saveClipChoice(payload, id, body)) ? json({ ok: true }) : json({ error: 'not found' }, 404)
  })
}
