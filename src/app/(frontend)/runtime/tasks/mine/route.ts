import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleMyTasks } from '@/tasks/http'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return handleMyTasks(await getPayload({ config: await config }), req)
}
