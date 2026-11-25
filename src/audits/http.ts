/** The audit routes (docs/contracts/naming-and-audits.md §6). Server only. */
import type { Payload } from 'payload'

import { assertSameOrigin } from '../runtime/http'
import { HttpError, json, queryError, readBody } from '../runtime/jsonRoute'
import { exportRun } from './export'
import { listAudits, runPage, startAudit, type RunFilter } from './run'
import { AUDIT_SEVERITIES, type FindingState } from './types'
import { addWaiver, listWaivers, removeWaiver, removeWaiverById } from './waivers'

const query = (req: Request) => new URL(req.url).searchParams

export function handleListAudits(payload: Payload, req: Request): Promise<Response> {
  return queryError('audits', async () => json({ audits: await listAudits(payload, query(req).get('project') ?? '') }))
}

export function handleStartAudit(payload: Payload, auditId: string, req: Request): Promise<Response> {
  return queryError('audits', async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const body = (await readBody(req)) as { project?: unknown; params?: unknown } | null
    const { runId } = await startAudit(payload, auditId, String(body?.project ?? ''), body?.params)
    return json({ runId }, 202)
  })
}

export function handleRun(payload: Payload, runId: string, req: Request): Promise<Response> {
  return queryError('audits', async () => {
    const q = query(req)
    const state = q.get('status')
    if (state && !['new', 'still', 'fixed'].includes(state)) throw new HttpError('status must be new, still or fixed')
    const severity = q.get('severity')
    if (severity && !(AUDIT_SEVERITIES as readonly string[]).includes(severity)) throw new HttpError('severity must be error, warning or info')
    const cursor = q.get('cursor') ?? '0'
    if (!/^\d{1,9}$/.test(cursor)) throw new HttpError('cursor is not valid')
    const code = q.get('code')
    const filter: RunFilter = { ...(state ? { state: state as FindingState } : {}), ...(severity ? { severity } : {}), ...(code ? { code } : {}) }
    return json(await runPage(payload, runId, filter, Number(cursor)))
  })
}

export function handleExport(payload: Payload, runId: string, req: Request): Promise<Response> {
  return queryError('audits', async () => {
    const format = query(req).get('format') ?? 'md'
    if (format !== 'md' && format !== 'csv') throw new HttpError('format must be md or csv')
    const file = await exportRun(payload, runId, format, query(req).get('absolute') === '1')
    return new Response(file.body, {
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': `attachment; filename="${file.filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })
}

/** GET /runtime/audits/waivers?project=&auditId=&cursor= */
export function handleListWaivers(payload: Payload, req: Request): Promise<Response> {
  return queryError('audits', async () => {
    const q = query(req)
    return json(await listWaivers(payload, q.get('project') ?? '', { auditId: q.get('auditId'), cursor: q.get('cursor') }))
  })
}

/** DELETE /runtime/audits/waivers/:id */
export function handleRemoveWaiver(payload: Payload, id: string, req: Request): Promise<Response> {
  return queryError('audits', async () => assertSameOrigin(req) ?? json(await removeWaiverById(payload, id)))
}

export function handleWaiver(payload: Payload, req: Request): Promise<Response> {
  return queryError('audits', async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const body = await readBody(req)
    return json(req.method === 'DELETE' ? await removeWaiver(payload, body) : await addWaiver(payload, body))
  })
}
