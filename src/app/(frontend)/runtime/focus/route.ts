import { z } from 'zod'

import { getJobQueue } from '@/jobs'
import { setFocusedFile, setVisibleFiles } from '@/runtime/focusState'
import { assertSameOrigin } from '@/runtime/http'
import { NO_STORE_HEADERS, parseJsonBody, queryError } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

const MAX_VISIBLE = 2000

const idSchema = z.union([
  z.number().int().min(0).refine(Number.isSafeInteger),
  z.string().regex(/^\d{1,15}$/),
])

const bodySchema = z.object({
  fileId: idSchema.nullable().optional(),
  visible: z.array(idSchema).max(MAX_VISIBLE).optional(),
})

/**
 * POST /runtime/focus { fileId?: id | null, visible?: id[] }: tells the background queue what the
 * user is looking at, so it works on that first (backlog B9). `fileId` is the open file; `visible`
 * is the list on screen. Sending null / [] clears them.
 */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused

  return queryError('focus', async () => {
    const body = await parseJsonBody(req, bodySchema, {
      errorMessage: `expected JSON with fileId (id or null) and/or visible (up to ${MAX_VISIBLE} ids)`,
    })
    const queue = getJobQueue()
    if (body.fileId !== undefined) {
      queue.focus(body.fileId === null ? undefined : String(body.fileId))
      setFocusedFile(body.fileId === null ? undefined : String(body.fileId))
    }
    if (body.visible !== undefined) {
      queue.setVisible(body.visible.map(String))
      setVisibleFiles(body.visible.map(String))
    }
    return new Response(null, { status: 204, headers: NO_STORE_HEADERS })
  })
}
