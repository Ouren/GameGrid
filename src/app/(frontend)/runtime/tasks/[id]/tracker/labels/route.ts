import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleTaskTrackerLabels } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return handleTaskTrackerLabels(await getPayload({ config: await config }), id, req)
}
