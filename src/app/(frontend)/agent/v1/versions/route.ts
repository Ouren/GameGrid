import { agentJson, guardAgentRequest } from '@/agent/auth'
import { agentListVersions } from '@/agent/queries'
import { clampLimit, parsePositiveInt } from '@/agent/sanitize'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  const p = new URL(req.url).searchParams
  try {
    const payload = await getAppPayload()
    const result = await agentListVersions(payload, {
      assetId: parsePositiveInt(p.get('assetId')),
      projectId: parsePositiveInt(p.get('projectId')),
      reviewStatus: p.get('reviewStatus') ?? undefined,
      limit: clampLimit(p.get('limit'), 50, 100),
    })
    return agentJson(result)
  } catch (e) {
    console.error('[agent/versions] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
