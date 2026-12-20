import { getAppPayload } from '@/lib/getAppPayload'
import { loadDependencyGraph, parseGraphQuery } from '@/model/dependencyGraph'

export const dynamic = 'force-dynamic'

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

  const parsed = parseGraphQuery(new URL(req.url).searchParams)
  if (!parsed.ok) return answer({ error: 'bad request' }, 400)

  try {
    const payload = await getAppPayload()
    const graph = await loadDependencyGraph(payload, String(Number(id)), {
      direction: parsed.direction,
      maxDepth: parsed.maxDepth,
    })
    if (!graph) return answer({ error: 'not found' }, 404)
    return answer(graph, 200)
  } catch (e) {
    console.error('[files] unexpected error while loading dependency graph:', e instanceof Error ? e.name : 'unknown')
    return answer({ error: 'could not load the dependency graph for this file' }, 500)
  }
}
