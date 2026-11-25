/** What the JSON routes of naming and audits share: replies, a capped body, and safe errors. */

export const MAX_BODY_BYTES = 512 * 1024

export const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

/** The request's JSON body, refused when it is over the cap. */
export async function readBody(req: Request): Promise<unknown> {
  const reader = req.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      throw new HttpError('the request is too large', 413)
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError('the request body must be JSON')
  }
}

/** Errors that carry a status are shown; anything else becomes a plain 500, its text kept out of the reply. */
export async function queryError(area: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof Error && e.name === 'ProjectNotFoundError') return json({ error: e.message }, 404)
    const status = (e as { status?: unknown }).status
    if (e instanceof Error && ['HttpError', 'AuditError', 'WaiverError'].includes(e.name) && typeof status === 'number') return json({ error: e.message }, status)
    console.error(`[${area}] unexpected error:`, e instanceof Error ? e.name : 'unknown')
    return json({ error: 'something went wrong' }, 500)
  }
}
