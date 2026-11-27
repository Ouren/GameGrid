import { getPayload } from 'payload'

import { readDbPragmas } from '@/lib/dbPragmas'
import { writerStats } from '@/lib/singleWriter'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export async function GET() {
  const payload = await getPayload({ config: await config })
  const pragmas = await readDbPragmas(payload)
  const writer = writerStats((payload.db as unknown as { client: unknown }).client)
  return Response.json({ ok: true, ...pragmas, writer })
}
