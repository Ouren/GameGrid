import { z } from 'zod'

import { getJobQueue } from '@/jobs'
import { assertSameOrigin } from '@/runtime/http'
import { NO_STORE_HEADERS, parseJsonBody, queryError } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

const bodySchema = z
  .object({
    modal: z.boolean().optional(),
    active: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => v.modal !== undefined || v.active !== undefined, {
    message: 'modal must be true or false, active must be true',
  })

/**
 * POST /runtime/activity { modal?: boolean, active?: true } (backlog B9). The UI tells the
 * background queue when it is busy: `modal: true` pauses all background work while a dialog is
 * open and `modal: false` resumes it; `active: true` says the user is interacting right now, which
 * holds back everything except the file they have open for a moment.
 */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused

  return queryError('activity', async () => {
    const body = await parseJsonBody(req, bodySchema, {
      errorMessage: 'modal must be true or false, active must be true',
    })
    const queue = getJobQueue()
    if (typeof body.modal === 'boolean') {
      if (body.modal) queue.pause('modal')
      else queue.resume('modal')
    }
    if (body.active === true) queue.noteUserActivity()
    return new Response(null, { status: 204, headers: NO_STORE_HEADERS })
  })
}
