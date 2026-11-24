import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleOsPath } from '@/runtime/osPath'

export const dynamic = 'force-dynamic'

/** GET /files/:id/os-path?purpose=open|reveal: for the desktop shell only (needs the main-process token). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getPayload({ config: await config })
  return handleOsPath(payload, id, req)
}
