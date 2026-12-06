'use server'

/**
 * Projects: list them, make one, and choose which one this profile works in. The choice is saved in the
 * profile's preferences (`currentProject`), so it is remembered per profile; tasks, assets and the
 * versions list all read it.
 */
import { revalidatePath } from 'next/cache'
import type { Payload } from 'payload'

import { getAppPayload } from '@/lib/getAppPayload'
import { projectOverviewData, reallyDeleteProject, type ReallyDeleteProjectResult } from '@/model/entityLifecycle'

import type { ProjectCounts } from './projectView'
import { currentProfileId, currentProjectId } from './serverHelpers'

export type ProjectResult = { ok: true; id: number } | { ok: false; error: string }
export type DeleteProjectResult = ReallyDeleteProjectResult

export async function listProjects(): Promise<{ projects: { id: number; name: string }[]; current: number }> {
  const payload = await getAppPayload()
  const current = await currentProjectId(payload)
  const res = await payload.find({ collection: 'projects', sort: 'name', limit: 200, depth: 0, select: { name: true } })
  return { projects: res.docs.map((p) => ({ id: Number(p.id), name: String(p.name) })), current }
}

async function remember(payload: Payload, projectId: number): Promise<boolean> {
  const profileId = await currentProfileId(payload)
  if (profileId === null) return false
  const profile = await payload.findByID({ collection: 'profiles', id: profileId, depth: 0 }).catch(() => null)
  if (!profile) return false
  const { parsePrefs } = await import('@/prefs/schema')
  const next = { ...parsePrefs(profile.preferences), currentProject: projectId }
  await payload.update({ collection: 'profiles', id: profileId, data: { preferences: next as never }, depth: 0 })
  return true
}

export async function selectProject(id: number): Promise<ProjectResult> {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'That project does not exist.' }
  try {
    const payload = await getAppPayload()
    const found = await payload.findByID({ collection: 'projects', id, depth: 0, select: { name: true } }).catch(() => null)
    if (!found) return { ok: false, error: 'That project does not exist.' }
    if (!(await remember(payload, id))) return { ok: false, error: 'Could not remember the choice for this profile.' }
    revalidatePath('/', 'layout')
    return { ok: true, id }
  } catch {
    return { ok: false, error: 'Could not switch project.' }
  }
}

export async function createProject(name: string): Promise<ProjectResult> {
  const n = String(name ?? '').trim()
  if (!n) return { ok: false, error: 'Give the project a name.' }
  if (n.length > 100) return { ok: false, error: 'Use at most 100 characters for the name.' }
  try {
    const payload = await getAppPayload()
    const dup = await payload.count({ collection: 'projects', where: { name: { equals: n } } })
    if (dup.totalDocs > 0) return { ok: false, error: 'A project with that name already exists.' }
    const created = await payload.create({ collection: 'projects', data: { name: n }, depth: 0 })
    await remember(payload, Number(created.id))
    revalidatePath('/', 'layout')
    return { ok: true, id: Number(created.id) }
  } catch {
    return { ok: false, error: 'Could not create the project.' }
  }
}

/** Every project with what belongs to it, for Settings > Local projects. */
export async function projectOverview(): Promise<{ projects: { id: number; name: string; counts: ProjectCounts }[]; current: number }> {
  const payload = await getAppPayload()
  return projectOverviewData(payload, await currentProjectId(payload))
}

export async function renameProject(id: number, name: string): Promise<ProjectResult> {
  const n = String(name ?? '').trim()
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'That project does not exist.' }
  if (!n) return { ok: false, error: 'Give the project a name.' }
  if (n.length > 100) return { ok: false, error: 'Use at most 100 characters for the name.' }
  try {
    const payload = await getAppPayload()
    const dup = await payload.count({ collection: 'projects', where: { and: [{ name: { equals: n } }, { id: { not_equals: id } }] } })
    if (dup.totalDocs > 0) return { ok: false, error: 'A project with that name already exists.' }
    await payload.update({ collection: 'projects', id, data: { name: n }, depth: 0 })
    revalidatePath('/', 'layout')
    return { ok: true, id }
  } catch {
    return { ok: false, error: 'Could not rename the project.' }
  }
}

/**
 * Deletes a project and removes all GameGrid-tracked entities inside it (`reallyDeleteProject`).
 * Folder sources become Unassigned (no files on disk are touched), GitHub grants are revoked locally
 * without modifying remote issues/repos, and deleting the last remaining project automatically
 * creates a fresh empty `"My project"`.
 */
export async function deleteProject(id: number, confirmName?: string, seen?: ProjectCounts): Promise<DeleteProjectResult> {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'That project does not exist.' }
  try {
    const payload = await getAppPayload()
    const res = await reallyDeleteProject(payload, id, {
      expectedName: confirmName,
      seen,
      revokeConnection: async (conn) => {
        const [{ getTaskSyncRuntime }, { revokeFor }] = await Promise.all([
          import('@/tasks/sync/runtime'),
          import('@/tasks/sync/writes'),
        ])
        const rt = getTaskSyncRuntime()
        if (!rt?.writer) return
        const repos = Array.isArray(conn.repos) ? (conn.repos as { repoId?: number }[]).map((r) => Number(r.repoId)).filter(Number.isFinite) : []
        await revokeFor({ payload, provider: rt.provider, writer: rt.writer, accounts: rt.accounts }, conn as never, repos)
      },
    })
    if (res.ok) revalidatePath('/', 'layout')
    return res
  } catch {
    return { ok: false, error: 'Could not delete the project.' }
  }
}
