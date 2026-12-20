import { agentJson, guardAgentRequest } from '@/agent/auth'
import { agentListNotes } from '@/agent/queries'
import { clampLimit, parsePositiveInt } from '@/agent/sanitize'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

const VALID_TARGETS = new Set(['assets', 'versions', 'tasks'])

export async function GET(req: Request) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  const p = new URL(req.url).searchParams
  const targetType = p.get('targetType')
  if (targetType && !VALID_TARGETS.has(targetType)) {
    return agentJson({ error: 'invalid targetType' }, 400)
  }
  try {
    const payload = await getAppPayload()
    const result = await agentListNotes(payload, {
      targetType,
      targetId: parsePositiveInt(p.get('targetId')),
      limit: clampLimit(p.get('limit'), 50, 100),
    })
    return agentJson(result)
  } catch (e) {
    console.error('[agent/notes] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
