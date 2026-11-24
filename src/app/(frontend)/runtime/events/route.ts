import { eventStreamResponse } from '@/runtime/sse'

export const dynamic = 'force-dynamic'

/** GET /runtime/events: server-sent events for indexer and analysis activity. */
export async function GET(req: Request) {
  const heartbeat = Number(process.env.GG_SSE_HEARTBEAT_MS)
  return eventStreamResponse(req, Number.isFinite(heartbeat) && heartbeat >= 50 ? { heartbeatMs: heartbeat } : {})
}
