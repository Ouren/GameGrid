import { getPayload } from 'payload'

import config from '@/payload.config'
import { handlePosterFailed } from '@/runtime/posters'

export const dynamic = 'force-dynamic'

/** POST /runtime/posters/failed: the desktop app reports a poster that could not be rendered. */
export async function POST(req: Request) {
  const payload = await getPayload({ config: await config })
  return handlePosterFailed(payload, req)
}
