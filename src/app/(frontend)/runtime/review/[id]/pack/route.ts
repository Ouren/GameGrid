import { getAppPayload } from '@/lib/getAppPayload'
import { buildPortableReviewPack } from '@/model/reviewPack'
import { parseId } from '@/runtime/fileResponse'
import { resolveThumbnailBytesById } from '@/runtime/thumbnails'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

/** GET /runtime/review/[id]/pack : download a self-contained single-file HTML5 review bundle. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await ctx.params
  const playlistId = parseId(rawId)
  if (playlistId === null) {
    return Response.json({ error: 'Invalid review queue ID.' }, { status: 400, headers: NO_STORE })
  }

  try {
    const payload = await getAppPayload()
    const pack = await buildPortableReviewPack(payload, playlistId, {
      includeNotes: true,
      resolveThumbnail: (file) => resolveThumbnailBytesById(payload, file.id),
    })
    return new Response(pack.html, {
      status: 200,
      headers: {
        ...NO_STORE,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="${pack.filename}"`,
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not build portable review pack.'
    const status = message.includes('not found') ? 404 : 400
    return Response.json({ error: message }, { status, headers: NO_STORE })
  }
}
