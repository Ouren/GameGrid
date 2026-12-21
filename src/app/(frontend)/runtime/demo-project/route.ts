import { z } from 'zod'

import { rememberProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { loadOrCreateDemoProject } from '@/model/demoProject'
import { assertSameOrigin } from '@/runtime/http'
import { json, parseJsonBody, queryError } from '@/runtime/jsonRoute'
import { markSetupCompleted } from '@/storage/setupState'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  completeSetup: z.boolean().optional(),
})

/**
 * POST /runtime/demo-project { completeSetup?: boolean }
 * Creates/loads the built-in Starforge Arena (Demo) project. When `completeSetup` is true,
 * marks first-run setup complete only *after* demo loading succeeds.
 */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused

  return queryError('demo-project', async () => {
    const body = await parseJsonBody(req, bodySchema, {
      allowEmpty: true,
      errorMessage: 'expected JSON object',
    })
    const payload = await getAppPayload()
    const result = await loadOrCreateDemoProject(payload)
    await rememberProject(payload, result.projectId)
    if (body.completeSetup === true) {
      markSetupCompleted({ reason: 'wizard' })
    }
    return json(result, 200)
  })
}
