import { getAppPayload } from '@/lib/getAppPayload'
import { handleFileHistory } from '@/runtime/history'

export const dynamic = 'force-dynamic'

/** GET /files/:id/history?limit=&before= : read-only. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getAppPayload()
  return handleFileHistory(payload, id, req)
}
