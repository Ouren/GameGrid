import { agentJson, guardAgentRequest } from '@/agent/auth'
import { agentSearchFiles } from '@/agent/queries'
import { clampLimit, parsePositiveInt } from '@/agent/sanitize'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  const p = new URL(req.url).searchParams
  try {
    const payload = await getAppPayload()
    const result = await agentSearchFiles(payload, {
      q: p.get('q') ?? undefined,
      projectId: parsePositiveInt(p.get('projectId')),
      ext: p.get('ext') ?? undefined,
      assetType: p.get('assetType') ?? undefined,
      limit: clampLimit(p.get('limit'), 50, 100),
    })
    return agentJson(result)
  } catch (e) {
    console.error('[agent/files/search] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
