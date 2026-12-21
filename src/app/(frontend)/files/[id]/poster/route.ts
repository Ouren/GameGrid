import { getAppPayload } from '@/lib/getAppPayload'
import { handlePoster } from '@/runtime/poster'

export const dynamic = 'force-dynamic'

/** POST /files/:id/poster: store a 3D poster (WebP bytes) in the cache. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getAppPayload()
  return handlePoster(payload, id, req)
}
