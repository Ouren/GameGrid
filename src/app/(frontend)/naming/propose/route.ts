import { getPayload } from 'payload'

import config from '@/payload.config'
import { handlePropose } from '@/naming/http'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function POST(req: Request) {
  return handlePropose(await boot(), req)
}
