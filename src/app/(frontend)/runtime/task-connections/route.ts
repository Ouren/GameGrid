import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleCreateConnection, handleListConnections } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'
const boot = async () => getPayload({ config: await config })

export async function GET(req: Request) {
  return handleListConnections(await boot(), req)
}

export async function POST(req: Request) {
  return handleCreateConnection(await boot(), req)
}
