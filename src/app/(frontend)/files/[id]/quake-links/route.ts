import { getAppPayload } from '@/lib/getAppPayload'
import { handleQuakeLinks } from '@/preview/quakeLinks'

export const dynamic = 'force-dynamic'

/** GET /files/:id/quake-links : read-only; the Godot links the file page did not have at once. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const payload = await getAppPayload()
  return handleQuakeLinks(payload, id)
}
