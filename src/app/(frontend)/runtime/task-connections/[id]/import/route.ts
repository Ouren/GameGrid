import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleImport } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleImport(await getPayload({ config: await config }), (await ctx.params).id, req)
}
