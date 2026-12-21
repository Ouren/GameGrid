import { z } from 'zod'

import { getAppPayload } from '@/lib/getAppPayload'
import { DatabaseBusyError, DatabaseClosingError } from '@/lib/singleWriter'
import { applyReviewReply, MAX_REPLY_BYTES, previewReviewReply } from '@/model/reviewPack'
import { getCurrentProfile } from '@/profiles'
import { parseId } from '@/runtime/fileResponse'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, json, parseJsonBody, queryError } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  mode: z.enum(['preview', 'apply']),
  reply: z.unknown(),
})

/** POST /runtime/review/[id]/import-reply : preview or apply an offline `.gg-review-reply.json` feedback payload. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  return queryError('review-import-reply', async () => {
    const { id: rawId } = await ctx.params
    const playlistId = parseId(rawId)
    if (playlistId === null) return json({ error: 'Invalid review queue ID.' }, 400)

    let parsedBody: z.infer<typeof bodySchema>
    try {
      parsedBody = await parseJsonBody(req, bodySchema, {
        maxBytes: MAX_REPLY_BYTES,
        errorMessage: 'Expected { mode: "preview" | "apply", reply: ... }.',
      })
    } catch (err) {
      if (err instanceof HttpError && err.status === 413) {
        return json({ error: 'Reply payload exceeds 2 MB limit.' }, 413)
      }
      throw err
    }

    try {
      const payload = await getAppPayload()
      if (parsedBody.mode === 'preview') {
        const preview = await previewReviewReply(payload, parsedBody.reply, { playlistId })
        return json({ ok: true, mode: 'preview', preview }, 200)
      }
      const profile = await getCurrentProfile(req, payload)
      const applied = await applyReviewReply(payload, parsedBody.reply, {
        playlistId,
        profileId: Number(profile.id),
      })
      return json({ ok: true, mode: 'apply', applied }, 200)
    } catch (err) {
      if (err instanceof DatabaseBusyError || err instanceof DatabaseClosingError) throw err
      const rawMsg = err instanceof Error ? err.message : ''
      if (rawMsg.startsWith('Review queue not found')) {
        return json({ error: 'Review queue not found.' }, 404)
      }
      if (rawMsg.startsWith('Invalid review reply')) {
        return json({ error: rawMsg }, 400)
      }
      return json({ error: 'Could not process feedback reply.' }, 400)
    }
  })
}
