import { getAppPayload } from '@/lib/getAppPayload'
import { getCurrentProfile } from '@/profiles'
import { handleRemoveProfile } from '@/profiles/http'

export const dynamic = 'force-dynamic'

/** POST /profiles/:id/delete -> { ok: true, profile }: marks it deleted. `profile` is the one in use afterwards. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  return handleRemoveProfile(await getAppPayload(), id, req, getCurrentProfile)
}
