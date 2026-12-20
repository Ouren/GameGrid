'use server'

/**
 * Projects: list them, make one, and choose which one this profile works in. The choice is saved in the
 * profile's preferences (`currentProject`), so it is remembered per profile; tasks, assets and the
 * versions list all read it.
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import { projectOverviewData, reallyDeleteProject, type ReallyDeleteProjectResult } from '@/model/entityLifecycle'
import {
  onboardProjectModel,
  type OnboardProjectInput,
  type OnboardProjectResult,
} from '@/model/projectOnboarding'

import { listProjects as selectListProjects, selectProject as selectSelectProject, type ProjectResult } from './projectSelectActions'
import type { ProjectCounts } from './projectView'
import { currentProjectId } from './serverHelpers'
import { rememberProject } from './workspaceContext'

export type { OnboardProjectInput, OnboardProjectResult, ProjectResult }
export type DeleteProjectResult = ReallyDeleteProjectResult

export async function listProjects(): Promise<{ projects: { id: number; name: string }[]; current: number }> {
  return selectListProjects()
}

export async function selectProject(id: number): Promise<ProjectResult> {
  return selectSelectProject(id)
}

export async function createProject(name: string, description?: string): Promise<ProjectResult> {
  const n = String(name ?? '').trim()
  const d = description !== undefined ? String(description).trim() : ''
  if (!n) return { ok: false, error: 'Give the project a name.' }
  if (n.length > 100) return { ok: false, error: 'Use at most 100 characters for the name.' }
  if (d.length > 500) return { ok: false, error: 'Use at most 500 characters for the description.' }
  try {
    const payload = await getAppPayload()
    const dup = await payload.count({ collection: 'projects', where: { name: { equals: n } } })
    if (dup.totalDocs > 0) return { ok: false, error: 'A project with that name already exists.' }
    const created = await payload.create({
      collection: 'projects',
      data: { name: n, ...(d ? { description: d } : {}) },
      depth: 0,
    })
    await rememberProject(payload, Number(created.id))
    revalidatePath('/', 'layout')
    return { ok: true, id: Number(created.id) }
  } catch {
    return { ok: false, error: 'Could not create the project.' }
  }
}

/** Single-write create/update for the Setup Wizard, optionally attaching staged folder sources. */
export async function onboardProject(input: OnboardProjectInput): Promise<OnboardProjectResult> {
  const payload = await getAppPayload()
  const res = await onboardProjectModel(payload, input)
  if (!res.ok) return res
  if (input.mode === 'create') {
    await rememberProject(payload, res.id)
  }
  revalidatePath('/', 'layout')
  return res
}

/** Every project with what belongs to it, for Settings > Local projects. */
export async function projectOverview(): Promise<{ projects: { id: number; name: string; counts: ProjectCounts }[]; current: number }> {
  const payload = await getAppPayload()
  return projectOverviewData(payload, await currentProjectId(payload))
}

export async function updateProjectDetails(id: number, input: { name?: string; description?: string }): Promise<ProjectResult> {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'That project does not exist.' }
  const data: Record<string, unknown> = {}
  if (input.name !== undefined) {
    const n = String(input.name).trim()
    if (!n) return { ok: false, error: 'Give the project a name.' }
    if (n.length > 100) return { ok: false, error: 'Use at most 100 characters for the name.' }
    data.name = n
  }
  if (input.description !== undefined) {
    const d = String(input.description).trim()
    if (d.length > 500) return { ok: false, error: 'Use at most 500 characters for the description.' }
    data.description = d
  }
  if (Object.keys(data).length === 0) return { ok: true, id }
  try {
    const payload = await getAppPayload()
    if (typeof data.name === 'string') {
      const dup = await payload.count({ collection: 'projects', where: { and: [{ name: { equals: data.name } }, { id: { not_equals: id } }] } })
      if (dup.totalDocs > 0) return { ok: false, error: 'A project with that name already exists.' }
    }
    await payload.update({ collection: 'projects', id, data, depth: 0 })
    revalidatePath('/', 'layout')
    return { ok: true, id }
  } catch {
    return { ok: false, error: 'Could not update the project.' }
  }
}

export async function renameProject(id: number, name: string): Promise<ProjectResult> {
  const res = await updateProjectDetails(id, { name: String(name ?? '') })
  if (res.ok) return res
  return { ok: false, error: res.error === 'Could not update the project.' ? 'Could not rename the project.' : res.error }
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
