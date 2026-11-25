import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleMoveTask } from '@/tasks/http'

export const dynamic = 'force-dynamic'

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  return handleMoveTask(await getPayload({ config: await config }), id, req)
}
