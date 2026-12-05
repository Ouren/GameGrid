import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleMilestoneSend } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  return handleMilestoneSend(await getPayload({ config: await config }), id, req)
}
