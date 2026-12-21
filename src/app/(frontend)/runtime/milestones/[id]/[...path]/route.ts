import { getAppPayload } from '@/lib/getAppPayload'
import { dispatchMilestoneRequest } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string; path?: string[] }> }

async function handle(req: Request, ctx: Ctx): Promise<Response> {
  const { id, path = [] } = await ctx.params
  return dispatchMilestoneRequest(await getAppPayload(), id, req, path)
}

export const GET = handle
export const POST = handle
export const DELETE = handle
