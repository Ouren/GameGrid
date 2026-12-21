import { getAppPayload } from '@/lib/getAppPayload'
import { DatabaseBusyError, DatabaseClosingError } from '@/lib/singleWriter'
import { loadFileInspectorPayload } from '@/model/fileInspection'
import { json } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

/**
 * GET /files/:id/inspector — DB-only metadata payload for the /files split inspector.
 * Never opens or reads asset files from disk and never returns preview/thumbnail URLs for code files.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await ctx.params
  if (!/^\d+$/.test(rawId)) return json({ error: 'Invalid file id.' }, 400)
  const id = Number(rawId)
  if (!Number.isSafeInteger(id) || id < 1) return json({ error: 'Invalid file id.' }, 400)

  try {
    const payload = await getAppPayload()
    const body = await loadFileInspectorPayload(payload, id)
    if (!body) return json({ error: 'File not found.' }, 404)
    return json(body, 200)
  } catch (err) {
    if (err instanceof DatabaseBusyError || err instanceof DatabaseClosingError) {
      return json({ error: 'Database is busy. Try again shortly.' }, 503)
    }
    return json({ error: 'Could not load file details.' }, 500)
  }
}
