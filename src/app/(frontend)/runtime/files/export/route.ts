import { z } from 'zod'

import { getAppPayload } from '@/lib/getAppPayload'
import { DatabaseBusyError, DatabaseClosingError } from '@/lib/singleWriter'
import { buildFileManifestRows, manifestToCsv, manifestToJson, MAX_MANIFEST_FILES } from '@/model/fileManifest'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

const bodySchema = z.object({
  fileIds: z.array(z.number().int().positive()).min(1).max(MAX_MANIFEST_FILES),
  format: z.enum(['csv', 'json']),
})

/** POST /runtime/files/export : download a CSV or JSON asset manifest for the selected file IDs. */
export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  let parsedBody: z.infer<typeof bodySchema>
  try {
    const raw = (await req.json()) as unknown
    const check = bodySchema.safeParse(raw)
    if (!check.success) {
      return Response.json({ error: `Pass 1 to ${MAX_MANIFEST_FILES} valid fileIds and format "csv" or "json".` }, { status: 400, headers: NO_STORE })
    }
    parsedBody = check.data
  } catch {
    return Response.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE })
  }

  try {
    const payload = await getAppPayload()
    const rows = await buildFileManifestRows(payload, parsedBody.fileIds)
    const day = new Date().toISOString().slice(0, 10)
    const isCsv = parsedBody.format === 'csv'
    const text = isCsv ? manifestToCsv(rows) : manifestToJson(rows)
    const ext = isCsv ? 'csv' : 'json'
    const contentType = isCsv ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8'

    return new Response(text, {
      status: 200,
      headers: {
        ...NO_STORE,
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="gamegrid-manifest-${day}.${ext}"`,
      },
    })
  } catch (err) {
    if (err instanceof DatabaseBusyError || err instanceof DatabaseClosingError) {
      return Response.json({ error: 'Database is busy. Try again shortly.' }, { status: 503, headers: NO_STORE })
    }
    return Response.json({ error: 'Could not export manifest.' }, { status: 500, headers: NO_STORE })
  }
}
