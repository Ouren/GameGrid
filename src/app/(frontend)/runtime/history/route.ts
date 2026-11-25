import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleRecentHistory } from '@/runtime/history'

export const dynamic = 'force-dynamic'

/** GET /runtime/history?source=&type=&since=&limit=&before= : read-only. */
export async function GET(req: Request) {
  const payload = await getPayload({ config: await config })
  return handleRecentHistory(payload, req)
}
