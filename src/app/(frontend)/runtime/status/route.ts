import { getRuntimeStatus } from '@/runtime/state' // the light module: no analysis or sharp in this route's bundle

export const dynamic = 'force-dynamic'

export async function GET() {
  return Response.json(getRuntimeStatus(), { headers: { 'Cache-Control': 'no-store' } })
}
