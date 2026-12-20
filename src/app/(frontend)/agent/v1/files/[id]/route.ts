import { agentJson, agentNotFound, guardAgentRequest } from '@/agent/auth'
import { agentGetFile } from '@/agent/queries'
import { parsePositiveInt } from '@/agent/sanitize'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  const { id } = await ctx.params
  const fileId = parsePositiveInt(id)
  if (fileId === null) return agentNotFound()
  try {
    const payload = await getAppPayload()
    const result = await agentGetFile(payload, fileId)
    return result ? agentJson(result) : agentNotFound()
  } catch (e) {
    console.error('[agent/files/[id]] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
