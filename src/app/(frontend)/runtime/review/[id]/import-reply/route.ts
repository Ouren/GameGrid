import { z } from 'zod'

import { getAppPayload } from '@/lib/getAppPayload'
import { applyReviewReply, MAX_REPLY_BYTES, previewReviewReply } from '@/model/reviewPack'
import { readProfileCookie } from '@/profiles'
import { parseId } from '@/runtime/fileResponse'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

const bodySchema = z.object({
  mode: z.enum(['preview', 'apply']),
  reply: z.unknown(),
})

/** POST /runtime/review/[id]/import-reply : preview or apply an offline `.gg-review-reply.json` feedback payload. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  const { id: rawId } = await ctx.params
  const playlistId = parseId(rawId)
  if (playlistId === null) {
    return Response.json({ error: 'Invalid review queue ID.' }, { status: 400, headers: NO_STORE })
  }

  let rawText: string
  try {
    rawText = await req.text()
    if (new TextEncoder().encode(rawText).byteLength > MAX_REPLY_BYTES) {
      return Response.json({ error: 'Reply payload exceeds 2 MB limit.' }, { status: 413, headers: NO_STORE })
    }
  } catch {
    return Response.json({ error: 'Could not read request body.' }, { status: 400, headers: NO_STORE })
  }

  let parsedBody: z.infer<typeof bodySchema>
  try {
    const check = bodySchema.safeParse(JSON.parse(rawText))
    if (!check.success) {
      return Response.json({ error: 'Expected { mode: "preview" | "apply", reply: ... }.' }, { status: 400, headers: NO_STORE })
    }
    parsedBody = check.data
  } catch {
    return Response.json({ error: 'Invalid JSON payload.' }, { status: 400, headers: NO_STORE })
  }

  try {
    const payload = await getAppPayload()
    if (parsedBody.mode === 'preview') {
      const preview = await previewReviewReply(payload, parsedBody.reply)
      return Response.json({ ok: true, mode: 'preview', preview }, { status: 200, headers: NO_STORE })
    }
    const rawCookie = readProfileCookie(req)
    const profileId = rawCookie ? Number(rawCookie) : null
    const applied = await applyReviewReply(payload, parsedBody.reply, {
      profileId: profileId && Number.isSafeInteger(profileId) ? profileId : null,
    })
    return Response.json({ ok: true, mode: 'apply', applied }, { status: 200, headers: NO_STORE })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not process feedback reply.'
    return Response.json({ error: message }, { status: 400, headers: NO_STORE })
  }
}
