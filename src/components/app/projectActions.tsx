'use server'

/**
 * Projects: list them, make one, and choose which one this profile works in. The choice is saved in the
 * profile's preferences (`currentProject`), so it is remembered per profile; tasks, assets and the
 * versions list all read it.
 */
import { revalidatePath } from 'next/cache'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { parsePrefs } from '@/prefs/schema'

import { cannotDeleteText } from './projectView'
import type { ProjectCounts } from './projectView'
import { currentProfileId, currentProjectId } from './serverHelpers'

export type ProjectResult = { ok: true; id: number } | { ok: false; error: string }

export async function listProjects(): Promise<{ projects: { id: number; name: string }[]; current: number }> {
  const payload = await getPayload({ config: await config })
  const current = await currentProjectId(payload)
  const res = await payload.find({ collection: 'projects', sort: 'name', limit: 200, depth: 0, select: { name: true } })
  return { projects: res.docs.map((p) => ({ id: Number(p.id), name: String(p.name) })), current }
}

async function remember(payload: Awaited<ReturnType<typeof getPayload>>, projectId: number): Promise<boolean> {
  const profileId = await currentProfileId(payload)
  if (profileId === null) return false
  const profile = await payload.findByID({ collection: 'profiles', id: profileId, depth: 0 }).catch(() => null)
  if (!profile) return false
  const next = { ...parsePrefs(profile.preferences), currentProject: projectId }
  await payload.update({ collection: 'profiles', id: profileId, data: { preferences: next as never }, depth: 0 })
  return true
}

export async function selectProject(id: number): Promise<ProjectResult> {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'That project does not exist.' }
  try {
    const payload = await getPayload({ config: await config })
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
    const payload = await getPayload({ config: await config })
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
  const payload = await getPayload({ config: await config })
  const current = await currentProjectId(payload)
  const res = await payload.find({ collection: 'projects', sort: 'name', limit: 200, depth: 0, select: { name: true } })
  const countOf = async (collection: 'assets' | 'folder-sources' | 'tasks' | 'milestones' | 'task-labels' | 'task-connections' | 'tags', id: number) =>
    (await payload.count({ collection, where: { project: { equals: id } } })).totalDocs
  const projects = []
  for (const p of res.docs) {
    const id = Number(p.id)
    const [assets, folders, tasks, milestones, labels, connections, tags, versions] = await Promise.all([
      countOf('assets', id),
      countOf('folder-sources', id),
      countOf('tasks', id),
      countOf('milestones', id),
      countOf('task-labels', id),
      countOf('task-connections', id),
      countOf('tags', id),
      payload.count({ collection: 'versions', where: { 'asset.project': { equals: id } } }).then((r) => r.totalDocs),
    ])
    projects.push({ id, name: String(p.name), counts: { assets, versions, folders, tasks, milestones, labels, connections, tags } })
  }
  return { projects, current }
}

export async function renameProject(id: number, name: string): Promise<ProjectResult> {
  const n = String(name ?? '').trim()
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'That project does not exist.' }
  if (!n) return { ok: false, error: 'Give the project a name.' }
  if (n.length > 100) return { ok: false, error: 'Use at most 100 characters for the name.' }
  try {
    const payload = await getPayload({ config: await config })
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
 * Deletes a project that holds nothing: no tasks, milestones, labels, assets, folder sources or GitHub connection.
 * Never the last project. When it is the one in use, this profile switches to another first. Never touches folders.
 */
export async function deleteProject(id: number): Promise<ProjectResult> {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'That project does not exist.' }
  try {
    const payload = await getPayload({ config: await config })
    const all = await payload.find({ collection: 'projects', sort: 'name', limit: 200, depth: 0, select: { name: true } })
    if (!all.docs.some((p) => Number(p.id) === id)) return { ok: false, error: 'That project does not exist.' }
    if (all.docs.length < 2) return { ok: false, error: 'The last project cannot be deleted.' }
    const view = (await projectOverview()).projects.find((p) => p.id === id)
    const stop = view ? cannotDeleteText(view.counts) : null
    if (stop) return { ok: false, error: stop }
    const current = await currentProjectId(payload)
    if (current === id) {
      const other = all.docs.find((p) => Number(p.id) !== id)!
      if (!(await remember(payload, Number(other.id)))) return { ok: false, error: 'Could not switch to another project first.' }
    }
    await payload.delete({ collection: 'projects', id })
    revalidatePath('/', 'layout')
    return { ok: true, id }
  } catch {
    return { ok: false, error: 'Could not delete the project.' }
  }
}
