import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleGetPalette, handlePutPalette } from '@/preview/quakePaletteHttp'

export const dynamic = 'force-dynamic'

const boot = async () => getPayload({ config: await config })

export async function GET(req: Request) {
  return handleGetPalette(await boot(), req)
}

export async function PUT(req: Request) {
  return handlePutPalette(await boot(), req)
}
