import { getAppPayload } from '@/lib/getAppPayload'
import { handleGetPalette, handlePutPalette } from '@/preview/quakePaletteHttp'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return handleGetPalette(await getAppPayload(), req)
}

export async function PUT(req: Request) {
  return handlePutPalette(await getAppPayload(), req)
}
