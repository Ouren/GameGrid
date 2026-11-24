import { getJobQueue } from '@/jobs'
import { setFocusedFile, setVisibleFiles } from '@/runtime/focusState'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }
const MAX_VISIBLE = 2000

const isId = (v: unknown): v is number | string => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) || (typeof v === 'string' && /^\d{1,15}$/.test(v))

/**
 * POST /runtime/focus { fileId?: id | null, visible?: id[] }: tells the background queue what the
 * user is looking at, so it works on that first (backlog B9). `fileId` is the open file; `visible`
 * is the list on screen. Sending null / [] clears them.
 */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  let body: { fileId?: unknown; visible?: unknown }
  try {
    body = (await req.json()) as typeof body
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('bad')
  } catch {
    return Response.json({ error: 'expected JSON like { "fileId": 12, "visible": [12, 13] }' }, { status: 400, headers })
  }
  const queue = getJobQueue()
  if ('fileId' in body) {
    if (body.fileId !== null && !isId(body.fileId)) return Response.json({ error: 'fileId must be an id or null' }, { status: 400, headers })
    queue.focus(body.fileId === null ? undefined : String(body.fileId))
    setFocusedFile(body.fileId === null ? undefined : String(body.fileId))
  }
  if ('visible' in body) {
    if (!Array.isArray(body.visible) || body.visible.length > MAX_VISIBLE || !body.visible.every(isId)) {
      return Response.json({ error: `visible must be a list of up to ${MAX_VISIBLE} ids` }, { status: 400, headers })
    }
    queue.setVisible(body.visible.map(String))
    setVisibleFiles(body.visible.map(String))
  }
  return new Response(null, { status: 204, headers })
}
