import { rescanSource } from '@/runtime/state'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/** POST /runtime/sources/:id/rescan: scan one folder source now. No body. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  // Another web page must not be able to trigger scans: same-origin requests only.
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const { id } = await ctx.params
  if (!/^\d{1,15}$/.test(id)) return Response.json({ error: 'not found' }, { status: 404, headers })
  const result = rescanSource(id)
  if (!result) return Response.json({ error: 'not found' }, { status: 404, headers })
  return Response.json(result, { status: 202, headers })
}
