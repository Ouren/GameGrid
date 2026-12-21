import { z } from 'zod'

import { assertSameOrigin } from '@/runtime/http'
import { json, parseJsonBody, queryError } from '@/runtime/jsonRoute'
import { markSetupCompleted, readSetupState } from '@/storage/setupState'

export const dynamic = 'force-dynamic'

/** GET /runtime/setup -> current first-run setup state and host platform. */
export async function GET() {
  const state = readSetupState()
  return json(
    {
      completed: Boolean(state?.completed),
      state,
      os: process.platform,
    },
    200,
  )
}

const bodySchema = z.object({
  skipped: z.boolean().optional(),
})

/** POST /runtime/setup { skipped?: boolean } -> marks the first-run setup wizard complete. */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused

  return queryError('setup', async () => {
    const body = await parseJsonBody(req, bodySchema, {
      allowEmpty: true,
      errorMessage: 'expected JSON object',
    })
    const { state } = markSetupCompleted({ skipped: Boolean(body.skipped) })
    return json({ ok: true, state }, 200)
  })
}
