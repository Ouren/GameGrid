import { dispatchAuditRequest } from '@/audits/http'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ path?: string[] }> }

async function handle(req: Request, ctx: Ctx): Promise<Response> {
  const { path = [] } = await ctx.params
  return dispatchAuditRequest(await getAppPayload(), req, path)
}

export const GET = handle
export const POST = handle
export const DELETE = handle
