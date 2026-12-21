import { getAppPayload } from '@/lib/getAppPayload'
import { dispatchTaskItemRequest } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'
// Waits for the person in main's confirmation window (up to 10 minutes): no time limit of its own.
export const maxDuration = 900

type Ctx = { params: Promise<{ id: string; path?: string[] }> }

async function handle(req: Request, ctx: Ctx): Promise<Response> {
  const { id, path = [] } = await ctx.params
  return dispatchTaskItemRequest(await getAppPayload(), id, req, path)
}

export const GET = handle
export const POST = handle
export const PATCH = handle
export const DELETE = handle
