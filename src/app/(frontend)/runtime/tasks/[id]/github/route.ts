import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleTaskGithub } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleTaskGithub(await getPayload({ config: await config }), (await ctx.params).id, req)
}
