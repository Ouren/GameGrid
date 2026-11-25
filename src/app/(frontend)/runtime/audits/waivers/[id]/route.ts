import { getPayload } from 'payload'

import { handleRemoveWaiver } from '@/audits/http'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleRemoveWaiver(await boot(), (await ctx.params).id, req)
}
