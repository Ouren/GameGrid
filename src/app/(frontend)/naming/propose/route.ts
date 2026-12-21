import { getAppPayload } from '@/lib/getAppPayload'
import { handlePropose } from '@/naming/http'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  return handlePropose(await getAppPayload(), req)
}
