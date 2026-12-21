import { getAppPayload } from '@/lib/getAppPayload'
import { handleMyTasks } from '@/tasks/http'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return handleMyTasks(await getAppPayload(), req)
}
