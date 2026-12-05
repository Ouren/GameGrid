import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleDecodedImage } from '@/runtime/fileResponse'

export const dynamic = 'force-dynamic'

/** GET /files/:id/image : a PNG of a TGA, DDS, PCX, BMP or TIFF image, decoded on request. Read-only. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getPayload({ config: await config })
  return handleDecodedImage(payload, id, req)
}
