import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleListRepos } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return handleListRepos(await getPayload({ config: await config }), req)
}
