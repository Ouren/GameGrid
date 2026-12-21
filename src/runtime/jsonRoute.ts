/**
 * Shared JSON route seam for `/runtime/*` endpoints:
 * `no-store` + `nosniff` responses, streaming byte-capped body readers, Zod parsing,
 * project-ID query resolution, and safe error mapping (`DatabaseBusyError`/`Closing` -> `503`).
 */
import type { Payload } from 'payload'

import { getRequestProject } from '@/runtime/workspaceContext'
import { DatabaseBusyError, DatabaseClosingError } from '@/lib/singleWriter'

export const MAX_BODY_BYTES = 512 * 1024

export const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
} as const

export const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: NO_STORE_HEADERS })

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

/** Reads the request body as bytes using a streaming byte cap (`413` when exceeded). */
export async function readBytesBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<Uint8Array> {
  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError('the request is too large', 413)
  }
  const reader = req.body?.getReader()
  if (!reader) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new HttpError('the request is too large', 413)
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

/** Reads the request body as UTF-8 text using a streaming byte cap (`413` when exceeded). */
export async function readTextBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const bytes = await readBytesBody(req, maxBytes)
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
}

/** The request's JSON body, refused with `413` when over `maxBytes`. */
export async function readBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const text = await readTextBody(req, maxBytes)
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError('the request body must be JSON', 400)
  }
}

export interface SafeParseSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false }
}

/** Streams, parses, and validates a JSON request body against a Zod-compatible schema. */
export async function parseJsonBody<T>(
  req: Request,
  schema: SafeParseSchema<T>,
  opts?: { maxBytes?: number; allowEmpty?: boolean; errorMessage?: string },
): Promise<T> {
  const maxBytes = opts?.maxBytes ?? MAX_BODY_BYTES
  const text = await readTextBody(req, maxBytes)
  let raw: unknown
  if (opts?.allowEmpty && !text.trim()) {
    raw = {}
  } else {
    try {
      raw = JSON.parse(text)
    } catch {
      throw new HttpError('Invalid JSON request body.', 400)
    }
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw new HttpError(opts?.errorMessage ?? 'Invalid request payload.', 400)
  }
  return parsed.data
}

/**
 * Resolves a project ID from `opts.explicitId`, the URL query param (`projectId` by default),
 * or `getRequestProject(payload)` (or custom `fallback`). Throws `HttpError(400)` on invalid input.
 */
export async function resolveRuntimeProjectId(
  req: Request,
  payload: Payload,
  opts?: { explicitId?: unknown; paramName?: string; fallback?: () => Promise<number> },
): Promise<number> {
  const paramName = opts?.paramName ?? 'projectId'
  const candidate = opts?.explicitId !== undefined ? opts.explicitId : new URL(req.url).searchParams.get(paramName)
  if (candidate !== null && candidate !== undefined) {
    const raw = String(candidate).trim()
    if (raw !== '') {
      if (!/^\d{1,15}$/.test(raw)) {
        throw new HttpError(`Invalid ${paramName}.`, 400)
      }
      const n = Number(raw)
      if (!Number.isSafeInteger(n) || n <= 0) {
        throw new HttpError(`Invalid ${paramName}.`, 400)
      }
      return n
    }
  }
  if (opts?.fallback) return opts.fallback()
  return Number((await getRequestProject(payload)).id)
}

/** Errors that carry a status are shown; DB busy/closing become `503`; anything else becomes a plain `500`. */
export async function queryError(area: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof DatabaseBusyError || e instanceof DatabaseClosingError) {
      return json({ error: 'Database is busy. Try again shortly.' }, 503)
    }
    if (e instanceof Error && e.name === 'ProjectNotFoundError') return json({ error: e.message }, 404)
    const status = (e as { status?: unknown }).status
    if (
      e instanceof Error &&
      ['HttpError', 'AuditError', 'WaiverError'].includes(e.name) &&
      typeof status === 'number'
    ) {
      return json({ error: e.message }, status)
    }
    console.error(`[${area}] unexpected error:`, e instanceof Error ? e.name : 'unknown')
    return json({ error: 'something went wrong' }, 500)
  }
}
