import { getPayload } from 'payload'

import config from '@/payload.config'
import { loadDependencyGraph, type GraphDirection } from '@/model/dependencyGraph'

export const dynamic = 'force-dynamic'

const VALID_DIRS = new Set<GraphDirection>(['both', 'uses', 'usedBy'])

const answer = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  })

/** GET /files/:id/graph?dir=both|uses|usedBy&depth=1|2|3 : read-only upstream & downstream reference graph. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  if (!/^\d{1,15}$/.test(id)) return answer({ error: 'not found' }, 404)

  const params = new URL(req.url).searchParams
  const dirRaw = params.get('dir')
  const direction: GraphDirection = dirRaw === null ? 'both' : (dirRaw as GraphDirection)
  if (!VALID_DIRS.has(direction)) return answer({ error: 'bad request' }, 400)

  const depthRaw = params.get('depth')
  let maxDepth = 2
  if (depthRaw !== null) {
    if (depthRaw !== '1' && depthRaw !== '2' && depthRaw !== '3') return answer({ error: 'bad request' }, 400)
    maxDepth = Number(depthRaw)
  }

  try {
    const payload = await getPayload({ config: await config })
    const graph = await loadDependencyGraph(payload, String(Number(id)), { direction, maxDepth })
    if (!graph) return answer({ error: 'not found' }, 404)
    return answer(graph, 200)
  } catch (e) {
    console.error('[files] unexpected error while loading dependency graph:', e instanceof Error ? e.name : 'unknown')
    return answer({ error: 'could not load the dependency graph for this file' }, 500)
  }
}
