import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleQueryTasks } from '@/tasks/http'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return handleQueryTasks(await getPayload({ config: await config }), req)
}
