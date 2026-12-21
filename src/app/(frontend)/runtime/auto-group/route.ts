/**
 * HTTP adapter for Smart Auto-Asset & Version Grouping (`src/model/autoGroup.ts`).
 * GET  /runtime/auto-group?projectId=...&sourceId=...&folder=...&includeSingles=1
 * POST /runtime/auto-group (same-origin) — applies selected proposals transactionally.
 */
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { applyAutoGroupProposals, buildProjectAutoGroupPlan, MAX_APPLY_PROPOSALS } from '@/model/autoGroup'
import { ASSET_TYPES } from '@/naming/assetFromFiles'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function GET(req: Request) {
  const url = new URL(req.url)
  const rawPid = url.searchParams.get('projectId')
  const sourceId = url.searchParams.get('sourceId')?.trim() || undefined
  const folder = url.searchParams.get('folder')?.trim() || undefined
  const includeSingles = url.searchParams.get('includeSingles') === '1'

  const payload = await getAppPayload()
  let projectId: number
  if (rawPid !== null && rawPid.trim() !== '') {
    if (!/^\d{1,15}$/.test(rawPid.trim())) {
      return Response.json({ error: 'Invalid projectId.' }, { status: 400, headers: NO_STORE })
    }
    projectId = Number(rawPid.trim())
  } else {
    const project = await getRequestProject(payload)
    projectId = Number(project.id)
  }

  const plan = await buildProjectAutoGroupPlan(payload, projectId, {
    sourceId: sourceId && /^\d+$/.test(sourceId) ? sourceId : undefined,
    folder,
    includeSingles,
  })
  return Response.json(plan, { status: 200, headers: NO_STORE })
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

  let body: z.infer<typeof applySchema>
  try {
    const parsed = applySchema.safeParse((await req.json()) as unknown)
    if (!parsed.success) {
      return Response.json(
        { error: 'Invalid auto-group request payload.' },
        { status: 400, headers: NO_STORE },
      )
    }
    body = parsed.data
  } catch {
    return Response.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE })
  }

  const payload = await getAppPayload()
  const projectId = body.projectId ?? Number((await getRequestProject(payload)).id)
  const result = await applyAutoGroupProposals(payload, projectId, body.proposals)

  revalidatePath('/assets')
  revalidatePath('/versions')
  revalidatePath('/files')
  revalidatePath('/')

  return Response.json(result, { status: 200, headers: NO_STORE })
}
