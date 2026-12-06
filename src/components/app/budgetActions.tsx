'use server'

/**
 * Server actions for Settings > Game budgets: reads repo `.gamegrid/budgets.json` + local
 * `projects.settings.budgets` overrides and saves local overrides safely. Imported only by
 * `BudgetSettings.tsx` on `/settings`.
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import { budgetsSchema, type PartialBudgets } from '@/model/budgets'
import { getActiveBudgets, type ActiveBudgets } from '@/model/budgetsActive'

export async function loadProjectBudgets(projectId: number): Promise<ActiveBudgets> {
  const payload = await getAppPayload()
  return getActiveBudgets(payload, projectId)
}

export async function saveProjectBudgets(
  projectId: number,
  rawOverrides: unknown,
): Promise<{ ok: true; state: ActiveBudgets } | { ok: false; error: string }> {
  if (!Number.isSafeInteger(projectId) || projectId < 1) return { ok: false, error: 'Unknown project.' }
  let normalized: PartialBudgets | null = null
  if (rawOverrides !== null && rawOverrides !== undefined) {
    const parsed = budgetsSchema.safeParse(rawOverrides)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return { ok: false, error: `Invalid budget value${issue?.path.length ? ` (${issue.path.join('.')})` : ''}: ${issue?.message ?? 'invalid'}` }
    }
    const { mesh, texture, audio, video, byAssetType } = parsed.data
    const compact: PartialBudgets = {
      schema: 1,
      ...(mesh && Object.keys(mesh).length ? { mesh } : {}),
      ...(texture && Object.keys(texture).length ? { texture } : {}),
      ...(audio && Object.keys(audio).length ? { audio } : {}),
      ...(video && Object.keys(video).length ? { video } : {}),
      ...(byAssetType && Object.keys(byAssetType).length ? { byAssetType } : {}),
    }
    if (compact.mesh || compact.texture || compact.audio || compact.video || compact.byAssetType) {
      normalized = compact
    }
  }

  try {
    const payload = await getAppPayload()
    const proj = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 }).catch(() => null)
    if (!proj) return { ok: false, error: 'Project not found.' }
    const prevSettings = (proj.settings && typeof proj.settings === 'object' && !Array.isArray(proj.settings) ? proj.settings : {}) as Record<string, unknown>
    const nextSettings = { ...prevSettings }
    if (normalized) nextSettings.budgets = normalized
    else delete nextSettings.budgets
    await payload.update({ collection: 'projects', id: projectId, data: { settings: nextSettings }, depth: 0 })
    revalidatePath('/settings')
    revalidatePath('/audits')
    revalidatePath('/versions/[id]', 'page')
    revalidatePath('/files/[id]', 'page')
    return { ok: true, state: await getActiveBudgets(payload, projectId) }
  } catch {
    return { ok: false, error: 'Could not save budget settings.' }
  }
}
