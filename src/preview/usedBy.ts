/**
 * GET /files/:id/used-by: the next page of "Used by" for a file page (docs/architecture/references.md).
 * Read-only, indexed lookups on the reference store. Errors are fixed sentences, never a path.
 */
import type { Payload } from 'payload'

import { SIDECAR_KINDS } from '@/components/app/godotReferenceKinds'
import { usedBy } from '@/model/references'

export const USED_BY_PAGE = { default: 50, max: 100 } as const

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' } })

export async function handleUsedBy(payload: Payload, rawId: string, params: URLSearchParams): Promise<Response> {
  if (!/^\d{1,15}$/.test(rawId)) return answer({ error: 'not found' }, 404)
  const afterRaw = params.get('after')
  if (afterRaw !== null && !/^\d{1,15}$/.test(afterRaw)) return answer({ error: 'bad request' }, 400)
  const limitRaw = params.get('limit')
  let limit: number = USED_BY_PAGE.default
  if (limitRaw !== null) {
    if (!/^\d{1,9}$/.test(limitRaw)) return answer({ error: 'bad request' }, 400)
    limit = Math.max(1, Math.min(Number(limitRaw), USED_BY_PAGE.max))
  }
  try {
    const found = await payload.find({ collection: 'files', where: { id: { equals: Number(rawId) } }, limit: 1, depth: 0 })
    if (!found.docs[0]) return answer({ error: 'not found' }, 404)
    const used = await usedBy(payload, String(Number(rawId)), { excludeKinds: SIDECAR_KINDS, limit, afterId: afterRaw ?? undefined })
    const { rows, nextAfterId, total, totalIsLowerBound, byKind } = used
    return answer({ rows, nextAfterId: nextAfterId ?? null, total, totalIsLowerBound, byKind })
  } catch (e) {
    console.error('[files] unexpected error while listing what uses a file:', e instanceof Error ? e.name : 'unknown')
    return answer({ error: 'could not list the files that use this file' }, 500)
  }
}
