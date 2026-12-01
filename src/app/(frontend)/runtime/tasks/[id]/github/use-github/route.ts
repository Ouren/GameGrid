import { getPayload } from 'payload'

import config from '@/payload.config'
import { handleGithubUseGithub } from '@/tasks/httpSync'

export const dynamic = 'force-dynamic'
// Waits for the person in main's confirmation window (up to 10 minutes): no time limit of its own.
export const maxDuration = 900

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handleGithubUseGithub(await getPayload({ config: await config }), (await ctx.params).id, req)
}
