import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleVersionTasks } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleVersionTasks(await getPayload({ config: await config }), (await ctx.params).id)
}
