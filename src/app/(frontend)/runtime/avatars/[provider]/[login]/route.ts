import { handleAvatar } from '@/tasks/people'

export const dynamic = 'force-dynamic'

/** GET /runtime/avatars/:provider/:login: a tracker person's cached avatar (a small WebP), or 404 for initials. */
export async function GET(req: Request, ctx: { params: Promise<{ provider: string; login: string }> }) {
  const { provider, login } = await ctx.params
  return handleAvatar(provider, login, req)
}
