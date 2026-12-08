/**
 * GET /runtime/palette?q= : the Ctrl+K palette's search in the active project (entities plus indexed files).
 * A GET route rather than a server action so the palette can abort a stale search, and so searches never queue
 * behind other server actions (tag or review saves). Read-only; files come from the file browser's cached row list.
 */
import type { NextRequest } from 'next/server'

import { searchCachedFiles } from '@/components/app/browserActions'
import { getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { fileRowToPaletteHit, PALETTE_QUERY_MAX, searchProjectPalette, type PaletteHit } from '@/model/palette'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get('q') ?? '').slice(0, PALETTE_QUERY_MAX)
  try {
    const payload = await getAppPayload()
    const project = await getRequestProject(payload)
    const [entities, files] = await Promise.all([
      searchProjectPalette(payload, project.id, q),
      q.trim() ? searchCachedFiles(payload, { projectId: project.id, query: q }) : Promise.resolve([]),
    ])
    const hits: PaletteHit[] = [...files.map(fileRowToPaletteHit), ...entities]
    return Response.json({ hits }, { headers: NO_STORE })
  } catch {
    return Response.json({ hits: [], error: 'Search failed.' }, { status: 500, headers: NO_STORE })
  }
}
