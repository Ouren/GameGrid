import { agentJson, agentNotFound, guardAgentRequest } from '@/agent/auth'
import { agentReviewSummary } from '@/agent/queries'
import { parsePositiveInt } from '@/agent/sanitize'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  const p = new URL(req.url).searchParams
  try {
    const payload = await getAppPayload()
    const result = await agentReviewSummary(payload, parsePositiveInt(p.get('projectId')))
    return result ? agentJson(result) : agentNotFound()
  } catch (e) {
    console.error('[agent/review-summary] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
