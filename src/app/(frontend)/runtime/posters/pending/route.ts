import { getPayload } from 'payload'

import config from '@/payload.config'
import { handlePostersPending } from '@/runtime/posters'

export const dynamic = 'force-dynamic'

/** GET /runtime/posters/pending?limit=N: 3D files that still need a poster, most important first. */
export async function GET(req: Request) {
  const payload = await getPayload({ config: await config })
  return handlePostersPending(payload, req)
}
