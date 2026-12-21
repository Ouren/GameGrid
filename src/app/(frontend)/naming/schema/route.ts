import { getAppPayload } from '@/lib/getAppPayload'
import { handleGetSchema, handlePutSchema } from '@/naming/http'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return handleGetSchema(await getAppPayload(), req)
}

export async function PUT(req: Request) {
  return handlePutSchema(await getAppPayload(), req)
}
