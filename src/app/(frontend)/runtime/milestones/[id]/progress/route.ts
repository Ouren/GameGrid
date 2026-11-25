import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleMilestoneProgress } from '@/tasks/http'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  return handleMilestoneProgress(await getPayload({ config: await config }), id)
}
