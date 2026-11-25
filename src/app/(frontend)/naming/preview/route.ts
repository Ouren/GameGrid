import { getPayload } from 'payload'

import config from '@/payload.config'
import { handlePreview } from '@/naming/http'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function POST(req: Request) {
  return handlePreview(await boot(), req)
}
