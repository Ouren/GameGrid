import { getAppPayload } from '@/lib/getAppPayload'
import { handleRecentHistory } from '@/runtime/history'

export const dynamic = 'force-dynamic'

/** GET /runtime/history?source=&type=&since=&limit=&before= : read-only. */
export async function GET(req: Request) {
  const payload = await getAppPayload()
  return handleRecentHistory(payload, req)
}
