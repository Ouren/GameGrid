import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleResolveMilestone } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  return handleResolveMilestone(await getPayload({ config: await config }), id, req)
}
