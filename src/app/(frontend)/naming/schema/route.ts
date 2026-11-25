import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleGetSchema, handlePutSchema } from '@/naming/http'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function GET(req: Request) {
  return handleGetSchema(await boot(), req)
}

export async function PUT(req: Request) {
  return handlePutSchema(await boot(), req)
}
