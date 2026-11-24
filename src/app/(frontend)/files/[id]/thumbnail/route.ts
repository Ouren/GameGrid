import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleThumbnail } from '@/runtime/fileResponse'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getPayload({ config: await config })
  return handleThumbnail(payload, id, req)
}
