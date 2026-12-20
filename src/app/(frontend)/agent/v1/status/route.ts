import { agentJson, guardAgentRequest } from '@/agent/auth'
import { agentStatus } from '@/agent/queries'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  try {
    const payload = await getAppPayload()
    return agentJson(await agentStatus(payload))
  } catch (e) {
    console.error('[agent/status] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
