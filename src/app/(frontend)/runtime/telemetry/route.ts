/**
 * HTTP adapter for project historical telemetry (`src/model/telemetry.ts`).
 * - GET  /runtime/telemetry?projectId=... -> { live, history, deltas }
 * - POST /runtime/telemetry (same-origin) -> captures & saves a new snapshot
 */
import { z } from 'zod'

import { getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { captureProjectTelemetry, getProjectTelemetry } from '@/model/telemetry'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function GET(req: Request) {
  const url = new URL(req.url)
  const rawPid = url.searchParams.get('projectId')
  const payload = await getAppPayload()
  let projectId: number
  if (rawPid !== null && rawPid.trim() !== '') {
    if (!/^\d{1,15}$/.test(rawPid.trim())) {
      return Response.json({ error: 'Invalid projectId.' }, { status: 400, headers: NO_STORE })
    }
    projectId = Number(rawPid.trim())
  } else {
    projectId = Number((await getRequestProject(payload)).id)
  }

  const summary = await getProjectTelemetry(payload, projectId)
  return Response.json(summary, { status: 200, headers: NO_STORE })
}

const postSchema = z.object({
  projectId: z.number().int().positive().optional(),
  label: z.string().max(80).optional(),
})

export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  let body: z.infer<typeof postSchema> = {}
  try {
    const parsed = postSchema.safeParse((await req.json().catch(() => ({}))) as unknown)
    if (!parsed.success) {
      return Response.json({ error: 'Invalid telemetry request.' }, { status: 400, headers: NO_STORE })
    }
    body = parsed.data
  } catch {
    return Response.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE })
  }

  const payload = await getAppPayload()
  const projectId = body.projectId ?? Number((await getRequestProject(payload)).id)
  const result = await captureProjectTelemetry(payload, projectId, { label: body.label })
  return Response.json(result, { status: 201, headers: NO_STORE })
}
