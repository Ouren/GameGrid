import { guardAgentRequest } from '@/agent/auth'
import { dispatchAgentRequest } from '@/agent/dispatch'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

async function handle(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  const { path } = await ctx.params
  const payload = await getAppPayload()
  return dispatchAgentRequest(req, payload, path)
}

export const GET = handle
export const HEAD = handle
export const POST = handle
export const PUT = handle
export const PATCH = handle
export const DELETE = handle
export const OPTIONS = handle
