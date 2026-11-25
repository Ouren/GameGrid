import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleExport } from '@/audits/http'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleExport(await boot(), (await ctx.params).id, req)
}
