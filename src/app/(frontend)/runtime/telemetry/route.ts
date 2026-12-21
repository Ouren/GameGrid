/**
 * HTTP adapter for project historical telemetry (`src/model/telemetry.ts`).
 * - GET  /runtime/telemetry?projectId=... -> { live, history, deltas }
 * - POST /runtime/telemetry (same-origin) -> captures & saves a new snapshot
 */
import { z } from 'zod'

import { getAppPayload } from '@/lib/getAppPayload'
import { captureProjectTelemetry, getProjectTelemetry } from '@/model/telemetry'
import { assertSameOrigin } from '@/runtime/http'
import { json, parseJsonBody, queryError, resolveRuntimeProjectId } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return queryError('telemetry', async () => {
    const payload = await getAppPayload()
    const projectId = await resolveRuntimeProjectId(req, payload)
    const summary = await getProjectTelemetry(payload, projectId)
    return json(summary, 200)
  })
}

const postSchema = z.object({
  projectId: z.number().int().positive().optional(),
  label: z.string().max(80).optional(),
})

export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  return queryError('telemetry', async () => {
    const body = await parseJsonBody(req, postSchema, {
      allowEmpty: true,
      errorMessage: 'Invalid telemetry request.',
    })
    const payload = await getAppPayload()
    const projectId = await resolveRuntimeProjectId(req, payload, { explicitId: body.projectId })
    const result = await captureProjectTelemetry(payload, projectId, { label: body.label })
    return json(result, 201)
  })
}
