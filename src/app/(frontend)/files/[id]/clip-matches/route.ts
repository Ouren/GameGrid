import { getPayload } from 'payload'

import config from '@/payload.config'
import { clipMatchesFor, parseChoiceBody, saveClipChoice } from '@/preview/clipMatches'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const parseId = (raw: string): number | null => (/^\d{1,15}$/.test(raw) ? Number(raw) : null)

/** GET /files/:id/clip-matches : other files' clips that fit this model, and what the user chose. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id)
  if (id === null) return json({ error: 'not found' }, 404)
  try {
    const payload = await getPayload({ config: await config })
    return json(await clipMatchesFor(payload, id))
  } catch {
    return json({ error: 'the clip matches could not be read' }, 500)
  }
}

/** POST /files/:id/clip-matches : `{ clipFileId, state: 'use' | 'reject' | 'clear' }` or `{ autoUse }`. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const id = parseId((await ctx.params).id)
  if (id === null) return json({ error: 'not found' }, 404)
  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return json({ error: 'a JSON body is required' }, 400)
  }
  const body = parseChoiceBody(raw)
  if (!body) return json({ error: 'not a clip choice' }, 400)
  try {
    const payload = await getPayload({ config: await config })
    return (await saveClipChoice(payload, id, body)) ? json({ ok: true }) : json({ error: 'not found' }, 404)
  } catch {
    return json({ error: 'the choice could not be saved' }, 500)
  }
}
