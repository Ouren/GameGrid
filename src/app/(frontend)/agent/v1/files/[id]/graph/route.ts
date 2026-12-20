import { agentJson, agentNotFound, guardAgentRequest } from '@/agent/auth'
import { agentDependencyGraph } from '@/agent/queries'
import { parsePositiveInt } from '@/agent/sanitize'
import { getAppPayload } from '@/lib/getAppPayload'
import type { GraphDirection } from '@/model/dependencyGraph'

export const dynamic = 'force-dynamic'

const VALID_DIRS = new Set<GraphDirection>(['both', 'uses', 'usedBy'])

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = guardAgentRequest(req)
  if (denied) return denied
  const { id } = await ctx.params
  const fileId = parsePositiveInt(id)
  if (fileId === null) return agentNotFound()
  const p = new URL(req.url).searchParams
  const dirRaw = p.get('dir')
  const direction: GraphDirection = dirRaw === null ? 'both' : (dirRaw as GraphDirection)
  if (!VALID_DIRS.has(direction)) return agentJson({ error: 'invalid direction' }, 400)
  const depthRaw = p.get('depth')
  let maxDepth = 2
  if (depthRaw !== null) {
    if (depthRaw !== '1' && depthRaw !== '2' && depthRaw !== '3') return agentJson({ error: 'invalid depth' }, 400)
    maxDepth = Number(depthRaw)
  }
  try {
    const payload = await getAppPayload()
    const result = await agentDependencyGraph(payload, fileId, direction, maxDepth)
    return result ? agentJson(result) : agentNotFound()
  } catch (e) {
    console.error('[agent/files/[id]/graph] error:', e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
