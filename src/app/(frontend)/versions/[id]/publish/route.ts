import { getAppPayload } from '@/lib/getAppPayload'
import { PublishError, publishFile } from '@/model'
import { capturePublishSnapshotIfEnabled } from '@/model/publishVault'
import { getCurrentProfile } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/**
 * POST /versions/:id/publish { fileId, note?: string }: mark one file of the version as published.
 * 201 { id, supersedes? }, 400 bad input or the file cannot be published, 404 no such version or file.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const { id } = await ctx.params
  if (!/^\d{1,15}$/.test(id)) return Response.json({ error: 'not found' }, { status: 404, headers })
  let body: { fileId?: unknown; note?: unknown }
  try {
    body = (await req.json()) as typeof body
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('bad')
  } catch {
    return Response.json({ error: 'expected JSON like { "fileId": 12, "note": "..." }' }, { status: 400, headers })
  }
  const fileId = body.fileId
  if ((typeof fileId !== 'number' && typeof fileId !== 'string') || !/^\d{1,15}$/.test(String(fileId))) {
    return Response.json({ error: 'a fileId is required' }, { status: 400, headers })
  }
  if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
    return Response.json({ error: 'note must be text' }, { status: 400, headers })
  }
  try {
    const payload = await getAppPayload()
    const profile = await getCurrentProfile(req, payload)
    const result = await publishFile(payload, { versionId: id, fileId: String(fileId), note: body.note as string | undefined, profileId: profile.id })
    await capturePublishSnapshotIfEnabled(payload, { publishId: result.id, versionId: id, fileId: String(fileId) }).catch(() => undefined)
    return Response.json(result, { status: 201, headers })
  } catch (e) {
    if (e instanceof PublishError) {
      return Response.json({ error: e.message }, { status: e.message.startsWith('no such') ? 404 : 400, headers })
    }
    console.error('[publish] unexpected error:', e instanceof Error ? e.name : 'unknown')
    return Response.json({ error: 'could not publish' }, { status: 500, headers })
  }
}
