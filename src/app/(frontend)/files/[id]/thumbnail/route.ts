import { getAppPayload } from '@/lib/getAppPayload'
import { handleThumbnail } from '@/runtime/fileResponse'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getAppPayload()
  return handleThumbnail(payload, id, req)
}
