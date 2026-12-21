import { getAppPayload } from '@/lib/getAppPayload'
import { handleUsedBy } from '@/preview/usedBy'

export const dynamic = 'force-dynamic'

/** GET /files/:id/used-by?after=&limit= : read-only; the next page of the files that refer to this one. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getAppPayload()
  return handleUsedBy(payload, id, new URL(req.url).searchParams)
}
