// GET /runtime/logs?part=server&lines=300: the redacted end of the app's own log (docs/contracts/integrations-top5.md §1).
// Read-only: no other method is exported. src/proxy.ts refuses non-loopback hosts in front of it.
import { LOG_PARTS, clampLines, readLogTail, type LogPart } from '@/runtime/logs'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

export async function GET(req: Request) {
  const query = new URL(req.url).searchParams
  const part = query.get('part') ?? 'server'
  if (!(LOG_PARTS as readonly string[]).includes(part)) return Response.json({ error: 'unknown log part' }, { status: 400, headers })
  try {
    return Response.json(await readLogTail({ part: part as LogPart, lines: clampLines(query.get('lines')) }), { headers })
  } catch (e) {
    console.error('[logs] could not read the log:', e instanceof Error ? e.name : 'unknown') // the name only, never a path
    return Response.json({ error: 'could not read the log' }, { status: 500, headers })
  }
}
