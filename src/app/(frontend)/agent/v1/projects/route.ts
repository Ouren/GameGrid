import { agentJson, guardAgentRequest } from '@/agent/auth'
import { agentProjects } from '@/agent/queries'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  try {
    const payload = await getAppPayload()
    return agentJson(await agentProjects(payload))
  } catch (e) {
    console.error('[agent/projects] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
