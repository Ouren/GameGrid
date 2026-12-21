/**
 * Same-origin Settings UI route for viewing recent MCP Phase 2 agent actions and undoing them.
 * Deliberately does not require `isAgentWritesEnabled()` so users can always revert past actions
 * even after turning scoped agent writes back off.
 */
import { z } from 'zod'

import { agentUndoAction } from '@/agent/writes'
import { getAppPayload } from '@/lib/getAppPayload'
import { assertSameOrigin } from '@/runtime/http'
import { listAgentAuditEntries } from '@/storage/agentAuditLog'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

const undoSchema = z.object({
  actionId: z.string().trim().min(1).max(64),
})

export async function GET() {
  return Response.json({ actions: listAgentAuditEntries(50) }, { status: 200, headers: NO_STORE })
}

export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  let parsed: ReturnType<typeof undoSchema.safeParse>
  try {
    const raw = (await req.json().catch(() => null)) as unknown
    parsed = undoSchema.safeParse(raw)
  } catch {
    return Response.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE })
  }
  if (!parsed.success) {
    return Response.json({ error: 'actionId is required.' }, { status: 400, headers: NO_STORE })
  }

  const payload = await getAppPayload()
  const out = await agentUndoAction(payload, parsed.data.actionId)
  return Response.json(out.body, { status: out.status, headers: NO_STORE })
}
