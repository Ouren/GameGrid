import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleListWaivers, handleWaiver } from '@/audits/http'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function GET(req: Request) {
  return handleListWaivers(await boot(), req)
}

export async function POST(req: Request) {
  return handleWaiver(await boot(), req)
}

export async function DELETE(req: Request) {
  return handleWaiver(await boot(), req)
}
