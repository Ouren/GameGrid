import { getPayload } from 'payload'

import { readDbPragmas } from '@/lib/dbPragmas'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export async function GET() {
  const payload = await getPayload({ config: await config })
  const pragmas = await readDbPragmas(payload)
  return Response.json({ ok: true, ...pragmas })
}
