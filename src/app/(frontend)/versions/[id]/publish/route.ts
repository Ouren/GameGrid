import { getAppPayload } from '@/lib/getAppPayload'
import { PublishError, publishFile } from '@/model'
import { capturePublishSnapshotIfEnabled } from '@/model/publishVault'
import { getCurrentProfile } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, json, queryError, readBody } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

/**
 * POST /versions/:id/publish { fileId, note?: string }: mark one file of the version as published.
 * 201 { id, supersedes? }, 400 bad input or the file cannot be published, 404 no such version or file.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const { id } = await ctx.params
  if (!/^\d{1,15}$/.test(id)) return json({ error: 'not found' }, 404)
  return queryError('publish', async () => {
    let raw: unknown
    try {
      raw = await readBody(req)
    } catch (e) {
      if (e instanceof HttpError && e.status === 413) throw e
      throw new HttpError('expected JSON like { "fileId": 12, "note": "..." }', 400)
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError('expected JSON like { "fileId": 12, "note": "..." }', 400)
    }
    const body = raw as { fileId?: unknown; note?: unknown }
    const fileId = body.fileId
    if ((typeof fileId !== 'number' && typeof fileId !== 'string') || !/^\d{1,15}$/.test(String(fileId))) {
      throw new HttpError('a fileId is required', 400)
    }
    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
      throw new HttpError('note must be text', 400)
    }
    try {
      const payload = await getAppPayload()
      const profile = await getCurrentProfile(req, payload)
      const result = await publishFile(payload, { versionId: id, fileId: String(fileId), note: body.note as string | undefined, profileId: profile.id })
      await capturePublishSnapshotIfEnabled(payload, { publishId: result.id, versionId: id, fileId: String(fileId) }).catch(() => undefined)
      return json(result, 201)
    } catch (e) {
      if (e instanceof PublishError) {
        throw new HttpError(e.message, e.message.startsWith('no such') ? 404 : 400)
      }
      throw e
    }
  })
}
