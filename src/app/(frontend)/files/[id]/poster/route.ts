import { getPayload } from 'payload'

import config from '@/payload.config'
import { handlePoster } from '@/runtime/poster'

export const dynamic = 'force-dynamic'

/** POST /files/:id/poster: store a 3D poster (WebP bytes) in the cache. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getPayload({ config: await config })
  return handlePoster(payload, id, req)
}
