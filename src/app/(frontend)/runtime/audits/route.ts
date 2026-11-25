import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleListAudits } from '@/audits/http'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function GET(req: Request) {
  return handleListAudits(await boot(), req)
}
