import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleSibling } from '@/runtime/fileResponse'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getPayload({ config: await config })
  return handleSibling(payload, id, req)
}
