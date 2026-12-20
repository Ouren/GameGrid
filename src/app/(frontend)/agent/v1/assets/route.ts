import { agentJson, guardAgentRequest } from '@/agent/auth'
import { agentListAssets } from '@/agent/queries'
import { clampLimit, parsePositiveInt } from '@/agent/sanitize'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  const p = new URL(req.url).searchParams
  try {
    const payload = await getAppPayload()
    const result = await agentListAssets(payload, {
      projectId: parsePositiveInt(p.get('projectId')),
      status: p.get('status') ?? undefined,
      limit: clampLimit(p.get('limit'), 50, 100),
    })
    return agentJson(result)
  } catch (e) {
    console.error('[agent/assets] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
