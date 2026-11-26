import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleDeleteConnection, handleUpdateConnection } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'
type Ctx = { params: Promise<{ id: string }> }
const boot = async () => getPayload({ config: await config })

export async function PATCH(req: Request, ctx: Ctx) {
  return handleUpdateConnection(await boot(), (await ctx.params).id, req)
}

export async function DELETE(req: Request, ctx: Ctx) {
  return handleDeleteConnection(await boot(), (await ctx.params).id, req)
}
