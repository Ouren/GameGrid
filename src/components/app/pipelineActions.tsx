'use server'

/**
 * Server action to instantiate sequential pipeline tasks (`applyPipelineTemplate`) for an asset.
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import { applyPipelineTemplate } from '@/model/pipeline'

import { getRequestProject } from '@/runtime/workspaceContext'

export async function applyPipelineTemplateAction(
  assetId: number,
  milestoneId?: number | null,
): Promise<{ ok: true; created: number } | { ok: false; error: string }> {
  const aid = Number(assetId)
  if (!Number.isSafeInteger(aid) || aid <= 0) return { ok: false, error: 'Invalid asset ID.' }

  try {
    const payload = await getAppPayload()
    const project = await getRequestProject(payload)
    const res = await applyPipelineTemplate(payload, {
      projectId: project.id,
      assetId: aid,
      milestoneId: milestoneId ?? null,
    })
    revalidatePath('/assets')
    revalidatePath(`/assets/${aid}`)
    revalidatePath('/tasks')
    return { ok: true, created: res.createdTaskIds.length }
  } catch {
    return { ok: false, error: 'Could not generate pipeline tasks for this asset.' }
  }
}
