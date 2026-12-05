import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleMilestoneResolveUnsure } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  return handleMilestoneResolveUnsure(await getPayload({ config: await config }), id, req)
}
