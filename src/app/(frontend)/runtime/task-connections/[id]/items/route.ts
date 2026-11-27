import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleSearchItems } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleSearchItems(await getPayload({ config: await config }), (await ctx.params).id, req)
}
