import { getAppPayload } from '@/lib/getAppPayload'
import { handlePreview } from '@/naming/http'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  return handlePreview(await getAppPayload(), req)
}
