/**
 * Same-origin Settings UI route for viewing recent MCP Phase 2 agent actions and undoing them.
 * Deliberately does not require `isAgentWritesEnabled()` so users can always revert past actions
 * even after turning scoped agent writes back off.
 */
import { z } from 'zod'

import { agentUndoAction } from '@/agent/writes'
import { getAppPayload } from '@/lib/getAppPayload'
import { assertSameOrigin } from '@/runtime/http'
import { json, parseJsonBody, queryError } from '@/runtime/jsonRoute'
import { listAgentAuditEntries } from '@/storage/agentAuditLog'

export const dynamic = 'force-dynamic'

const undoSchema = z.object({
  actionId: z.string().trim().min(1).max(64),
})

export async function GET() {
  return json({ actions: listAgentAuditEntries(50) }, 200)
}

export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  return queryError('agent-actions', async () => {
    const body = await parseJsonBody(req, undoSchema, {
      errorMessage: 'actionId is required.',
    })
    const payload = await getAppPayload()
    const out = await agentUndoAction(payload, body.actionId)
    return json(out.body, out.status)
  })
}
