/**
 * HTTP adapter for Smart Auto-Asset & Version Grouping (`src/model/autoGroup.ts`).
 * GET  /runtime/auto-group?projectId=...&sourceId=...&folder=...&includeSingles=1
 * POST /runtime/auto-group (same-origin) — applies selected proposals transactionally.
 */
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { getAppPayload } from '@/lib/getAppPayload'
import { applyAutoGroupProposals, buildProjectAutoGroupPlan, MAX_APPLY_PROPOSALS } from '@/model/autoGroup'
import { ASSET_TYPES } from '@/naming/assetFromFiles'
import { assertSameOrigin } from '@/runtime/http'
import { json, parseJsonBody, queryError, resolveRuntimeProjectId } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return queryError('auto-group', async () => {
    const url = new URL(req.url)
    const sourceId = url.searchParams.get('sourceId')?.trim() || undefined
    const folder = url.searchParams.get('folder')?.trim() || undefined
    const includeSingles = url.searchParams.get('includeSingles') === '1'

    const payload = await getAppPayload()
    const projectId = await resolveRuntimeProjectId(req, payload)
    const plan = await buildProjectAutoGroupPlan(payload, projectId, {
      sourceId: sourceId && /^\d+$/.test(sourceId) ? sourceId : undefined,
      folder,
      includeSingles,
    })
    return json(plan, 200)
  })
}

const positiveInt = z.number().int().positive()

const applySchema = z.object({
  projectId: positiveInt.optional(),
  proposals: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        assetType: z.enum(ASSET_TYPES),
        action: z.enum(['create-asset', 'append-versions']),
        existingAssetId: positiveInt.nullable().optional(),
        versions: z
          .array(
            z.object({
              label: z.string().max(64),
              fileIds: z.array(positiveInt).min(1).max(500),
            }),
          )
          .min(1)
          .max(100),
        sharedFileIds: z.array(positiveInt).max(500).default([]),
      }),
    )
    .min(1)
    .max(MAX_APPLY_PROPOSALS),
})

export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  return queryError('auto-group', async () => {
    const body = await parseJsonBody(req, applySchema, {
      errorMessage: 'Invalid auto-group request payload.',
    })
    const payload = await getAppPayload()
    const projectId = await resolveRuntimeProjectId(req, payload, { explicitId: body.projectId })
    const result = await applyAutoGroupProposals(payload, projectId, body.proposals)

    revalidatePath('/assets')
    revalidatePath('/versions')
    revalidatePath('/files')
    revalidatePath('/')

    return json(result, 200)
  })
}
