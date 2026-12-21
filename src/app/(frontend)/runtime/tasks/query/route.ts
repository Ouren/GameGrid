import { getAppPayload } from '@/lib/getAppPayload'
import { handleQueryTasks } from '@/tasks/http'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return handleQueryTasks(await getAppPayload(), req)
}
