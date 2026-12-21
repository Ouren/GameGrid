'use server'

/**
 * Minimal project selection server actions for the sidebar selector (`ProjectSelector`), kept
 * decoupled from `entityLifecycle`, `tasks/sync`, and heavy `@/model` imports so `RootLayout`
 * stays lightweight on startup.
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'

import { getRequestProject, rememberProject } from '@/runtime/workspaceContext'

export type ProjectResult = { ok: true; id: number } | { ok: false; error: string }

export async function listProjects(): Promise<{ projects: { id: number; name: string }[]; current: number }> {
  const payload = await getAppPayload()
  const [project, res] = await Promise.all([
    getRequestProject(payload),
    payload.find({ collection: 'projects', sort: 'name', limit: 200, depth: 0, select: { name: true } }),
  ])
  return { projects: res.docs.map((p) => ({ id: Number(p.id), name: String(p.name) })), current: project.id }
}

export async function selectProject(id: number): Promise<ProjectResult> {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'That project does not exist.' }
  try {
    const payload = await getAppPayload()
    const found = await payload.findByID({ collection: 'projects', id, depth: 0, select: { name: true } }).catch(() => null)
    if (!found) return { ok: false, error: 'That project does not exist.' }
    if (!(await rememberProject(payload, id))) return { ok: false, error: 'Could not remember the choice for this profile.' }
    revalidatePath('/', 'layout')
    return { ok: true, id }
  } catch {
    return { ok: false, error: 'Could not switch project.' }
  }
}
