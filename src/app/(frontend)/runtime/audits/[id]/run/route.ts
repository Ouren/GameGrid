import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleStartAudit } from '@/audits/http'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleStartAudit(await boot(), (await ctx.params).id, req)
}
