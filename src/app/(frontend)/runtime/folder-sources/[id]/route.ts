/**
 * Folder source removal route:
 *  - GET /runtime/folder-sources/:id           -> dry-run preview counts (no mutation)
 *  - DELETE /runtime/folder-sources/:id?dryRun=1 -> same-origin dry-run preview counts (no mutation)
 *  - DELETE /runtime/folder-sources/:id        -> same-origin confirmed safe removal (DB only; never touches disk)
 */
import { getPayload } from 'payload'

import { previewFolderSourceRemoval, removeFolderSource } from '@/model/folderSourceDelete'
import config from '@/payload.config'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
const parseId = (raw: string): number | null => (/^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : null)

/** GET /runtime/folder-sources/:id — dry-run preview counts of records owned by this source. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id)
  if (id === null) return json({ error: 'no such folder source' }, 404)
  try {
    const payload = await getPayload({ config: await config })
    const preview = await previewFolderSourceRemoval(payload, id)
    return preview ? json(preview) : json({ error: 'no such folder source' }, 404)
  } catch {
    return json({ error: 'could not preview folder source removal' }, 500)
  }
}

/** DELETE /runtime/folder-sources/:id[?dryRun=1] — same-origin guarded dry-run or confirmed safe removal. */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const id = parseId((await ctx.params).id)
  if (id === null) return json({ error: 'no such folder source' }, 404)
  const dryRun = new URL(req.url).searchParams.get('dryRun')
  try {
    const payload = await getPayload({ config: await config })
    if (dryRun === '1' || dryRun === 'true') {
      const preview = await previewFolderSourceRemoval(payload, id)
      return preview ? json(preview) : json({ error: 'no such folder source' }, 404)
    }
    const result = await removeFolderSource(payload, id)
    return result ? json(result) : json({ error: 'no such folder source' }, 404)
  } catch {
    return json({ error: 'could not remove folder source' }, 500)
  }
}
