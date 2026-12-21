import { getAppPayload } from '@/lib/getAppPayload'
import { handleVersionTasks } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleVersionTasks(await getAppPayload(), (await ctx.params).id)
}
