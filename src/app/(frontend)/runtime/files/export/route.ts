import { z } from 'zod'

import { getAppPayload } from '@/lib/getAppPayload'
import { buildFileManifestRows, manifestToCsv, manifestToJson, MAX_MANIFEST_FILES } from '@/model/fileManifest'
import { assertSameOrigin } from '@/runtime/http'
import { NO_STORE_HEADERS, parseJsonBody, queryError } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  fileIds: z.array(z.number().int().positive()).min(1).max(MAX_MANIFEST_FILES),
  format: z.enum(['csv', 'json']),
})

/** POST /runtime/files/export : download a CSV or JSON asset manifest for the selected file IDs. */
export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  return queryError('files-export', async () => {
    const parsedBody = await parseJsonBody(req, bodySchema, {
      errorMessage: `Pass 1 to ${MAX_MANIFEST_FILES} valid fileIds and format "csv" or "json".`,
    })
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
        ...NO_STORE_HEADERS,
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="gamegrid-manifest-${day}.${ext}"`,
      },
    })
  })
}
