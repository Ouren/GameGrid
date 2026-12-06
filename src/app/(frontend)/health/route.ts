import { readDbPragmas } from '@/lib/dbPragmas'
import { getAppPayload } from '@/lib/getAppPayload'
import { writerStats } from '@/lib/singleWriter'

export const dynamic = 'force-dynamic'

export async function GET() {
  const payload = await getAppPayload()
  const pragmas = await readDbPragmas(payload)
  const writer = writerStats((payload.db as unknown as { client: unknown }).client)
  return Response.json({ ok: true, ...pragmas, writer })
}
