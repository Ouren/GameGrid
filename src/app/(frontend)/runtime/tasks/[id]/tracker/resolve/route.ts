import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleTrackerResolve } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleTrackerResolve(await getPayload({ config: await config }), (await ctx.params).id, req)
}
